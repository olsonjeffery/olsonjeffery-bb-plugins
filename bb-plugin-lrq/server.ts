// bb-plugin-lrq — the Linear Resource Queue server.
//
// An LRQ throttles a stack of threads: the user parks threads FIFO into a
// queue; only the top-pool (its size = the LRQ's topPoolSize) may run,
// narrowed to the LRQ's designated provider+model (and optionally a persona);
// parked threads' new messages wait in their dispatch queue. The LRQ does
// NOT run its assigned Outcome itself: parking a thread ATTACHES the LRQ's
// Outcome to it (the Outcomes plugin's attachment store), so the Outcome's
// own triggers — turn-end, agent questions, hangs, string matches — judge
// the thread exactly as they do everywhere else Outcomes are used, and its
// side effects resolve keep / done / failed through the `bb lrq` CLI.
//
// A parked thread can be BLOCKED (inactive): set aside pending user
// activity. It stays parked in its LRQ but the scheduler skips it (it holds
// no top-pool slot; a queue whose every thread is blocked idles), the
// dispatch hook holds its rows, and the user's next message — or `bb lrq
// unblock` — returns it to the BACK of the queue. Auto-block paths: a
// parked top-pool thread asking the user a question, and a thread the queue
// tried to start more than THRASH_MAX_STARTS times within one minute.
//
// The queue order lives as thread plugin metadata (`lrq` under this plugin's
// namespace) so the assignment travels with the thread; the scheduler is a
// one-minute sweep plus the message.dispatch admission hook.

import { z } from "zod";
import {
  experimental_PluginRpcRefusal,
  PluginCliError,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import { rpcContract } from "./contract.js";
import type { JsonValue } from "./lrq.js";
import {
  LrqError,
  clearBlockedFields,
  effectiveTopPool,
  entryFromMetadata,
  LRQ_METADATA_KEY,
  MAX_NUDGES_WITHOUT_PROGRESS,
  nextToStart,
  normalizeLrq,
  shouldSuppressStart,
  THRASH_MAX_STARTS,
  THRASH_WINDOW_MS,
  type Lrq,
  type LrqEntry,
  type LrqInput,
} from "./lrq.js";
import { buildLrqCli } from "./cli.js";

const LRQ_KEY = "lrq:";
/** RPC error codes meaning "that plugin is not installed/running". */
const PLUGIN_ABSENT = /plugin_not_(found|running)/;

/** Loose schemas for the plugins LRQ depends on. */
const outcomesRunnableOutput = z.object({
  outcomes: z
    .array(z.object({ id: z.string(), name: z.string(), icon: z.string() }).passthrough())
    .default([]),
}).passthrough();

/** The attach/detach and recent-runs reads the Outcome attachment needs. */
const outcomesAttachOutput = z.object({ attached: z.boolean() }).passthrough();
const outcomesListRunsOutput = z
  .object({
    runs: z
      .array(
        z.object({ threadId: z.string().nullable(), startedAt: z.number() }).passthrough(),
      )
      .default([]),
  })
  .passthrough();

const personasListOutput = z
  .object({
    personas: z
      .array(
        z.object({
          id: z.string(),
          name: z.string(),
          emoji: z.string().optional(),
          // The Outcomes this persona attaches to every chat it starts; the
          // per-thread Outcome override reads them through here.
          outcomeIds: z.array(z.string()).optional(),
        }).passthrough(),
      )
      .default([]),
  })
  .passthrough();

/** Loose schemas for the Outcomes reads the per-thread override needs. */
const outcomesListAttachmentsOutput = z
  .object({
    attachments: z
      .array(z.object({ threadId: z.string(), outcomeIds: z.array(z.string()) }).passthrough())
      .default([]),
  })
  .passthrough();

const outcomesListOutcomesOutput = z
  .object({
    outcomes: z
      .array(z.object({ id: z.string(), triggers: z.array(z.record(z.string(), z.unknown())).optional() }).passthrough())
      .default([]),
  })
  .passthrough();

export default async function plugin(bb: BbPluginApi) {
  bb.log.info("loading");

  const settings = bb.settings.define({
    defaultOutcomeIntervalMinutes: {
      type: "number",
      label: "Default Outcome poll interval (minutes)",
      default: 15,
    },
  });

  // ---- The LRQ library -----------------------------------------------------

  const db = bb.storage.database();
  bb.storage.migrate(db, [
    "CREATE TABLE IF NOT EXISTS plugin_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
  ]);
  const jsonKv = {
    async get<T>(key: string): Promise<T | null> {
      const row = db.prepare("SELECT value FROM plugin_kv WHERE key = ?").get(key) as
        | { value: string }
        | undefined;
      return row === undefined ? null : (JSON.parse(row.value) as T);
    },
    async set(key: string, value: unknown): Promise<void> {
      db.prepare(
        "INSERT INTO plugin_kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      ).run(key, JSON.stringify(value));
    },
    async delete(key: string): Promise<void> {
      db.prepare("DELETE FROM plugin_kv WHERE key = ?").run(key);
    },
    async list(prefix: string): Promise<Array<{ key: string; value: unknown }>> {
      const rows = db
        .prepare("SELECT key, value FROM plugin_kv WHERE key LIKE ? ORDER BY key")
        .all(`${prefix}%`) as Array<{ key: string; value: string }>;
      return rows.map((row) => ({ key: row.key, value: JSON.parse(row.value) }));
    },
  };

  const readLrq = async (id: string): Promise<Lrq | null> => jsonKv.get<Lrq>(`${LRQ_KEY}${id}`);
  const listLrqs = async (): Promise<Lrq[]> => {
    const rows = await jsonKv.list(LRQ_KEY);
    return rows.map((row) => row.value as Lrq).sort((a, b) => a.name.localeCompare(b.name));
  };
  const saveLrq = async (input: LrqInput): Promise<Lrq> => {
    const now = Date.now();
    const existing = input.id !== undefined ? ((await readLrq(input.id)) ?? undefined) : undefined;
    const lrq = normalizeLrq(input, now, existing);
    await jsonKv.set(`${LRQ_KEY}${lrq.id}`, lrq);
    bb.log.info(`saved lrq ${lrq.id} ("${lrq.name}")`);
    // The roster changed (Outcome or top-pool size): reconcile the pool
    // attachments — pool members carry the CURRENT Outcome, everyone else
    // carries none. BLOCKED threads stay inert either way: they hold no
    // pool slot, so the reconcile never arms them.
    await reconcileOutcomeAttachments(lrq).catch((cause) =>
      bb.log.debug(`attachment reconcile after save failed: ${String(cause)}`),
    );
    return lrq;
  };
  const deleteLrq = async (id: string): Promise<boolean> => {
    const existing = await readLrq(id);
    if (existing === null) return false;
    await jsonKv.delete(`${LRQ_KEY}${id}`);
    for (const entry of await listEntries()) {
      if (entry.lrqId !== id) continue;
      if (existing.outcomeId !== null) await detachOutcomeFrom(entry.threadId, existing.outcomeId);
      await writeEntry(entry.threadId, null);
    }
    bb.log.info(`deleted lrq ${id}; its threads were unparked`);
    poolLedger.delete(id);
    reconcileSignatures.delete(id);
    announce();
    return true;
  };

  // ---- The Outcome attachment: the LRQ's Outcome rides the TOP POOL only --
  //
  // The LRQ never creates its own triggers or run conditions, and the
  // top-pool size rule is STRICT: the LRQ's assigned Outcome is attached
  // only to the threads currently in the effective top pool (the queue's
  // non-blocked heads). A queued thread below the pool carries NO LRQ
  // Outcome — nothing evaluates it — and the attachment follows pool
  // membership: promotion attaches, demotion (a fuller pool, a shift-out,
  // a block) detaches. The reconciliation diffs against a per-LRQ queue
  // signature, so idle sweeps issue no RPCs; every mutation path (park,
  // shift, move, block, unblock, roster save) reconciles immediately, and
  // the sweep reconciles as a catch-all. Its side effects call `bb lrq
  // mark` to resolve.

  /** The attachments the ledger believes are live: lrqId → threadId → outcomeId. */
  const poolLedger = new Map<string, Map<string, string>>();
  /** The queue signature each LRQ's ledger was last reconciled against. */
  const reconcileSignatures = new Map<string, string>();

  function attachmentSignature(
    lrq: Lrq,
    queue: ReadonlyArray<LrqEntry & { threadId: string }>,
  ): string {
    return [
      lrq.outcomeId ?? "",
      String(lrq.topPoolSize),
      ...queue.map(
        (entry) =>
          `${entry.threadId}:${entry.position}:${entry.blocked === true ? "b" : entry.resolution !== undefined ? "r" : "q"}`,
      ),
    ].join("|");
  }

  /** Forget one thread's ledger row (it left the queue or was pruned). */
  function forgetPoolLedger(lrqId: string, threadId: string): void {
    poolLedger.get(lrqId)?.delete(threadId);
  }

  async function attachOutcomeTo(threadId: string, outcomeId: string): Promise<void> {
    try {
      await callOutcomes("attachOutcome", { threadId, outcomeId }, outcomesAttachOutput);
      bb.log.debug(`attached lrq outcome ${outcomeId} to ${threadId}`);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      if (PLUGIN_ABSENT.test(message)) {
        bb.log.debug(`outcome attachment skipped for ${threadId}: ${message}`);
        return;
      }
      bb.log.warn(`outcome attachment failed for ${threadId}: ${message}`);
    }
  }

  async function detachOutcomeFrom(threadId: string, outcomeId: string): Promise<void> {
    try {
      await callOutcomes("detachOutcome", { threadId, outcomeId }, outcomesAttachOutput);
      bb.log.debug(`detached lrq outcome ${outcomeId} from ${threadId}`);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      if (PLUGIN_ABSENT.test(message)) {
        bb.log.debug(`outcome detachment skipped for ${threadId}: ${message}`);
        return;
      }
      bb.log.warn(`outcome detachment failed for ${threadId}: ${message}`);
    }
  }

  /**
   * When the thread's Outcome last ran against it (epoch ms), for the start
   * gate: a run that just finished judged the thread — its verdict may still
   * be landing. The Outcomes plugin persists the record only at completion,
   * so an in-flight run is invisible; the window covers the common length.
   * Short-TTL memo: scheduleStart runs on many hot events.
   */
  const runAtMemo = new Map<string, { at: number | null; read: number }>();
  const RUN_AT_MEMO_MS = 5_000;
  async function lastOutcomeRunAt(lrq: Lrq, threadId: string): Promise<number | null> {
    if (lrq.outcomeId === null) return null;
    const key = `${lrq.outcomeId}:${threadId}`;
    const memo = runAtMemo.get(key);
    if (memo !== undefined && Date.now() - memo.read < RUN_AT_MEMO_MS) return memo.at;
    let at: number | null = null;
    try {
      const read = await callOutcomes("listRuns", { outcomeId: lrq.outcomeId }, outcomesListRunsOutput);
      const run = read.runs.find((candidate) => candidate.threadId === threadId);
      at = run?.startedAt ?? null;
    } catch (cause) {
      bb.log.debug(
        `recent outcome runs unreadable for ${threadId}: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
    }
    runAtMemo.set(key, { at, read: Date.now() });
    return at;
  }

  /**
   * Whether an Outcome run is IN FLIGHT against the thread right now — the
   * Outcomes plugin's live view (its own one-run-per-thread flight guard),
   * read through its `activeRuns` RPC with a short memo (the gate runs on
   * hot events). An in-flight run is about to steer, stop, or resolve the
   * thread; nudging over it is the queue fighting the very Outcome it
   * attached. When Outcomes is unavailable the gate stays open: the
   * progress backstop below still bounds the churn.
   */
  const inFlightMemo = { ids: null as Set<string> | null, read: 0 };
  const IN_FLIGHT_MEMO_MS = 5_000;
  async function outcomeRunInFlight(threadId: string): Promise<boolean> {
    try {
      if (inFlightMemo.ids === null || Date.now() - inFlightMemo.read >= IN_FLIGHT_MEMO_MS) {
        const read = await callOutcomes(
          "activeRuns",
          null,
          z.object({ threadIds: z.array(z.string()) }).passthrough(),
        );
        inFlightMemo.ids = new Set(read.threadIds);
        inFlightMemo.read = Date.now();
      }
      return inFlightMemo.ids.has(threadId);
    } catch (cause) {
      bb.log.debug(
        `in-flight Outcome run read failed for ${threadId}: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
      inFlightMemo.ids = null;
      return false;
    }
  }

  /**
   * Judge the head when it finishes a turn: an idle WITH an answer from a
   * top-pool thread whose LRQ carries an Outcome requests one run of that
   * Outcome through the Outcomes plugin's `requestRun` RPC. This is the
   * queue's own judgment moment — an Outcome whose trigger rules don't
   * cover answered turn-ends (a `modelStopped`-only setup, a dead
   * stringMatch) would otherwise NEVER judge a completed turn, and the
   * thread would sit in its pool re-nudged forever. The request rides the
   * trigger system's full auto-run discipline (cooldown, flight guard,
   * circuit breaker), so it cannot stack or loop beyond what the trigger
   * system itself allows; an Outcomes build without the method (or any
   * refusal) is a debug log and the queue continues as before.
   */
  async function requestHeadJudgment(lrq: Lrq, threadId: string): Promise<void> {
    if (lrq.outcomeId === null) return;
    try {
      await callOutcomes(
        "requestRun",
        {
          threadId,
          outcomeId: lrq.outcomeId,
          cause: `[LRQ] "${lrq.name}" head finished a turn — judging for keep / done / failed`,
        },
        z.object({ requested: z.boolean() }).passthrough(),
      );
    } catch (cause) {
      bb.log.debug(
        `head-judgment request failed for ${threadId}: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
    }
  }

  /**
   * Reconcile one LRQ's Outcome attachments against its CURRENT effective
   * top pool: pool members carry the Outcome, everyone else carries none.
   * Signature-guarded — an unchanged queue (the common sweep case) is a
   * no-op. The ledger diff drives the RPCs; the non-pool detach also runs
   * unconditionally with the roster's CURRENT Outcome id, so a restart's
   * stale attachments (an empty ledger) are cleaned up on the first pass.
   */
  async function reconcileOutcomeAttachments(lrq: Lrq): Promise<void> {
    const queue = await lrqQueue(lrq.id);
    const signature = attachmentSignature(lrq, queue);
    if (reconcileSignatures.get(lrq.id) === signature) return;
    reconcileSignatures.set(lrq.id, signature);
    const ledger = poolLedger.get(lrq.id) ?? new Map<string, string>();
    const desired = new Map<string, string>();
    if (lrq.outcomeId !== null) {
      const pool = effectiveTopPool(queue, lrq.topPoolSize);
      for (const threadId of pool) desired.set(threadId, lrq.outcomeId);
    }
    for (const [threadId, attachedId] of ledger) {
      if (desired.get(threadId) === attachedId) continue;
      await detachOutcomeFrom(threadId, attachedId);
      ledger.delete(threadId);
    }
    for (const entry of queue) {
      const wanted = desired.get(entry.threadId);
      if (wanted === undefined) {
        // Below the pool (or the roster carries no Outcome): it must not
        // carry the LRQ's Outcome — detach the current id unconditionally,
        // covering a restart whose ledger started empty.
        if (lrq.outcomeId !== null) await detachOutcomeFrom(entry.threadId, lrq.outcomeId);
        ledger.delete(entry.threadId);
        continue;
      }
      if (ledger.get(entry.threadId) === wanted) continue;
      await attachOutcomeTo(entry.threadId, wanted);
      ledger.set(entry.threadId, wanted);
    }
    poolLedger.set(lrq.id, ledger);
  }

  // ---- Block / unblock: the parked thread set aside for user activity ------

  /** Raise the user's attention: unread + the notice badge, like `failed`. */
  async function raiseAttention(threadId: string, message: string): Promise<void> {
    try {
      await bb.sdk.threads.markUnread({ threadId });
      await bb.sdk.threads.updatePluginMetadata({
        threadId,
        set: { notice: { message, at: Date.now() } },
      });
    } catch (cause) {
      bb.log.debug(
        `attention raise skipped for ${threadId}: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
    }
  }

  /**
   * Block a parked thread: it stays parked in its LRQ, but the scheduler
   * skips it (it holds no top-pool slot), the dispatch hook holds its rows,
   * and any in-flight turn halts — inactive until the user acts. The LRQ's
   * attached Outcome DETACHES with it: a blocked thread is inert until the
   * user intervenes, and no Outcome evaluates it in the meantime (blocked
   * and Outcome judgment are orthogonal; the attachment re-arms on unblock).
   */
  async function blockThread(threadId: string, reason: string): Promise<LrqEntry> {
    const row = await parkedRow(threadId);
    const lrqId = typeof row?.["lrqId"] === "string" ? (row["lrqId"] as string) : null;
    if (row === null || lrqId === null) {
      throw new LrqError(`${threadId} is not parked in any LRQ.`, { code: "not_found" });
    }
    const entry = entryFromMetadata({ [LRQ_METADATA_KEY]: row });
    if (entry === null) {
      throw new LrqError(`${threadId} is not parked in any LRQ.`, { code: "not_found" });
    }
    if (entry.blocked !== true) await haltThread(threadId);
    // An inactive thread sinks to the BACK of its queue immediately: it
    // holds no top-pool slot anyway, and the order it left off at must not
    // come back when it is unblocked (unblocking re-stamps to the back
    // too — the FIFO tail is where inactive threads live).
    const queue = await lrqQueue(lrqId);
    const positions = queue
      .filter((candidate) => candidate.threadId !== threadId)
      .map((candidate) => candidate.position);
    const backPosition = positions.length === 0 ? 0 : Math.max(...positions) + 1;
    const metadata = ((await bb.sdk.threads.getPluginMetadata({ threadId })) ?? {}) as {
      [key: string]: JsonValue;
    };
    const nextRow: Record<string, unknown> = {
      ...(row as Record<string, unknown>),
      position: backPosition,
      queuedAt: Date.now(),
      blocked: true,
      blockedAt: Date.now(),
      blockedReason: reason,
    };
    await writeEntry(threadId, {
      ...metadata,
      [LRQ_METADATA_KEY]: nextRow as { [key: string]: JsonValue },
    });
    nudgedAt.delete(nudgeKey(lrqId, threadId));
    nudgeTimes.delete(threadId);
    resetProgressBackstop(threadId);
    // The blocked thread leaves the pool: the reconcile detaches its Outcome
    // (an inactive thread is inert — nothing evaluates it) and promotes the
    // next queued thread, which picks the Outcome up as it enters.
    const blockedLrq = await readLrq(lrqId);
    if (blockedLrq !== null) {
      await reconcileOutcomeAttachments(blockedLrq).catch((cause) =>
        bb.log.debug(`attachment reconcile after block failed: ${String(cause)}`),
      );
    }
    bb.log.info(`blocked ${threadId} in lrq ${lrqId}${reason !== "" ? `: ${reason}` : ""}`);
    await raiseAttention(
      threadId,
      reason === ""
        ? "Blocked in its Linear Resource Queue — it stays parked until you act on it."
        : `Blocked in its Linear Resource Queue: ${reason}`,
    );
    await refreshParkedCache(threadId).catch(() => undefined);
    announce();
    return { ...entry, blocked: true, blockedAt: nextRow["blockedAt"] as number, blockedReason: reason };
  }

  /**
   * Unblock a parked thread: the blocked fields clear and the thread returns
   * to the BACK of its LRQ's queue (its queuedAt restamps), so it re-earns a
   * top-pool slot through the ordinary FIFO. Returns the unblocked entry, or
   * null when the thread was not parked or not blocked.
   */
  async function unblockThread(threadId: string): Promise<LrqEntry | null> {
    const row = await parkedRow(threadId);
    const lrqId = typeof row?.["lrqId"] === "string" ? (row["lrqId"] as string) : null;
    if (row === null || lrqId === null) return null;
    const entry = entryFromMetadata({ [LRQ_METADATA_KEY]: row });
    if (entry === null || entry.blocked !== true) return null;
    const lrq = await readLrq(lrqId);
    const queue = lrq === null ? [] : await lrqQueue(lrq.id);
    const positions = queue.map((candidate) => candidate.position);
    const position = positions.length === 0 ? 0 : Math.max(...positions) + 1;
    const metadata = ((await bb.sdk.threads.getPluginMetadata({ threadId })) ?? {}) as {
      [key: string]: JsonValue;
    };
    await writeEntry(threadId, {
      ...metadata,
      [LRQ_METADATA_KEY]: {
        ...clearBlockedFields(row as Record<string, unknown>),
        position,
        queuedAt: Date.now(),
      } as { [key: string]: JsonValue },
    });
    nudgedAt.delete(nudgeKey(lrqId, threadId));
    nudgeTimes.delete(threadId);
    resetProgressBackstop(threadId);
    bb.log.info(`unblocked ${threadId}: re-queued at the back of lrq ${lrqId} (position ${position})`);
    await refreshParkedCache(threadId).catch(() => undefined);
    await refreshQueuedCounts(threadId).catch(() => undefined);
    announce();
    if (lrq !== null) {
      // The re-queued thread re-enters the pool only if there is room: the
      // reconcile re-arms the LRQ's CURRENT assignment exactly then — and
      // never while the thread stays below the pool.
      await reconcileOutcomeAttachments(lrq).catch((cause) =>
        bb.log.debug(`attachment reconcile after unblock failed: ${String(cause)}`),
      );
      void scheduleStart(lrq).catch((cause) =>
        bb.log.debug(`start after unblock failed: ${String(cause)}`),
      );
    }
    return { ...entry, blocked: false, position };
  }

  /**
   * Resolve a parked thread — ONE path the `bb lrq mark` CLI and the
   * `markThread` RPC share, so Outcomes side effects can resolve a thread
   * without depending on the bb CLI being on the server's PATH:
   *
   * - `keep`: clear the resolution; the thread stays parked and dispatches
   *   again (re-armed).
   * - `done` / `failed`: a terminal resolution supersedes the blocked state
   *   and sinks the thread to the BACK of its queue — its work is over, the
   *   pool seat it held is vacated, and the next queued thread promotes
   *   now. `failed` raises the user's attention event.
   */
  async function resolveThread(
    threadId: string,
    resolution: "keep" | "done" | "failed",
    message: string,
  ): Promise<void> {
    const row = await parkedRow(threadId);
    const lrqId = typeof row?.["lrqId"] === "string" ? (row["lrqId"] as string) : null;
    if (row === null || lrqId === null) {
      throw new LrqError(`${threadId} is not parked in any LRQ.`, { code: "not_found" });
    }
    const metadata = ((await bb.sdk.threads.getPluginMetadata({ threadId })) ?? {}) as {
      [key: string]: JsonValue;
    };
    if (resolution === "keep") {
      // Clearing a resolution re-arms the thread: it stays parked but
      // dispatches again (the admission hook only holds done/failed).
      const nextRow = { ...(row as Record<string, unknown>) };
      delete nextRow["resolution"];
      delete nextRow["resolutionMessage"];
      delete nextRow["resolvedAt"];
      await writeEntry(threadId, {
        ...metadata,
        [LRQ_METADATA_KEY]: nextRow as { [key: string]: JsonValue },
      });
      nudgedAt.delete(nudgeKey(lrqId, threadId));
      nudgeTimes.delete(threadId);
      resetProgressBackstop(threadId);
      bb.log.info(`marked ${threadId} keep: resolution cleared (stays in lrq ${lrqId})`);
      announce();
      return;
    }
    // A terminal resolution supersedes the blocked state and sinks the
    // thread to the BACK of its queue: a resolved thread holds no
    // top-pool slot, and the demotion vacates the pool seat it kept —
    // the next queued thread promotes through the ordinary reconcile.
    const queue = await lrqQueue(lrqId);
    const positions = queue
      .filter((candidate) => candidate.threadId !== threadId)
      .map((candidate) => candidate.position);
    const backPosition = positions.length === 0 ? 0 : Math.max(...positions) + 1;
    await writeEntry(threadId, {
      ...metadata,
      [LRQ_METADATA_KEY]: {
        ...clearBlockedFields(row as Record<string, unknown>),
        position: backPosition,
        queuedAt: Date.now(),
        resolution,
        ...(message !== "" ? { resolutionMessage: message } : {}),
        resolvedAt: Date.now(),
      } as { [key: string]: JsonValue },
    });
    nudgedAt.delete(nudgeKey(lrqId, threadId));
    nudgeTimes.delete(threadId);
    resetProgressBackstop(threadId);
    bb.log.info(`marked ${threadId} ${resolution}: demoted to the back of lrq ${lrqId} (position ${backPosition})`);
    if (resolution === "failed") {
      // A failed thread raises an event for the user: unread + the
      // needs-attention badge, plus a timeline note carrying the message.
      try {
        await bb.sdk.threads.markUnread({ threadId });
        await bb.sdk.threads.updatePluginMetadata({
          threadId,
          set: { notice: { message: message || "Marked failed by its LRQ outcome", at: Date.now() } },
        });
        await bb.sdk.threads.send({
          threadId,
          input: [
            {
              type: "text",
              text: `[LRQ] This thread was marked FAILED by its LRQ's outcome.${message !== "" ? ` Reason: ${message}` : ""}`,
              mentions: [],
            },
          ],
          mode: "steer-if-active",
          originPluginId: bb.pluginId,
        });
      } catch (cause) {
        bb.log.debug(
          `failed-event raise skipped: ${cause instanceof Error ? cause.message : String(cause)}`,
        );
      }
    }
    const lrq = await readLrq(lrqId);
    if (lrq !== null) {
      // The demotion detaches the LRQ's Outcome (a resolved thread is not
      // judged again) and promotes the next queued thread into the
      // vacated pool slot.
      await reconcileOutcomeAttachments(lrq).catch((cause) =>
        bb.log.debug(`attachment reconcile after resolution failed: ${String(cause)}`),
      );
      await refreshParkedCache(threadId).catch(() => undefined);
      void scheduleStart(lrq).catch((cause) =>
        bb.log.debug(`start after resolution failed: ${String(cause)}`),
      );
    }
    announce();
  }

  /** The dispatch hook's quiet path: unblock on user activity, never throw. */
  async function unblockOnActivity(threadId: string): Promise<void> {
    await unblockThread(threadId).catch((cause) =>
      bb.log.debug(`unblock on activity failed for ${threadId}: ${String(cause)}`),
    );
    await bb.experimental_hooks.recheck("message.dispatch").catch(() => undefined);
  }

  // ---- The queue: parked threads and their FIFO order ----------------------

  async function writeEntry(
    threadId: string,
    value: { [key: string]: JsonValue } | null,
  ): Promise<void> {
    if (value === null) {
      await bb.sdk.threads.updatePluginMetadata({ threadId, remove: [LRQ_METADATA_KEY] });
      return;
    }
    await bb.sdk.threads.updatePluginMetadata({ threadId, set: value });
  }

  /** Every parked thread, from the thread list's plugin-metadata projection. */
  async function listEntries(): Promise<Array<LrqEntry & { threadId: string }>> {
    const ids: string[] = [];
    for (let offset = 0; ; offset += 200) {
      const page = await bb.sdk.threads.list({ limit: 200, offset });
      for (const thread of page) ids.push(thread.id);
      if (page.length < 200 || offset >= 20_000) break;
    }
    if (ids.length === 0) return [];
    const entries: Array<LrqEntry & { threadId: string }> = [];
    for (let start = 0; start < ids.length; start += 200) {
      const batch = ids.slice(start, start + 200);
      const rows = await bb.sdk.threads.experimental_listPluginMetadata({ threadIds: batch });
      for (const row of rows.threads) {
        const entry = entryFromMetadata(row.metadata);
        if (entry !== null) entries.push({ threadId: row.threadId, ...entry });
      }
    }
    return entries;
  }

  /** Parked threads of one LRQ in FIFO order. */
  async function lrqQueue(lrqId: string): Promise<Array<LrqEntry & { threadId: string }>> {
    const entries = (await listEntries()).filter((entry) => entry.lrqId === lrqId);
    return entries.sort((a, b) => a.position - b.position || a.queuedAt - b.queuedAt);
  }

  /** The parked row's extra fields (resolution, provider snapshot) of a thread. */
  async function parkedRow(threadId: string): Promise<Record<string, unknown> | null> {
    const metadata = await bb.sdk.threads.getPluginMetadata({ threadId });
    const row = (metadata as Record<string, unknown> | null)?.[LRQ_METADATA_KEY];
    return typeof row === "object" && row !== null && !Array.isArray(row)
      ? (row as Record<string, unknown>)
      : null;
  }

  /** Stop an in-flight turn — parking halts activity first. */
  async function haltThread(threadId: string): Promise<void> {
    try {
      await bb.sdk.threads.stop({ threadId });
    } catch (cause) {
      bb.log.debug(
        `halt skipped for ${threadId}: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
    }
  }

  /**
   * Queue discipline: a parked thread BELOW the effective top pool must not
   * be running. The deferred parks (the pending park, the spawn-continuity
   * park) leave a fresh thread's spawn turn alive on purpose — halting it
   * during provisioning loses the prompt outright — so instead the FIRST
   * moment the thread is seen running below the pool (its turn going
   * active, or a sweep pass), the turn is stopped. By then the input was
   * accepted, so the stop leaves the turn in error WITH its input — the
   * promotion path re-submits it verbatim through `threads.retry`, and no
   * work is lost. A stopped turn settles as thread.failed, not idle, so no
   * Outcome judges it on the way down.
   */
  async function enforceQueueDiscipline(threadId: string): Promise<void> {
    const row = await parkedRow(threadId).catch(() => null);
    if (row === null || typeof row["lrqId"] !== "string") return;
    if (row["resolution"] === "done" || row["resolution"] === "failed") return;
    const lrq = await readLrq(row["lrqId"]).catch(() => null);
    if (lrq === null) return;
    const queue = await lrqQueue(lrq.id);
    const pool = effectiveTopPool(queue, lrq.topPoolSize);
    if (pool.has(threadId)) return;
    let running = runningIds.has(threadId);
    try {
      const thread = await bb.sdk.threads.get({ threadId });
      if (thread.status === "active" || thread.status === "starting" || thread.status === "pending") {
        running = true;
      }
    } catch {
      return; // A vanished thread: the sweep prunes it.
    }
    if (!running) return;
    await haltThread(threadId);
    bb.log.info(`halted ${threadId}: it started work below the top pool of lrq "${lrq.name}"`);
    await refreshParkedCache(threadId).catch(() => undefined);
  }

  // Every queue-state change announces, so the frontend's realtime
  // subscriptions (the composer dropdown, the banner, the row badge) refresh.
  const announce = () => {
    bb.realtime.publish("lrq-changed", { at: Date.now() });
  };

  // ---- The admission cache: the hook reads it synchronously ------------------

  interface ParkedCacheRow {
    lrqId: string;
    lrqName: string;
    inTopPool: boolean;
    resolution: string | null;
    blocked: boolean;
  }
  const parkedCache = new Map<string, ParkedCacheRow>();

  // The threads the LRQ knows are live right now: a thread's own turn plus
  // anything it has queued. The scheduler reads it for `nextToStart`; the
  // dispatch hook reads it to gate the rows a non-top-pool thread accumulates
  // (multiple threads running in one queue is an error).
  const runningIds = new Set<string>();
  const queuedCounts = new Map<string, number>();

  /**
   * Re-derive one thread's live counts from core's queue listing — the
   * authoritative answer to "is this parked thread already starting work?".
   */
  async function refreshQueuedCounts(threadId: string): Promise<void> {
    try {
      const listed = await bb.sdk.threads.queuedMessages.list({ threadId });
      if (listed.length === 0) queuedCounts.delete(threadId);
      else queuedCounts.set(threadId, listed.length);
    } catch {
      // A vanished thread: the sweep prunes its entry.
    }
  }

  /** Refresh every parked thread's live counts (the sweep and the transitions). */
  async function refreshAllQueuedCounts(): Promise<void> {
    const parked = await listEntries();
    await Promise.all(parked.map(async (entry) => refreshQueuedCounts(entry.threadId)));
  }

  /** Refresh one parked thread's hook cache row (cheap; one metadata read). */
  async function refreshParkedCache(threadId: string): Promise<void> {
    const row = await parkedRow(threadId);
    if (row === null || typeof row["lrqId"] !== "string") {
      parkedCache.delete(threadId);
      return;
    }
    const lrq = await readLrq(row["lrqId"]);
    if (lrq === null) {
      parkedCache.delete(threadId);
      return;
    }
    const queue = await lrqQueue(lrq.id);
    // The effective top pool: blocked threads hold no slot, so the pool is
    // computed over the queue's NON-blocked threads (the head order skips
    // them). A blocked thread is never "in the pool" for the hook.
    const pool = effectiveTopPool(queue, lrq.topPoolSize);
    parkedCache.set(threadId, {
      lrqId: lrq.id,
      lrqName: lrq.name,
      inTopPool: pool.has(threadId),
      resolution: typeof row["resolution"] === "string" ? row["resolution"] : null,
      blocked: row["blocked"] === true,
    });
  }

  /** Re-derive every parked thread's cache row and re-ask the hook pass. */
  async function refreshAllParked(): Promise<void> {
    for (const entry of await listEntries()) {
      await refreshParkedCache(entry.threadId);
    }
    await bb.experimental_hooks.recheck("message.dispatch").catch(() => undefined);
  }

  // The queue's live membership: every state change refreshes the cache and
  // re-asks the hook pass, so a thread entering the top pool releases its
  // held rows within seconds.
  async function refreshQueueState(): Promise<void> {
    await refreshAllParked().catch((cause) =>
      bb.log.debug(`queue-state refresh failed: ${String(cause)}`),
    );
    announce();
  }

  // ---- Park / unpark / move -------------------------------------------------

  async function parkThread(
    lrqId: string,
    threadId: string,
    top = false,
    halt = true,
  ): Promise<LrqEntry> {
    const lrq = await readLrq(lrqId);
    if (lrq === null) throw new LrqError(`No LRQ ${lrqId}.`, { code: "not_found" });
    const thread = await bb.sdk.threads.get({ threadId }); // throws when unknown
    if (thread.archivedAt !== null || thread.deletedAt !== null) {
      throw new LrqError(
        `The thread is ${thread.archivedAt !== null ? "archived" : "deleted"}; unarchive it before parking it into an LRQ.`,
        { code: "not_writable" },
      );
    }
    // 1. All in-progress model/agent activity halts on entry — EXCEPT for a
    // thread being parked the moment it was created (the pending park, the
    // spawn-continuity park): halting there kills the very spawn turn that
    // IS the thread's queued work, and the resulting idle fires every
    // Outcome attached to it before it ever ran.
    if (halt) await haltThread(threadId);
    // 2. The thread narrows to the LRQ's resource from here on. (bb's thread
    // update carries the model, not the provider; the provider narrowing is
    // enforced through the persona binding and the outcome poll's corpus.)
    try {
      await bb.sdk.threads.update({ threadId, model: lrq.resource.model });
    } catch (cause) {
      bb.log.debug(
        `model narrowing skipped for ${threadId}: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
    }
    // 3. Queue FIFO: at the tail, or at the head when asked to top-pool.
    const queue = await lrqQueue(lrqId);
    const positions = queue.map((entry) => entry.position);
    const position =
      positions.length === 0
        ? 0
        : top
          ? Math.min(...positions) - 1
          : Math.max(...positions) + 1;
    const metadata = ((await bb.sdk.threads.getPluginMetadata({ threadId })) ?? {}) as {
      [key: string]: JsonValue;
    };
    const entry: LrqEntry = {
      lrqId,
      position,
      queuedAt: Date.now(),
      // Remember the provider the thread carried in, so shift-out can name
      // it; and the resource it was narrowed to, so the start nudge always
      // sends the thread's own turn on the LRQ's model.
      providerId:
        typeof metadata["lrqProviderId"] === "string"
          ? (metadata["lrqProviderId"] as string)
          : lrq.resource.providerId,
      resource: { providerId: lrq.resource.providerId, model: lrq.resource.model },
    };
    await writeEntry(threadId, {
      ...metadata,
      [LRQ_METADATA_KEY]: {
        ...entry,
        // Keep the legacy key shift-out's provider restore reads.
        lrqProviderId: entry.providerId ?? lrq.resource.providerId,
      },
    });
    // A fresh park is a fresh chance: the progress backstop restarts.
    resetProgressBackstop(threadId);
    bb.log.info(`parked ${threadId} into lrq "${lrq.name}" at position ${position}${top ? " (top)" : ""}`);
    // Queue discipline: a thread that entered with a turn ALREADY RUNNING
    // must not keep running below the top pool. The deferred parks
    // (halt: false) leave a fresh thread's spawn alive so the prompt is not
    // lost — a turn that is merely provisioning (starting/pending) is left
    // for the thread.active enforcement, which bites after the input was
    // accepted (the stop then leaves a retryable error, and the promotion
    // re-submits the original input). An in-flight model turn stops here.
    const entryQueue = await lrqQueue(lrqId);
    const entryPool = effectiveTopPool(entryQueue, lrq.topPoolSize);
    if (!halt && thread.status === "active" && !entryPool.has(threadId)) {
      await haltThread(threadId);
      bb.log.info(`halted ${threadId}: it entered lrq "${lrq.name}" below the top pool while its turn was running`);
    }
    // Strict top-pool rule: only pool members carry the LRQ's Outcome.
    // Reconcile — the new tail may be below the pool (no Outcome), or the
    // head park may demote others (detach them).
    await reconcileOutcomeAttachments(lrq).catch((cause) =>
      bb.log.debug(`attachment reconcile after park failed: ${String(cause)}`),
    );
    await refreshParkedCache(threadId).catch(() => undefined);
    await refreshQueuedCounts(threadId).catch(() => undefined);
    void scheduleStart(lrq).catch((cause) =>
      bb.log.debug(`start after park failed: ${String(cause)}`),
    );
    return entry;
  }

  async function shiftOut(threadId: string): Promise<boolean> {
    const row = await parkedRow(threadId);
    if (row === null) return false;
    const lrq = typeof row["lrqId"] === "string" ? await readLrq(row["lrqId"]) : null;
    await writeEntry(threadId, null);
    await haltThread(threadId);
    const previousProvider = typeof row["lrqProviderId"] === "string" ? row["lrqProviderId"] : null;
    if (lrq !== null && previousProvider !== null && previousProvider !== lrq.resource.providerId) {
      bb.log.info(
        `thread ${threadId} left lrq "${lrq.name}": it ran on ${lrq.resource.providerId} while parked; bb cannot rewrite providerId from a plugin, so restore the provider in the thread menu if needed (it arrived as ${previousProvider})`,
      );
    }
    // The Outcome attachment was the LRQ's, not the thread's own: it leaves
    // with the park. (Outcomes attached by anyone else stay.)
    if (lrq !== null && lrq.outcomeId !== null) {
      await detachOutcomeFrom(threadId, lrq.outcomeId);
      forgetPoolLedger(lrq.id, threadId);
    }
    bb.log.info(`unparked ${threadId}`);
    parkedCache.delete(threadId);
    queuedCounts.delete(threadId);
    resetProgressBackstop(threadId);
    // Any start nudge against this thread is moot once it leaves the queue.
    for (const key of [...nudgedAt.keys()]) {
      if (key.endsWith(`:${threadId}`)) nudgedAt.delete(key);
    }
    await refreshQueueState();
    // The vacancy may promote a queued thread into the pool: it picks the
    // Outcome up as it enters.
    if (lrq !== null) {
      await reconcileOutcomeAttachments(lrq).catch((cause) =>
        bb.log.debug(`attachment reconcile after shift failed: ${String(cause)}`),
      );
    }
    return true;
  }

  /** Rewrite every parked thread's `position` so the order is dense FIFO. */
  async function resequence(lrq: Lrq): Promise<void> {
    const ordered = (await lrqQueue(lrq.id)).sort((a, b) => a.position - b.position);
    for (let index = 0; index < ordered.length; index++) {
      const entry = ordered[index] as LrqEntry & { threadId: string };
      if (entry.position === index) continue;
      const metadata = ((await bb.sdk.threads.getPluginMetadata({ threadId: entry.threadId })) ?? {}) as {
        [key: string]: JsonValue;
      };
      const row = metadata[LRQ_METADATA_KEY];
      if (typeof row !== "object" || row === null || Array.isArray(row)) continue;
      await writeEntry(entry.threadId, {
        ...metadata,
        [LRQ_METADATA_KEY]: { ...(row as { [key: string]: JsonValue }), position: index },
      });
    }
  }

  async function moveIntoTopPool(
    threadId: string,
  ): Promise<{ moved: boolean; index: number | null }> {
    const row = await parkedRow(threadId);
    if (row === null || typeof row["lrqId"] !== "string") return { moved: false, index: null };
    await parkThread(row["lrqId"], threadId, true);
    const queue = await lrqQueue(row["lrqId"]);
    const index = queue.findIndex((candidate) => candidate.threadId === threadId);
    return { moved: true, index: index === -1 ? null : index };
  }

  /**
   * The batch the sidebar row badge reads: one thread-list scan answers every
   * requested thread with its live queue position (0-based, null when its LRQ
   * vanished), so the badge can show queue position and top-pool state without
   * a per-thread read.
   */
  async function batchAssignments(threadIds: string[]) {
    const wanted = new Set(threadIds.slice(0, 200));
    const [entries, metadataRows] = await Promise.all([
      listEntries(),
      bb.sdk.threads.experimental_listPluginMetadata({ threadIds: threadIds.slice(0, 200) }),
    ]);
    const resolutionByThread = new Map<string, string | null>();
    const blockedByThread = new Map<string, boolean>();
    for (const row of metadataRows.threads) {
      const raw = (row.metadata as Record<string, unknown> | null)?.[LRQ_METADATA_KEY];
      const stored = (raw as Record<string, unknown> | undefined)?.["resolution"];
      resolutionByThread.set(
        row.threadId,
        stored === "done" || stored === "failed" ? stored : null,
      );
      blockedByThread.set(row.threadId, (raw as Record<string, unknown> | undefined)?.["blocked"] === true);
    }
    const queueByLrq = new Map<string, Array<LrqEntry & { threadId: string }>>();
    const lrqById = new Map<string, Lrq | null>();
    const result = [];
    for (const entry of entries) {
      if (!wanted.has(entry.threadId)) continue;
      // The FULL queue: positions and the top pool are queue-wide facts.
      // Filtering to the wanted threads first made a single-thread read (the
      // chat badge fetches just its own thread) see a one-thread queue — the
      // thread looked like head #1 in the top pool no matter where it sat.
      let queue = queueByLrq.get(entry.lrqId);
      if (queue === undefined) {
        queue = await lrqQueue(entry.lrqId);
        queueByLrq.set(entry.lrqId, queue);
      }
      if (!lrqById.has(entry.lrqId)) lrqById.set(entry.lrqId, await readLrq(entry.lrqId));
      const lrq = lrqById.get(entry.lrqId) ?? null;
      const index = queue.findIndex((candidate) => candidate.threadId === entry.threadId);
      // The effective top pool skips blocked / archived / resolved threads.
      const pool =
        lrq !== null
          ? effectiveTopPool(
              queue.map((candidate) => ({
                threadId: candidate.threadId,
                blocked: candidate.blocked === true,
                resolved: candidate.resolution !== undefined,
              })),
              lrq.topPoolSize,
            )
          : new Set<string>();
      result.push({
        threadId: entry.threadId,
        lrqId: entry.lrqId,
        position: index === -1 ? null : index,
        inTopPool: lrq !== null && pool.has(entry.threadId),
        lrqName: lrq?.name ?? null,
        lrqColor: lrq?.color ?? null,
        topPoolSize: lrq?.topPoolSize ?? null,
        resolution: resolutionByThread.get(entry.threadId) ?? null,
        blocked: blockedByThread.get(entry.threadId) ?? false,
      });
    }
    return { assignments: result };
  }

  async function queueStatus(threadId: string) {
    const row = await parkedRow(threadId);
    if (row === null || typeof row["lrqId"] !== "string") {
      return {
        threadId,
        position: "none" as const,
        lrqId: null,
        lrqName: null,
        lrqColor: null,
        index: null,
        topPoolSize: null,
        resolution: null,
        blocked: false,
      };
    }
    const lrq = await readLrq(row["lrqId"]);
    const queue = lrq === null ? [] : await lrqQueue(lrq.id);
    const index = queue.findIndex((candidate) => candidate.threadId === threadId);
    const resolution = row["resolution"] === "done" || row["resolution"] === "failed" ? (row["resolution"] as "done" | "failed") : null;
    const blocked = row["blocked"] === true;
    const pool =
      lrq !== null
        ? effectiveTopPool(
            queue.map((candidate) => ({
              threadId: candidate.threadId,
              blocked: candidate.blocked === true,
              resolved: candidate.resolution !== undefined,
            })),
            lrq.topPoolSize,
          )
        : new Set<string>();
    const position: "top-pool" | "queued" = lrq !== null && pool.has(threadId) ? "top-pool" : "queued";
    return {
      threadId,
      position: resolution ?? (blocked ? ("blocked" as const) : position),
      lrqId: row["lrqId"],
      lrqName: lrq?.name ?? null,
      lrqColor: lrq?.color ?? null,
      index: index === -1 ? null : index,
      topPoolSize: lrq?.topPoolSize ?? null,
      resolution,
      blocked,
    };
  }

  // ---- The resource + option rosters ---------------------------------------

  async function agentOptions() {
    const providers = await bb.sdk.providers.list();
    const options: Array<{
      providerId: string;
      providerName: string;
      model: string;
      displayName: string;
    }> = [];
    for (const provider of providers) {
      if (!provider.available) continue;
      try {
        const catalog = await bb.sdk.providers.models({ providerId: provider.id });
        for (const model of catalog.models.slice(0, 40)) {
          options.push({
            providerId: provider.id,
            providerName: provider.displayName,
            model: model.model,
            displayName: model.displayName || model.model,
          });
        }
      } catch (cause) {
        bb.log.debug(
          `model catalog for ${provider.id} unavailable: ${cause instanceof Error ? cause.message : String(cause)}`,
        );
      }
    }
    return options;
  }

  async function callOutcomes<T>(method: string, input: unknown, output: z.ZodType<T>): Promise<T> {
    return bb.sdk.plugins.callRpc<T>({
      pluginId: "outcomes",
      method,
      input: input as never,
      outputSchema: output,
    });
  }

  async function outcomeOptions() {
    try {
      const read = await callOutcomes("runnableOutcomes", {}, outcomesRunnableOutput);
      return read.outcomes;
    } catch (cause) {
      bb.log.debug(
        `outcome options unavailable: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
      return [] as Array<{ id: string; name: string; icon: string }>;
    }
  }

  async function personaOptions() {
    try {
      const read = await bb.sdk.plugins.callRpc({
        pluginId: "personas",
        method: "listPersonas",
        input: null,
        outputSchema: personasListOutput,
      });
      return read.personas.map((persona) => ({
        id: persona.id,
        name: persona.name,
        icon: persona.emoji ?? "Bot",
      }));
    } catch {
      return [] as Array<{ id: string; name: string; icon: string }>;
    }
  }

  // ---- The scheduler: start the top of each queue ---------------------------

  // When the LRQ last sent a start nudge to each thread, keyed `${lrqId}:${threadId}`.
  // The start gate reads it: a nudge whose turn has not gone active yet (or
  // whose outcome has not landed yet) must not be repeated, or the queue
  // restarts the thread over the very Outcome run trying to stop it.
  const nudgedAt = new Map<string, number>();
  const nudgeKey = (lrqId: string, threadId: string) => `${lrqId}:${threadId}`;

  // The thrash guard: every nudge ATTEMPT (the send call) lands here, per
  // thread. More than THRASH_MAX_STARTS within THRASH_WINDOW_MS auto-blocks
  // the thread instead of nudging it again — a queue starting the same
  // thread over and over is thrashing, not work.
  const nudgeTimes = new Map<string, number[]>();

  // The progress backstop: start nudges the thread has received WITHOUT an
  // answer in between (nudges are spaced minutes apart, so this counts
  // restart cycles, not seconds). Whatever the cause — an Outcome whose
  // verdict never resolves, a turn that keeps dying, a model that never
  // finishes — a queue nudging a thread this many times without progress is
  // not working; auto-block it and let the user decide. Cleared by: the
  // thread producing an answer (a completed turn), a resolution, an
  // unblock, a shift-out, a re-park, and a block (it resets when the user
  // re-arms the thread).
  const nudgesWithoutAnswer = new Map<string, number>();
  const resetProgressBackstop = (threadId: string): void => {
    nudgesWithoutAnswer.delete(threadId);
  };

  async function scheduleStart(lrq: Lrq): Promise<void> {
    const queue = await lrqQueue(lrq.id);
    const ordered: Array<{
      threadId: string;
      running: boolean;
      queued: number;
      resolved: boolean;
      blocked: boolean;
      archived: boolean;
    }> = [];
    for (const entry of queue) {
      let running = runningIds.has(entry.threadId);
      let resolved = false;
      let archived = false;
      try {
        const thread = await bb.sdk.threads.get({ threadId: entry.threadId });
        if (thread.status === "active" || thread.status === "starting" || thread.status === "pending") {
          running = true;
        }
        archived = thread.archivedAt !== null || thread.deletedAt !== null;
      } catch {
        // A vanished thread counts as neither: the sweep drops its entry.
      }
      const row = await parkedRow(entry.threadId).catch(() => null);
      resolved = row !== null && (row["resolution"] === "done" || row["resolution"] === "failed");
      ordered.push({
        threadId: entry.threadId,
        running,
        queued: queuedCounts.get(entry.threadId) ?? 0,
        resolved,
        blocked: entry.blocked === true,
        archived,
      });
    }
    const next = nextToStart(lrq, ordered);
    if (next.threadId === null) return;
    // The churn guard: never nudge while the thread's Outcome just judged it
    // (its verdict may still be landing), and never repeat a nudge whose
    // turn or resolution has not landed yet. The sweep and the idle events
    // re-ask once the windows pass, so a nudge that silently failed still
    // recovers.
    const gate = shouldSuppressStart({
      lastOutcomeRunAt: await lastOutcomeRunAt(lrq, next.threadId),
      lastNudgedAt: nudgedAt.get(nudgeKey(lrq.id, next.threadId)) ?? null,
      outcomeRunInFlight: await outcomeRunInFlight(next.threadId),
      now: Date.now(),
    });
    if (gate.suppress) {
      bb.log.debug(`start nudge for ${next.threadId} held: ${gate.reason}`);
      return;
    }
    // The thrash guard: too many start attempts within the window means the
    // thread is being restarted over and over (a nudge loop the suppression
    // windows cannot break). Auto-block it: the queue moves on, and the
    // user's next message returns it to the back of the queue.
    const nowMs = Date.now();
    const recent = (nudgeTimes.get(next.threadId) ?? []).filter((at) => nowMs - at < THRASH_WINDOW_MS);
    if (recent.length >= THRASH_MAX_STARTS) {
      nudgeTimes.set(next.threadId, recent);
      await blockThread(
        next.threadId,
        `auto-blocked: the queue tried to start it ${recent.length + 1} times in the last minute (thrashing)`,
      ).catch((cause) =>
        bb.log.debug(`auto-block failed for ${next.threadId}: ${String(cause)}`),
      );
      return;
    }
    recent.push(nowMs);
    nudgeTimes.set(next.threadId, recent);
    // The progress backstop: this nudge arrives with no answer produced
    // since the previous one. Past MAX_NUDGES_WITHOUT_PROGRESS consecutive
    // progressless nudges, the queue is cycling, not working — auto-block
    // the thread instead of nudging it again. The user is noticed with the
    // reason (blockThread raises attention); their next message or `bb lrq
    // unblock` re-queues it fresh.
    const stalled = (nudgesWithoutAnswer.get(next.threadId) ?? 0) + 1;
    if (stalled >= MAX_NUDGES_WITHOUT_PROGRESS) {
      nudgesWithoutAnswer.delete(next.threadId);
      bb.log.warn(
        `auto-blocking ${next.threadId}: ${stalled} start nudges without the thread completing work`,
      );
      await blockThread(
        next.threadId,
        `auto-blocked: the queue nudged it ${stalled} times without the thread completing work. ` +
          `Check the thread and its LRQ's Outcome (bb outcomes runs), then unblock or shift it out to re-queue.`,
      ).catch((cause) => bb.log.debug(`progress auto-block failed for ${next.threadId}: ${String(cause)}`));
      return;
    }
    nudgesWithoutAnswer.set(next.threadId, stalled);
    bb.log.info(`starting queued thread ${next.threadId} (top of lrq "${lrq.name}")`);
    // The roster moved: the thread leaves the parked state as it starts, so
    // every reader (the Group By LRQ sidebar, the composer badge) must
    // re-read before it looks "running" but still queued. Announce on the
    // attempt — a failed nudge still changed the thread's model above.
    // The queue delivers what the thread already holds: steer a resume notice
    // into whatever it is doing, or queue a kick when it is idle. The nudge
    // carries the LRQ's own resource, so the turn it starts runs on the
    // queue's provider+model even if the thread's model drifted while it was
    // below the pool. Its own queued user messages dispatch once the
    // admission hook lets them through. (The thrash counter above already
    // recorded this attempt.)
    const parked = queue.find((entry) => entry.threadId === next.threadId);
    const resource = parked?.resource ?? lrq.resource;
    // Record the start attempt up front: the suppression window covers the
    // gap between the re-submit/nudge and the thread going active (or its
    // queued rows dispatching), so a sweep landing inside that gap does not
    // repeat it — even if the call itself never resolves.
    nudgedAt.set(nudgeKey(lrq.id, next.threadId), Date.now());
    // A thread whose earlier turn was interrupted (the queue-discipline
    // halt of a below-pool start, a stop, a failure) carries the turn it
    // never finished: re-submit it BY REFERENCE — that IS starting the
    // queued work, on the LRQ's model (the park narrowed it), and the
    // original input is re-sent verbatim. Only a thread whose failed turn
    // is not already re-queued; anything else takes the ordinary nudge.
    try {
      const threadNow = await bb.sdk.threads.get({ threadId: next.threadId });
      const failed = threadNow.failedTurn;
      if (failed !== null && failed.retryQueued !== true) {
        await bb.sdk.threads.retry({
          threadId: next.threadId,
          reason: `[LRQ] The thread reached the top pool of "${lrq.name}" — its interrupted work re-submits.`,
        });
        bb.log.info(`re-submitted the interrupted turn of ${next.threadId} (top of lrq "${lrq.name}")`);
        return;
      }
    } catch (cause) {
      bb.log.debug(
        `interrupted-turn re-submit skipped for ${next.threadId}: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
      // Fall through to the ordinary nudge.
    }
    try {
      await bb.sdk.threads.send({
        threadId: next.threadId,
        input: [
          {
            type: "text",
            text: "[LRQ] This thread entered the top pool of its Linear Resource Queue — continue the queued work.",
            mentions: [],
          },
        ],
        mode: "steer-if-active",
        model: resource.model,
        originPluginId: bb.pluginId,
      });
    } catch (cause) {
      // A failed nudge is queue jank the user needs to see (an archived
      // thread, a destroyed environment, a provider refusal): warn, not
      // debug — the suppression window retries it, and the sweep prunes
      // the threads that can never take it.
      bb.log.warn(
        `start nudge for ${next.threadId} failed: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
    }
  }

  /** One sweep: prune dead entries, resequence, enforce, start. */
  async function sweep(): Promise<void> {
    for (const lrq of await listLrqs()) {
      for (const entry of await lrqQueue(lrq.id)) {
        void enforceQueueDiscipline(entry.threadId).catch(() => undefined);
        try {
          const thread = await bb.sdk.threads.get({ threadId: entry.threadId });
          // An ARCHIVED thread is a dead entry too: it still resolves, so the
          // vanished-thread path above never sees it — but its sends refuse
          // (thread_not_writable), so a parked head would churn nudges
          // forever while the queue behind it starves. Unpark it and detach
          // the LRQ's Outcome, exactly like a shift-out.
          if (thread.archivedAt !== null || thread.deletedAt !== null) {
            if (lrq.outcomeId !== null) await detachOutcomeFrom(entry.threadId, lrq.outcomeId);
            await writeEntry(entry.threadId, null).catch(() => undefined);
            nudgedAt.delete(nudgeKey(lrq.id, entry.threadId));
            nudgeTimes.delete(entry.threadId);
            forgetPoolLedger(lrq.id, entry.threadId);
            bb.log.info(`unparked ${entry.threadId} from lrq "${lrq.name}": the thread is ${thread.archivedAt !== null ? "archived" : "deleted"}`);
          }
        } catch {
          await writeEntry(entry.threadId, null).catch(() => undefined);
          nudgedAt.delete(nudgeKey(lrq.id, entry.threadId));
          nudgeTimes.delete(entry.threadId);
          forgetPoolLedger(lrq.id, entry.threadId);
        }
      }
      await resequence(lrq).catch((cause) => bb.log.debug(`resequence failed: ${String(cause)}`));
      await scheduleStart(lrq).catch((cause) =>
        bb.log.debug(`sweep start failed for ${lrq.id}: ${String(cause)}`),
      );
      await reconcileOutcomeAttachments(lrq).catch((cause) =>
        bb.log.debug(`attachment reconcile failed for ${lrq.id}: ${String(cause)}`),
      );
    }
    await refreshQueueState();
  }

  // ---- Event wiring ----------------------------------------------------------

  // Settled announces a thread's turn is over (idle, failed, archived,
  // deleted): it is no longer "running" for the scheduler's view.
  bb.events.on("experimental_thread.settled", ({ thread }) => {
    runningIds.delete(thread.id);
    if (thread.archivedAt !== null || thread.deletedAt !== null) queuedCounts.delete(thread.id);
  });

  bb.events.on("thread.created", ({ thread }) => {
    if (pendingParks.size === 0) return;
    void consumePendingParks(thread).catch(() => undefined);
  });

  bb.events.on("thread.active", ({ thread }) => {
    runningIds.add(thread.id);
    void refreshQueuedCounts(thread.id).catch(() => undefined);
    // Queue discipline: a below-pool parked thread must not run. The
    // deferred parks leave a fresh thread's spawn turn alive, so its turn
    // going active IS the moment the pool rule bites.
    void enforceQueueDiscipline(thread.id).catch(() => undefined);
  });
  bb.events.on("thread.idle", ({ thread, lastAssistantText }) => {
    runningIds.delete(thread.id);
    // The thread PRODUCED something: its work progressed. The progress
    // backstop counts start nudges without an answer in between, so a real
    // answer (however partial) restarts the count.
    const answered = typeof lastAssistantText === "string" && lastAssistantText.trim() !== "";
    if (answered) resetProgressBackstop(thread.id);
    // Idle: a lower queue position may have room now. (The thread's attached
    // Outcome — the LRQ's assignment rides the thread — is judged by the
    // Outcomes plugin's own trigger system at this same moment; the LRQ
    // re-asks the scheduler afterward, where the recent-run gate holds the
    // nudge until the verdict has landed.)
    void refreshQueueState().catch(() => undefined);
    void (async () => {
      await refreshQueuedCounts(thread.id).catch(() => undefined);
      const row = await parkedRow(thread.id).catch(() => null);
      if (row === null || typeof row["lrqId"] !== "string") return;
      const lrq = await readLrq(row["lrqId"]).catch(() => null);
      if (lrq === null) return;
      // The judgment moment: a top-pool head that just finished a turn WITH
      // an answer gets one run of the LRQ's Outcome requested (keep / done /
      // failed), regardless of whether the Outcome's own triggers cover
      // answered turn-ends. Resolved and blocked threads are not judged.
      if (
        answered &&
        lrq.outcomeId !== null &&
        row["resolution"] !== "done" &&
        row["resolution"] !== "failed" &&
        row["blocked"] !== true
      ) {
        const queue = await lrqQueue(lrq.id).catch(() => []);
        if (effectiveTopPool(queue, lrq.topPoolSize).has(thread.id)) {
          await requestHeadJudgment(lrq, thread.id);
        }
      }
      await scheduleStart(lrq).catch(() => undefined);
    })().catch(() => undefined);
  });

  // Auto-block: a parked top-pool thread asking the user a question is
  // inactive until the user answers. Block it — the queue's remaining slots
  // keep flowing, and the user's answer (any message) returns it to the back
  // of the queue, from where it re-earns a top-pool slot and continues.
  bb.events.on("interaction.pending", ({ thread }) => {
    void (async () => {
      const row = await parkedRow(thread.id).catch(() => null);
      if (row === null) return;
      if (row["blocked"] === true) return;
      if (row["resolution"] === "done" || row["resolution"] === "failed") return;
      const lrqId = typeof row["lrqId"] === "string" ? (row["lrqId"] as string) : null;
      if (lrqId === null) return;
      const lrq = await readLrq(lrqId).catch(() => null);
      if (lrq === null) return;
      const queue = await lrqQueue(lrq.id);
      const pool = effectiveTopPool(queue, lrq.topPoolSize);
      if (!pool.has(thread.id)) return; // below the pool: it is not running
      await blockThread(thread.id, "waiting for your input (the agent asked a question)").catch(
        (cause) => bb.log.debug(`interaction auto-block failed for ${thread.id}: ${String(cause)}`),
      );
    })().catch(() => undefined);
  });
  bb.events.on("thread.failed", ({ thread }) => {
    runningIds.delete(thread.id);
    void refreshQueuedCounts(thread.id).catch(() => undefined);
  });
  bb.events.on("thread.archived", ({ thread }) => {
    runningIds.delete(thread.id);
    queuedCounts.delete(thread.id);
  });
  bb.events.on("thread.deleted", ({ thread }) => {
    runningIds.delete(thread.id);
    queuedCounts.delete(thread.id);
  });

  // Message transitions feed the scheduler's "already working or queued" view:
  // a row landing on a parked thread arms its hold, a row leaving (dispatched
  // or cancelled) frees the top-pool thread for the next start.
  bb.events.on("message.queued", ({ entry }) => {
    void (async () => {
      await refreshQueuedCounts(entry.threadId).catch(() => undefined);
      const row = await parkedRow(entry.threadId).catch(() => null);
      if (row === null || typeof row["lrqId"] !== "string") return;
      const lrq = await readLrq(row["lrqId"]).catch(() => null);
      if (lrq === null) return;
      await scheduleStart(lrq).catch(() => undefined);
    })().catch(() => undefined);
  });
  bb.events.on("message.cancelled", ({ entry }) => {
    void (async () => {
      await refreshQueuedCounts(entry.threadId).catch(() => undefined);
      const row = await parkedRow(entry.threadId).catch(() => null);
      if (row === null || typeof row["lrqId"] !== "string") return;
      const lrq = await readLrq(row["lrqId"]).catch(() => null);
      if (lrq === null) return;
      await scheduleStart(lrq).catch(() => undefined);
    })().catch(() => undefined);
  });
  bb.events.on("message.dispatched", ({ entry }) => {
    void refreshQueuedCounts(entry.threadId).catch(() => undefined);
  });

  // ---- The pending park: the new-thread orchestrator's deferred assignment --
  //
  // A new-thread composer has no thread yet, so its LRQ dropdown can only
  // choose. When that composer submits, the frontend arms a pending park;
  // the first thread created in the project afterwards parks onto the chosen
  // LRQ. One slot per project, consumed once, expired by the sweep.
  interface PendingPark {
    lrqId: string;
    armedAt: number;
  }
  const PENDING_PARK_TTL_MS = 60_000;
  // A thread's createdAt lands just before the client's arm call returns.
  const PENDING_PARK_SKEW_MS = 5_000;
  const pendingParks = new Map<string, PendingPark>();

  /** The first new thread in an armed project consumes its slot and parks. */
  async function consumePendingParks(thread: {
    id: string;
    projectId: string;
    createdAt?: unknown;
  }): Promise<void> {
    const armed = pendingParks.get(thread.projectId);
    if (armed === undefined) return;
    // A thread stamped with a real createdAt older than the arm (plus skew)
    // predates the choice. A zero, missing, or unparseable stamp still parks:
    // core creates the thread after the arm, and an unused slot expires.
    const created = typeof thread.createdAt === "number" ? thread.createdAt : Number.NaN;
    if (Number.isFinite(created) && created > 0 && created < armed.armedAt - PENDING_PARK_SKEW_MS) {
      return;
    }
    pendingParks.delete(thread.projectId);
    try {
      // No halt: the thread was created this instant, and its in-flight turn
      // (the spawn the user just submitted) IS its queued work. Halting here
      // kills the spawn and fires every attached Outcome on the idle.
      await parkThread(armed.lrqId, thread.id, false, false);
      bb.log.info(`pending park consumed: ${thread.id} parked onto lrq ${armed.lrqId} (spawn turn left running)`);
    } catch (cause) {
      bb.log.debug(
        `pending park failed for ${thread.id}: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
    }
  }

  bb.events.on("experimental_thread.events", ({ thread }) => {
    if (pendingParks.size === 0) return;
    void consumePendingParks(thread).catch(() => undefined);
  });

  // The admission hook: a parked thread below the top pool (or resolved) holds
  // its messages in the dispatch queue — editable, visible, and delivered
  // exactly when the thread reaches the top pool.
  bb.experimental_hooks.on("message.dispatch", (ctx) => {
    // Held rows re-carry the plugin wait marker; a re-pass of a row the LRQ
    // itself queued must not be re-held (that would deadlock the release).
    const heldByUs = ctx.queuedMessages.some(
      (message) => message.waitingOn?.kind === "plugin" && message.waitingOn.pluginId === bb.pluginId,
    );
    if (heldByUs) return { action: "proceed" };
    // A blocked (inactive) thread holds its rows: the user's message IS the
    // activity that unblocks it — the thread clears its blocked state and
    // returns to the BACK of its LRQ's queue, and the row dispatches when
    // the thread re-earns a top-pool slot.
    const cachedRow = parkedCache.get(ctx.thread.id);
    if (cachedRow !== undefined && cachedRow.blocked) {
      void unblockOnActivity(ctx.thread.id);
      return {
        action: "wait",
        reason: `Blocked in the Linear Resource Queue "${cachedRow.lrqName}" — your message re-queued it at the back; it dispatches when the thread reaches the top pool again.`,
      };
    }
    if (!parkedCache.has(ctx.thread.id)) {
      // Not cached yet: fetch the row, then decide on the next pass. Proceed
      // for now — the recheck below re-asks, and a wait here would be stale.
      void refreshParkedCache(ctx.thread.id).then(() =>
        bb.experimental_hooks.recheck("message.dispatch"),
      ).catch(() => undefined);
      return { action: "proceed" };
    }
    const cached = parkedCache.get(ctx.thread.id);
    if (cached === undefined) return { action: "proceed" };
    if (cached.resolution === "done" || cached.resolution === "failed") {
      return {
        action: "wait",
        reason: `This thread's LRQ outcome marked it ${cached.resolution} — no further work dispatches while the resolution stands.`,
      };
    }
    // A top-pool thread already running keeps running; a queued row must not
    // start a second one — multiple threads running in one queue is an error.
    // Held rows re-carry our wait marker, so they pass this gate untouched.
    if (cached.inTopPool) {
      // A thread with a turn in flight takes no more work: a queued row must
      // not start a second one — multiple threads running in one queue is an
      // error. The nudge the scheduler already sent for this thread is not a
      // queued row of its own, so it dispatches and the row waits for the
      // turn it started to go idle.
      if (runningIds.has(ctx.thread.id)) {
        return {
          action: "wait",
          reason: `This Linear Resource Queue's thread is already running — messages hold until it goes idle.`,
        };
      }
      return { action: "proceed" };
    }
    return {
      action: "wait",
      reason: `Parked in the Linear Resource Queue "${cached.lrqName}" — messages queue until the thread reaches the top pool.`,
    };
  });

  // The sweep: every minute. Runs never overlap; a missed tick gets one
  // catch-up run, so a parked thread's start is never lost across a restart.
  bb.background.schedule("lrq-sweep", "*/1 * * * *", async () => {
    const cutoff = Date.now() - PENDING_PARK_TTL_MS;
    for (const [projectId, armed] of pendingParks) {
      if (armed.armedAt < cutoff) {
        pendingParks.delete(projectId);
        bb.log.debug(`pending park for ${projectId} expired unused`);
      }
    }
    // Re-derive the live counts from core: the authoritative answer to "is a
    // parked thread already starting work?".
    await refreshAllQueuedCounts().catch(() => undefined);
    await sweep();
  });

  // A thread that no longer exists answers the queue tools with a not-found
  // refusal instead of a bare 404.
  async function requireThread(threadId: string): Promise<void> {
    try {
      await bb.sdk.threads.get({ threadId });
    } catch {
      throw new experimental_PluginRpcRefusal({
        code: "not_found",
        message: `No thread ${threadId}.`,
      });
    }
  }

  /** The CLI's equivalent: a PluginCliError with the not_found code. */
  async function requireThreadCli(threadId: string): Promise<void> {
    try {
      await bb.sdk.threads.get({ threadId });
    } catch {
      throw new PluginCliError(`No thread ${threadId}.`, { code: "not_found" });
    }
  }

  // ---- The RPC handlers ----------------------------------------------------

  const queuedThreadDto = (
    entry: LrqEntry & { threadId: string },
    title: string,
    resolution: string | null,
  ) => ({
    threadId: entry.threadId,
    title,
    lrqId: entry.lrqId,
    position: entry.position,
    queuedAt: entry.queuedAt,
    resolution:
      resolution === "done" || resolution === "failed"
        ? ((resolution as "done" | "failed"))
        : null,
    blocked: entry.blocked === true,
    blockedAt: entry.blockedAt ?? null,
    blockedReason: entry.blockedReason ?? null,
  });

  // Discoverable: the sidebar's Group By LRQ (Spools) and any future consumer
  // read the queue state through these methods — `bb plugin rpc list lrq`
  // shows them, so the contract's shapes can be copied instead of guessed.
  bb.rpc.register(
    rpcContract,
    {
    async listLrqs() {
      const lrqs = await listLrqs();
      const summaries = [];
      for (const lrq of lrqs) {
        const queue = await lrqQueue(lrq.id);
        const queued = [];
        for (const entry of queue) {
          let title = entry.threadId;
          let resolution: string | null = null;
          try {
            const thread = await bb.sdk.threads.get({ threadId: entry.threadId });
            title = thread.title ?? entry.threadId;
            const row = await parkedRow(entry.threadId);
            resolution = typeof row?.["resolution"] === "string" ? row["resolution"] : null;
          } catch {
            continue; // The thread vanished between reads.
          }
          queued.push(queuedThreadDto(entry, title, resolution));
        }
        summaries.push({ lrq, queued });
      }
      return { lrqs: summaries };
    },

    async saveLrq({ lrq: raw }) {
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        throw new LrqError("The LRQ must be a JSON object.");
      }
      const saved = await saveLrq(raw as unknown as LrqInput);
      // The roster itself changed (name, color, top-pool size, resource):
      // readers holding a stale roster repaint on the channel.
      announce();
      return { lrq: saved };
    },

    async deleteLrq({ id }) {
      return { deleted: await deleteLrq(id) };
    },

    async pushOnto({ lrqId, threadId, top, halt }) {
      const entry = await parkThread(lrqId, threadId, top === true, halt !== false);
      let title = threadId;
      try {
        const thread = await bb.sdk.threads.get({ threadId });
        title = thread.title ?? threadId;
      } catch {
        // Keep the id as the title.
      }
      return { entry: queuedThreadDto({ ...entry, threadId }, title, null) };
    },

    async armPendingPark({ projectId, lrqId }) {
    const lrq = await readLrq(lrqId);
    if (lrq === null) throw new LrqError(`No LRQ ${lrqId}.`, { code: "not_found" });
    pendingParks.set(projectId, { lrqId, armedAt: Date.now() });
    bb.log.info(`pending park armed: the next new thread in ${projectId} parks onto "${lrq.name}"`);
    announce();
    return { armed: true };
  },

  async shiftOut({ threadId }) {
      await requireThread(threadId);
      return { removed: await shiftOut(threadId) };
    },

    /** Block a parked thread: inactive until the user (or the CLI) acts. */
    async blockThread({ threadId, reason }) {
      await requireThread(threadId);
      const entry = await blockThread(threadId, reason ?? "");
      return { blocked: true, entry: queuedThreadDto({ ...entry, threadId }, threadId, null) };
    },

    /** Unblock a parked thread: it returns to the BACK of its LRQ's queue. */
    async unblockThread({ threadId }) {
      await requireThread(threadId);
      const entry = await unblockThread(threadId);
      return { unblocked: entry !== null };
    },

    /**
     * Resolve a parked thread: keep (clear the resolution and re-arm), done,
     * or failed. The Outcomes plugin's pluginRpc side effect resolves threads
     * through this — no bb-CLI-on-PATH dependency — and the CLI's mark wraps
     * the same shared path.
     */
    async markThread({ threadId, resolution, message }) {
      await requireThread(threadId);
      await resolveThread(threadId, resolution, message ?? "");
      return { marked: true };
    },

    async moveIntoTopPool({ threadId }) {
      await requireThread(threadId);
      return moveIntoTopPool(threadId);
    },

    async queueStatus({ threadId }) {
      await requireThread(threadId);
      return queueStatus(threadId);
    },

    async queueStatuses({ threadIds }) {
      const statuses = [];
      for (const threadId of threadIds.slice(0, 200)) {
        statuses.push(await queueStatus(threadId));
      }
      return { statuses };
    },

    async threadAssignments({ threadIds }) {
      return batchAssignments(threadIds);
    },

    async agentOptions() {
      return { options: await agentOptions() };
    },

    async outcomeOptions() {
      return { outcomes: await outcomeOptions() };
    },

    async personaOptions() {
      return { personas: await personaOptions() };
    },

    async status() {
      let outcomesAvailable = false;
      let outcomesDetail = "The Outcomes plugin is not running";
      try {
        await callOutcomes("runnableOutcomes", {}, outcomesRunnableOutput);
        outcomesAvailable = true;
        outcomesDetail = "Outcomes library reachable";
      } catch (cause) {
        outcomesDetail =
          cause instanceof Error ? `Outcomes unavailable: ${cause.message}` : "Outcomes unavailable";
      }
      let personasAvailable = false;
      try {
        await bb.sdk.plugins.callRpc({
          pluginId: "personas",
          method: "listPersonas",
          input: null,
          outputSchema: personasListOutput,
        });
        personasAvailable = true;
      } catch (cause) {
        personasAvailable = !(cause instanceof Error && PLUGIN_ABSENT.test(cause.message));
      }
      return {
        outcomesAvailable,
        outcomesDetail,
        personasAvailable,
        lrqCount: (await listLrqs()).length,
        parkedCount: (await listEntries()).length,
      };
    },
    },
    {
      experimental_discoverable: true,
      experimental_description:
        "The Linear Resource Queue's state and queue mutations: listLrqs reads the roster with every queue's parked threads, queueStatus/queueStatuses read one or all parked threads' live positions, and pushOnto/shiftOut/moveIntoTopPool park, unpark and reorder. Spools' Group By LRQ reads listLrqs.",
    },
  );

  // ---- The CLI --------------------------------------------------------------

  bb.cli.register(
    buildLrqCli({
      listLrqs,
      readLrq,
      saveLrq: (input) => saveLrq(input as LrqInput),
      deleteLrq,
      pushOnto: (lrqId, threadId, top) => parkThread(lrqId, threadId, top),
      shiftOut,
      moveIntoTopPool,
      blockThread: (threadId, reason) => blockThread(threadId, reason),
      unblockThread: (threadId) => unblockThread(threadId),
      queueStatus: async (threadId) => {
        await requireThreadCli(threadId);
        return queueStatus(threadId);
      },
      queueOf: lrqQueue,
      resolveThread: (threadId, resolution, message) => resolveThread(threadId, resolution, message),
    }),
  );

  bb.log.info("loaded");
}