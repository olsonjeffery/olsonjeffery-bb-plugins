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
import { clearRun, subscribeToRunRequests } from "@/components/run-bus.js";
import { rpcErrorMessage, useOutcomesRpc } from "@/components/use-outcomes.js";
import type { RunRecordDto } from "@/contract.js";

interface RunModalProps {
  outcomeId: string;
  outcomeName: string;
  threadId: string | null;
  onClose: () => void;
}

/** The modal body: preview, fills, execute, result. */
export function OutcomeRunModal({ outcomeId, outcomeName, threadId, onClose }: RunModalProps) {
  const rpc = useOutcomesRpc();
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
          <p className="text-sm font-medium">Run Outcome: {outcomeName}</p>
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

/** The app-wide overlay: one run modal at a time, driven by the run-bus. */
export function OutcomesRunOverlay({
  render,
}: {
  render: (props: RunModalProps) => React.ReactNode;
}) {
  const [request, setRequest] = useState<RunModalProps | null>(null);
  useEffect(() => {
    return subscribeToRunRequests((run) => {
      setRequest(
        run === null
          ? null
          : {
              outcomeId: run.outcomeId,
              outcomeName: run.outcomeName,
              threadId: run.threadId,
              onClose: () => clearRun(),
            },
      );
    });
  }, []);
  if (request === null) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6">
      <div className="flex h-[60vh] max-h-[600px] w-[640px] max-w-full flex-col overflow-hidden rounded-lg border border-border bg-background shadow-lg">
        {render(request)}
      </div>
    </div>
  );
}
