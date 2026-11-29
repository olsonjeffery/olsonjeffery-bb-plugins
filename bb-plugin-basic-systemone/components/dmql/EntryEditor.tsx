// EntryEditor.tsx — one entry's authoring surface: a name header (locked
// once stored), three tabs (Question builder / State & Instruction / Run),
// and Save. The run tab needs the entry stored first: runs execute the
// library's saved contents, never an unsaved draft.

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { KIND_LABELS } from "@/dmql-ui";
import type { DmqlEntry } from "@/contract";
import { findDmqlGaps } from "@/dmql";
import { QuestionTab } from "./QuestionTab";
import { StateTab } from "./StateTab";
import { RunTab } from "./RunTab";
import { rpcErrorMessage, useDmqlRpc } from "./use-dmql";

type Draft = {
  uniqueName: string;
  kind: "noul" | "choice" | "score";
  question: Record<string, unknown>;
  stateSources: Array<{ type: "text"; content: string } | { type: "docs"; vaultId: string; path: string }>;
  instruction: string;
};

function blankDraft(): Draft {
  return {
    uniqueName: "",
    kind: "noul",
    question: { type: "noul" },
    stateSources: [],
    instruction: "",
  };
}

type Tab = "question" | "state" | "run";

const TABS: Array<{ id: Tab; label: string }> = [
  { id: "question", label: "Question" },
  { id: "state", label: "State & Instruction" },
  { id: "run", label: "Run" },
];

export function EntryEditor({
  stored,
  systemoneEnabled,
  onSaved,
  onBack,
}: {
  /** The stored entry, or null while authoring a brand-new one. */
  stored: DmqlEntry | null;
  systemoneEnabled: boolean;
  /** Called with the stored entry name after a successful save. */
  onSaved: (uniqueName: string) => void;
  onBack: () => void;
}) {
  const rpc = useDmqlRpc();
  const isNew = stored === null;
  const [draft, setDraft] = useState<Draft>(() =>
    stored === null
      ? blankDraft()
      : {
          uniqueName: stored.uniqueName,
          kind: stored.kind,
          question: stored.question as Record<string, unknown>,
          stateSources: stored.stateSources,
          instruction: stored.instruction,
        },
  );
  const [tab, setTab] = useState<Tab>("question");
  const [saving, setSaving] = useState(false);

  // Remount-safe: when the editor starts editing a different stored entry
  // (keyed remount also protects this, but stay honest), re-seed the draft.
  useEffect(() => {
    if (stored !== null) {
      setDraft({
        uniqueName: stored.uniqueName,
        kind: stored.kind,
        question: stored.question as Record<string, unknown>,
        stateSources: stored.stateSources,
        instruction: stored.instruction,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stored?.uniqueName]);

  const gaps = useMemo(() => findDmqlGaps(draft.question as never), [draft.question]);
  const nameValid = /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(draft.uniqueName);
  const dirty =
    stored === null ||
    JSON.stringify({
      kind: stored.kind,
      question: stored.question,
      stateSources: stored.stateSources,
      instruction: stored.instruction,
    }) !==
      JSON.stringify({
        kind: draft.kind,
        question: draft.question,
        stateSources: draft.stateSources,
        instruction: draft.instruction,
      });

  const save = async () => {
    setSaving(true);
    try {
      const { entry: savedEntry } = await rpc.call("dmqlSet", {
        entry: {
          uniqueName: draft.uniqueName,
          kind: draft.kind,
          question: draft.question,
          stateSources: draft.stateSources,
          instruction: draft.instruction,
        },
      });
      if (savedEntry === null) throw new Error("The library did not return the stored entry.");
      toast.success(`Stored "${savedEntry.uniqueName}"`);
      onSaved(savedEntry.uniqueName);
    } catch (cause) {
      toast.error(rpcErrorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 space-y-3 border-b border-border p-4">
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={onBack}>
            ← Library
          </Button>
          <span className="text-xs text-muted-foreground">
            {isNew ? "New entry" : KIND_LABELS[draft.kind]}
          </span>
        </div>
        <div className="flex items-end gap-2">
          <div className="min-w-0 flex-1 space-y-1">
            <label htmlFor="dmql-name" className="text-xs font-medium text-muted-foreground">
              Unique name {isNew ? "" : "(locked — the key for CLI get/set/run)"}
            </label>
            <Input
              id="dmql-name"
              value={draft.uniqueName}
              disabled={!isNew}
              placeholder="e.g. sentiment-polarity"
              className="font-mono"
              onChange={(event) =>
                setDraft((current) => ({ ...current, uniqueName: event.target.value }))
              }
            />
          </div>
          <Button onClick={save} disabled={saving || !nameValid || draft.instruction.trim() === ""}>
            {saving ? "Saving…" : isNew ? "Create" : dirty ? "Save" : "Saved"}
          </Button>
        </div>
        {!nameValid && (
          <p className="text-xs text-destructive">
            Letters, digits, “.”, “_”, “-” only; must start with a letter or digit.
          </p>
        )}
        <div className="flex gap-1">
          {TABS.map((entry) => (
            <button
              key={entry.id}
              type="button"
              onClick={() => {
                if (entry.id === "run" && isNew) {
                  toast.error("Save the entry first — runs execute the library's saved contents.");
                  return;
                }
                setTab(entry.id);
              }}
              aria-current={tab === entry.id ? "page" : undefined}
              className={`rounded-md px-3 py-1.5 text-sm ${
                tab === entry.id
                  ? "bg-accent font-medium"
                  : "text-muted-foreground hover:bg-accent/60"
              }`}
            >
              {entry.label}
              {entry.id === "run" && !systemoneEnabled ? " ⚠" : ""}
            </button>
          ))}
        </div>
        {gaps.length > 0 && (
          <p className="text-xs text-muted-foreground">
            {gaps.length} template gap{gaps.length === 1 ? "" : "s"}: {gaps.join(", ")}
          </p>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="mx-auto w-full max-w-3xl">
          {tab === "question" && (
            <QuestionTab
              kind={draft.kind}
              question={draft.question as never}
              disabled={saving}
              onChange={(kind, question) =>
                setDraft((current) => ({ ...current, kind, question: question as Record<string, unknown> }))
              }
            />
          )}
          {tab === "state" && (
            <StateTab
              stateSources={draft.stateSources}
              instruction={draft.instruction}
              disabled={saving}
              onChange={(stateSources, instruction) =>
                setDraft((current) => ({ ...current, stateSources, instruction }))
              }
            />
          )}
          {tab === "run" && stored !== null && (
            <RunTab entry={stored} disabled={!systemoneEnabled} />
          )}
        </div>
      </div>
    </div>
  );
}
