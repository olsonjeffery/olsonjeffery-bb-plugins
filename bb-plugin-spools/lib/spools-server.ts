// Spool pills — the composer's @-mention provider, the message.dispatch hook
// that consumes them, and the one rpc the sidebar's "New thread in this
// Env./Spool" button reads.
//
// A pill is this plugin's own composer mention (`provider: "spool"`):
//
//   item id "s:<spoolId>"   an existing spool — the pill resolves to agent
//                           context naming the spool; resolve throws (which
//                           blocks the send with a visible error) when the
//                           spool is gone.
//   item id "new:<name>"    the "Create a New Spool" pick — the pill names a
//                           spool that does not exist yet; the dispatch hook
//                           creates it the moment the message is admitted.
//
// Consumption is server-side and unconditional about HOW the message reaches
// the provider: a thread's first message, a follow-up, a steer, a queued row
// draining — every dispatch passes the `message.dispatch` hook, and the hook
// files the target thread into the pill's spool (moving it out of any other).
// The pill itself stays part of the sent message; a re-attempt re-files the
// same spool, which is a no-op, so the handler stays idempotent.
//
// Tag definitions have their analogue in Thread Tags; here the pill is the
// only write path a message carries, and everything degrades to "proceed"
// when the draft holds no pill.
import { z } from "zod";
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import {
  SPOOLS_CHANNEL,
  SPOOL_META_KEYS,
  newSpoolId,
} from "../components/spooler/spoolStore";
import {
  SPOOL_CREATE_ROW_SUBTITLE,
  SPOOL_CREATE_ROW_TITLE,
  SPOOL_ITEM_PREFIX,
  SPOOL_NEW_PREFIX,
  SPOOL_NEW_DEFAULT_NAME,
  SPOOL_NAME_MAX,
  normalizeSpoolItemId,
  spoolItemIdForName,
  spoolNameFromItemId,
} from "./spool-pill-ids";

/** One member row as the pill logic needs it. */
export interface ServerSpoolMember {
  threadId: string;
  /** Thread display title at read time (lead fallback). */
  title: string | null;
  joined: number;
  lead: boolean;
  /** The member's raw spool metadata (spoolTitle lives here). */
  meta: Record<string, unknown>;
}

/** A spool as the pill logic and the mention search need it. */
export interface ServerSpool {
  id: string;
  title: string;
  leadThreadId: string | null;
  customTitle: string | null;
  members: ServerSpoolMember[];
}

export interface SpoolIndex {
  spools: ServerSpool[];
  /** Current membership for any thread (null when unspooled): the spool id
   *  plus the member row as this index sees it. */
  membershipOf(
    threadId: string,
  ): { spoolId: string; member: ServerSpoolMember } | null;
  threadTitle(threadId: string): string | null;
}

/** One text block's wire mentions, duck-typed: the hook's blocks are
 *  core-owned runtime values (mirrors the Personas plugin's reader). The
 *  mention resource sits under `resource`. */
interface WireTextBlock {
  type?: unknown;
  mentions?: readonly { resource?: unknown }[] | undefined;
}

interface BlockMention {
  kind?: string;
  pluginId?: string;
  itemId?: string;
  label?: string;
}

/** First spool pill in a dispatch's prompt blocks, or null. The wire shape
 *  mirrors the Personas plugin's reader: the mention resource sits under
 *  `resource`, and its itemId is provider-namespaced on the wire. */
export function firstSpoolPill(
  pluginId: string,
  blocks: readonly unknown[],
): { itemId: string; label: string | null } | null {
  for (const block of blocks) {
    if (!block || typeof block !== "object") continue;
    const record = block as Record<string, unknown>;
    if (record["type"] !== "text") continue;
    const mentions = (record as WireTextBlock).mentions ?? [];
    for (const mention of mentions) {
      if (!mention || typeof mention !== "object") continue;
      const resource = mention.resource as BlockMention | undefined;
      if (!resource || typeof resource !== "object") continue;
      if (resource.kind !== "plugin" || resource.pluginId !== pluginId) continue;
      if (typeof resource.itemId !== "string" || resource.itemId.length === 0) {
        continue;
      }
      const raw = normalizeSpoolItemId(resource.itemId);
      if (!raw.startsWith(SPOOL_ITEM_PREFIX) && !raw.startsWith(SPOOL_NEW_PREFIX)) {
        continue;
      }
      return {
        itemId: raw,
        label: typeof resource.label === "string" ? resource.label : null,
      };
    }
  }
  return null;
}

/** The metadata write one thread needs, mirroring the frontend's shapes. */
export interface SpoolMetadataWrite {
  threadId: string;
  set?: Record<string, unknown>;
  remove?: string[];
}

export type SpoolPillDecision =
  | { action: "proceed"; writes: readonly SpoolMetadataWrite[] }
  | { action: "reject"; message: string };

/**
 * Resolve one pill into the metadata writes that file `threadId` into its
 * spool — creating the spool for the "new" pick — or the rejection that
 * blocks the send. Pure: the caller owns the fresh index, the thread's
 * current membership and the clock.
 */
export function consumeSpoolPill(args: {
  itemId: string;
  label: string | null;
  threadId: string;
  index: SpoolIndex;
  addPosition: "top" | "bottom";
  now: number;
}): SpoolPillDecision {
  const { itemId, label, threadId, index, addPosition, now } = args;
  const joined = addPosition === "top" ? -now : now;

  const leaveCurrent = (): SpoolMetadataWrite[] => {
    const current = index.membershipOf(threadId);
    if (!current) return [];
    const spool = index.spools.find((s) => s.id === current.spoolId);
    const writes: SpoolMetadataWrite[] = [
      { threadId, remove: [...SPOOL_META_KEYS] },
    ];
    // Lead migration: the leaving thread carried the card's Top flag (and
    // possibly the frozen title); promote the next-oldest remaining member.
    if (current.member.lead && spool) {
      const next = spool.members.find((m) => m.threadId !== threadId);
      if (next) {
        const customTitle =
          typeof next.meta["spoolTitle"] === "string" &&
          (next.meta["spoolTitle"] as string).trim()
            ? (next.meta["spoolTitle"] as string).trim()
            : null;
        const set: Record<string, unknown> = { spoolLead: true };
        if (customTitle) set["spoolTitle"] = customTitle;
        writes.push({ threadId: next.threadId, set });
      }
    }
    return writes;
  };

  const joinExisting = (spool: ServerSpool): SpoolMetadataWrite[] => [
    ...leaveCurrent(),
    {
      threadId,
      set: { spool: spool.id, spoolJoined: joined, spoolLead: false },
      remove: ["spoolTitle"],
    },
  ];

  if (itemId.startsWith(SPOOL_ITEM_PREFIX)) {
    const spoolId = itemId.slice(SPOOL_ITEM_PREFIX.length);
    const spool = index.spools.find((s) => s.id === spoolId);
    if (!spool) {
      return {
        action: "reject",
        message:
          "This message's spool pill names a spool that no longer exists — remove the pill (or pick a spool again from the @ menu) and resend.",
      };
    }
    const current = index.membershipOf(threadId);
    if (current && current.spoolId === spool.id) {
      return { action: "proceed", writes: [] };
    }
    return { action: "proceed", writes: joinExisting(spool) };
  }

  if (itemId.startsWith(SPOOL_NEW_PREFIX)) {
    const name = spoolNameFromItemId(itemId)?.trim() ?? "";
    if (!name) {
      return {
        action: "reject",
        message:
          "This message's spool pill carries no spool name — pick the spool again from the @ menu and resend.",
      };
    }
    if (name.length > SPOOL_NAME_MAX) {
      return {
        action: "reject",
        message: `The spool pill's name is over ${SPOOL_NAME_MAX} characters — re-pick a shorter name from the @ menu and resend.`,
      };
    }
    const existing = index.spools.find(
      (s) => s.title.toLowerCase() === name.toLowerCase(),
    );
    if (existing) {
      const current = index.membershipOf(threadId);
      if (current && current.spoolId === existing.id) {
        return { action: "proceed", writes: [] };
      }
      return { action: "proceed", writes: joinExisting(existing) };
    }
    return {
      action: "proceed",
      writes: [
        ...leaveCurrent(),
        {
          threadId,
          set: {
            spool: newSpoolId(),
            spoolJoined: joined,
            spoolLead: true,
            spoolTitle: name,
          },
        },
      ],
    };
  }

  return { action: "proceed", writes: [] };
}

/* ————————————————————————————————————————————————————————————————
   Server wiring: the spool index read, the mention provider, the dispatch
   hook and the rpc the sidebar's button reads.
   ———————————————————————————————————————————————————————————————— */

const PAGE = 200;

interface ListRow {
  id: string;
  title?: string | null;
  titleFallback?: string | null;
}

async function listThreads(bb: BbPluginApi): Promise<ListRow[]> {
  const byId = new Map<string, ListRow>();
  for (const archived of [false, true] as const) {
    for (let offset = 0; ; offset += PAGE) {
      // threads.list answers with the rows THEMSELVES (an array), not a
      // { threads } envelope — the shape Personas' listChats also reads.
      const rows = (await bb.sdk.threads.list({
        archived,
        includeHidden: true,
        limit: PAGE,
        offset,
      })) as unknown as ListRow[];
      for (const row of rows) {
        if (!byId.has(row.id)) byId.set(row.id, row);
      }
      if (rows.length < PAGE) break;
    }
  }
  return [...byId.values()];
}

async function readMetadata(
  bb: BbPluginApi,
  threadIds: readonly string[],
): Promise<Map<string, Record<string, unknown>>> {
  const meta = new Map<string, Record<string, unknown>>();
  for (let i = 0; i < threadIds.length; i += PAGE) {
    const response = (await bb.sdk.threads.experimental_listPluginMetadata({
      threadIds: threadIds.slice(i, i + PAGE),
    })) as unknown as {
      threads?: readonly { threadId: string; metadata?: Record<string, unknown> }[];
    };
    for (const row of response.threads ?? []) {
      meta.set(row.threadId, row.metadata ?? {});
    }
  }
  return meta;
}

function threadDisplayTitle(row: ListRow | undefined): string | null {
  if (!row) return null;
  const title = (row.titleFallback ?? row.title ?? "").trim();
  return title || null;
}

/** Derive the spool index from the live thread list and this plugin's
 *  metadata. A spool exists only where a LIVE thread carries the metadata. */
export async function readSpoolIndex(bb: BbPluginApi): Promise<SpoolIndex> {
  const threads = await listThreads(bb);
  const meta = await readMetadata(
    bb,
    threads.map((thread) => thread.id),
  );
  const threadById = new Map(threads.map((thread) => [thread.id, thread]));

  interface Group {
    members: ServerSpoolMember[];
  }
  const groups = new Map<string, Group>();
  for (const thread of threads) {
    const memberMeta = meta.get(thread.id) ?? {};
    const spoolId = memberMeta["spool"];
    if (typeof spoolId !== "string" || !spoolId) continue;
    const group = groups.get(spoolId) ?? { members: [] };
    group.members.push({
      threadId: thread.id,
      title: threadDisplayTitle(thread),
      joined: typeof memberMeta["spoolJoined"] === "number"
        ? (memberMeta["spoolJoined"] as number)
        : 0,
      lead: memberMeta["spoolLead"] === true,
      meta: memberMeta,
    });
    groups.set(spoolId, group);
  }

  const spools: ServerSpool[] = [];
  for (const [spoolId, group] of groups) {
    if (group.members.length === 0) continue;
    group.members.sort((a, b) =>
      a.joined !== b.joined ? a.joined - b.joined : a.threadId.localeCompare(b.threadId),
    );
    const lead =
      group.members.find((member) => member.lead) ?? group.members[0];
    const customTitle =
      typeof lead.meta["spoolTitle"] === "string" &&
      (lead.meta["spoolTitle"] as string).trim()
        ? (lead.meta["spoolTitle"] as string).trim()
        : null;
    const title =
      customTitle ??
      (lead.title ? `Spool: ${lead.title}` : "Spool");
    spools.push({
      id: spoolId,
      title,
      leadThreadId: lead.threadId,
      customTitle,
      members: group.members,
    });
  }
  spools.sort((a, b) => a.title.localeCompare(b.title));

  return {
    spools,
    membershipOf(threadId) {
      const memberMeta = meta.get(threadId);
      const spoolId = memberMeta?.["spool"];
      if (typeof spoolId !== "string") return null;
      const spool = spools.find((s) => s.id === spoolId);
      const member = spool?.members.find((m) => m.threadId === threadId);
      if (!spool || !member) return null;
      return { spoolId: spool.id, member };
    },
    threadTitle(threadId) {
      return threadDisplayTitle(threadById.get(threadId));
    },
  };
}

/** rpc the sidebar's "New thread in this Env./Spool" button reads, and the
 *  Outcomes plugin's assignSameSpool spawn-continuity helper writes through. */
export const spoolServerRpc = defineRpcContract({
  spool_for_thread: {
    input: z.object({ threadId: z.string().min(1) }).strip(),
    output: z
      .object({ spoolId: z.string(), title: z.string() })
      .nullable(),
  },
  /**
   * File a thread into the spool its `sourceThreadId` belongs to (the
   * Outcomes plugin's assignSameSpool helper reads the source's membership
   * with this and files the spawned thread with it). Returns the spool, or
   * null when the source thread is unspooled. `sourceThreadId` and
   * `threadId` may be the same thread (an idempotent no-op).
   */
  spool_join_same_as: {
    input: z
      .object({ threadId: z.string().min(1), sourceThreadId: z.string().min(1) })
      .strip(),
    output: z
      .object({ spoolId: z.string(), title: z.string() })
      .nullable(),
  },
});

export interface SpoolsServerOptions {
  addPosition: () => Promise<"top" | "bottom">;
}

/** Register the mention provider, the dispatch hook and the rpc. */
export function registerSpoolPills(bb: BbPluginApi, options: SpoolsServerOptions): void {
  // Mention search runs as the user types; a short TTL keeps a burst of
  // keystrokes from paging the thread list every call. The hook never caches.
  let cache: { at: number; index: SpoolIndex } | null = null;
  const searchIndex = async (): Promise<SpoolIndex> => {
    if (cache && Date.now() - cache.at < 750) return cache.index;
    const index = await readSpoolIndex(bb);
    cache = { at: Date.now(), index };
    return index;
  };

  bb.ui.registerMentionProvider({
    id: "spool",
    label: "Spools",
    search: async (ctx) => {
      const index = await searchIndex();
      const query = ctx.query.trim();
      const lower = query.toLowerCase();
      const items = index.spools
        .filter((spool) => !lower || spool.title.toLowerCase().includes(lower))
        .slice(0, 8)
        .map((spool) => ({
          id: `${SPOOL_ITEM_PREFIX}${spool.id}`,
          title: spool.title,
          subtitle: `${spool.members.length} thread${spool.members.length === 1 ? "" : "s"}`,
        }));
      const exact = lower
        ? index.spools.some((spool) => spool.title.toLowerCase() === lower)
        : false;
      if (!exact) {
        const name = (query || SPOOL_NEW_DEFAULT_NAME).slice(0, SPOOL_NAME_MAX);
        // The row's text is query-free so the host's match ranking (exact >
        // prefix > substring > none over the title) always leaves it strictly
        // last — the row the up-arrow wrap from the search input reaches
        // first. The promised name rides the item id; the composer pill is
        // re-labelled to it frontend-side (SpoolComposerPill).
        items.push({
          id: spoolItemIdForName(name),
          title: SPOOL_CREATE_ROW_TITLE,
          subtitle: SPOOL_CREATE_ROW_SUBTITLE,
        });
      }
      return items;
    },
    resolve: async (itemId) => {
      const raw = normalizeSpoolItemId(itemId);
      if (raw.startsWith(SPOOL_ITEM_PREFIX)) {
        const spoolId = raw.slice(SPOOL_ITEM_PREFIX.length);
        const index = await readSpoolIndex(bb);
        const spool = index.spools.find((s) => s.id === spoolId);
        if (!spool) {
          throw new Error(
            "That spool no longer exists — pick it again from the @ menu.",
          );
        }
        return {
          context: `Spools plugin: this thread lives in spool "${spool.title}" (spool id ${spool.id}). Manage spools from the sidebar.`,
        };
      }
      if (raw.startsWith(SPOOL_NEW_PREFIX)) {
        const name = spoolNameFromItemId(raw)?.trim() ?? "";
        if (!name) {
          throw new Error(
            "That spool pill carries no spool name — pick it again from the @ menu.",
          );
        }
        if (name.length > SPOOL_NAME_MAX) {
          throw new Error(
            `Spool names are capped at ${SPOOL_NAME_MAX} characters — pick a shorter name.`,
          );
        }
        return {
          context: `Spools plugin: when this message is sent, the thread is filed in a new spool named "${name}".`,
        };
      }
      throw new Error("Unknown Spools pill — remove it from the message.");
    },
  });

  // THE admission checkpoint: consume the pill exactly when the message is
  // dispatched — a thread's first message, a follow-up, a steer, a drained
  // queued row — and file the target thread into the pill's spool. Re-attempts
  // re-run the handler; re-filing the same spool writes nothing.
  bb.experimental_hooks.on("message.dispatch", async (context) => {
    const pill = firstSpoolPill(bb.pluginId, context.input.blocks);
    if (!pill) return { action: "proceed" };
    try {
      const index = await readSpoolIndex(bb);
      const decision = consumeSpoolPill({
        itemId: pill.itemId,
        label: pill.label,
        threadId: context.thread.id,
        index,
        addPosition: await options.addPosition(),
        now: Date.now(),
      });
      if (decision.action === "reject") return decision;
      for (const write of decision.writes) {
        await bb.sdk.threads.updatePluginMetadata({
          threadId: write.threadId,
          set: write.set as never,
          remove: write.remove,
        });
      }
      if (decision.writes.length > 0) {
        // Open sidebars refetch on the channel; the pills themselves live in
        // the sent message, so nothing needs un-tagging.
        bb.realtime.publish(SPOOLS_CHANNEL, {});
        bb.log.info(
          `spool pill consumed: thread ${context.thread.id}, ${decision.writes.length} write(s)`,
        );
      }
      return { action: "proceed" };
    } catch (cause) {
      // Fail-closed is core's default for throwing hooks; a transient read
      // failure must not silently skip the filing. Surface it and proceed —
      // the message still sends, and a retry re-runs the pass.
      bb.log.warn(`spool pill consumption failed: ${String(cause)}`);
      return { action: "proceed" };
    }
  });

  bb.rpc.register(spoolServerRpc, {
    spool_for_thread: async ({ threadId }) => {
      const index = await readSpoolIndex(bb);
      const membership = index.membershipOf(threadId);
      if (!membership) return null;
      const spool = index.spools.find((s) => s.id === membership.spoolId);
      if (!spool) return null;
      return { spoolId: spool.id, title: spool.title };
    },

    spool_join_same_as: async ({ threadId, sourceThreadId }) => {
      const index = await readSpoolIndex(bb);
      const membership = index.membershipOf(sourceThreadId);
      if (!membership) return null;
      const spool = index.spools.find((s) => s.id === membership.spoolId);
      if (!spool) return null;
      // Already a member of this very spool: a no-op, matching the pill
      // handler's idempotence.
      const current = index.membershipOf(threadId);
      if (current && current.spoolId === spool.id) {
        return { spoolId: spool.id, title: spool.title };
      }
      // Mirror the dispatch hook's join write: land at the configured
      // roster end, as a non-lead member, carrying no frozen title.
      await bb.sdk.threads.updatePluginMetadata({
        threadId,
        set: {
          spool: spool.id,
          spoolJoined: (await options.addPosition()) === "top" ? -Date.now() : Date.now(),
          spoolLead: false,
        } as never,
        remove: ["spoolTitle"],
      });
      bb.realtime.publish(SPOOLS_CHANNEL, {});
      bb.log.info(
        `spool_join_same_as: thread ${threadId} filed into spool ${spool.id} (source ${sourceThreadId})`,
      );
      return { spoolId: spool.id, title: spool.title };
    },
  });
}
