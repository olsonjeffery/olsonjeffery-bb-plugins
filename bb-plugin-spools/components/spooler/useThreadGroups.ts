import { useCallback, useMemo } from "react";
import type {
  PluginSidebarProject,
  PluginSidebarSection,
  PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import {
  TIME_GROUP_LABELS,
  TIME_GROUP_ORDER,
  activityTime,
  isLiveThread,
  isRunningThread,
  timeGroupFor,
} from "./time";
import type { Spool } from "./spoolStore";

/**
 * The spool payload a group carries when it renders as a stacked-card spool
 * entry (Group By Section only). `label` is the resolved title: the lead's
 * custom `spoolTitle` when one exists, derived "Spool: <lead>" otherwise.
 */
import { LRQ_NON_GROUP_ID } from "./useLrq";

export interface SpoolGroupData {
  id: string;
  label: string;
  customTitle: string | null;
  leadThreadId: string;
  /** Members in join order, limited to row-visible threads. */
  members: PluginSidebarThread[];
  /** The roster's top-level rows: members minus those nested under another
   *  member's family (they render inside it, with the working fold chevron).
   *  The hook always sets it; test literals may omit it. */
  rosterRows?: PluginSidebarThread[];
  /** Attention rollup over members. The card rides INSIDE a section bucket
   *  (no standalone entry anymore), so the section folds these into its own
   *  counts to keep header badges honest. */
  total: number;
  unread: number;
  live: number;
  needsUser: number;
  failed: number;
}

/** The fixed Active deck's group id (renders first, above Pinned + Inbox). */
export const ACTIVE_GROUP_ID = "active";

/** A rendered group of threads: a time bucket, a project, or a section. */
export interface ThreadGroup {
  id: string;
  label: string;
  icon: string;
  /** Root threads (children render nested beneath via `renderSubtree`). */
  roots: PluginSidebarThread[];
  /** Shown members including nested descendants. */
  total: number;
  /** Shown unread members including nested descendants. */
  unread: number;
  /** Number of executing threads in group, including background work. */
  live: number;
  /** Number of threads waiting for input in group. */
  needsUser: number;
  /** Number of failed threads in group. */
  failed: number;
  /** Set for project groups so rows can hide a redundant project chip. */
  projectId: string | null;
  /** Set for section groups: target of drag-to-organize moves. */
  sectionId: string | null;
  /** Set for LRQ buckets (Group By LRQ only): the LRQ the bucket shows. */
  lrqId?: string | null;
  /** The LRQ's color, for the bucket header's rail badge. */
  lrqColor?: string | null;
  /** The LRQ's resource line ("provider/model"), for the header. */
  lrqResource?: string | null;
  /** Spool entries anchored in this section (Group By Section only). Their
   *  cards render INSIDE the section fold, above its thread rows. (The old
   *  standalone `spool` field is retired — no more spool top-level entry.) */
  spools?: SpoolGroupData[];
}

interface SubtreeCounts {
  total: number;
  unread: number;
  live: number;
  needsUser: number;
  failed: number;
  kids: { id: string; title: string; dot: string | null }[];
}

function comparePinned(a: PluginSidebarThread, b: PluginSidebarThread): number {
  if (a.pinSortKey !== null || b.pinSortKey !== null) {
    if (a.pinSortKey === null) return 1;
    if (b.pinSortKey === null) return -1;
    if (a.pinSortKey !== b.pinSortKey) {
      return a.pinSortKey < b.pinSortKey ? -1 : 1;
    }
  }
  return (b.pinnedAt ?? b.updatedAt) - (a.pinnedAt ?? a.updatedAt);
}

export const UNFILED_GROUP_ID = "section:__unfiled__";

/** How long a recently archived thread stays on the Settled shelf. A shelf
 *  that keeps everything ever archived would be the archived view with extra
 *  steps; a day covers "I filed that this morning" and stays readable.
 *  (Same bound as Dockside's settled shelf.) Nothing ages out destructively:
 *  a thread past the window simply leaves the shelf and joins the rest of the
 *  archived lifecycle wherever that view shows it. */
export const SETTLED_WINDOW_MS = 24 * 60 * 60 * 1000;

/** The Settled threads bucket's group id (renders last in every grouping). */
export const SETTLED_GROUP_ID = "settled";

/** Whether a thread belongs on the Settled shelf at `now`. A settle stamped
 *  in the future — a clock that moved — is kept rather than hidden: losing a
 *  row the user just archived would be the worse failure. */
export function isSettledRow(
  thread: PluginSidebarThread,
  now: number,
): boolean {
  return (
    thread.isArchived &&
    thread.archivedAt !== null &&
    thread.archivedAt > now - SETTLED_WINDOW_MS
  );
}

const EMPTY_SPOOL_MAP: ReadonlyMap<string, string> = new Map();

/**
 * Everything the list shows, derived from the host's thread array: which rows
 * are visible (query + status, with ancestor context), how they nest, and how
 * they group. Pure derivation, so it can be tested without rendering.
 */
export function useThreadGroups(args: {
  threads: readonly PluginSidebarThread[];
  query: string;
  statusFilter: "all" | "live" | "waiting" | "failed" | "unread" | "pinned";
  grouping: "time" | "project" | "section" | "lrq";
  projectOrder: readonly string[];
  projects: readonly PluginSidebarProject[];
  sections: readonly PluginSidebarSection[];
  /** The LRQ plugin's queue state for this view (Group By LRQ only): every
   *  configured LRQ and every parked thread's position. */
  lrq?: {
    buckets: readonly {
      id: string;
      name: string;
      color: string | null;
      resource: string | null;
    }[];
    positionsByThread: ReadonlyMap<
      string,
      { lrqId: string; index: number; topPool: boolean }
    >;
  };
  now: number;
  /** Show the fixed Active deck above the section list (a setting). */
  activeDeck?: boolean;
  /** Spools resolved from per-thread plugin metadata (section view only). */
  spools?: readonly Spool[];
  /** threadId → spool id, from the same metadata fold as `spools`. */
  spoolIdByThreadId?: ReadonlyMap<string, string>;
}) {
  const {
    threads,
    query,
    statusFilter,
    grouping,
    projectOrder,
    projects,
    sections,
    lrq,
    now,
    activeDeck = false,
    spools = [],
    spoolIdByThreadId = EMPTY_SPOOL_MAP,
  } = args;

  const projectById = useMemo(
    () => new Map(projects.map((project) => [project.id, project])),
    [projects],
  );
  const sectionById = useMemo(
    () => new Map(sections.map((section) => [section.id, section])),
    [sections],
  );
  const projectNameFor = useCallback(
    (thread: PluginSidebarThread) =>
      projectById.get(thread.projectId)?.name ?? "Unknown project",
    [projectById],
  );

  // Candidate rows: the host's lifecycle set minus hidden helpers.
  const allRows = useMemo(
    () => threads.filter((thread) => !thread.isHidden),
    [threads],
  );
  const rowById = useMemo(
    () => new Map(allRows.map((thread) => [thread.id, thread])),
    [allRows],
  );
  // Effective parent links: only parents that are themselves rows, with any
  // cycle broken at the first member met. Without that, threads whose parents
  // point at each other would have no root and vanish from every grouping.
  const parentOf = useMemo(() => {
    const map = new Map<string, string>();
    for (const thread of allRows) {
      if (thread.parentThreadId && rowById.has(thread.parentThreadId)) {
        map.set(thread.id, thread.parentThreadId);
      }
    }
    for (const thread of allRows) {
      const seen = new Set<string>([thread.id]);
      let cursor = map.get(thread.id);
      while (cursor !== undefined) {
        if (cursor === thread.id) {
          map.delete(thread.id);
          break;
        }
        if (seen.has(cursor)) break;
        seen.add(cursor);
        cursor = map.get(cursor);
      }
    }
    return map;
  }, [allRows, rowById]);
  const childrenOf = useMemo(() => {
    const map = new Map<string, PluginSidebarThread[]>();
    for (const thread of allRows) {
      const parentId = parentOf.get(thread.id);
      if (parentId === undefined) continue;
      const list = map.get(parentId);
      if (list) list.push(thread);
      else map.set(parentId, [thread]);
    }
    return map;
  }, [allRows, parentOf]);

  const statusCounts = useMemo(() => {
    let live = 0;
    let waiting = 0;
    let failed = 0;
    let unread = 0;
    for (const thread of allRows) {
      if (isLiveThread(thread)) live += 1;
      if (
        thread.indicator === "waiting-for-input" ||
        thread.indicator === "queued-waiting"
      ) {
        waiting += 1;
      }
      if (
        thread.indicator === "unread-error" ||
        thread.indicator === "queued-failed"
      ) {
        failed += 1;
      }
      if (thread.isUnread) unread += 1;
    }
    return { live, waiting, failed, unread };
  }, [allRows]);

  // Query and status matching is bottom-up: a thread shows when it matches
  // or any descendant does, so matching children keep their ancestor context.
  const shownIds = useMemo(() => {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const matchesStatus = (thread: PluginSidebarThread) => {
      // `live` and `waiting` keep their stored ids; only their labels changed.
      if (statusFilter === "all") return true;
      if (statusFilter === "live") return isLiveThread(thread);
      if (statusFilter === "waiting") {
        return (
          thread.indicator === "waiting-for-input" ||
          thread.indicator === "queued-waiting"
        );
      }
      if (statusFilter === "failed") {
        return (
          thread.indicator === "unread-error" ||
          thread.indicator === "queued-failed"
        );
      }
      if (statusFilter === "unread") return thread.isUnread;
      if (statusFilter === "pinned") return thread.isPinned;
      return true;
    };
    if (tokens.length === 0 && statusFilter === "all") {
      return new Set(allRows.map((t) => t.id));
    }
    const matchesText = (thread: PluginSidebarThread) => {
      if (tokens.length === 0) return true;
      // Parenthesised deliberately: `.toLowerCase()` on the last template
      // literal alone left every earlier fragment case-sensitive.
      const haystack = [
        thread.displayTitle,
        projectNameFor(thread),
        thread.sectionId ? (sectionById.get(thread.sectionId)?.name ?? "") : "",
        thread.environment?.branchName ?? "",
        thread.environment?.name ?? "",
        thread.host?.name ?? "",
      ]
        .join("\n")
        .toLowerCase();
      return tokens.every((token) => haystack.includes(token));
    };
    const matchesSelf = (thread: PluginSidebarThread) =>
      matchesText(thread) && matchesStatus(thread);
    const shown = new Set<string>();
    const visit = (thread: PluginSidebarThread, depth: number): boolean => {
      const self = matchesSelf(thread);
      if (depth > 25) {
        if (self) shown.add(thread.id);
        return self;
      }
      let keep = self;
      for (const child of childrenOf.get(thread.id) ?? []) {
        if (visit(child, depth + 1)) keep = true;
      }
      if (keep) shown.add(thread.id);
      return keep;
    };
    for (const thread of allRows) {
      if (!parentOf.has(thread.id)) visit(thread, 0);
    }
    return shown;
  }, [allRows, parentOf, childrenOf, query, statusFilter, projectNameFor, sectionById]);

  // Roots: no visible parent (orphans whose parent is hidden or filtered
  // out promote to roots). Children always nest under theirs.
  const roots = useMemo(
    () =>
      allRows.filter(
        (thread) => !parentOf.has(thread.id) && shownIds.has(thread.id),
      ),
    [allRows, parentOf, shownIds],
  );

  const shownChildren = useMemo(() => {
    const map = new Map<string, PluginSidebarThread[]>();
    for (const [parentId, kids] of childrenOf) {
      const shown = kids
        .filter((kid) => shownIds.has(kid.id))
        .sort((a, b) => activityTime(b, now) - activityTime(a, now));
      if (shown.length > 0) map.set(parentId, shown);
    }
    return map;
  }, [childrenOf, shownIds, now]);

  // Child activity bubbles: a root groups/sorts by the freshest activity
  // in its shown subtree, so an active child floats its parent.
  const subtreeActivity = useMemo(() => {
    const cache = new Map<string, number>();
    return (root: PluginSidebarThread): number => {
      const cached = cache.get(root.id);
      if (cached !== undefined) return cached;
      let peak = activityTime(root, now);
      const walk = (id: string, depth: number) => {
        if (depth > 25) return;
        for (const child of shownChildren.get(id) ?? []) {
          peak = Math.max(peak, activityTime(child, now));
          walk(child.id, depth + 1);
        }
      };
      walk(root.id, 0);
      cache.set(root.id, peak);
      return peak;
    };
  }, [shownChildren, now]);

  // Cache each family's summary for this derived tree: sorting, headers and
  // repeated row renders share the same work. A filter/snapshot change resets it.
  const countSubtree = useMemo(() => {
    const cache = new Map<string, SubtreeCounts>();
    return (root: PluginSidebarThread): SubtreeCounts => {
      const cached = cache.get(root.id);
      if (cached) return cached;
      let total = 1;
      let unread = root.isUnread ? 1 : 0;
      let live = Number(isRunningThread(root));
      let needsUser = Number(root.indicator === "waiting-for-input");
      let failed = Number(
        root.indicator === "unread-error" ||
        root.indicator === "queued-failed",
      );
      const kids: { id: string; title: string; dot: string | null }[] = [];
      const walk = (id: string, depth: number) => {
        if (depth > 25) return;
        for (const child of shownChildren.get(id) ?? []) {
          total += 1;
          if (child.isUnread) unread += 1;
          const childLive = isRunningThread(child);
          if (childLive) live += 1;
          const childNeeds = child.indicator === "waiting-for-input";
          if (childNeeds) needsUser += 1;
          const childFailed =
            child.indicator === "unread-error" ||
            child.indicator === "queued-failed";
          if (childFailed) failed += 1;
          if (kids.length < 5) {
            kids.push({
              id: child.id,
              title: child.displayTitle,
              dot: childFailed
                ? "spooler-dot-error"
                : childNeeds
                  ? "spooler-dot-attention"
                  : childLive
                    ? "spooler-dot-running spooler-dot-pulse"
                    : child.isUnread
                      ? "spooler-unread"
                      : null,
            });
          }
          walk(child.id, depth + 1);
        }
      };
      walk(root.id, 0);
      const counts = { total, unread, live, needsUser, failed, kids };
      cache.set(root.id, counts);
      return counts;
    };
  }, [shownChildren]);

  const assembleGroup = useCallback(
    (
      id: string,
      label: string,
      icon: string,
      members: PluginSidebarThread[],
      projectId: string | null = null,
      sectionId: string | null = null,
      /** LRQ bucket fields (Group By LRQ only). */
      lrqFields?: {
        lrqId: string | null;
        lrqColor?: string | null;
        lrqResource?: string | null;
      },
    ): ThreadGroup => {
      let total = 0;
      let unread = 0;
      let live = 0;
      let needsUser = 0;
      let failed = 0;
      for (const root of members) {
        const counts = countSubtree(root);
        total += counts.total;
        unread += counts.unread;
        live += counts.live;
        needsUser += counts.needsUser;
        failed += counts.failed;
      }
      return {
        id,
        label,
        icon,
        roots: members,
        total,
        unread,
        live,
        needsUser,
        failed,
        projectId,
        sectionId,
        ...lrqFields,
      };
    },
    [countSubtree],
  );

  const assembleSpoolGroup = useCallback(
    (
      spool: Spool,
      /** The section view's replacement children map: what renders nested
       *  under a member inside the card (same-spool members + non-member
       *  children; cross-spool members strip to their own card). */
      familyChildren: Map<string, PluginSidebarThread[]> | null,
    ): { anchor: string; spool: SpoolGroupData } | null => {
      // Pinned members render as ordinary rows in the Pinned group, so the
      // card shows only unpinned visible members; if none remain the card is
      // skipped for now (the join metadata is untouched).
      const memberRows: PluginSidebarThread[] = [];
      for (const id of spool.members) {
        const row = rowById.get(id);
        if (row && shownIds.has(id) && !row.isPinned) memberRows.push(row);
      }
      if (memberRows.length === 0) return null;
      // The roster hangs families now: a member whose parent is another
      // shown, unpinned member of THIS spool renders nested under it, not as
      // a top-level roster row.
      const memberIds = new Set(memberRows.map((row) => row.id));
      const rosterRows: PluginSidebarThread[] = [];
      for (const row of memberRows) {
        const parentId = parentOf.get(row.id);
        const parent = parentId === undefined ? null : rowById.get(parentId);
        const nestedUnderRoster =
          parent !== null &&
          parent !== undefined &&
          memberIds.has(parent.id) &&
          shownIds.has(parent.id) &&
          !parent.isPinned &&
          spoolIdByThreadId.get(parent.id) === spool.id;
        if (!nestedUnderRoster) rosterRows.push(row);
      }
      let total = 0;
      let unread = 0;
      let live = 0;
      let needsUser = 0;
      let failed = 0;
      for (const member of memberRows) {
        total += 1;
        if (member.isUnread) unread += 1;
        if (isRunningThread(member)) live += 1;
        if (member.indicator === "waiting-for-input") needsUser += 1;
        if (member.indicator === "unread-error" || member.indicator === "queued-failed") {
          failed += 1;
        }
      }
      // The card's counts cover its whole rendered population: the member
      // families that hang inside it (non-member children and their kin;
      // nested members are already counted above). A failing reply inside a
      // folded card must still surface on the card's pills.
      if (familyChildren) {
        const walkFamily = (id: string, depth: number) => {
          if (depth > 25) return;
          for (const kid of familyChildren.get(id) ?? []) {
            if (!memberIds.has(kid.id)) {
              total += 1;
              if (kid.isUnread) unread += 1;
              if (isRunningThread(kid)) live += 1;
              if (kid.indicator === "waiting-for-input") needsUser += 1;
              if (
                kid.indicator === "unread-error" ||
                kid.indicator === "queued-failed"
              ) {
                failed += 1;
              }
            }
            walkFamily(kid.id, depth + 1);
          }
        };
        for (const row of rosterRows) walkFamily(row.id, 0);
      }
      const anchorMember =
        memberRows.find((member) => member.id === spool.leadThreadId) ?? memberRows[0];
      const anchor =
        anchorMember.sectionId && sectionById.has(anchorMember.sectionId)
          ? `section:${anchorMember.sectionId}`
          : UNFILED_GROUP_ID;
      const spoolData: SpoolGroupData = {
        id: spool.id,
        label: spool.title,
        customTitle: spool.customTitle,
        leadThreadId: spool.leadThreadId ?? "",
        members: memberRows,
        rosterRows,
        total,
        unread,
        live,
        needsUser,
        failed,
      };
      return { anchor, spool: spoolData };
    },
    [rowById, shownIds, sectionById, parentOf, spoolIdByThreadId],
  );

  /**
   * Section-view spool artifacts. Member threads are lifted out of ordinary
   * nesting so the card owns them; inside the card, a member's family hangs
   * NESTED under it with the working fold chevron: same-spool member
   * children and non-member children stay in the family map, while a child
   * that belongs to a DIFFERENT spool (or is pinned — pinned rows render in
   * the Pinned group) strips to where it renders. Assembled cards remember
   * which section group they anchor to.
   */
  const spoolSectionData = useMemo(() => {
    if (grouping !== "section" || spools.length === 0) {
      return {
        byAnchor: new Map<string, SpoolGroupData[]>(),
        /** Replacement children map when spool members are lifted. */
        children: null as Map<string, PluginSidebarThread[]> | null,
      };
    }
    const children = new Map<string, PluginSidebarThread[]>();
    for (const [parentId, kids] of shownChildren) {
      const parentSpoolId = spoolIdByThreadId.get(parentId);
      const kept: PluginSidebarThread[] = [];
      for (const kid of kids) {
        const kidSpoolId = spoolIdByThreadId.get(kid.id);
        if (kid.isPinned) continue; // pinned rows render in the Pinned group
        if (kidSpoolId !== undefined && kidSpoolId !== parentSpoolId) {
          continue; // member of another spool: renders in its own card
        }
        kept.push(kid);
      }
      if (kept.length > 0) children.set(parentId, kept);
    }
    const byAnchor = new Map<string, SpoolGroupData[]>();
    for (const spool of spools) {
      const assembled = assembleSpoolGroup(spool, children);
      if (!assembled) continue;
      const list = byAnchor.get(assembled.anchor);
      if (list) list.push(assembled.spool);
      else byAnchor.set(assembled.anchor, [assembled.spool]);
    }
    return { byAnchor, children };
  }, [grouping, spools, spoolIdByThreadId, shownChildren, assembleSpoolGroup]);

  /** The Settled shelf: recently archived threads as their own bucket, drawn
   *  last in every grouping (by-time, by-project, by-section). Only settled
   *  rows that survive the current query/status filter land here.
   *
   *  Roots are settled rows with no settled ancestor; their visible families
   *  render nested inside the shelf, so active children of a settled parent
   *  move with it instead of hanging under a row that left its bucket.
   *  `familyIds` is the whole shelf population — what the ordinary flow must
   *  give up so nothing renders twice. */
  const settledShelf = useMemo(() => {
    const settledIds = new Set<string>();
    for (const thread of allRows) {
      if (isSettledRow(thread, now) && shownIds.has(thread.id)) {
        settledIds.add(thread.id);
      }
    }
    if (settledIds.size === 0) return null;
    const shelfRoots: PluginSidebarThread[] = [];
    for (const id of settledIds) {
      let cursor = parentOf.get(id);
      let hasSettledAncestor = false;
      while (cursor !== undefined) {
        if (settledIds.has(cursor)) {
          hasSettledAncestor = true;
          break;
        }
        cursor = parentOf.get(cursor);
      }
      if (!hasSettledAncestor) {
        const thread = rowById.get(id);
        if (thread) shelfRoots.push(thread);
      }
    }
    if (shelfRoots.length === 0) return null;
    shelfRoots.sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0));
    const familyIds = new Set<string>();
    const walk = (parentId: string) => {
      for (const kid of childrenOf.get(parentId) ?? []) {
        if (!shownIds.has(kid.id)) continue;
        familyIds.add(kid.id);
        walk(kid.id);
      }
    };
    for (const root of shelfRoots) {
      familyIds.add(root.id);
      walk(root.id);
    }
    const group = assembleGroup(
      SETTLED_GROUP_ID,
      "Settled threads",
      "ArchiveRestore",
      shelfRoots,
    );
    return { group, familyIds };
  }, [allRows, parentOf, rowById, shownIds, childrenOf, now, assembleGroup]);

  /** Ordinary flow minus everything the Settled shelf claims. */
  const ordinaryRoots = useMemo(
    () =>
      settledShelf
        ? roots.filter((root) => !settledShelf.familyIds.has(root.id))
        : roots,
    [roots, settledShelf],
  );

  const pinnedGroup = useMemo<ThreadGroup | null>(() => {
    const pinnedRoots = ordinaryRoots
      .filter((root) => root.isPinned)
      .sort(comparePinned);
    if (pinnedRoots.length === 0) return null;
    return assembleGroup("pinned", "Pinned", "Pin", pinnedRoots);
  }, [ordinaryRoots, assembleGroup]);

  const groups = useMemo<ThreadGroup[]>(() => {
    const shelfGroup = settledShelf?.group ?? null;
    const rest = ordinaryRoots
      .filter((root) => !root.isPinned)
      .sort((a, b) => subtreeActivity(b) - subtreeActivity(a));
    if (grouping === "project") {
      const byProject = new Map<string, PluginSidebarThread[]>();
      for (const root of rest) {
        const list = byProject.get(root.projectId);
        if (list) list.push(root);
        else byProject.set(root.projectId, [root]);
      }
      const rank = new Map(projectOrder.map((id, index) => [id, index]));
      const projectGroups = [...byProject.entries()]
        .map(([projectId, list]) => ({
          group: assembleGroup(
            `project:${projectId}`,
            projectById.get(projectId)?.name ?? "Unknown project",
            "Folder",
            list,
            projectId,
          ),
          projectId,
        }))
        .sort((a, b) => {
          const rankA = rank.get(a.projectId) ?? Number.MAX_SAFE_INTEGER;
          const rankB = rank.get(b.projectId) ?? Number.MAX_SAFE_INTEGER;
          if (rankA !== rankB) return rankA - rankB;
          return (
            subtreeActivity(b.group.roots[0]) -
            subtreeActivity(a.group.roots[0])
          );
        })
        .map((entry) => entry.group);
      if (shelfGroup) projectGroups.push(shelfGroup);
      return projectGroups;
    }
    if (grouping === "lrq") {
      // Group By LRQ: every parked thread lands in its LRQ's bucket, in the
      // queue's own order (the top pool's threads first — that is where the
      // work runs); one bucket at the bottom holds every Non-LRQ thread.
      // Roots that are not parked threads keep their family nesting; the
      // queue order is the order the bucket's roots render in.
      const byLrq = new Map<string, PluginSidebarThread[]>();
      const nonLrq: PluginSidebarThread[] = [];
      for (const root of rest) {
        const info = lrq?.positionsByThread.get(root.id);
        if (info) {
          const list = byLrq.get(info.lrqId);
          if (list) list.push(root);
          else byLrq.set(info.lrqId, [root]);
        } else {
          nonLrq.push(root);
        }
      }
      // Family members parked onto an LRQ join their LRQ too: a parked child
      // lifts out of its parent's bucket into the queue's.
      const ordered: ThreadGroup[] = [];
      for (const bucket of lrq?.buckets ?? []) {
        const list = byLrq.get(bucket.id) ?? [];
        byLrq.delete(bucket.id);
        if (list.length === 0) continue; // empty queues do not render
        list.sort((a, b) => {
          const ia = lrq!.positionsByThread.get(a.id)!;
          const ib = lrq!.positionsByThread.get(b.id)!;
          return ia.index - ib.index;
        });
        ordered.push(
          assembleGroup(
            `lrq:${bucket.id}`,
            bucket.name,
            "Bucket",
            list,
            null,
            null,
            { lrqId: bucket.id, lrqColor: bucket.color, lrqResource: bucket.resource },
          ),
        );
      }
      // LRQs created since the last refresh still appear.
      for (const [lrqId, list] of byLrq) {
        list.sort((a, b) => {
          const ia = lrq!.positionsByThread.get(a.id)!;
          const ib = lrq!.positionsByThread.get(b.id)!;
          return ia.index - ib.index;
        });
        ordered.push(
          assembleGroup(`lrq:${lrqId}`, "LRQ", "Bucket", list, null, null, {
            lrqId,
          }),
        );
      }
      // The Non-LRQ bucket rides last, under every LRQ — but above the
      // Settled shelf, which stays the list's final bucket in every view.
      if (nonLrq.length > 0 || lrq?.buckets.length) {
        ordered.push(
          assembleGroup(
            LRQ_NON_GROUP_ID,
            "Non-LRQ Threads",
            "Inbox",
            nonLrq,
          ),
        );
      }
      if (shelfGroup) ordered.push(shelfGroup);
      return ordered;
    }
    if (grouping === "section") {
      // Spool members never render as ordinary roots: they appear as flat
      // member rows inside their spool card instead.
      const sectionRest = spoolIdByThreadId
        ? rest.filter((root) => !spoolIdByThreadId.has(root.id))
        : rest;
      // The fixed Inbox bucket rides FIRST — above every server section — so
      // freshly sent threads are the first thing the eye lands on. Empty
      // sections still render so there is always somewhere to drop a thread.
      // Spool cards render inside their anchor section (the Top thread's
      // section, or Inbox when it has none).
      const bySection = new Map<string, PluginSidebarThread[]>();
      const unfiled: PluginSidebarThread[] = [];
      for (const root of sectionRest) {
        if (root.sectionId && sectionById.has(root.sectionId)) {
          const list = bySection.get(root.sectionId);
          if (list) list.push(root);
          else bySection.set(root.sectionId, [root]);
        } else {
          unfiled.push(root);
        }
      }
      const ordered: ThreadGroup[] = [];
      /** Spool cards live INSIDE their anchor section (user request): the
       *  bucket's fold renders its cards above the thread rows. */
      const intoSection = (group: ThreadGroup, anchor: string) => {
        const spoolsHere = spoolSectionData.byAnchor.get(anchor);
        if (spoolsHere && spoolsHere.length > 0) {
          group.spools = spoolsHere;
          // Members render inside the card, not as ordinary rows, so their
          // attention states must fold into the bucket's header counts.
          for (const spool of spoolsHere) {
            group.total += spool.total;
            group.unread += spool.unread;
            group.live += spool.live;
            group.needsUser += spool.needsUser;
            group.failed += spool.failed;
          }
        }
        ordered.push(group);
      };
      // The fixed Inbox (unfiled threads) leads the section list.
      intoSection(
        assembleGroup(
          UNFILED_GROUP_ID,
          "Inbox",
          "Inbox",
          unfiled,
          null,
          null,
        ),
        UNFILED_GROUP_ID,
      );
      for (const section of sections) {
        intoSection(
          assembleGroup(
            `section:${section.id}`,
            section.name,
            "Hash",
            bySection.get(section.id) ?? [],
            null,
            section.id,
          ),
          `section:${section.id}`,
        );
        bySection.delete(section.id);
      }
      // Sections created since the last refresh still appear.
      for (const [sectionId, list] of bySection) {
        intoSection(
          assembleGroup(
            `section:${sectionId}`,
            sectionById.get(sectionId)?.name ?? "Section",
            "Hash",
            list,
            null,
            sectionId,
          ),
          `section:${sectionId}`,
        );
      }
      // The Settled shelf rides last, past every section.
      if (shelfGroup) ordered.push(shelfGroup);
      return ordered;
    }
    const buckets = new Map<string, PluginSidebarThread[]>();
    for (const root of rest) {
      const key = timeGroupFor(subtreeActivity(root), now);
      const list = buckets.get(key);
      if (list) list.push(root);
      else buckets.set(key, [root]);
    }
    const timeGroups = TIME_GROUP_ORDER.filter(
      (key) => (buckets.get(key)?.length ?? 0) > 0,
    ).map((key) =>
      assembleGroup(
        `time:${key}`,
        TIME_GROUP_LABELS[key],
        "Clock",
        buckets.get(key) ?? [],
      ),
    );
    // The Settled shelf rides last, past every time bucket.
    return shelfGroup ? [...timeGroups, shelfGroup] : timeGroups;
  }, [
    ordinaryRoots,
    settledShelf,
    grouping,
    projectById,
    projectOrder,
    sections,
    sectionById,
    now,
    subtreeActivity,
    assembleGroup,
    spoolIdByThreadId,
    spoolSectionData,
    // The LRQ read resolves (or refreshes) asynchronously AFTER the first
    // pass that placed parked threads in Non-LRQ; without this dep the groups
    // memo kept the empty-positions derivation forever (the Group By LRQ
    // buckets never appeared until some unrelated dep re-ran the memo).
    lrq,
  ]);

  /** The fixed Active deck: one duplicate card per running thread, a glance
   *  deck pinned as a top bar above Pinned and Inbox. Members keep their own
   *  rows everywhere else (section, spool card), so the deck's group counts
   *  describe the CARDS (one per member, subtree unfolded) — and the deck
   *  must never join `groups`/`shownTotal`, which would count its members
   *  twice. Runs under the same query/status filter as everything else. */
  const activeGroup = useMemo<ThreadGroup | null>(() => {
    if (!activeDeck) return null;
    const running = allRows.filter(
      (thread) =>
        shownIds.has(thread.id) &&
        !thread.isArchived &&
        isRunningThread(thread),
    );
    if (running.length === 0) return null;
    let unread = 0;
    let needsUser = 0;
    let failed = 0;
    for (const thread of running) {
      if (thread.isUnread) unread += 1;
      if (thread.indicator === "waiting-for-input") needsUser += 1;
      if (
        thread.indicator === "unread-error" ||
        thread.indicator === "queued-failed"
      ) {
        failed += 1;
      }
    }
    return {
      id: ACTIVE_GROUP_ID,
      label: "Active",
      icon: "Zap",
      roots: running,
      total: running.length,
      unread,
      live: running.length,
      needsUser,
      failed,
      projectId: null,
      sectionId: null,
    };
  }, [activeDeck, allRows, shownIds]);

  const shownTotal =
    (pinnedGroup?.total ?? 0) +
    groups.reduce((count, group) => count + group.total, 0);

  return {
    allRows,
    rowById,
    childrenOf,
    statusCounts,
    shownIds,
    roots,
    // Section view: children of spool members don't nest under their card row.
    shownChildren: spoolSectionData.children ?? shownChildren,
    countSubtree,
    subtreeActivity,
    pinnedGroup,
    activeGroup,
    groups,
    shownTotal,
    projectNameFor,
    projectById,
    sectionById,
  };
}
