// LrqSurfaces.tsx — the thread-facing LRQ surfaces:
//
// - useLrqAssignments: the batched assignment cache the row badge reads
//   (one threadAssignments RPC per id set, refreshed on realtime signals);
//   each assignment carries its live queue position and top-pool state.
// - LrqComposerAction: the always-present, opt-in "Linear Resource Queue"
//   dropdown in the composer's action row — pick an LRQ to push the thread
//   in, shift it out, or move it to another LRQ; on a thread's page it
//   defaults to the thread's current LRQ.

import { useEffect, useState } from "react";
import { useRealtime } from "@get-bb/plugin-sdk/app";
import { useLrqRpc } from "@/components/use-lrq.js";
import type { QueueStatus } from "@/contract.js";
/** One assignment row: the thread's parked LRQ, its live queue state. */
export interface LrqAssignment {
  threadId: string;
  lrqId: string;
  /** 0-based index in the LRQ's FIFO queue; null when its LRQ vanished. */
  position: number | null;
  inTopPool: boolean;
  lrqName: string | null;
  lrqColor: string | null;
  topPoolSize: number | null;
  resolution: string | null;
  /** Blocked / inactive: set aside pending user activity. */
  blocked?: boolean;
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
