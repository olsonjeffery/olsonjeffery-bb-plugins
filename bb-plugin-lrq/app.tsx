// bb-plugin-lrq — frontend entry.
//
// There is no sidebar: the settings page IS the LRQ UI (the settingsSection
// below). The thread-facing surfaces are the always-present, opt-in LRQ
// dropdown in the composer's action row (every composer that has a thread —
// a thread's chat, its queued-message editor — the New Thread orchestrator
// shows it dimmed) and the LRQ badge on every parked thread's sidebar row
// (with its live queue position / top-pool state in the label and tooltip).

import { useEffect, useRef, useState } from "react";
import {
  definePluginApp,
  useBbNavigate,
  useComposer,
} from "@get-bb/plugin-sdk/app";
import "./app.css";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover.js";
import { LrqSettingsSection } from "@/components/LrqSettingsSection.js";
import {
  LrqPickerRows,
  useLrqAssignments,
  type LrqAssignment,
} from "@/components/LrqSurfaces.js";
import { useLrqQuery, useLrqRpc, rpcErrorMessage } from "@/components/use-lrq.js";
import { readableTextOn } from "@/lrq.js";

/**
 * The composer action row's LRQ dropdown: one button + portal popover picker.
 * On a thread's composer it parks / shifts / moves that thread; on the
 * new-thread orchestrator it chooses the LRQ the created thread parks into
 * (armed server-side the moment the composer submits).
 */
function LrqComposerAction({
  threadId,
  projectId,
  onSubmitted,
}: {
  threadId: string | null;
  projectId: string | null;
  onSubmitted: (listener: () => void) => () => void;
}) {
  const rpc = useLrqRpc();
  const navigate = useBbNavigate();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  // The new-thread composer's deferred choice; a thread's composer never reads it.
  const [pendingLrqId, setPendingLrqId] = useState<string | null>(null);
  const pendingRef = useRef<string | null>(null);
  const lrqs = useLrqQuery(async () => (await rpc.call("listLrqs", null)).lrqs, "lrqs");
  const status = useLrqQuery(
    async () =>
      threadId === null ? null : await rpc.call("queueStatus", { threadId }),
    threadId === null ? "no-thread" : `status:${threadId}`,
  );

  // The dropdown's value on page load: 'no LRQ' by default; a parked thread
  // shows its current LRQ.
  const currentLrqId = status.data?.position === "none" ? null : (status.data?.lrqId ?? null);

  // A new-thread composer's pick only becomes a park once the thread exists:
  // arm the server-side pending park the moment the composer submits.
  useEffect(() => {
    if (threadId !== null) return;
    return onSubmitted(() => {
      const lrqId = pendingRef.current;
      if (lrqId === null || projectId === null) return;
      void rpc.call("armPendingPark", { projectId, lrqId }).catch(() => undefined);
    });
    // `onSubmitted` is stable per composer; the pick lives in a ref.
  }, [threadId, projectId, onSubmitted]); // eslint-disable-line react-hooks/exhaustive-deps

  const lrqList = (lrqs.data ?? []).map((summary) => summary.lrq);
  const current =
    threadId === null
      ? lrqList.find((lrq) => lrq.id === pendingLrqId)
      : lrqList.find((lrq) => lrq.id === currentLrqId);

  // The chat badge: a created thread's live queue position next to the
  // picker (the New Thread orchestrator never shows it — nothing is parked
  // yet). Batched + refreshed on the lrq-changed channel, like the sidebar
  // row badge; the thread's own assignment is the single-element read.
  const { assignments } = useLrqAssignments(threadId === null ? [] : [threadId]);
  const chatAssignment = threadId === null ? undefined : assignments.get(threadId);

  async function pick(lrqId: string | null) {
    setOpen(false);
    if (threadId === null) {
      // The orchestrator: remember the choice; the park happens after send.
      pendingRef.current = lrqId;
      setPendingLrqId(lrqId);
      return;
    }
    if (lrqId === currentLrqId) return;
    setBusy(true);
    try {
      if (lrqId === null) {
        await rpc.call("shiftOut", { threadId });
      } else {
        if (currentLrqId !== null) {
          // Moving between LRQs: shift out, then onto the new one.
          await rpc.call("shiftOut", { threadId });
        }
        await rpc.call("pushOnto", { lrqId, threadId });
      }
      lrqs.reload();
      status.reload();
    } finally {
      setBusy(false);
    }
  }

  const pickerBody = lrqs.error !== null ? (
    <p className="px-2 text-xs text-destructive">{rpcErrorMessage(lrqs.error)}</p>
  ) : lrqList.length === 0 ? (
    <div className="px-2 text-xs text-muted-foreground">
      <p>No LRQs configured yet.</p>
      <button
        type="button"
        className="mt-1 underline"
        onClick={() => navigate.experimental_toSettings()}
      >
        Open the LRQ settings
      </button>
    </div>
  ) : (
    <LrqPickerRows
      lrqs={lrqList}
      currentLrqId={threadId === null ? pendingLrqId : currentLrqId}
      onPick={(id) => void pick(id)}
    />
  );

  // The merged badge: a parked thread's trigger IS its queue-position badge
  // (green while it holds a top-pool slot), and clicking it opens the same
  // picker (shift out, move between LRQs). An unparked thread — and the New
  // Thread orchestrator, which never shows a position — keeps the plain
  // "LRQ" button.
  const assignment: LrqAssignment | null =
    threadId !== null && chatAssignment !== undefined && chatAssignment.position !== null
      ? chatAssignment
      : null;
  const parked = assignment !== null;
  const inPool = assignment?.inTopPool ?? false;
  const resolved = assignment?.resolution === "done" || assignment?.resolution === "failed";
  const positionLabel =
    assignment === null
      ? null
      : resolved
        ? `marked ${assignment.resolution}`
        : assignment.blocked
          ? "blocked"
          : `#${(assignment.position ?? 0) + 1}`;

  return (
    <div data-lrq-picker className="inline-flex items-center">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          disabled={busy}
          title={
            parked
              ? `${lrqBadgeTooltip(assignment!)} — click to move or leave the LRQ`
              : threadId === null
                ? current !== undefined
                  ? `New threads park into the Linear Resource Queue "${current.name}" after you send`
                  : "Choose the Linear Resource Queue a new thread parks into after you send"
                : current !== undefined
                  ? `In LRQ: ${current.name}`
                  : "Push this thread into a Linear Resource Queue"
          }
          className={
            parked
              ? "inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs font-semibold transition-colors hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
              : "inline-flex h-8 items-center gap-1.5 rounded-md border border-input bg-transparent px-2 text-xs font-medium hover:bg-state-hover disabled:cursor-not-allowed disabled:opacity-50 data-[state=open]:bg-state-active data-[state=open]:text-foreground"
          }
          style={
            parked && inPool && !resolved
              ? { backgroundColor: "#10b98126", borderColor: "#10b98155", color: "#059669" }
              : parked
                ? { backgroundColor: "transparent", borderColor: "var(--border)", color: "var(--muted-foreground)" }
                : undefined
          }
        >
          {parked ? (
            <>
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: assignment!.lrqColor ?? "#6b7280" }}
              />
              {assignment!.lrqName ?? assignment!.lrqId} {positionLabel}
            </>
          ) : (
            <>
              {current !== undefined ? (
                <span
                  className="inline-flex h-4 w-4 items-center justify-center rounded text-[9px] font-bold"
                  style={{ backgroundColor: current.color, color: readableTextOn(current.color) }}
                >
                  {current.name.slice(0, 1).toUpperCase()}
                </span>
              ) : (
                <span className="h-2.5 w-2.5 rounded-full border border-current opacity-60" />
              )}
              {current !== undefined ? current.name : "LRQ"}
              {threadId === null && current !== undefined ? " (after send)" : ""}
            </>
          )}
        </PopoverTrigger>
        <PopoverContent side="top" align="start" sideOffset={6} className="w-64 p-2">
          <p className="px-2 pb-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
            Linear Resource Queue
          </p>
          {pickerBody}
        </PopoverContent>
      </Popover>
    </div>
  );
}

/** The composer action bound to the composer's own scope (thread or none). */
function LrqComposerActionFromScope() {
  // useComposer is bound to the composer that rendered this action; its
  // scope tells us whether there is a thread to park.
  const composer = useComposer();
  const scope = composer.scope;
  const threadId =
    scope.kind === "thread" || scope.kind === "queued-message" ? scope.threadId : null;
  const projectId = scope.projectId;
  return (
    <LrqComposerAction
      threadId={threadId}
      projectId={projectId}
      onSubmitted={(listener) =>
        // New-thread submissions create the thread the pick waits for.
        composer.onSubmitted(listener)
      }
    />
  );
}

/** The row badge's data: parked threads' assignments + live queue state. */
function useLrqRowBadges(threadIds: readonly string[]) {
  const { assignments } = useLrqAssignments(threadIds);
  return { assignments };
}

/** The badge's status label: top-pool state, queue position, or resolution. */
function lrqBadgeStatus(assignment: LrqAssignment): string | null {
  if (assignment.resolution === "done" || assignment.resolution === "failed") {
    return `marked ${assignment.resolution}`;
  }
  if (assignment.blocked) return "blocked/inactive";
  if (assignment.inTopPool) return "top pool — running";
  if (
    assignment.position !== null &&
    assignment.topPoolSize !== null &&
    assignment.topPoolSize > 0
  ) {
    return `queued #${assignment.position + 1}`;
  }
  return null;
}

function lrqBadgeTooltip(assignment: LrqAssignment): string {
  const name = assignment.lrqName ?? assignment.lrqId;
  const status = lrqBadgeStatus(assignment);
  if (assignment.blocked && status !== null && status.startsWith("blocked")) {
    return `In LRQ: ${name} — blocked/inactive (your next message returns it to the back of the queue)`;
  }
  if (status === null) return `Parked in LRQ: "${name}"`;
  if (assignment.inTopPool) return `In LRQ: ${name} — top pool, running`;
  if (assignment.position !== null && assignment.topPoolSize !== null) {
    return `In LRQ: ${name} — queued at position ${assignment.position + 1} of the top pool (${assignment.topPoolSize})`;
  }
  return `In LRQ: ${name} — ${status}`;
}

export default definePluginApp((app) => {
  // The settings page IS the LRQ UI: the CRUD-able LRQ list with its queues.
  app.slots.settingsSection({
    id: "lrqs",
    title: "Linear Resource Queues",
    description:
      "Each LRQ throttles the threads parked into it: a FIFO queue whose top pool runs on one designated provider + model.",
    component: LrqSettingsSection,
  });

  // The always-present, opt-in LRQ dropdown in the composer's action row.
  app.composer.customize({
    id: "lrq",
    actions: [
      {
        id: "lrq-picker",
        component: () => <LrqComposerActionFromScope />,
      },
    ],
  });

  // The sidebar row badge: every parked thread wears its LRQ's color chip,
  // plus its live queue position / top-pool state (the single thread-facing
  // LRQ badge — the composer's context segment was retired in its favor).
  app.slots.experimental_threadRowMetadata<{
    assignments: Map<string, LrqAssignment>;
  }>({
    id: "lrq",
    order: 15,
    useData({ threads }) {
      return useLrqRowBadges(threads.map((thread) => thread.id));
    },
    component: ({ thread, data }) => {
      const assignment = data?.assignments.get(thread.id);
      if (assignment === undefined) return null;
      const color = assignment.lrqColor ?? "#6b7280";
      const name = assignment.lrqName ?? assignment.lrqId;
      const status = lrqBadgeStatus(assignment);
      return (
        <span
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium"
          style={{ backgroundColor: `${color}26`, color }}
          title={lrqBadgeTooltip(assignment)}
        >
          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: color }} />
          {name}
          {status !== null ? (
            <span
              className={
                assignment.inTopPool
                  ? "text-[10px] font-semibold text-emerald-600 dark:text-emerald-400"
                  : "text-[10px] text-muted-foreground"
              }
            >
              {status}
            </span>
          ) : null}
        </span>
      );
    },
  });
});