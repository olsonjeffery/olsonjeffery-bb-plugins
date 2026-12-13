// useLrq — app-side read of the Linear Resource Queue (bb-plugin-lrq) for the
// sidebar's Group By LRQ view. Spools is a pure reader here: the queue
// mutations live in the LRQ plugin's own flows (its badge, CLI, tools).
//
// Availability is the installed-plugin row itself (present, enabled, not in a
// hard-failure status — the same rule Spools' Thread Tags integration uses).
// The queue state is ONE typed `listLrqs` rpc read through the rpc-query hook
// (the same cross-plugin read the PR badges use; the plugin-scoped
// `plugins.callRpc` route proved unreliable from the app, which silently
// emptied every bucket). Every LRQ write publishes the "lrq-changed" realtime
// channel, which refreshes the read, and a reconnect reconciles anything
// missed while offline. Every failure degrades to "no buckets" — the view
// shows the Non-LRQ bucket alone, never a crash or a spinner.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  experimental_useRpcQuery,
  useRealtime,
  useRealtimeConnectionState,
} from "@get-bb/plugin-sdk/app";
import { defineRpcContract } from "@get-bb/plugin-sdk";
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

/* — The LRQ plugin's contract, minimally re-declared (the plugin's rpc shapes
     are its own; a drift reads as unavailable, never a crash) ————————————————— */

export const lrqSchema = z.object({
  id: z.string(),
  name: z.string(),
  color: z.string(),
  topPoolSize: z.number(),
  resource: z
    .object({ providerId: z.string(), model: z.string() })
    .nullable()
    .default({ providerId: "", model: "" }),
});

export const lrqSummarySchema = z.object({
  lrq: lrqSchema,
  queued: z.array(
    z.object({
      threadId: z.string(),
      title: z.string(),
      lrqId: z.string(),
      position: z.number().int(),
      queuedAt: z.number(),
      resolution: z.enum(["done", "failed"]).nullable(),
    }),
  ),
});

/** The part of the LRQ plugin's rpc this sidebar reads: the roster with its
 *  queues, in one call. Declared as a real contract so the typed rpc-query
 *  hook (the proven cross-plugin read — the PR badges use the same shape)
 *  can carry it. */
export const lrqRpcContract = defineRpcContract({
  listLrqs: {
    input: z.null(),
    output: z.object({ lrqs: z.array(lrqSummarySchema) }),
  },
});

/** Minimal sdk surface the availability probe needs (tests stub just this). */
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
}

export interface UseLrqQueueStateResult {
  /** Every configured LRQ, ordered by createdAt. */
  buckets: readonly LrqBucket[];
  bucketById: ReadonlyMap<string, LrqBucket>;
  /** threadId → position across every bucket; parked threads only. */
  positionsByThread: ReadonlyMap<string, LrqRowInfo>;
  /** One parked thread's position (the row marker), or null. */
  infoFor(threadId: string): LrqRowInfo | null;
}

const EMPTY_INFO: LrqRowInfo | null = null;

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
 * The queue state for Group By LRQ: the LRQ roster (names, colors, resource)
 * and every parked thread's position, in one typed `listLrqs` read through
 * the rpc-query hook. The read runs only while the plugin is live AND the
 * view is Group By LRQ; it refreshes on the LRQ channel, on reconnect, and
 * on the hook's own offline recovery. Every failure degrades to "no buckets":
 * the view shows the Non-LRQ bucket alone.
 */
export function useLrqQueueState(
  available: boolean | null,
  grouping: string,
): UseLrqQueueStateResult {
  const query = experimental_useRpcQuery({
    pluginId: LRQ_PLUGIN_ID,
    contract: lrqRpcContract,
    method: "listLrqs",
    input: null,
    enabled: available === true && grouping === "lrq",
  });
  const { refetch } = query;

  useRealtime(LRQ_CHANNEL, () => void refetch());
  const connection = useRealtimeConnectionState();
  const previous = useRef(connection);
  useEffect(() => {
    if (connection === "connected" && previous.current !== "connected") {
      void refetch();
    }
    previous.current = connection;
  }, [connection, refetch]);

  // Grouping-away suspends the state: nothing renders these buckets, and the
  // read itself stays disabled above.
  const entries = useMemo(() => {
    if (grouping !== "lrq") return [];
    return query.data?.lrqs ?? [];
  }, [query.data, grouping]);

  const buckets = useMemo(
    () =>
      entries.map((entry) => ({
        bucket: {
          id: entry.lrq.id,
          name: entry.lrq.name,
          color: entry.lrq.color || null,
          resource:
            entry.lrq.resource && entry.lrq.resource.model
              ? `${entry.lrq.resource.providerId}/${entry.lrq.resource.model}`
              : null,
          topPoolSize: entry.lrq.topPoolSize,
        },
        // Unresolved entries (the thread is filtered out or gone) simply
        // do not render; a parked-but-hidden thread still shows in its
        // bucket only when the row survives the current filter.
        positions: new Map(
          entry.queued
            .map((queued) => ({
              threadId: queued.threadId,
              info: {
                lrqId: entry.lrq.id,
                index: queued.position,
                topPool: queued.position < entry.lrq.topPoolSize,
              },
            }))
            .map(({ threadId, info }) => [threadId, info] as const),
        ),
      })),
    [entries],
  );

  const bucketById = useMemo(
    () => new Map(buckets.map((entry) => [entry.bucket.id, entry.bucket])),
    [buckets],
  );
  const byThread = useMemo(() => {
    const map = new Map<string, LrqRowInfo>();
    for (const entry of buckets) {
      for (const [threadId, info] of entry.positions) map.set(threadId, info);
    }
    return map;
  }, [buckets]);

  const infoFor = useCallback(
    (threadId: string) => byThread.get(threadId) ?? EMPTY_INFO,
    [byThread],
  );

  return {
    buckets: buckets.map((entry) => entry.bucket),
    bucketById,
    /** threadId → position over ALL buckets (the grouping derives the rows). */
    positionsByThread: byThread,
    infoFor,
  };
}