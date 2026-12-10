// RunsView.tsx — recent runs: what was passed in, what the model answered,
// which slot won, and what the side effects did. The "legible decision"
// record, read back.

import type { RunRecordDto } from "@/contract.js";

export function RunsView({ runs }: { runs: RunRecordDto[] }) {
  if (runs.length === 0) {
    return (
      <div className="grid h-full place-items-center p-6 text-center text-sm text-muted-foreground">
        No runs recorded yet. Run an Outcome from the library or a thread menu.
      </div>
    );
  }
  return (
    <div className="h-full min-h-0 overflow-y-auto p-4 text-sm">
      <ul className="space-y-2">
        {runs.map((run) => (
          <li key={run.id} className="rounded border border-border p-3">
            <div className="flex items-center gap-2">
              <span className={run.status === "success" ? "text-emerald-600" : "text-destructive"}>
                {run.status === "success" ? "✓" : "✗"}
              </span>
              <span className="font-medium">{run.outcomeName}</span>
              <span className="text-xs text-muted-foreground">
                {new Date(run.startedAt).toLocaleString()} · {run.cause}
              </span>
            </div>
            <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
              {run.inputs.map((input, index) => (
                <li key={index}>
                  input: {input.label} ({input.chars} chars → {input.routedTo}
                  {input.truncated ? ", truncated" : ""})
                </li>
              ))}
            </ul>
            <p className="mt-1 text-xs">answer: {run.answerSummary || (run.error !== null ? run.error : "—")}</p>
            <p className="text-xs text-muted-foreground">{run.routingNote}</p>
            {run.sideEffectResults.length > 0 && (
              <ul className="mt-1 space-y-0.5 text-xs">
                {run.sideEffectResults.map((effect, index) => (
                  <li key={index} className={effect.ok ? "" : "text-destructive"}>
                    {effect.ok ? "✓" : "✗"} {effect.label}: {effect.detail}
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
