// useLrq — app-side read of the Linear Resource Queue (bb-plugin-lrq) for the
// sidebar's Group By LRQ view. Spools is a pure reader here: the queue
// mutations live in the LRQ plugin's own flows (its badge, CLI, tools).
//
// Two proven reads, no cross-plugin rpc-query:
//
// 1. The PARKED POSITIONS come from the LRQ plugin's per-thread metadata (the
//    `lrq` key: lrqId, position, queuedAt — what every park/shift writes),
//    read through the CORE bulk thread-metadata API
//    (`threads.experimental_listPluginMetadata`) — the same read the spool
//    membership uses, proven in this sidebar. No plugin RPC on the hot path.
//    The read is keyed to the FULL thread state signature, not just the id
//    set: parks that write metadata without changing the thread list (an
//    agent parking through the CLI, a sweep resequence) move threads between
//    buckets live, and an id-only key would never notice.
// 2. The ROSTER (names, colors, top-pool sizes, resources) is one
//    `plugins.callRpc` read of the LRQ's `listLrqs` — the Thread Tags
//    integration's route, the cross-plugin read that has been reliable from
//    the app in production. Its failure degrades to fallback buckets ("LRQ",
//    no color, top pool 1) instead of emptying them — and it re-reads on the
//    roster signature too, so a rename or delete that lands without an
//    announce (a store write from another surface, a missed publish) still
//    repaints.
//
// Availability is the installed-plugin row itself (present, enabled, not in a
// hard-failure status — the same rule Spools' Thread Tags integration uses).
// Every LRQ write publishes the "lrq-changed" realtime channel, which
// refreshes both reads; a reconnect reconciles anything missed while offline.
// Every failure degrades quietly — never a crash or a spinner.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRealtime, useRealtimeConnectionState } from "@get-bb/plugin-sdk/app";
import { z } from "zod";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";

/** The LRQ plugin's installed id. */
export const LRQ_PLUGIN_ID = "lrq";

/** Its realtime channel: every queue write publishes here. */
export const LRQ_CHANNEL = "lrq-changed";

/** Statuses where an installed plugin row counts as usable (the same rule as
 *  Spools' Thread Tags availability read). Unknown statuses read available. */
const UNAVAILABLE_PLUGIN_STATUSES = new Set([
  "disabled",
  "missing",
  "error",
  "incompatible",
  "starting",
]);

/** The id of the sidebar's fixed Non-LRQ bucket. */
export const LRQ_NON_GROUP_ID = "lrq:__non__";

/** The metadata poll's floor while the LRQ view is live. Cheap read (a
 *  chunked bulk metadata fetch), but a poll is a poll: it never fires faster
 *  than this no matter how hot the thread list is. */
const LIVE_POLL_MS = 15_000;

/* — The LRQ plugin's shapes, minimally re-declared (a drift reads as
     unavailable or a fallback bucket, never a crash) ——————————————————————— */

/** The LRQ definition, as the sidebar needs it (the roster read ignores the
 *  queues the same payload carries). */
export const lrqDefinitionSchema = z.object({
  id: z.string(),
  name: z.string(),
  color: z.string(),
  topPoolSize: z.number(),
  resource: z
    .object({ providerId: z.string(), model: z.string() })
    .nullable()
    .default(null),
});

/** The `listLrqs` payload, minimally read: the definitions and nothing else. */
export const lrqRosterSchema = z.object({
  lrqs: z.array(z.object({ lrq: lrqDefinitionSchema })),
});

/** A thread's parked assignment, read out of its `lrq` plugin metadata (the
 *  same fields the LRQ plugin writes on every park and reads back on shift). */
export interface LrqParkedEntry {
  lrqId: string;
  /** Stored FIFO position: lower runs first; the rank within the bucket is
   *  derived from it, never trusted as the index. */
  position: number;
  /** When the thread was placed into the queue (the FIFO tie-break). */
  queuedAt: number;
  /** Blocked / inactive: set aside pending user activity. The row renders
   *  read-only (italic, "Blocked/Inactive" sub-head) until the user acts. */
  blocked: boolean;
  blockedAt: number | null;
  blockedReason: string | null;
}

/** Read the thread's parked assignment out of its `lrq` plugin metadata.
 *  Null when the thread is not parked (or the metadata drifted — which reads
 *  as unparked, the same way a schema drift would in the old rpc read). */
export function entryFromMetadata(
  metadata: Record<string, unknown> | null | undefined,
): LrqParkedEntry | null {
  if (metadata === null || metadata === undefined) return null;
  const raw = metadata[LRQ_PLUGIN_ID];
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  if (typeof row["lrqId"] !== "string" || row["lrqId"] === "") return null;
  return {
    lrqId: row["lrqId"],
    position:
      typeof row["position"] === "number" ? row["position"] : Number.MAX_SAFE_INTEGER,
    queuedAt: typeof row["queuedAt"] === "number" ? row["queuedAt"] : 0,
    blocked: row["blocked"] === true,
    blockedAt: typeof row["blockedAt"] === "number" ? row["blockedAt"] : null,
    blockedReason: typeof row["blockedReason"] === "string" ? row["blockedReason"] : null,
  };
}

/** Minimal sdk surface the availability probe and the two reads need (tests
 *  stub just this). */
export interface LrqSdkClient {
  plugins: {
    list(): Promise<{
      plugins: readonly {
        id: string;
        enabled: boolean;
        status: string;
        version?: string;
      }[];
    }>;
    callRpc(args: {
      pluginId: string;
      method: string;
      input?: unknown;
      outputSchema: unknown;
    }): Promise<unknown>;
  };
  threads: {
    experimental_listPluginMetadata(args: {
      pluginId: string;
      threadIds: readonly string[];
      signal?: AbortSignal;
    }): Promise<{
      threads: readonly { threadId: string; metadata: Record<string, unknown> }[];
    }>;
  };
}

export interface LrqBucket {
  id: string;
  name: string;
  color: string | null;
  resource: string | null;
  topPoolSize: number;
}

/** One parked thread's position, as the sidebar row marker needs it. */
export interface LrqRowInfo {
  lrqId: string;
  index: number;
  topPool: boolean;
  /** Blocked / inactive: the row renders read-only until the user acts. */
  blocked: boolean;
}

export interface UseLrqQueueStateResult {
  /** Every bucket that holds at least one parked thread, ordered by the
   *  roster (the grouping renders them in this order). */
  buckets: readonly LrqBucket[];
  bucketById: ReadonlyMap<string, LrqBucket>;
  /** threadId → position across every bucket; parked threads only. */
  positionsByThread: ReadonlyMap<string, LrqRowInfo>;
  /** One parked thread's position (the row marker), or null. */
  infoFor(threadId: string): LrqRowInfo | null;
}

/** The bucket a parked thread lands in when the roster read failed or the
 *  LRQ vanished since: the grouping's own fallback shape. */
function fallbackBucket(lrqId: string): LrqBucket {
  return { id: lrqId, name: "LRQ", color: null, resource: null, topPoolSize: 1 };
}

function bucketOf(definition: z.infer<typeof lrqDefinitionSchema>): LrqBucket {
  return {
    id: definition.id,
    name: definition.name,
    color: definition.color || null,
    resource:
      definition.resource && definition.resource.model
        ? `${definition.resource.providerId}/${definition.resource.model}`
        : null,
    topPoolSize: definition.topPoolSize,
  };
}

const EMPTY_INFO: LrqRowInfo | null = null;
const FETCH_CHUNK = 200;

/** Structural equality over the metadata map the bucket derivation reads.
 *  Values are JSON (plain objects, arrays, scalars), so a deep compare of
 *  every parked row is cheap and exact. */
function entriesEqual(
  a: ReadonlyMap<string, Record<string, unknown>>,
  b: ReadonlyMap<string, Record<string, unknown>>,
): boolean {
  const equals = (left: unknown, right: unknown): boolean => {
    if (left === right) return true;
    if (Array.isArray(left) && Array.isArray(right)) {
      return (
        left.length === right.length &&
        left.every((item, index) => equals(item, right[index]))
      );
    }
    if (
      typeof left === "object" &&
      left !== null &&
      typeof right === "object" &&
      right !== null
    ) {
      const leftKeys = Object.keys(left as object);
      const rightKeys = Object.keys(right as object);
      return (
        leftKeys.length === rightKeys.length &&
        leftKeys.every(
          (key) =>
            key in (right as object) &&
            equals(
              (left as Record<string, unknown>)[key],
              (right as Record<string, unknown>)[key],
            ),
        )
      );
    }
    return false;
  };
  for (const [key, value] of a) {
    if (!b.has(key) || !equals(value, b.get(key))) return false;
  }
  return true;
}

/** The installed-plugin availability read. Returns null when the plugin is
 *  absent/disabled/unhealthy; refreshed on bb's plugins-changed channel and
 *  on reconnect. */
export function useLrqAvailability(sdk: LrqSdkClient | null): boolean | null {
  const [verdict, setVerdict] = useState<{
    sdk: LrqSdkClient | null;
    available: boolean;
  } | null>(null);

  const probe = useCallback(async () => {
    if (!sdk?.plugins) {
      setVerdict(null);
      return;
    }
    try {
      const listed = await sdk.plugins.list();
      const row = listed.plugins.find(
        (plugin) => plugin.id === LRQ_PLUGIN_ID,
      );
      setVerdict({
        sdk,
        available:
          row !== undefined &&
          row.enabled &&
          !UNAVAILABLE_PLUGIN_STATUSES.has(row.status),
      });
    } catch {
      // The probe failed: degrade to unavailable so the widget hides itself.
      setVerdict({ sdk, available: false });
    }
  }, [sdk]);

  useEffect(() => {
    void probe();
  }, [probe]);

  const connection = useRealtimeConnectionState();
  const previous = useRef(connection);
  useEffect(() => {
    if (connection === "connected" && previous.current !== "connected") {
      void probe();
    }
    previous.current = connection;
  }, [connection, probe]);

  // The verdict is keyed to the sdk it read: a remount or re-subscribe with
  // a fresh client re-probes instead of painting the previous probe's answer.
  return verdict?.sdk === sdk ? verdict.available : null;
}

/**
 * The queue state for Group By LRQ: the parked positions (from the LRQ
 * plugin's per-thread metadata, read through the core bulk metadata API) and
 * the roster (names, colors, top pools, from one `listLrqs` callRpc read).
 * Both reads run only while the plugin is live AND the view is Group By LRQ;
 * they refresh on the LRQ channel, on reconnect, and — for the metadata read —
 * whenever the visible thread set changes. Every failure degrades quietly:
 * a failed metadata read empties the buckets (the Non-LRQ bucket alone), a
 * failed roster read keeps the buckets under fallback names.
 */
export function useLrqQueueState(
  sdk: LrqSdkClient | null,
  available: boolean | null,
  grouping: string,
  threads: readonly PluginSidebarThread[],
): UseLrqQueueStateResult {
  const active = available === true && grouping === "lrq";

  // — The roster read (one callRpc; the Thread Tags route) ——————————————
  const [roster, setRoster] = useState<ReadonlyMap<string, LrqBucket>>(new Map());
  const [rosterVersion, setRosterVersion] = useState(0);
  const refreshRoster = useCallback(
    () => setRosterVersion((n) => n + 1),
    [],
  );

  // The roster's own signature: a rename, color change or top-pool edit
  // repaints on the channel — and when no announce lands (a store write from
  // another surface, a missed publish) the metadata read's periodic repaint
  // still picks the new roster up through this key.
  const rosterSignature = useMemo(
    () =>
      [...roster.entries()]
        .map(([id, bucket]) =>
          [id, bucket.name, bucket.color ?? "", bucket.resource ?? "", bucket.topPoolSize].join(":"),
        )
        .sort()
        .join("\u0000"),
    [roster],
  );

  useEffect(() => {
    if (!active || !sdk?.plugins?.callRpc) return;
    let cancelled = false;
    void (async () => {
      try {
        const parsed = lrqRosterSchema.parse(
          await sdk.plugins.callRpc({
            pluginId: LRQ_PLUGIN_ID,
            method: "listLrqs",
            input: null,
            outputSchema: lrqRosterSchema,
          }),
        );
        if (!cancelled) {
          setRoster((previous) => {
            const next = new Map(parsed.lrqs.map((row) => [row.lrq.id, bucketOf(row.lrq)]));
            // Identity stability: an unchanged roster keeps its Map, so the
            // signature (and every memo keyed on it) does not churn.
            if (
              previous.size === next.size &&
              entriesEqual(previous as never, next as never)
            ) {
              return previous;
            }
            return next;
          });
        }
      } catch {
        // The roster read failed: fallback buckets keep the grouping alive.
        if (!cancelled) setRoster(new Map());
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [active, sdk, rosterVersion]);

  // — The parked positions (per-thread metadata; the spool-membership route) —
  const [rows, setRows] = useState<ReadonlyMap<string, Record<string, unknown>>>(
    new Map(),
  );
  const [version, setVersion] = useState(0);
  const refreshRows = useCallback(() => setVersion((n) => n + 1), []);

  // The full signature matters, not just the id set: a park (or unpark) made
  // outside the sidebar — the LRQ CLI, an agent's tool call, a sweep
  // resequence — writes metadata WITHOUT touching the thread list, so an
  // id-only key never re-reads and the bucket keeps the stale position until
  // the user navigates away. Timestamps and indicators move on every turn, so
  // a busy fleet re-reads at the poll's floor instead of per render; the
  // metadata write itself rides the lrq-changed channel when the LRQ plugin
  // publishes it.
  const stateSignature = useMemo(
    () =>
      threads
        .map(
          (thread) =>
            `${thread.id}:${thread.updatedAt ?? 0}:${thread.indicator ?? ""}:${thread.isUnread ? 1 : 0}`,
        )
        .sort()
        .join("\u0000"),
    [threads],
  );

  useEffect(() => {
    if (!active || !sdk?.threads?.experimental_listPluginMetadata) return;
    // The ids come from the thread list itself — the signature above is only
    // this effect's key (it changes when any thread's state moves), never a
    // source of ids: its entries are composite `id:updatedAt:...` strings,
    // and sending those as threadIds would fetch nothing.
    const ids = threads.map((thread) => thread.id);
    if (ids.length === 0) {
      setRows(new Map());
      return;
    }
    const controller = new AbortController();
    void (async () => {
      try {
        const chunks: Map<string, Record<string, unknown>> = new Map();
        for (let i = 0; i < ids.length; i += FETCH_CHUNK) {
          const response = await sdk.threads.experimental_listPluginMetadata({
            pluginId: LRQ_PLUGIN_ID,
            threadIds: ids.slice(i, i + FETCH_CHUNK),
            signal: controller.signal,
          });
          for (const row of response.threads) {
            chunks.set(row.threadId, row.metadata ?? {});
          }
        }
        if (controller.signal.aborted) return;
        // Only paint when the membership actually moved: the signature keys
        // hot thread state, and a fresh Map identity per read would
        // re-derive the buckets (and the grouping memo) on every busy list
        // update even when nothing parked or unparked.
        setRows((previous) => {
          if (previous.size === chunks.size && entriesEqual(previous, chunks)) {
            return previous;
          }
          return chunks;
        });
      } catch (error) {
        if (controller.signal.aborted) return;
        // A failed fetch keeps the previous rows: the buckets stay instead of
        // collapsing to the Non-LRQ bucket on one transient failure, and the
        // next lrq-changed signal or reconnect reconciles.
        console.warn("[spools] lrq metadata fetch failed", error);
      }
    })();
    return () => controller.abort();
  }, [active, sdk, threads, stateSignature, version, rosterSignature]);

  // The live floor: while the LRQ view shows, BOTH reads re-run on a timer
  // even when nothing above changed. A park whose channel publish was missed
  // (an offline moment, a writer that skipped the announce) then settles
  // within one poll instead of waiting for a navigation — and a roster edit
  // that landed without an announce repaints through the same tick.
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => {
      refreshRoster();
      refreshRows();
    }, LIVE_POLL_MS);
    return () => clearInterval(timer);
  }, [active, refreshRoster, refreshRows]);

  // Grouping back into the LRQ view revalidates the parked positions: the
  // reads sit disabled while another grouping shows, so a park that happened
  // elsewhere in between would otherwise wait for the next signal.
  const wasActive = useRef(active);
  useEffect(() => {
    if (active && !wasActive.current) refreshRows();
    wasActive.current = active;
  }, [active, refreshRows]);

  // — The shared realtime wiring ——————————————————————————————————————————
  // Every LRQ write publishes "lrq-changed"; a reconnect reconciles anything
  // missed while offline. The refreshes no-op while the reads sit disabled.
  useRealtime(LRQ_CHANNEL, () => {
    refreshRoster();
    refreshRows();
  });
  const connection = useRealtimeConnectionState();
  const previousConnection = useRef(connection);
  useEffect(() => {
    if (connection === "connected" && previousConnection.current !== "connected") {
      refreshRoster();
      refreshRows();
    }
    previousConnection.current = connection;
  }, [connection, refreshRoster, refreshRows]);

  // — The derivation: parked metadata → ranked buckets ————————————————————
  const derived = useMemo(() => {
    const parked = new Map<string, LrqParkedEntry>();
    for (const [threadId, metadata] of rows) {
      const entry = entryFromMetadata(metadata);
      if (entry !== null) parked.set(threadId, entry);
    }
    const byLrq = new Map<string, Array<{ threadId: string; entry: LrqParkedEntry }>>();
    for (const [threadId, entry] of parked) {
      const list = byLrq.get(entry.lrqId);
      if (list) list.push({ threadId, entry });
      else byLrq.set(entry.lrqId, [{ threadId, entry }]);
    }

    const buckets: LrqBucket[] = [];
    const positionsByThread = new Map<string, LrqRowInfo>();
    for (const [lrqId, list] of byLrq) {
      // The server's FIFO order: position asc, queuedAt the tie-break (and
      // the thread id the last resort — the derivation must be total).
      list.sort(
        (a, b) =>
          a.entry.position - b.entry.position ||
          a.entry.queuedAt - b.entry.queuedAt ||
          a.threadId.localeCompare(b.threadId),
      );
      const definition = roster.get(lrqId);
      const bucket = definition ?? fallbackBucket(lrqId);
      const topPoolSize = Math.max(0, Math.floor(bucket.topPoolSize));
      list.forEach(({ threadId, entry }, index) => {
        positionsByThread.set(threadId, {
          lrqId,
          index,
          topPool: index < topPoolSize && !entry.blocked,
          blocked: entry.blocked,
        });
      });
      buckets.push(bucket);
    }
    // Roster-first ordering: buckets the roster knows lead (in the roster's
    // own order — the map preserves the read's order), fallback buckets follow.
    buckets.sort((a, b) => {
      const rankA = roster.has(a.id) ? 0 : 1;
      const rankB = roster.has(b.id) ? 0 : 1;
      return rankA - rankB;
    });

    const bucketById = new Map(buckets.map((bucket) => [bucket.id, bucket]));
    return { buckets, bucketById, positionsByThread };
  }, [rows, roster]);

  const { buckets, bucketById, positionsByThread } = derived;
  const infoFor = useCallback(
    (threadId: string): LrqRowInfo | null =>
      positionsByThread.get(threadId) ?? EMPTY_INFO,
    [positionsByThread],
  );
  // One stable identity while the data is unchanged: the grouping memo in
  // useThreadGroups keys on the whole result, so a fresh object per render
  // would re-derive the groups every time.
  return useMemo(
    () => ({ buckets, bucketById, positionsByThread, infoFor }),
    [buckets, bucketById, positionsByThread, infoFor],
  );
}
