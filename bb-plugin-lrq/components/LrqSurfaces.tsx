// LrqSurfaces.tsx — the thread-facing LRQ surfaces:
//
// - useLrqAssignments: the batched assignment cache the thread action,
//   the composer dropdown, and the row badge all read (one
//   threadAssignments RPC per id set, refreshed on realtime signals).
// - LrqComposerAction: the always-present, opt-in "Linear Resource Queue"
//   dropdown in the composer's action row — pick an LRQ to push the thread
//   in, shift it out, or move it to another LRQ; on a thread's page it
//   defaults to the thread's current LRQ.
// - LrqBanner: the context segment above a parked thread's composer — its
//   LRQ, queue position, top-pool state, and a shift-out toggle.

import { useEffect, useState } from "react";
import { useRealtime } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button.js";
import { useLrqRpc } from "@/components/use-lrq.js";
import { readableTextOn } from "@/lrq.js";
import type { QueueStatus } from "@/contract.js";
/** One assignment row: the thread's parked LRQ, if any. */
export interface LrqAssignment {
  threadId: string;
  lrqId: string;
  position: number;
}

/**
 * The batched assignment cache: reads `threadAssignments` for the given ids
 * once (and again on LRQ realtime signals), keyed by thread.
 */
export function useLrqAssignments(threadIds: readonly string[]): {
  assignments: Map<string, LrqAssignment>;
  reload: () => void;
} {
  const rpc = useLrqRpc();
  const [assignments, setAssignments] = useState<Map<string, LrqAssignment>>(new Map());
  const [nonce, setNonce] = useState(0);
  const key = threadIds.join(",");

  useRealtime("lrq-changed", () => {
    setNonce((current) => current + 1);
  });

  useEffect(() => {
    let cancelled = false;
    const ids = key === "" ? [] : key.split(",");
    if (ids.length === 0) {
      setAssignments(new Map());
      return;
    }
    void (async () => {
      try {
        const read = await rpc.call("threadAssignments", { threadIds: ids.slice(0, 200) });
        if (cancelled) return;
        const next = new Map<string, LrqAssignment>();
        for (const row of read.assignments) next.set(row.threadId, row);
        setAssignments(next);
      } catch {
        if (!cancelled) setAssignments(new Map());
      }
    })();
    return () => {
      cancelled = true;
    };
    // `rpc` is stable per plugin; `key` + `nonce` are the real dependencies.
  }, [key, nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  return { assignments, reload: () => setNonce((current) => current + 1) };
}

/** The composer action's picker body: one row per configured LRQ. */
export function LrqPickerRows({
  lrqs,
  currentLrqId,
  onPick,
}: {
  lrqs: Array<{ id: string; name: string; color: string }>;
  currentLrqId: string | null;
  onPick: (lrqId: string | null) => void;
}) {
  return (
    <div className="space-y-1">
      <button
        type="button"
        onClick={() => onPick(null)}
        disabled={currentLrqId === null}
        className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-state-hover disabled:opacity-50"
      >
        <span className="h-2.5 w-2.5 rounded-full border border-border" />
        No LRQ{currentLrqId === null ? " (current)" : ""}
      </button>
      {lrqs.map((lrq) => (
        <button
          key={lrq.id}
          type="button"
          onClick={() => onPick(lrq.id)}
          disabled={currentLrqId === lrq.id}
          className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-state-hover disabled:opacity-50"
        >
          <span
            className="h-2.5 w-2.5 rounded-full"
            style={{ backgroundColor: lrq.color }}
          />
          {lrq.name}
          {currentLrqId === lrq.id ? " (current)" : ""}
        </button>
      ))}
    </div>
  );
}

/**
 * The context segment above a parked thread's composer: the LRQ badge, the
 * queue position, and the shift-out toggle. Renders nothing when the thread
 * is not parked (or its LRQ vanished).
 */
export function LrqBanner({ threadId }: { threadId: string }) {
  const rpc = useLrqRpc();
  const [status, setStatus] = useState<QueueStatus | null>(null);
  const [busy, setBusy] = useState(false);

  // The realtime signal re-reads the status whenever any LRQ changes state.
  useRealtime("lrq-changed", () => {
    void rpc
      .call("queueStatus", { threadId })
      .then(setStatus)
      .catch(() => undefined);
  });

  useEffect(() => {
    let cancelled = false;
    void rpc
      .call("queueStatus", { threadId })
      .then((read) => {
        if (!cancelled) setStatus(read);
      })
      .catch(() => {
        if (!cancelled) setStatus(null);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId]);

  if (status === null || status.position === "none") return null;

  async function shiftOut() {
    setBusy(true);
    try {
      await rpc.call("shiftOut", { threadId });
      setStatus(null);
    } finally {
      setBusy(false);
    }
  }

  const color = status.lrqColor ?? "#6b7280";
  return (
    <div className="flex items-center gap-2 rounded-lg border border-border bg-background px-3 py-2 text-sm shadow-sm">
      <span
        className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-[11px] font-bold"
        style={{ backgroundColor: color, color: readableTextOn(color) }}
      >
        {(status.lrqName ?? "?").slice(0, 1).toUpperCase()}
      </span>
      <span className="min-w-0 flex-1 truncate">
        In the Linear Resource Queue{" "}
        <span className="font-medium">{status.lrqName ?? status.lrqId}</span>
        {status.position === "top-pool" && (
          <span className="ml-2 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
            top pool — running
          </span>
        )}
        {status.position === "queued" && status.index !== null && status.topPoolSize !== null && (
          <span className="ml-2 text-xs text-muted-foreground">
            queued at position {status.index + 1} (top pool {status.topPoolSize})
          </span>
        )}
        {(status.position === "done" || status.position === "failed") && (
          <span
            className={`ml-2 rounded px-1.5 py-0.5 text-[10px] font-medium ${
              status.position === "done"
                ? "bg-blue-500/15 text-blue-600 dark:text-blue-400"
                : "bg-rose-500/15 text-rose-600 dark:text-rose-400"
            }`}
          >
            marked {status.position}
          </span>
        )}
      </span>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void shiftOut()}>
        {busy ? "Shifting…" : "Shift out"}
      </Button>
    </div>
  );
}