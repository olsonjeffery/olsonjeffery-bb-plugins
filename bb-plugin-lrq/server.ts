// bb-plugin-lrq — the Linear Resource Queue server.
//
// An LRQ throttles a stack of threads: the user parks threads FIFO into a
// queue; only the top-pool (its size = the LRQ's topPoolSize) may run,
// narrowed to the LRQ's designated provider+model (and optionally a persona);
// parked threads' new messages wait in their dispatch queue; and the LRQ's
// attached Outcomes-plugin Outcome polls the top pool on its configured
// interval, resolving each thread keep / done / failed through the `bb lrq`
// CLI the Outcomes plugin calls as a side effect.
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
  nextToStart,
  normalizeLrq,
  type Lrq,
  type LrqEntry,
  type LrqInput,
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
      .array(z.object({ id: z.string(), name: z.string(), emoji: z.string().optional() }).passthrough())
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
    await bb.sdk.threads.get({ threadId }); // throws when unknown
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
    const previousProvider = metadata["lrqProviderId"];
    const entry: LrqEntry = { lrqId, position, queuedAt: Date.now() };
    await writeEntry(threadId, {
      ...metadata,
      [LRQ_METADATA_KEY]: {
        ...entry,
        // Remember the provider the thread carried in, so shift-out can name it.
        lrqProviderId: typeof previousProvider === "string" ? previousProvider : lrq.resource.providerId,
      },
    });
    bb.log.info(`parked ${threadId} into lrq "${lrq.name}" at position ${position}${top ? " (top)" : ""}`);
    await refreshParkedCache(threadId).catch(() => undefined);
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

  // ---- The scheduler: start the top of each queue ---------------------------

  const runningIds = new Set<string>();

  async function scheduleStart(lrq: Lrq): Promise<void> {
    const queue = await lrqQueue(lrq.id);
    const running = new Set<string>();
    for (const entry of queue) {
      if (runningIds.has(entry.threadId)) {
        running.add(entry.threadId);
        continue;
      }
      try {
        const thread = await bb.sdk.threads.get({ threadId: entry.threadId });
        if (thread.status === "active" || thread.status === "starting" || thread.status === "pending") {
          running.add(entry.threadId);
        }
      } catch {
        // A vanished thread is skipped; the sweep drops its entry.
      }
    }
    const next = nextToStart(lrq, queue.map((entry) => entry.threadId), (id) => running.has(id));
    if (next.threadId === null) return;
    bb.log.info(`starting queued thread ${next.threadId} (top of lrq "${lrq.name}")`);
    // The queue delivers what the thread already holds: steer a resume notice
    // into whatever it is doing, or queue a kick when it is idle. Its own
    // queued user messages dispatch once the admission hook lets them through.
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
    state.running = true;
    await writeRunState(lrq.id, state);
    try {
      for (const entry of queue) {
        const result = await callOutcomes(
          "execute",
          {
            id: lrq.outcomeId,
            threadId: entry.threadId,
            cause: "lrq top-pool poll",
          },
          outcomesExecuteOutput,
        ).catch(async (cause: unknown) => {
          if (cause instanceof Error && PLUGIN_ABSENT.test(cause.message)) return null;
          bb.log.warn(
            `lrq "${lrq.name}" outcome run failed: ${cause instanceof Error ? cause.message : String(cause)}`,
          );
          return null;
        });
        if (result === null) continue;
        bb.log.info(
          `lrq "${lrq.name}" outcome ran against ${entry.threadId} (${String((result as { run?: { status?: unknown } }).run?.status ?? "unknown")})`,
        );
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
        }
      }
      await resequence(lrq).catch((cause) => bb.log.debug(`resequence failed: ${String(cause)}`));
      await scheduleStart(lrq).catch((cause) =>
        bb.log.debug(`sweep start failed for ${lrq.id}: ${String(cause)}`),
      );
      await pollOutcome(lrq).catch((cause) =>
        bb.log.debug(`outcome poll failed for ${lrq.id}: ${String(cause)}`),
      );
    }
    await refreshQueueState();
  }

  // ---- Event wiring ----------------------------------------------------------

  bb.events.on("thread.active", ({ thread }) => {
    runningIds.add(thread.id);
  });
  bb.events.on("thread.idle", ({ thread }) => {
    runningIds.delete(thread.id);
    // Idle: a lower queue position may have room now.
    void refreshQueueState().catch(() => undefined);
    void (async () => {
      const row = await parkedRow(thread.id).catch(() => null);
      if (row === null || typeof row["lrqId"] !== "string") return;
      const lrq = await readLrq(row["lrqId"]).catch(() => null);
      if (lrq === null) return;
      await scheduleStart(lrq).catch(() => undefined);
    })().catch(() => undefined);
  });
  bb.events.on("thread.failed", ({ thread }) => {
    runningIds.delete(thread.id);
  });
  bb.events.on("thread.archived", ({ thread }) => {
    runningIds.delete(thread.id);
  });
  bb.events.on("thread.deleted", ({ thread }) => {
    runningIds.delete(thread.id);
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
    if (cached.inTopPool) return { action: "proceed" };
    return {
      action: "wait",
      reason: `Parked in the Linear Resource Queue "${cached.lrqName}" — messages queue until the thread reaches the top pool.`,
    };
  });

  // The sweep: every minute. Runs never overlap; a missed tick gets one
  // catch-up run, so a parked thread's start is never lost across a restart.
  bb.background.schedule("lrq-sweep", "*/1 * * * *", async () => {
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

  bb.rpc.register(rpcContract, {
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
        summaries.push({ lrq, queued, outcome });
      }
      return { lrqs: summaries };
    },

    async saveLrq({ lrq: raw }) {
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        throw new LrqError("The LRQ must be a JSON object.");
      }
      const saved = await saveLrq(raw as unknown as LrqInput);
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
      const rows = await bb.sdk.threads.experimental_listPluginMetadata({
        threadIds: threadIds.slice(0, 200),
      });
      const assignments = [];
      for (const row of rows.threads) {
        const entry = entryFromMetadata(row.metadata);
        if (entry === null) continue;
        assignments.push({ threadId: row.threadId, lrqId: entry.lrqId, position: entry.position });
      }
      return { assignments };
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
  });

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