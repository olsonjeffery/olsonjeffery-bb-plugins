// bb-plugin-lrq — the Linear Resource Queue server.
//
// An LRQ throttles a stack of threads: the user parks threads FIFO into a
// queue; only the top-pool (its size = the LRQ's topPoolSize) may run,
// narrowed to the LRQ's designated provider+model (and optionally a persona);
// parked threads' new messages wait in their dispatch queue; and the LRQ's
// attached Outcomes-plugin Outcome polls the top pool on its configured
// interval and again whenever a parked thread's turn ends (turn-end), so a
// thread with no work left gets judged promptly instead of the queue looping
// start nudges against it, resolving each thread keep / done / failed
// through the `bb lrq` CLI the Outcomes plugin calls as a side effect.
//
// A thread's OWN Outcomes take precedence: when a parked thread carries
// attached Outcomes — attached directly, or through the persona it runs as —
// and the LRQ's assigned Outcome shares a trigger kind with any of them, the
// LRQ's Outcome yields on that thread (the thread's own armed triggers judge
// it instead). See `lrqOutcomeYieldsToThreadOutcomes`.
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
  entryFromMetadata,
  LRQ_METADATA_KEY,
  lrqOutcomeYieldsToThreadOutcomes,
  nextToStart,
  normalizeLrq,
  shouldSuppressStart,
  type Lrq,
  type LrqEntry,
  type LrqInput,
  type TriggerRuleLike,
} from "./lrq.js";
import { buildLrqCli } from "./cli.js";

const LRQ_KEY = "lrq:";
const OUTCOME_RUN_KEY = "run:";
/** RPC error codes meaning "that plugin is not installed/running". */
const PLUGIN_ABSENT = /plugin_not_(found|running)/;

/** Loose schemas for the plugins LRQ depends on. */
const outcomesRunnableOutput = z.object({
  outcomes: z
    .array(z.object({ id: z.string(), name: z.string(), icon: z.string() }).passthrough())
    .default([]),
}).passthrough();

const outcomesExecuteOutput = z
  .object({
    run: z.object({ status: z.string().optional() }).passthrough().optional(),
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
    return lrq;
  };
  const deleteLrq = async (id: string): Promise<boolean> => {
    const existing = await readLrq(id);
    if (existing === null) return false;
    await jsonKv.delete(`${LRQ_KEY}${id}`);
    for (const entry of await listEntries()) {
      if (entry.lrqId === id) await writeEntry(entry.threadId, null);
    }
    bb.log.info(`deleted lrq ${id}; its threads were unparked`);
    announce();
    return true;
  };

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
    const index = queue.findIndex((candidate) => candidate.threadId === threadId);
    parkedCache.set(threadId, {
      lrqId: lrq.id,
      lrqName: lrq.name,
      inTopPool: index !== -1 && index < lrq.topPoolSize,
      resolution: typeof row["resolution"] === "string" ? row["resolution"] : null,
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

  async function parkThread(lrqId: string, threadId: string, top = false): Promise<LrqEntry> {
    const lrq = await readLrq(lrqId);
    if (lrq === null) throw new LrqError(`No LRQ ${lrqId}.`, { code: "not_found" });
    const thread = await bb.sdk.threads.get({ threadId }); // throws when unknown
    // 1. All in-progress model/agent activity halts on entry.
    await haltThread(threadId);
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
    bb.log.info(`parked ${threadId} into lrq "${lrq.name}" at position ${position}${top ? " (top)" : ""}`);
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
    bb.log.info(`unparked ${threadId}`);
    parkedCache.delete(threadId);
    queuedCounts.delete(threadId);
    // Any start nudge against this thread is moot once it leaves the queue.
    for (const key of [...nudgedAt.keys()]) {
      if (key.endsWith(`:${threadId}`)) nudgedAt.delete(key);
    }
    await refreshQueueState();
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
    for (const row of metadataRows.threads) {
      const raw = (row.metadata as Record<string, unknown> | null)?.[LRQ_METADATA_KEY];
      const stored = (raw as Record<string, unknown> | undefined)?.["resolution"];
      resolutionByThread.set(
        row.threadId,
        stored === "done" || stored === "failed" ? stored : null,
      );
    }
    const queueByLrq = new Map<string, Array<LrqEntry & { threadId: string }>>();
    const lrqById = new Map<string, Lrq | null>();
    const result = [];
    for (const entry of entries) {
      if (!wanted.has(entry.threadId)) continue;
      let queue = queueByLrq.get(entry.lrqId);
      if (queue === undefined) {
        queue = (await lrqQueue(entry.lrqId)).filter((candidate) => wanted.has(candidate.threadId));
        queueByLrq.set(entry.lrqId, queue);
      }
      if (!lrqById.has(entry.lrqId)) lrqById.set(entry.lrqId, await readLrq(entry.lrqId));
      const lrq = lrqById.get(entry.lrqId) ?? null;
      const index = queue.findIndex((candidate) => candidate.threadId === entry.threadId);
      result.push({
        threadId: entry.threadId,
        lrqId: entry.lrqId,
        position: index === -1 ? null : index,
        inTopPool: lrq !== null && index !== -1 && index < lrq.topPoolSize,
        lrqName: lrq?.name ?? null,
        lrqColor: lrq?.color ?? null,
        topPoolSize: lrq?.topPoolSize ?? null,
        resolution: resolutionByThread.get(entry.threadId) ?? null,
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
      };
    }
    const lrq = await readLrq(row["lrqId"]);
    const queue = lrq === null ? [] : await lrqQueue(lrq.id);
    const index = queue.findIndex((candidate) => candidate.threadId === threadId);
    const resolution = row["resolution"] === "done" || row["resolution"] === "failed" ? (row["resolution"] as "done" | "failed") : null;
    const position: "top-pool" | "queued" =
      lrq !== null && index !== -1 && index < lrq.topPoolSize ? "top-pool" : "queued";
    return {
      threadId,
      position: resolution ?? position,
      lrqId: row["lrqId"],
      lrqName: lrq?.name ?? null,
      lrqColor: lrq?.color ?? null,
      index: index === -1 ? null : index,
      topPoolSize: lrq?.topPoolSize ?? null,
      resolution,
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

  // ---- The per-thread Outcome override --------------------------------------
  //
  // A parked thread may carry its own Outcomes — attached directly, or
  // through the persona it runs as. Those attachments are the thread-specific
  // judgment the user armed, so when the LRQ's assigned Outcome shares a
  // trigger kind with any of them, the LRQ Outcome yields on that thread:
  // the queue stops polling/running its Outcome there and the thread's own
  // armed triggers judge it instead. Outcomes carry only trigger RULES, so
  // the overlap check compares rule kinds (see lrq.ts).

  /**
   * Per-thread override notes, for the settings card and the CLI: which
   * threads the LRQ's Outcome yields on, and why (the shared trigger kinds).
   * Bounded — the sweep refreshes it for every parked thread.
   */
  interface OutcomeOverrideNote {
    threadId: string;
    /** The thread's attached Outcome ids (direct + persona-carried) that overlap. */
    outcomeIds: string[];
    /** The trigger kinds the LRQ Outcome shares with them. */
    sharedTriggerKinds: string[];
  }
  const outcomeOverrides = new Map<string, OutcomeOverrideNote[]>();

  /** One Outcome's trigger rules, read through the Outcomes library. */
  async function readOutcomeTriggers(outcomeId: string): Promise<TriggerRuleLike[] | null> {
    try {
      const read = await callOutcomes("listOutcomes", {}, outcomesListOutcomesOutput);
      const outcome = read.outcomes.find((candidate) => candidate.id === outcomeId);
      if (outcome === undefined) return null;
      const triggers = outcome.triggers;
      if (triggers === undefined) return [];
      return triggers.filter(
        (rule): rule is TriggerRuleLike =>
          typeof rule === "object" && rule !== null && !Array.isArray(rule),
      );
    } catch (cause) {
      bb.log.debug(
        `outcome ${outcomeId} triggers unreadable: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
      return null;
    }
  }

  /** The persona's attached Outcome ids (empty when Personas is absent). */
  async function personaOutcomeIds(personaId: string): Promise<string[]> {
    try {
      const read = await bb.sdk.plugins.callRpc({
        pluginId: "personas",
        method: "listPersonas",
        input: null,
        outputSchema: personasListOutput,
      });
      const persona = read.personas.find((candidate) => candidate.id === personaId);
      return persona?.outcomeIds ?? [];
    } catch {
      return [];
    }
  }

  /**
   * Whether the LRQ's assigned Outcome yields on one parked thread: the
   * thread's attached Outcomes (direct, plus its persona's) are gathered,
   * and any trigger-kind overlap with the LRQ Outcome disables it there.
   * Unreadable pieces degrade quietly — the LRQ keeps its Outcome.
   */
  async function lrqOutcomeYieldsOn(lrq: Lrq, threadId: string): Promise<OutcomeOverrideNote | null> {
    if (lrq.outcomeId === null) return null;
    const lrqTriggers = await readOutcomeTriggers(lrq.outcomeId);
    if (lrqTriggers === null || lrqTriggers.length === 0) return null;

    // The thread's attached Outcomes: direct attachments, plus whatever the
    // persona it runs as attaches. Deduped, and the LRQ's own Outcome never
    // counts as "the thread's own".
    const direct = new Set<string>();
    try {
      const read = await callOutcomes("listAttachments", { threadId }, outcomesListAttachmentsOutput);
      for (const row of read.attachments) {
        if (row.threadId === threadId) {
          for (const id of row.outcomeIds) direct.add(id);
        }
      }
    } catch (cause) {
      bb.log.debug(
        `attachments for ${threadId} unreadable: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
    }
    let personaId: string | null = null;
    try {
      const thread = await bb.sdk.threads.get({ threadId });
      const candidate = (thread as { personaId?: unknown }).personaId;
      if (typeof candidate === "string" && candidate !== "") personaId = candidate;
    } catch {
      // A vanished thread: only the direct attachments judge the override.
    }
    if (personaId === null && lrq.personaId !== null) personaId = lrq.personaId;
    const attached = new Set(direct);
    if (personaId !== null) {
      for (const id of await personaOutcomeIds(personaId)) attached.add(id);
    }
    attached.delete(lrq.outcomeId);
    if (attached.size === 0) return null;

    // Any attached Outcome whose trigger rules overlap the LRQ Outcome's
    // (by rule kind) disables the LRQ Outcome on this thread.
    const shared = new Set<string>();
    const overlapping: string[] = [];
    for (const outcomeId of attached) {
      const triggers = await readOutcomeTriggers(outcomeId);
      if (triggers === null) continue;
      let overlaps = false;
      for (const rule of triggers) {
        if (typeof rule.kind !== "string") continue;
        if (lrqTriggers.some((lrqRule) => lrqRule.kind === rule.kind)) {
          overlaps = true;
          shared.add(rule.kind);
        }
      }
      if (overlaps) overlapping.push(outcomeId);
    }
    if (overlapping.length === 0) return null;
    return { threadId, outcomeIds: overlapping, sharedTriggerKinds: [...shared] };
  }

  /**
   * The threads of one LRQ's top pool whose attached Outcomes disable the
   * LRQ's assigned Outcome. The interval poll reads it to skip those threads;
   * a read failure degrades to "no overrides" (the LRQ keeps its Outcome).
   */
  async function topPoolOutcomeOverrides(
    lrq: Lrq,
  ): Promise<Map<string, OutcomeOverrideNote>> {
    const notes = new Map<string, OutcomeOverrideNote>();
    if (lrq.outcomeId === null) return notes;
    const queue = await lrqQueue(lrq.id);
    for (const entry of queue.filter((candidate) => candidate.position < lrq.topPoolSize)) {
      const note = await lrqOutcomeYieldsOn(lrq, entry.threadId).catch(() => null);
      if (note !== null) notes.set(entry.threadId, note);
    }
    return notes;
  }

  /** Refresh the settings/CLI-visible override notes for one LRQ. */
  async function refreshOutcomeOverrides(lrq: Lrq): Promise<void> {
    try {
      const notes = [...(await topPoolOutcomeOverrides(lrq)).values()];
      if (notes.length === 0) outcomeOverrides.delete(lrq.id);
      else outcomeOverrides.set(lrq.id, notes);
    } catch {
      // A failed refresh leaves the last notes in place; the next sweep retries.
    }
  }

  // ---- The scheduler: start the top of each queue ---------------------------

  // When the LRQ last sent a start nudge to each thread, keyed `${lrqId}:${threadId}`.
  // The start gate reads it: a nudge whose turn has not gone active yet (or
  // whose outcome has not landed yet) must not be repeated, or the queue
  // restarts the thread over the very Outcome run trying to stop it.
  const nudgedAt = new Map<string, number>();
  const nudgeKey = (lrqId: string, threadId: string) => `${lrqId}:${threadId}`;

  /**
   * Whether an Outcome run is in flight for this LRQ (interval poll or
   * turn-end). A run's side effects — stop, steer, resolution — land while
   * it runs, so the start gate holds off nudges over it.
   */
  async function outcomeRunInFlight(lrqId: string): Promise<boolean> {
    const state = await readRunState(lrqId).catch(() => null);
    return state?.running === true;
  }

  async function scheduleStart(lrq: Lrq): Promise<void> {
    const queue = await lrqQueue(lrq.id);
    const runInFlight = await outcomeRunInFlight(lrq.id);
    const ordered: Array<{
      threadId: string;
      running: boolean;
      queued: number;
      resolved: boolean;
    }> = [];
    for (const entry of queue) {
      let running = runningIds.has(entry.threadId);
      let resolved = false;
      try {
        const thread = await bb.sdk.threads.get({ threadId: entry.threadId });
        if (thread.status === "active" || thread.status === "starting" || thread.status === "pending") {
          running = true;
        }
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
      });
    }
    const next = nextToStart(lrq, ordered);
    if (next.threadId === null) return;
    // The churn guard: never nudge over an in-flight Outcome run for this
    // LRQ (its side effects may be stopping or shifting the thread, or
    // resolving it any second), and never repeat a nudge whose turn or
    // resolution has not landed yet. The sweep and the idle events re-ask
    // once the run ends or the suppression window passes, so a nudge that
    // silently failed still recovers.
    const gate = shouldSuppressStart({
      hasOutcome: lrq.outcomeId !== null,
      outcomeRunInFlight: runInFlight,
      lastNudgedAt: nudgedAt.get(nudgeKey(lrq.id, next.threadId)) ?? null,
      now: Date.now(),
    });
    if (gate.suppress) {
      bb.log.debug(`start nudge for ${next.threadId} held: ${gate.reason}`);
      return;
    }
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
    // admission hook lets them through.
    const parked = queue.find((entry) => entry.threadId === next.threadId);
    const resource = parked?.resource ?? lrq.resource;
    // Record the nudge up front: the suppression window covers the gap
    // between send and the thread going active (or its queued rows
    // dispatching), so a sweep landing inside that gap does not repeat the
    // nudge — even if this send call itself never resolves.
    nudgedAt.set(nudgeKey(lrq.id, next.threadId), Date.now());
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
      bb.log.debug(
        `start nudge for ${next.threadId} skipped: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
    }
  }

  // ---- The Outcome poll: run the LRQ's Outcome against the top pool ---------

  interface OutcomeRunState {
    lastRunAt: number | null;
    running: boolean;
  }
  const readRunState = (lrqId: string) => jsonKv.get<OutcomeRunState>(`${OUTCOME_RUN_KEY}${lrqId}`);
  const writeRunState = async (lrqId: string, state: OutcomeRunState) =>
    jsonKv.set(`${OUTCOME_RUN_KEY}${lrqId}`, state);

  async function runOutcomeAgainst(
    lrq: Lrq,
    entry: LrqEntry & { threadId: string },
    cause: string,
  ): Promise<void> {
    const result = await callOutcomes(
      "execute",
      {
        id: lrq.outcomeId,
        threadId: entry.threadId,
        cause,
      },
      outcomesExecuteOutput,
    ).catch((failure: unknown) => {
      if (failure instanceof Error && PLUGIN_ABSENT.test(failure.message)) return null;
      bb.log.warn(
        `lrq "${lrq.name}" outcome run failed: ${failure instanceof Error ? failure.message : String(failure)}`,
      );
      return null;
    });
    if (result === null) return;
    bb.log.info(
      `lrq "${lrq.name}" outcome ran against ${entry.threadId} (${String((result as { run?: { status?: unknown } }).run?.status ?? "unknown")})`,
    );
  }

  /**
   * The turn-end run: a parked thread just stopped responding, so the LRQ
   * judges it NOW instead of waiting for the interval sweep — this is what
   * stops the queue from looping start nudges against a thread with no work
   * left: the Outcome resolves it done/failed before the next sweep starts
   * anything over it. Serial with the interval poll through `running`, and
   * the timer is not reset — a turn-end is on top of the schedule, not a
   * replacement for it.
   */
  async function pollOutcomeAtTurnEnd(lrq: Lrq, threadId: string): Promise<void> {
    if (lrq.outcomeId === null) return;
    // The thread's own Outcomes take precedence: when its attached Outcomes
    // (direct or persona-carried) share a trigger kind with the LRQ's
    // Outcome, the LRQ Outcome yields here — the armed triggers judge it.
    const override = await lrqOutcomeYieldsOn(lrq, threadId).catch(() => null);
    if (override !== null) {
      bb.log.info(
        `lrq "${lrq.name}" outcome yields on ${threadId}: its attached outcomes (${override.outcomeIds.join(", ")}) share trigger(s) ${override.sharedTriggerKinds.join(", ")}`,
      );
      return;
    }
    const state = (await readRunState(lrq.id)) ?? { lastRunAt: null, running: false };
    if (state.running) return;
    const queue = await lrqQueue(lrq.id);
    const index = queue.findIndex((candidate) => candidate.threadId === threadId);
    if (index === -1 || index >= lrq.topPoolSize) return;
    const entry = queue[index] as LrqEntry & { threadId: string };
    const row = await parkedRow(threadId).catch(() => null);
    if (row !== null && (row["resolution"] === "done" || row["resolution"] === "failed")) return;
    state.running = true;
    await writeRunState(lrq.id, state);
    try {
      await runOutcomeAgainst(lrq, entry, "lrq turn-end");
    } finally {
      state.running = false;
      await writeRunState(lrq.id, state);
      // The resolution may have changed: readers (the sidebar, the composer
      // banner) and the dispatch hook's view must reconcile.
      await refreshQueueState().catch(() => undefined);
      // The run just ended — its resolution, shift, or keep verdict is on
      // the threads now. Re-ask the scheduler: a `keep` verdict whose
      // thread went idle gets its nudge back (the suppression window may
      // still hold it), while done/failed/shifted threads stay quiet.
      await scheduleStart(lrq).catch(() => undefined);
    }
  }

  async function pollOutcome(lrq: Lrq): Promise<void> {
    if (lrq.outcomeId === null) return;
    const state = (await readRunState(lrq.id)) ?? { lastRunAt: null, running: false };
    // The decision model is already running FOR THIS LRQ: wait — the timer
    // resets and a later sweep picks it up.
    if (state.running) return;
    const now = Date.now();
    const dueAt = (state.lastRunAt ?? 0) + lrq.outcomeIntervalMinutes * 60_000;
    if (now < dueAt) return;
    const queue = (await lrqQueue(lrq.id)).filter((entry) => entry.position < lrq.topPoolSize);
    if (queue.length === 0) return;
    // Skip the threads whose own attached Outcomes disable this LRQ Outcome:
    // their armed triggers judge them instead of the queue's poll.
    const overrides = await topPoolOutcomeOverrides(lrq).catch(() => new Map<string, OutcomeOverrideNote>());
    const pollQueue = queue.filter((entry) => !overrides.has(entry.threadId));
    for (const entry of queue) {
      if (!overrides.has(entry.threadId)) continue;
      const note = overrides.get(entry.threadId);
      bb.log.debug(
        `lrq "${lrq.name}" outcome skipped for ${entry.threadId} in the poll: its attached outcomes (${note?.outcomeIds.join(", ") ?? ""}) share trigger(s) ${note?.sharedTriggerKinds.join(", ") ?? ""}`,
      );
    }
    if (pollQueue.length === 0) return;
    state.running = true;
    await writeRunState(lrq.id, state);
    try {
      for (const entry of pollQueue) {
        await runOutcomeAgainst(lrq, entry, "lrq top-pool poll");
      }
    } finally {
      state.running = false;
      state.lastRunAt = Date.now();
      await writeRunState(lrq.id, state);
    }
  }

  /** One sweep: prune dead entries, resequence, start, poll. */
  async function sweep(): Promise<void> {
    for (const lrq of await listLrqs()) {
      for (const entry of await lrqQueue(lrq.id)) {
        try {
          await bb.sdk.threads.get({ threadId: entry.threadId });
        } catch {
          await writeEntry(entry.threadId, null).catch(() => undefined);
          nudgedAt.delete(nudgeKey(lrq.id, entry.threadId));
        }
      }
      await resequence(lrq).catch((cause) => bb.log.debug(`resequence failed: ${String(cause)}`));
      await scheduleStart(lrq).catch((cause) =>
        bb.log.debug(`sweep start failed for ${lrq.id}: ${String(cause)}`),
      );
      await pollOutcome(lrq).catch((cause) =>
        bb.log.debug(`outcome poll failed for ${lrq.id}: ${String(cause)}`),
      );
      await refreshOutcomeOverrides(lrq).catch(() => undefined);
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
  });
  bb.events.on("thread.idle", ({ thread }) => {
    runningIds.delete(thread.id);
    // Idle: a lower queue position may have room now.
    void refreshQueueState().catch(() => undefined);
    void (async () => {
      await refreshQueuedCounts(thread.id).catch(() => undefined);
      const row = await parkedRow(thread.id).catch(() => null);
      if (row === null || typeof row["lrqId"] !== "string") return;
      const lrq = await readLrq(row["lrqId"]).catch(() => null);
      if (lrq === null) return;
      await scheduleStart(lrq).catch(() => undefined);
      // Turn end: judge the thread now (in addition to the interval poll), so
      // a thread with no work left is resolved instead of loop-nudged.
      await pollOutcomeAtTurnEnd(lrq, thread.id).catch(() => undefined);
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
      await parkThread(armed.lrqId, thread.id);
      bb.log.info(`pending park consumed: ${thread.id} parked onto lrq ${armed.lrqId}`);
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
        let outcome = null;
        if (lrq.outcomeId !== null) {
          const state = (await readRunState(lrq.id)) ?? { lastRunAt: null, running: false };
          outcome = {
            id: lrq.outcomeId,
            name: "",
            running: state.running,
            lastRunAt: state.lastRunAt,
            nextRunAt:
              state.lastRunAt === null
                ? null
                : state.lastRunAt + lrq.outcomeIntervalMinutes * 60_000,
          };
        }
        summaries.push({ lrq, queued, outcome, overrides: outcomeOverrides.get(lrq.id) ?? [] });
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

    async pushOnto({ lrqId, threadId, top }) {
      const entry = await parkThread(lrqId, threadId, top === true);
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
      queueStatus: async (threadId) => {
        await requireThreadCli(threadId);
        return queueStatus(threadId);
      },
      queueOf: lrqQueue,
      outcomeOverrides: async (lrqId: string) => outcomeOverrides.get(lrqId) ?? [],
      readMetadata: async (threadId) => {
        const metadata = await bb.sdk.threads.getPluginMetadata({ threadId });
        return (metadata as Record<string, unknown> | null) ?? null;
      },
      writeResolution: async (threadId, row) => {
        const metadata = ((await bb.sdk.threads.getPluginMetadata({ threadId })) ?? {}) as {
          [key: string]: JsonValue;
        };
        await writeEntry(threadId, {
          ...metadata,
          [LRQ_METADATA_KEY]: row as { [key: string]: JsonValue },
        });
      },
      raiseFailedEvent: async (threadId, message) => {
        // A failed thread raises an event for the user: unread + the
        // needs-attention badge the Outcomes plugin's row renderer draws,
        // plus a timeline note carrying the resolution message.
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
      },
    }),
  );

  bb.log.info("loaded");
}