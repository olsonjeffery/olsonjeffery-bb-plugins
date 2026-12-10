// DecisionBox.tsx — the "accept-reject" decision box and the
// "needs attention" row badge.
//
// The decision box is the plan's User Accept/Reject side effect, rendered
// where bb shows pending interactions: in the thread's composer, and in a
// parent thread's Active child threads card. The backend raises it with
// `bb.ui.requestInput({ rendererId: "accept-reject", payload: { message } })`;
// the two buttons submit `{ decision: "accept" | "reject" }` and the
// backend's continuation fires the chosen branch's side effects.
//
// The row badge is the noticeUser side effect's "needs user attention"
// flag: the backend marks the thread unread and writes the plugin's
// `notice` metadata; this registration draws the badge until the thread is
// read (the backend clears the flag on experimental_thread.read).

import { useEffect, useState } from "react";
import { useSdk } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button.js";

export function AcceptRejectBox({
  interaction,
  submit,
  cancel,
}: {
  interaction: { id: string; title: string; payload: unknown };
  submit: (value: { decision: "accept" | "reject" }) => Promise<void>;
  cancel: () => Promise<void>;
}) {
  const [busy, setBusy] = useState<"accept" | "reject" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const payload = interaction.payload as { message?: unknown } | null;
  const message = typeof payload?.message === "string" ? payload.message : "";

  async function choose(decision: "accept" | "reject") {
    setBusy(decision);
    setError(null);
    try {
      await submit({ decision });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setBusy(null);
    }
  }

  return (
    <div className="rounded-lg border border-border bg-background p-3 text-sm shadow-sm">
      <p className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
        {interaction.title}
      </p>
      {message !== "" && <p className="mb-3 whitespace-pre-wrap">{message}</p>}
      {error !== null && <p className="mb-2 text-xs text-destructive">{error}</p>}
      <div className="flex gap-2">
        <Button size="sm" disabled={busy !== null} onClick={() => void choose("accept")}>
          {busy === "accept" ? "Recording…" : "Accept"}
        </Button>
        <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void choose("reject")}>
          {busy === "reject" ? "Recording…" : "Reject"}
        </Button>
        <div className="flex-1" />
        <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => void cancel()}>
          Dismiss
        </Button>
      </div>
    </div>
  );
}

/** The sidebar row badge's data: which threads carry a notice flag. */
export function useNoticeFlags(threadIds: readonly string[]): Set<string> {
  const sdk = useSdk();
  const [flagged, setFlagged] = useState<Set<string>>(new Set());
  const key = threadIds.join(",");
  useEffect(() => {
    let cancelled = false;
    const ids = key === "" ? [] : key.split(",");
    if (ids.length === 0) {
      setFlagged(new Set());
      return;
    }
    void (async () => {
      try {
        const list = await sdk.threads.experimental_listPluginMetadata({ threadIds: ids.slice(0, 200) });
        if (cancelled) return;
        const next = new Set<string>();
        for (const row of list.threads) {
          if (row.metadata !== null && row.metadata !== undefined && "notice" in row.metadata) {
            next.add(row.threadId);
          }
        }
        setFlagged(next);
      } catch {
        if (!cancelled) setFlagged(new Set());
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [key, sdk]);
  return flagged;
}
