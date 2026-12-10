// OutcomeList.tsx — the dashboard rail: the library of Outcomes, search,
// and New. Modeled on the Question Library's rail.

import { useState } from "react";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import type { OutcomeSummary } from "@/contract.js";

export function OutcomeList({
  outcomes,
  selectedId,
  onSelect,
  onNew,
  onRun,
}: {
  outcomes: OutcomeSummary[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onNew: () => void;
  onRun: (outcome: { id: string; name: string }) => void;
}) {
  const [query, setQuery] = useState("");
  const needle = query.toLowerCase();
  const filtered = outcomes.filter(
    (outcome) =>
      needle === "" ||
      outcome.name.toLowerCase().includes(needle) ||
      outcome.description.toLowerCase().includes(needle),
  );
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between px-3 pt-3">
        <p className="text-sm font-medium">Outcomes</p>
        <Button size="sm" variant="outline" onClick={onNew}>
          New
        </Button>
      </div>
      <div className="px-3 py-2">
        <Input
          className="h-8"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search the library…"
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        <ul className="space-y-1">
          {filtered.map((outcome) => (
            <li key={outcome.id}>
              <button
                type="button"
                className={`w-full rounded px-2 py-1.5 text-left text-sm hover:bg-state-hover ${
                  outcome.id === selectedId ? "bg-state-active" : ""
                }`}
                onClick={() => onSelect(outcome.id)}
              >
                <span className="flex items-center gap-1">
                  <span className="block truncate font-medium">
                    {outcome.name === "" ? "Untitled outcome" : outcome.name}
                  </span>
                  <span className="flex-1" />
                  {outcome.enabled && (
                    <span
                      role="button"
                      title="Run this Outcome (standalone)"
                      className="rounded px-1 py-0.5 text-xs text-muted-foreground hover:bg-state-hover"
                      onClick={(event) => {
                        event.stopPropagation();
                        onRun({ id: outcome.id, name: outcome.name });
                      }}
                    >
                      ▶ Run
                    </span>
                  )}
                </span>
                <span className="block truncate text-xs text-muted-foreground">
                  {outcome.enabled ? "" : "draft · "}
                  {outcome.questionKind} · {outcome.preActionCount} pre · {outcome.triggerCount} triggers
                </span>
              </button>
            </li>
          ))}
          {filtered.length === 0 && (
            <li className="px-2 py-6 text-center text-xs text-muted-foreground">
              No outcomes yet — build the first one.
            </li>
          )}
        </ul>
      </div>
    </div>
  );
}
