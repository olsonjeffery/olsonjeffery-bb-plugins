// bb-plugin-lrq — frontend entry.
//
// There is no sidebar: the settings page IS the LRQ UI (the settingsSection
// below). The thread-facing surfaces are the always-present, opt-in LRQ
// dropdown in the composer's action row (every composer that has a thread —
// a thread's chat, its queued-message editor — the New Thread orchestrator
// shows it dimmed), the parked-thread context segment above the composer,
// and the LRQ badge on every parked thread's sidebar row.

import { useEffect, useState } from "react";
import {
  definePluginApp,
  useBbNavigate,
  useComposer,
  type ExperimentalThreadContextSegmentProps,
} from "@get-bb/plugin-sdk/app";
import "./app.css";
import { LrqSettingsSection } from "@/components/LrqSettingsSection.js";
import {
  LrqBanner,
  LrqPickerRows,
  useLrqAssignments,
} from "@/components/LrqSurfaces.js";
import { useLrqQuery, useLrqRpc, rpcErrorMessage } from "@/components/use-lrq.js";
import { readableTextOn } from "@/lrq.js";

/** The composer action row's LRQ dropdown: one button + popover picker. */
function LrqComposerAction({ threadId }: { threadId: string | null }) {
  const rpc = useLrqRpc();
  const navigate = useBbNavigate();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const lrqs = useLrqQuery(async () => (await rpc.call("listLrqs", null)).lrqs, "lrqs");
  const status = useLrqQuery(
    async () =>
      threadId === null ? null : await rpc.call("queueStatus", { threadId }),
    threadId === null ? "no-thread" : `status:${threadId}`,
  );

  // The dropdown's value on page load: 'no LRQ' by default; a parked thread
  // shows its current LRQ.
  const currentLrqId = status.data?.position === "none" ? null : (status.data?.lrqId ?? null);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (!(event.target as HTMLElement | null)?.closest("[data-lrq-picker]")) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  const lrqList = (lrqs.data ?? []).map((summary) => summary.lrq);
  const current = lrqList.find((lrq) => lrq.id === currentLrqId);

  async function pick(lrqId: string | null) {
    setOpen(false);
    if (threadId === null || lrqId === currentLrqId) return;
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

  return (
    <div className="relative" data-lrq-picker>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        title={
          threadId === null
            ? "Linear Resource Queues apply to threads; configure them in the LRQ plugin settings"
            : current !== undefined
              ? `In the Linear Resource Queue "${current.name}"`
              : "Push this thread into a Linear Resource Queue"
        }
        disabled={threadId === null || busy}
        onClick={() => setOpen((value) => !value)}
        className="inline-flex h-8 items-center gap-1.5 rounded-md border border-input bg-transparent px-2 text-xs font-medium hover:bg-state-hover disabled:cursor-not-allowed disabled:opacity-50"
      >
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
      </button>
      {open && (
        <div className="absolute bottom-full left-0 z-50 mb-1 w-64 rounded-lg border border-border bg-background p-2 shadow-lg">
          <p className="px-2 pb-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
            Linear Resource Queue
          </p>
          {lrqs.error !== null ? (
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
            <LrqPickerRows lrqs={lrqList} currentLrqId={currentLrqId} onPick={(id) => void pick(id)} />
          )}
        </div>
      )}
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
  return <LrqComposerAction threadId={threadId} />;
}

/** The row badge's data: parked threads' LRQ assignments + colors. */
function useLrqRowBadges(threadIds: readonly string[]) {
  const rpc = useLrqRpc();
  const { assignments } = useLrqAssignments(threadIds);
  const lrqs = useLrqQuery(async () => (await rpc.call("listLrqs", null)).lrqs, "lrqs");
  const byId = new Map((lrqs.data ?? []).map((summary) => [summary.lrq.id, summary.lrq]));
  const enriched = new Map<string, { lrqId: string; color: string; name: string }>();
  for (const [threadId, assignment] of assignments) {
    const lrq = byId.get(assignment.lrqId);
    if (lrq === undefined) continue;
    enriched.set(threadId, { lrqId: lrq.id, color: lrq.color, name: lrq.name });
  }
  return { assignments: enriched };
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

  // The context segment above a parked thread's composer: the LRQ badge,
  // queue position, and the shift-out toggle. Renders nothing unparked.
  app.slots.experimental_threadContextSegment({
    id: "lrq",
    title: "Linear Resource Queue",
    group: "organization",
    order: 10,
    summary: ({ threadId }: ExperimentalThreadContextSegmentProps) => <LrqBanner threadId={threadId} />,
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

  // The sidebar row badge: every parked thread wears its LRQ's color chip.
  app.slots.experimental_threadRowMetadata<{
    assignments: Map<string, { lrqId: string; color: string; name: string }>;
  }>({
    id: "lrq",
    order: 15,
    useData({ threads }) {
      return useLrqRowBadges(threads.map((thread) => thread.id));
    },
    component: ({ thread, data }) => {
      const assignment = data?.assignments.get(thread.id);
      if (assignment === undefined) return null;
      return (
        <span
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium"
          style={{ backgroundColor: `${assignment.color}26`, color: assignment.color }}
          title={`Parked in the Linear Resource Queue "${assignment.name}"`}
        >
          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: assignment.color }} />
          {assignment.name}
        </span>
      );
    },
  });
});