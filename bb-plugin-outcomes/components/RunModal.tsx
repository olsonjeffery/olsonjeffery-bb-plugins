// RunModal.tsx — the embeddable "fill in the blanks" Outcomes modal.
//
// Opened from the thread menu's "Run Outcome against this Thread" dropdown
// (via the run-bus) or the dashboard's Run button, it auto-connects what it
// can (the thread-backed pre-actions), lists exactly what will be passed to
// the decision model, takes the remaining gap fills, and its Execute
// Outcome Now button is enabled only when every required input is present.
// The component is exported for other plugins that want to wire Outcomes
// into their own surfaces.

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { Label } from "@/components/ui/label.js";
import { clearRun, requestRun, subscribeToRunRequests, type RunRequest } from "@/components/run-bus.js";
import { rpcErrorMessage, useOutcomesRpc } from "@/components/use-outcomes.js";
import type { RunRecordDto } from "@/contract.js";

interface RunModalProps {
  outcomeId: string;
  outcomeName: string;
  threadId: string | null;
  onClose: () => void;
}

/** The modal body: preview, fills, attachment toggle, execute, result. */
export function OutcomeRunModal({ outcomeId, outcomeName, threadId, onClose }: RunModalProps) {
  const rpc = useOutcomesRpc();
  const [attached, setAttached] = useState<boolean | null>(null); // null = loading; only meaningful with a thread
  const [preview, setPreview] = useState<{
    inputs: Array<{ label: string; source: string; chars: number; error: string | null }>;
    gaps: string[];
  } | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [fills, setFills] = useState<Record<string, string>>({});
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<RunRecordDto | null>(null);
  const [runError, setRunError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setPreview(null);
    setPreviewError(null);
    setAttached(null);
    if (threadId !== null) {
      rpc
        .call("listAttachments", { threadId })
        .then((data) => {
          if (cancelled) return;
          const row = data.attachments.find((a) => a.threadId === threadId);
          setAttached((row?.outcomeIds ?? []).includes(outcomeId));
        })
        .catch(() => {
          if (cancelled) return;
          setAttached(false);
        });
    }
    rpc
      .call("previewInputs", { id: outcomeId, ...(threadId !== null ? { threadId } : {}) })
      .then((data) => {
        if (cancelled) return;
        setPreview({ inputs: data.inputs, gaps: data.gaps });
        const seeded: Record<string, string> = {};
        for (const gap of data.gaps) seeded[gap] = "";
        setFills(seeded);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setPreviewError(rpcErrorMessage(error instanceof Error ? error.message : String(error)));
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outcomeId, threadId]);

  const hasErrors = preview?.inputs.some((input) => input.error !== null) ?? false;
  const missingFills = (preview?.gaps ?? []).filter((gap) => (fills[gap] ?? "") === "");
  const canExecute = preview !== null && !hasErrors && missingFills.length === 0 && !running;

  async function execute() {
    setRunning(true);
    setRunError(null);
    setResult(null);
    try {
      const answer = await rpc.call("execute", {
        id: outcomeId,
        ...(threadId !== null ? { threadId } : {}),
        fills,
      });
      setResult(answer.run);
    } catch (error) {
      setRunError(rpcErrorMessage(error instanceof Error ? error.message : String(error)));
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <div>
          <p className="text-sm font-medium">
            {threadId !== null ? `Attach Outcome: ${outcomeName}` : `Run Outcome: ${outcomeName}`}
          </p>
          <p className="text-xs text-muted-foreground">
            {threadId !== null ? "Against this thread — inputs auto-connected from it." : "Standalone run — thread-backed pre-actions are unavailable."}
          </p>
        </div>
        <Button variant="ghost" size="sm" onClick={onClose}>
          Close
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 text-sm">
        {previewError !== null && (
          <p className="text-destructive">Preview failed: {previewError}</p>
        )}
        {threadId !== null && attached !== null && (
          <section className="mb-3 rounded border border-border p-2">
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={attached}
                onChange={(event) => {
                  const next = event.target.checked;
                  setAttached(next);
                  const call = next ? "attachOutcome" : "detachOutcome";
                  rpc.call(call, { threadId, outcomeId }).catch(() => setAttached(!next));
                }}
              />
              <span>
                <span className="font-medium">Watch this thread with the Outcome's triggers.</span>{" "}
                <span className="text-xs text-muted-foreground">
                  While attached, the trigger rules fire this Outcome automatically on this thread
                  (master switch: the plugin settings' "Auto-triggers enabled").
                </span>
              </span>
            </label>
          </section>
        )}
        {preview !== null && (
          <>
            <section>
              <p className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                Passed into the decision model
              </p>
              <ul className="mb-3 space-y-1">
                {preview.inputs.map((input, index) => (
                  <li key={index} className="rounded border border-border px-2 py-1">
                    <span className="font-medium">{input.label}</span>{" "}
                    <span className="text-muted-foreground">
                      ({input.source}, {input.chars} chars)
                    </span>
                    {input.error !== null && (
                      <span className="text-destructive"> — {input.error}</span>
                    )}
                  </li>
                ))}
                {preview.inputs.length === 0 && (
                  <li className="text-muted-foreground">No pre-actions — the question runs bare.</li>
                )}
              </ul>
            </section>
            {preview.gaps.length > 0 && (
              <section className="mb-3">
                <p className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  Template gaps
                </p>
                {preview.gaps.map((gap) => (
                  <div key={gap} className="mb-2">
                    <Label className="mb-1 block text-xs">${"{" + gap + "}"}</Label>
                    <Input
                      value={fills[gap] ?? ""}
                      onChange={(event) =>
                        setFills((current) => ({ ...current, [gap]: event.target.value }))
                      }
                      placeholder={`Fill ${gap}`}
                    />
                  </div>
                ))}
              </section>
            )}
            {missingFills.length > 0 && (
              <p className="mb-2 text-xs text-muted-foreground">
                Waiting for {missingFills.length} gap fill{missingFills.length === 1 ? "" : "s"}.
              </p>
            )}
          </>
        )}
        {result !== null && (
          <section className="mt-3 rounded border border-border p-3">
            <p className="mb-1 font-medium">
              {result.status === "success" ? "Ran." : "Failed."} {result.answerSummary}
            </p>
            <p className="text-xs text-muted-foreground">{result.routingNote}</p>
            {result.slotLabel !== null && (
              <p className="mt-1 text-xs">Routed to slot: {result.slotLabel}</p>
            )}
            {result.sideEffectResults.length > 0 && (
              <ul className="mt-2 space-y-1 text-xs">
                {result.sideEffectResults.map((effect, index) => (
                  <li key={index} className={effect.ok ? "" : "text-destructive"}>
                    {effect.ok ? "✓" : "✗"} {effect.label}: {effect.detail}
                  </li>
                ))}
              </ul>
            )}
            {result.error !== null && <p className="mt-2 text-xs text-destructive">{result.error}</p>}
          </section>
        )}
        {runError !== null && <p className="mt-3 text-destructive">{runError}</p>}
      </div>
      <div className="border-t border-border px-4 py-3">
        <Button onClick={() => void execute()} disabled={!canExecute}>
          {running ? "Executing…" : "Execute Outcome Now"}
        </Button>
      </div>
    </div>
  );
}

/** The picker step: choose among the enabled Outcomes when none was pre-picked. */
export function OutcomePicker({
  threadId,
  onPicked,
  onClose,
}: {
  threadId: string | null;
  onPicked: (picked: { id: string; name: string }) => void;
  onClose: () => void;
}) {
  const rpc = useOutcomesRpc();
  const [outcomes, setOutcomes] = useState<Array<{ id: string; name: string; icon: string; description: string }> | null>(null);
  const [attachedIds, setAttachedIds] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    rpc
      .call("runnableOutcomes", {})
      .then((data) => {
        if (cancelled) return;
        setOutcomes(data.outcomes);
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        setError(rpcErrorMessage(cause instanceof Error ? cause.message : String(cause)));
      });
    if (threadId !== null) {
      rpc
        .call("listAttachments", { threadId })
        .then((data) => {
          if (cancelled) return;
          const row = data.attachments.find((a) => a.threadId === threadId);
          setAttachedIds(new Set(row?.outcomeIds ?? []));
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId]);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <div>
          <p className="text-sm font-medium">
            {threadId !== null ? "Attach Outcome to this Thread" : "Run an Outcome"}
          </p>
          <p className="text-xs text-muted-foreground">
            {threadId !== null
              ? "Attaching arms the Outcome's triggers on this thread; Execute Now also runs it once immediately."
              : "Pick the Outcome to run standalone (thread-backed pre-actions are unavailable)."}
          </p>
        </div>
        <Button variant="ghost" size="sm" onClick={onClose}>
          Close
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2 text-sm">
        {error !== null && <p className="px-2 py-3 text-destructive">{error}</p>}
        {outcomes !== null && outcomes.length === 0 && (
          <p className="px-2 py-6 text-center text-muted-foreground">
            No enabled Outcomes. Author and enable one in the Outcomes dashboard.
          </p>
        )}
        <ul className="space-y-1">
          {(outcomes ?? []).map((outcome) => (
            <li key={outcome.id}>
              <button
                type="button"
                className="w-full rounded px-2 py-2 text-left hover:bg-state-hover"
                onClick={() => onPicked({ id: outcome.id, name: outcome.name })}
              >
                <span className="flex items-center gap-1">
                  <span className="block font-medium">{outcome.name}</span>
                  {threadId !== null && attachedIds.has(outcome.id) && (
                    <span className="rounded bg-emerald-500/15 px-1 py-0.5 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                      attached
                    </span>
                  )}
                </span>
                {outcome.description !== "" && (
                  <span className="block truncate text-xs text-muted-foreground">{outcome.description}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/**
 * The app-wide overlay: one run modal (or its picker step) at a time, driven
 * by the run-bus. A request without a pre-picked outcome shows the picker
 * first; picking swaps in the run modal with the request's thread carried.
 */
export function OutcomesRunOverlay({
  render,
}: {
  render: (props: RunModalProps) => React.ReactNode;
}) {
  const [request, setRequest] = useState<RunRequest | null>(null);
  useEffect(() => {
    return subscribeToRunRequests(setRequest);
  }, []);
  if (request === null) return null;
  const closeModal = () => clearRun();
  const picked = (outcome: { id: string; name: string }) => {
    requestRun({ ...request, outcomeId: outcome.id, outcomeName: outcome.name });
  };
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6">
      <div className="flex h-[60vh] max-h-[600px] w-[640px] max-w-full flex-col overflow-hidden rounded-lg border border-border bg-background shadow-lg">
        {request.outcomeId === null ? (
          <OutcomePicker threadId={request.threadId} onPicked={picked} onClose={closeModal} />
        ) : (
          render({
            outcomeId: request.outcomeId,
            outcomeName: request.outcomeName,
            threadId: request.threadId,
            onClose: closeModal,
          })
        )}
      </div>
    </div>
  );
}

/** The embedded orchestrator view: picker + run modal in one panel body. */
export function OutcomeRunnerPanel() {
  const [picked, setPicked] = useState<{ id: string; name: string } | null>(null);
  if (picked === null) {
    return <OutcomePicker threadId={null} onPicked={setPicked} onClose={() => setPicked(null)} />;
  }
  return (
    <OutcomeRunModal
      outcomeId={picked.id}
      outcomeName={picked.name}
      threadId={null}
      onClose={() => setPicked(null)}
    />
  );
}
