// EntryEditor.tsx — one entry's authoring surface: a name header (locked
// once stored), three tabs (Question builder / State & Instruction / Run),
// and an autosave with a Delete button. There is no Save button: field
// changes debounce into a dmqlSet call (the Outcomes editor's pattern),
// with the pending tail flushed on unmount and window blur, and a
// Saving…/Saved ✓ indicator in the header. A new entry persists the moment
// it carries a valid name and a non-empty instruction; the run tab needs
// the entry stored first (runs execute the library's saved contents).

import { useEffect, useMemo, useRef, useState } from "react";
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
import { useAutosave, useAutosaveDebounce, type SaveStatus } from "./use-autosave";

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

function draftOf(stored: DmqlEntry): Draft {
  return {
    uniqueName: stored.uniqueName,
    kind: stored.kind,
    question: stored.question as Record<string, unknown>,
    stateSources: stored.stateSources,
    instruction: stored.instruction,
  };
}

/** The fields the autosave diff compares — everything the form edits. */
function signatureOf(source: Draft): Record<string, unknown> {
  return {
    kind: source.kind,
    question: source.question,
    stateSources: source.stateSources,
    instruction: source.instruction,
  };
}

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

type Tab = "question" | "state" | "run";

const TABS: Array<{ id: Tab; label: string }> = [
  { id: "question", label: "Question" },
  { id: "state", label: "State & Instruction" },
  { id: "run", label: "Run" },
];

function SaveStatusIndicator({ status }: { status: SaveStatus }) {
  if (status === "idle" || status === "saved") {
    return status === "saved" ? (
      <span className="text-xs text-muted-foreground">Saved ✓</span>
    ) : null;
  }
  return (
    <span className="text-xs text-muted-foreground">
      {status === "saving" ? "Saving…" : "Save failed — retrying on next edit"}
    </span>
  );
}

export function EntryEditor({
  stored,
  systemoneEnabled,
  onSaved,
  onDeleted,
  onBack,
}: {
  /** The stored entry, or null while authoring a brand-new one. */
  stored: DmqlEntry | null;
  systemoneEnabled: boolean;
  /** Called with the stored entry name after a successful autosave. */
  onSaved: (uniqueName: string) => void;
  /** Called after a successful delete (the record is going away). */
  onDeleted: () => void;
  onBack: () => void;
}) {
  const rpc = useDmqlRpc();
  const isNew = stored === null;
  const [draft, setDraft] = useState<Draft>(() =>
    stored === null ? blankDraft() : draftOf(stored),
  );
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("question");

  // The autosave baseline: what the server last confirmed. null until the
  // first save lands, so nothing re-saves until there is a stored view to
  // diff against.
  const savedRef = useRef<Record<string, unknown> | null>(
    stored === null ? null : signatureOf(stored),
  );
  const draftRef = useRef(draft);
  draftRef.current = draft;

  // Remount-safe: when the editor starts editing a different stored entry
  // (keyed remount also protects this, but stay honest), re-seed the draft.
  useEffect(() => {
    if (stored !== null) {
      setDraft(draftOf(stored));
      savedRef.current = signatureOf(stored);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stored?.uniqueName]);

  const gaps = useMemo(() => findDmqlGaps(draft.question as never), [draft.question]);
  const nameValid = NAME_PATTERN.test(draft.uniqueName);

  /** Autosave's persist body: gated like the old Save button (a valid name
   * and a non-empty instruction) so an incomplete draft never spawns a
   * failing round trip; a refusal surfaces verbatim and retries on the
   * next edit, never loops. */
  async function persistDraft(): Promise<void> {
    const current = draftRef.current;
    if (!NAME_PATTERN.test(current.uniqueName) || current.instruction.trim() === "") return;
    const baseline = savedRef.current;
    if (
      baseline !== null &&
      JSON.stringify(baseline) === JSON.stringify(signatureOf(current))
    ) {
      return; // nothing changed since the last confirmed save
    }
    try {
      const { entry: savedEntry } = await rpc.call("dmqlSet", {
        entry: {
          uniqueName: current.uniqueName,
          kind: current.kind,
          question: current.question,
          stateSources: current.stateSources,
          instruction: current.instruction,
        },
      });
      if (savedEntry === null) throw new Error("The library did not return the stored entry.");
      savedRef.current = signatureOf({
        uniqueName: savedEntry.uniqueName,
        kind: savedEntry.kind,
        question: savedEntry.question as Record<string, unknown>,
        stateSources: savedEntry.stateSources,
        instruction: savedEntry.instruction,
      });
      setError(null);
      onSaved(savedEntry.uniqueName);
    } catch (cause) {
      setError(rpcErrorMessage(cause));
      throw cause;
    }
  }

  const autosave = useAutosave(persistDraft, false);
  useAutosaveDebounce(autosave, [draft], false);

  async function remove() {
    if (stored === null) return;
    // Deleting discards any pending edits: the unmount flush must arrive at
    // a no-op instead of saving into the deleted row.
    autosave.cancel();
    setDeleting(true);
    setError(null);
    try {
      await rpc.call("dmqlDelete", { uniqueName: stored.uniqueName });
      toast.success(`Deleted "${stored.uniqueName}"`);
      onDeleted();
    } catch (cause) {
      setError(rpcErrorMessage(cause));
      setDeleting(false);
      setConfirmDelete(false);
    }
  }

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
          <div className="flex shrink-0 items-center gap-2">
            <SaveStatusIndicator status={autosave.status} />
            {!isNew && (
              confirmDelete ? (
                <>
                  <Button
                    variant="destructive"
                    size="sm"
                    disabled={deleting}
                    onClick={() => void remove()}
                  >
                    {deleting ? "Deleting…" : "Confirm delete"}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={deleting}
                    onClick={() => setConfirmDelete(false)}
                  >
                    Cancel
                  </Button>
                </>
              ) : (
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-destructive hover:text-destructive"
                  disabled={deleting}
                  onClick={() => setConfirmDelete(true)}
                >
                  Delete
                </Button>
              )
            )}
          </div>
        </div>
        {!nameValid && draft.uniqueName !== "" && (
          <p className="text-xs text-destructive">
            Letters, digits, “.”, “_”, “-” only; must start with a letter or digit.
          </p>
        )}
        {error !== null && <p className="text-xs text-destructive">{error}</p>}
        <div className="flex gap-1">
          {TABS.map((entry) => (
            <button
              key={entry.id}
              type="button"
              onClick={() => {
                if (entry.id === "run" && stored === null) {
                  toast.error(
                    "The entry saves automatically once it has a name and an instruction — the Run tab opens on the stored entry.",
                  );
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
              disabled={false}
              onChange={(kind, question) =>
                setDraft((current) => ({ ...current, kind, question: question as Record<string, unknown> }))
              }
            />
          )}
          {tab === "state" && (
            <StateTab
              stateSources={draft.stateSources}
              instruction={draft.instruction}
              disabled={false}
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
