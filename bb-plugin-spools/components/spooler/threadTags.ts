// Thread Tags integration (VladPolet's bb-plugin-thread-tags).
//
// The other plugin owns ONE configurable tag set (an emoji or short label on
// a colored badge, up to one tag per thread). Spools is a reader: the sidebar
// rides its tags on the row summary box, the details panel and the spool
// cards' title-bar rollup — it never writes assignments. Everything degrades
// quietly when the plugin is absent: no badges, no extra requests beyond one
// failed availability probe.
import { z } from "zod";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRealtime, useRealtimeConnectionState } from "@get-bb/plugin-sdk/app";

/** The other plugin's installed id ("thread-tags"). */
export const THREAD_TAGS_PLUGIN_ID = "thread-tags";

/**
 * Where Thread Tags rides when it is missing — the one-click install inside
 * the Plugin health settings card hands this same source to bb's installer
 * (mirroring what the Personas settings page exposes for this plugin).
 */
export const THREAD_TAGS_PLUGIN_SOURCE =
  "git:https://github.com/VladPolet/bb-plugin-thread-tags.git@semver:^0.1.0";

/** The bare fallback the one-click install retries with when bb rejects the
 *  range-suffixed git source. */
export const THREAD_TAGS_PLUGIN_URL = "https://github.com/VladPolet/bb-plugin-thread-tags";

/** The other plugin's realtime channel; every write publishes here. */
export const THREAD_TAGS_CHANNEL = "tags-changed";

/** bb's own publish when the installed-plugin set changes. */
export const PLUGINS_CHANGED_CHANNEL = "plugins-changed";

/**
 * Statuses where an installed plugin row counts as usable — the same rule
 * the Personas plugin-health read applies: not disabled, not missing, not a
 * hard failure, not still starting. Unknown statuses read available, so a
 * future bb status name must not silently blank every badge.
 */
const UNAVAILABLE_PLUGIN_STATUSES = new Set([
  "disabled",
  "missing",
  "error",
  "incompatible",
  "starting",
]);

/** Distinct tags a spool's title bar shows before the "+N" overflow chip. */
export const TAG_ROLLUP_LIMIT = 4;

/** One configured tag, exactly the shape thread-tags serves. */
export interface TagInfo {
  id: string;
  label: string;
  color: string;
}

/** The other plugin's state_get contract, minimally read. */
export interface TagState {
  tags: TagInfo[];
  /** threadId → tagId. */
  assignments: Record<string, string>;
}

export const stateSchema = z.object({
  tags: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      color: z.string(),
    }).strip(),
  ),
  // assignments: thread id → tag id (values may name tags that no longer
  // exist; every consumer resolves through `tags` and skips unknown ids).
  assignments: z.record(z.string(), z.string()),
}).strip();

export const ThreadTagsStateOutput = stateSchema;

/**
 * The thread's one tag, or null. Assignments pointing at deleted tag ids
 * resolve to null — the other plugin already prunes them, and a stale row
 * between publishes must not paint a badge it cannot back.
 */
export function tagForThread(state: TagState, threadId: string): TagInfo | null {
  const id = state.assignments[threadId];
  if (typeof id !== "string") return null;
  return state.tags.find((tag) => tag.id === id) ?? null;
}

/** Minimal thread shape the rollup reads (PluginSidebarThread rows). */
export interface RollupThread {
  id: string;
}

/**
 * Alphabetical order for a displayed tag run — the one order two spools
 * (or threads) wearing the same tags must agree on. Text labels compare
 * case-insensitively; emoji case-fold to themselves, so the tiebreak's
 * plain codepoint comparison decides (👀 U+1F440 ahead of 🔥 U+1F525).
 */
function compareTags(a: TagInfo, b: TagInfo): number {
  const al = a.label.toLowerCase();
  const bl = b.label.toLowerCase();
  if (al !== bl) return al < bl ? -1 : 1;
  if (a.label !== b.label) return a.label < b.label ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export interface RolledUpTag {
  tag: TagInfo;
  /** Threads in the group wearing this tag. */
  wornBy: number;
}

/**
 * Roll up every group member's tag into one deduped, alphabetically
 * ordered list. The order is a function of the tag set alone — nothing
 * about the wearers — so the same tags always read the same. Stale
 * assignments and untagged members contribute nothing.
 */
export function rollupThreadTags(
  state: TagState | null,
  members: readonly RollupThread[],
): RolledUpTag[] {
  if (!state) return [];
  const rolled = new Map<string, RolledUpTag>();
  for (const thread of members) {
    const tag = tagForThread(state, thread.id);
    if (!tag) continue;
    const entry = rolled.get(tag.id);
    if (entry) {
      entry.wornBy += 1;
    } else {
      rolled.set(tag.id, { tag, wornBy: 1 });
    }
  }
  return [...rolled.values()].sort((a, b) => compareTags(a.tag, b.tag));
}

/** Minimal sdk surface this hook needs (tests stub just these). */
export interface TagsSdkClient {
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
}



export interface PluginRow {
  id: string;
  enabled: boolean;
  status: string;
  version?: string;
}

/** One settings-page health readout for the Thread Tags plugin. */
export interface ThreadTagsHealth {
  installed: boolean;
  enabled: boolean;
  status: string | null;
  version: string | null;
  /** Installed, enabled, and not in a hard-failure status. */
  available: boolean;
}

/**
 * The settings card's health readout from one fresh installed-plugin list
 * (the same rule the availability probe uses). An absent row reads "not
 * installed"; the UI decides which of that and "disabled" gets an action.
 */
export function threadTagsHealthOf(
  plugins: readonly PluginRow[],
): ThreadTagsHealth {
  const row = plugins.find((plugin) => plugin.id === THREAD_TAGS_PLUGIN_ID);
  return {
    installed: row !== undefined,
    enabled: row?.enabled ?? false,
    status: row?.status ?? null,
    version: row?.version ?? null,
    available:
      row !== undefined &&
      row.enabled &&
      !UNAVAILABLE_PLUGIN_STATUSES.has(row.status),
  };
}

/** The settings card's detail line: state + version, Personas' wording. */
export function threadTagsHealthDetail(tool: ThreadTagsHealth): string {
  if (!tool.installed) return "Not installed";
  if (!tool.enabled) return "Installed — disabled";
  const status =
    tool.status === null
      ? "Installed"
      : tool.status === "running"
        ? "Running"
        : `Installed — ${tool.status}`;
  return tool.version === null ? status : `${status} · v${tool.version}`;
}

export interface UseThreadTagsResult {
  status: "idle" | "loading" | "ready";
  /** null while the plugin is absent or its state has not read. */
  state: TagState | null;
  /** Thread Tags is installed, enabled, and its state has resolved. */
  available: boolean;
  /** Per-thread tag lookup; empty while unavailable. */
  tagFor(threadId: string): TagInfo | null;
}

/**
 * How long after the list's thread composition changes the delayed tag
 * re-read waits: a new thread's tag is typically assigned a beat AFTER the
 * thread exists (the Personas pill dispatch tags the fresh thread through
 * thread-tags' RPC the moment it binds), so the row paints before the
 * badge's data is there — and until the next tags-changed fires, nothing
 * else tells this hook to look again.
 */
const ARRIVAL_REFRESH_DELAY_MS = 3_000;

/**
 * The tag state's poll floor while the sidebar shows — the same pattern as
 * the Group By LRQ view's live floor. THE REASON IT EXISTS: bb's realtime
 * channels are PLUGIN-SCOPED — `useRealtime` delivers only the listening
 * plugin's own publishes, so thread-tags' `tags-changed` (fired by every
 * write, including Personas' auto-assignment) is INVISIBLE here by design;
 * the cross-plugin signals this hook can actually receive are none. The
 * poll is the only live update path that works across plugins; a poll is a
 * poll, so it never fires faster than the floor.
 */
const TAG_POLL_FLOOR_MS = 15_000;

/**
 * Reads the other plugin's tag state for the sidebar's badges. Refreshes: on
 * mount, on thread-tags' `tags-changed` signal, on the app reconnecting
 * (missed signals), on bb's `plugins-changed` (install/enable while the list
 * is open), and — when `watchThreadIds` is given — a few seconds after the
 * list's thread COMPOSITION changes (a thread was created, archived or
 * deleted), catching tags assigned just after a new thread's arrival.
 * Every failure degrades to "unavailable" — the list never holds a
 * spinner or state for the badges it cannot read.
 */
export function useThreadTags(
  sdk: TagsSdkClient | null,
  watchThreadIds?: readonly string[],
): UseThreadTagsResult {
  const [state, setState] = useState<TagState | null>(null);
  const [status, setStatus] = useState<UseThreadTagsResult["status"]>("idle");

  const refresh = useMemo(
    () =>
      async () => {
        if (!sdk?.plugins) return;
        setStatus((s) => (s === "ready" ? s : "loading"));
        let next: TagState | null = null;
        try {
          const listed = await sdk.plugins.list();
          const row = listed.plugins.find(
            (plugin) => plugin.id === THREAD_TAGS_PLUGIN_ID,
          );
          if (
            row &&
            row.enabled &&
            !UNAVAILABLE_PLUGIN_STATUSES.has(row.status)
          ) {
            next = stateSchema.parse(
              await sdk.plugins.callRpc({
                pluginId: THREAD_TAGS_PLUGIN_ID,
                method: "state_get",
                input: null,
                outputSchema: stateSchema,
              }),
            );
          }
        } catch {
          // Availability probe or read failed: degrade to unavailable so an
          // enabled-then-broken plugin never stale-paints.
          next = null;
        }
        setState(next);
        setStatus("ready");
      },
    [sdk],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Missed or quiet writes arrive through the shared realtime connection.
  useRealtime(THREAD_TAGS_CHANNEL, () => void refresh());
  useRealtime(PLUGINS_CHANGED_CHANNEL, () => void refresh());
  // The arrival re-read: when the list's thread composition changes, look
  // again a few seconds later for tags assigned just after the new thread
  // appeared. Debounced (a burst of creations costs one read) and keyed on
  // the ids' SIGNATURE, so status churn on existing threads never triggers
  // it — only a created/archived/deleted thread does. The first observation
  // (mount) is skipped: the mount refresh above already covers it.
  const idsSignature = (watchThreadIds ?? []).join(",");
  const seenIdsSignatureRef = useRef<string | null>(null);
  const arrivalTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (watchThreadIds === undefined) return;
    const previous = seenIdsSignatureRef.current;
    seenIdsSignatureRef.current = idsSignature;
    if (previous === null || previous === idsSignature) return;
    if (arrivalTimerRef.current !== null) clearTimeout(arrivalTimerRef.current);
    arrivalTimerRef.current = setTimeout(() => {
      arrivalTimerRef.current = null;
      void refresh();
    }, ARRIVAL_REFRESH_DELAY_MS);
    return () => {
      if (arrivalTimerRef.current !== null) {
        clearTimeout(arrivalTimerRef.current);
        arrivalTimerRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idsSignature, refresh]);
  // The poll floor: cross-plugin realtime signals cannot arrive here
  // (plugin-scoped channels — see TAG_POLL_FLOOR_MS), so while the sidebar
  // shows, the tag state re-reads on a steady floor and every write thread-
  // tags didn't tell us about settles within one tick.
  useEffect(() => {
    const timer = setInterval(() => void refresh(), TAG_POLL_FLOOR_MS);
    return () => clearInterval(timer);
  }, [refresh]);
  const connection = useRealtimeConnectionState();
  useEffect(() => {
    // The first transition is "connecting" → "connected": reconcile once so
    // an instance-wide signal missed while offline still lands.
    if (connection === "connected") void refresh();
  }, [connection, refresh]);

  const lookup = useMemo(() => {
    if (!state) return new Map<string, TagInfo>();
    const byThreadId = new Map<string, TagInfo>();
    for (const [threadId, tagId] of Object.entries(state.assignments)) {
      const tag = state.tags.find((candidate) => candidate.id === tagId);
      if (tag) byThreadId.set(threadId, tag);
    }
    return byThreadId;
  }, [state]);

  const tagFor = useCallback(
    (threadId: string): TagInfo | null => lookup.get(threadId) ?? null,
    [lookup],
  );

  return {
    status: status === "ready" && state !== null ? "ready" : status,
    state,
    available: state !== null,
    tagFor,
  };
}

/** The other plugin's `thread_set_tag` contract's output, minimally read. */
export const threadSetTagOutputSchema = z.object({
  tagId: z.string().nullable(),
}).strip();

/** The one write path: the thread's one tag, set (add), switched (edit), or
 *  cleared (remove) through the other plugin's `thread_set_tag` RPC. Tag
 *  definitions stay in Thread Tags' own settings; this only moves the
 *  assignment. The write publishes `tags-changed`, so every open client —
 *  Spools' own badges and rollups included — refreshes on the signal.
 *  Returns the tag id the thread wears after the write. */
export async function setThreadTagOn(
  sdk: TagsSdkClient,
  threadId: string,
  tagId: string | null,
): Promise<string | null> {
  return threadSetTagOutputSchema.parse(
    await sdk.plugins.callRpc({
      pluginId: THREAD_TAGS_PLUGIN_ID,
      method: "thread_set_tag",
      input: { threadId, tagId },
      outputSchema: threadSetTagOutputSchema,
    }),
  ).tagId;
}
