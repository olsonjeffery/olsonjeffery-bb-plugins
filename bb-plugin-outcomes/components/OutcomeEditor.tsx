// OutcomeEditor.tsx — the Outcome editor: definition, pre-actions with
// routing, trigger rules, answer constraints with slots and side effects.
// The editor autosaves: every field change debounces (600ms) into a
// `saveOutcome` call, with the pending tail flushed on unmount and window
// blur (the Personas plugin's editor pattern). A save that lands advances
// the baseline. Validation failures report verbatim; there is no Save
// button — the autosave is the only writer, so a manual flush would be a
// second source of truth for the same row.

import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { Label } from "@/components/ui/label.js";
import { NativeSelect } from "@/components/ui/native-select.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { Textarea } from "@/components/ui/textarea.js";
import { PRE_ACTION_LABELS, TRIGGER_LABELS, type JsonObject, type PreActionKind, type SideEffect } from "@/outcomes.js";
import { useOutcomesQuery, useOutcomesRpc, type OutcomesRpc } from "@/components/use-outcomes.js";
import { useAutosave, useAutosaveDebounce, type SaveStatus } from "@/components/use-autosave.js";
import {
  TRIGGER_OPTIONS,
  constraintsForKind,
  newDraft,
  newPreAction,
  dropUndefinedDeep,
  newSideEffect,
  newTrigger,
  randomId,
  type EditorConstraints,
  type EditorOutcome,
  type EditorPreAction,
  type EditorSlot,
} from "@/components/shapes.js";
import type { DmqlEntrySummary } from "@/contract.js";

interface OutcomeEditorProps {
  /**
   * The stored Outcome, or null for a fresh draft. Every draft (stored or
   * not) carries a stable id up front, so autosave can persist it before
   * the first explicit save — the "New" button's blank form is a real, new
   * draft either way.
   */
  stored: EditorOutcome | null;
  entries: DmqlEntrySummary[];
  rpc: OutcomesRpc;
  /** Called after every confirmed autosave. `followRoute` is true only when
   * the save should carry the route with it — a new draft's first save while
   * the editor is still mounted (the create flow's route swap). An unmount
   * flush (the user navigating elsewhere) never asks for navigation, or the
   * app would yank the user back to the saved row — the "first click snaps
   * back" bug. */
  onSaved: (id: string, opts?: { followRoute: boolean }) => void;
  /** Called after a successful delete (the Outcome is gone server-side). */
  onDeleted: () => void;
}

export function OutcomeEditor({ stored, entries, rpc, onSaved, onDeleted }: OutcomeEditorProps) {
  // A fresh draft mints its id here so the first autosave persists the same
  // row the later navigation lands on.
  const [draft, setDraft] = useState<EditorOutcome>(
    stored ?? newDraft("", "noul"),
  );
  const [deleting, setDeleting] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The autosave baseline: what the server last confirmed. null until the
  // first save lands (or while going away), so nothing re-saves until there
  // is a stored view to diff against.
  const savedRef = useRef<EditorOutcome | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  // Set by THIS effect's cleanup — registered before the autosave hook's, so
  // on unmount the flag flips before the flush runs and the flush's save
  // reports followRoute: false (the user is already heading elsewhere).
  const leftRef = useRef(false);
  useEffect(() => () => { leftRef.current = true; }, []);

  const selectedEntry = entries.find((entry) => entry.uniqueName === draft.dmqlEntry) ?? null;
  // The persona and LRQ dropdowns: loaded once, empty when their plugins
  // are absent (the spawn side effect then shows no picker).
  const personas = useOutcomesQuery(async () => (await rpc.call("personaOptions", null)).personas, "personas");
  const lrqs = useOutcomesQuery(async () => (await rpc.call("lrqOptions", null)).lrqs, "lrqs");

  const patch = (next: Partial<EditorOutcome>) => setDraft((current) => ({ ...current, ...next }));

  /** The wire Outcome shape: the editor-only pre-action fields collapse
   * back into the model's wire shape. Routing is always STATE — the editor
   * no longer exposes gap routing (the run modal's manual fills cover the
   * gap-carrying entries), and labels are the server's defaults; raw-JSON
   * authoring can still route to gaps through the API. dropUndefinedDeep is
   * the JSON-clean backstop: one explicitly-undefined property anywhere in
   * the draft would make the whole saveOutcome RPC payload fail the host's
   * JSON validation ("rpc input … is not a JSON value"). */
  function wireOutcome(source: EditorOutcome): Record<string, unknown> {
    const { id, name, description, icon, enabled, dmqlEntry, preActions, triggers, constraints } = source;
    return dropUndefinedDeep({
      id,
      name,
      description,
      icon,
      enabled,
      dmqlEntry,
      preActions: preActions.map((action) => {
        const { id: _id, label: _label, routing: _routing, ...rest } = action;
        return {
          ...rest,
          routing: { type: "state" },
        };
      }),
      triggers,
      constraints,
    });
  }

  /** The fields the autosave diff compares — everything the form edits,
   * minus the server-owned timestamps the stored blob carries. */
  function storedOutcome(source: EditorOutcome): Record<string, unknown> {
    const { createdAt: _createdAt, updatedAt: _updatedAt, ...rest } = source;
    return rest;
  }

  /** Autosave's persist body: sends whatever changed since the last
   * confirmed save. Gated until the form holds enough for the server's
   * first checks (a name and a picked DMQL entry), so an untouched blank
   * draft never spawns a failing round trip; a shape the server would
   * refuse (e.g. a choice question with no choice slots yet) surfaces the
   * error verbatim and retries on the next edit, never loops. */
  async function persistDraft(): Promise<void> {
    const base = savedRef.current;
    const current = draftRef.current;
    if (base === null) {
      if (current.name.trim() === "" || current.dmqlEntry === "") return;
    } else if (JSON.stringify(storedOutcome(base)) === JSON.stringify(storedOutcome(current))) {
      return; // nothing changed since the last confirmed save
    }
    try {
      const response = await rpc.call("saveOutcome", { outcome: wireOutcome(current) });
      // The server trims and normalizes (name, description, icon); record
      // the stored blob as the baseline so the next diff compares like-for-like
      // and a save that lands does not re-fire.
      savedRef.current = response.outcome as EditorOutcome;
      setError(null);
      onSaved(response.id, { followRoute: stored === null && !leftRef.current });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      throw cause;
    }
  }

  const autosave = useAutosave(persistDraft, false);
  useAutosaveDebounce(autosave, [draft], false);

  // If the parent swapped the underlying record (a different Outcome at the
  // same route), reseed the form from the new one.
  useEffect(() => {
    if (stored === null) return;
    setDraft(stored);
    savedRef.current = stored;
  }, [stored]);

  async function remove() {
    if (stored === null) return;
    setDeleteOpen(false);
    // Deleting discards any pending edits: the unmount flush must arrive at
    // a no-op instead of saving into the deleted row.
    autosave.cancel();
    setDeleting(true);
    setError(null);
    try {
      await rpc.call("deleteOutcome", { id: stored.id });
      onDeleted();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setDeleting(false);
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">
            {draft.name === "" ? "New Outcome" : draft.name}
          </p>
          <p className="text-xs text-muted-foreground">
            A decision-model micro-orchestration: pre-actions → question → constraints → side effects.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <SaveStatusIndicator status={autosave.status} />
          {stored !== null && (
            <Button
              variant="ghost"
              size="sm"
              className="text-destructive hover:text-destructive"
              disabled={deleting}
              onClick={() => setDeleteOpen(true)}
            >
              {deleting ? "Deleting…" : "Delete"}
            </Button>
          )}
        </div>
      </div>
      {error !== null && <p className="px-4 pt-3 text-sm text-destructive">{error}</p>}
      {/* Deleting is irreversible, so it always goes through this in-app
          confirmation — window.confirm does not run inside the bb app. */}
      <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              Delete {draft.name === "" ? "this Outcome" : `"${draft.name}"`}? This cannot be undone.
            </DialogTitle>
            <DialogDescription>
              The Outcome is removed from the library. Threads that had it
              attached stop watching its triggers; recorded runs stay.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setDeleteOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              disabled={deleting}
              onClick={() => void remove()}
            >
              {deleting ? "Deleting…" : "Delete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-4 py-4 text-sm">
        {/* Definition */}
        <section className="space-y-2">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Definition</p>
          <div className="grid grid-cols-[1fr_7rem] gap-2">
            <div>
              <Label className="mb-1 block text-xs">Name</Label>
              <Input value={draft.name} onChange={(event) => patch({ name: event.target.value })} placeholder="e.g. Sentiment gate" />
            </div>
            <div>
              <Label className="mb-1 block text-xs">Icon</Label>
              <Input value={draft.icon} onChange={(event) => patch({ icon: event.target.value })} placeholder="Target" />
            </div>
          </div>
          <div>
            <Label className="mb-1 block text-xs">Description / pitch</Label>
            <Textarea
              value={draft.description}
              onChange={(event) => patch({ description: event.target.value })}
              placeholder="What this Outcome judges and what it does about it."
              rows={2}
            />
          </div>
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={draft.enabled}
              onChange={(event) => patch({ enabled: event.target.checked })}
            />
            Enabled (shows in the thread menu's Run Outcome dropdown; auto-triggers fire it)
          </label>
          <div>
            <Label className="mb-1 block text-xs">Question — DMQL entry (from Basic SystemOne)</Label>
            <NativeSelect
              value={draft.dmqlEntry}
              onChange={(event) => {
                const entry = entries.find((e) => e.uniqueName === event.target.value) ?? null;
                setDraft((current) => ({
                  ...current,
                  dmqlEntry: event.target.value,
                  constraints: entry === null ? current.constraints : constraintsForKind(entry.kind, current.constraints),
                }));
              }}
            >
              <option value="">— pick a DMQL entry —</option>
              {entries.map((entry) => (
                <option key={entry.uniqueName} value={entry.uniqueName}>
                  [{entry.kind}] {entry.uniqueName} — {entry.instruction}
                </option>
              ))}
            </NativeSelect>
          </div>
        </section>

        {/* Pre-actions */}
        <section>
          <div className="mb-2 flex items-center justify-between">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Pre-actions (ran before the question; routed to a gap or STATE)
            </p>
            <AddPreAction onAdd={(action) => patch({ preActions: [...draft.preActions, action] })} />
          </div>
          <ul className="space-y-2">
            {draft.preActions.map((action, index) => (
              <li key={action.id} className="rounded border border-border p-2">
                <div className="flex items-center gap-2">
                  <span className="font-medium">{action.label ?? PRE_ACTION_LABELS[action.kind]}</span>
                  <span className="text-xs text-muted-foreground">{action.kind}</span>
                  <div className="flex-1" />
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => patch({ preActions: draft.preActions.filter((_, i) => i !== index) })}
                  >
                    Remove
                  </Button>
                </div>
                <PreActionFields
                  action={action}
                  onChange={(next) =>
                    patch({ preActions: draft.preActions.map((a, i) => (i === index ? next : a)) })
                  }
                />
              </li>
            ))}
            {draft.preActions.length === 0 && (
              <li className="text-xs text-muted-foreground">No pre-actions yet.</li>
            )}
          </ul>
        </section>

        {/* Triggers */}
        <section>
          <div className="mb-2 flex items-center justify-between">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Trigger rules (OR'd, first-to-match wins, throttled)
            </p>
            <AddTrigger onAdd={(rule) => patch({ triggers: [...draft.triggers, rule] })} />
          </div>
          <ul className="space-y-2">
            {draft.triggers.map((rule, index) => (
              <li key={index} className="flex items-center gap-2 rounded border border-border p-2">
                <span className="font-medium">{TRIGGER_LABELS[rule.kind]}</span>
                <TriggerFields
                  rule={rule}
                  onChange={(next) => patch({ triggers: draft.triggers.map((r, i) => (i === index ? next : r)) })}
                />
                <div className="flex-1" />
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => patch({ triggers: draft.triggers.filter((_, i) => i !== index) })}
                >
                  Remove
                </Button>
              </li>
            ))}
            {draft.triggers.length === 0 && (
              <li className="text-xs text-muted-foreground">Manual runs only.</li>
            )}
          </ul>
        </section>

        {/* Answer constraints */}
        <section>
          <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Answer constraints (confidence threshold + slots with side effects)
          </p>
          <ConstraintsEditor
            constraints={draft.constraints}
            onChange={(constraints) => patch({ constraints })}
            personas={personas.data ?? []}
            lrqs={lrqs.data ?? []}
          />
        </section>
      </div>
    </div>
  );
}

// ---- Save status -----------------------------------------------------------

/** The header's autosave indicator: quiet while idle, legible otherwise. */
function SaveStatusIndicator({ status }: { status: SaveStatus }) {
  if (status === "idle") return null;
  return (
    <span aria-live="polite" className="flex items-center gap-1.5 text-xs text-muted-foreground">
      {status === "saving" ? (
        <>
          <span aria-hidden className="inline-block size-3 animate-spin rounded-full border border-current border-t-transparent" />
          Saving…
        </>
      ) : status === "saved" ? (
        "Saved ✓"
      ) : (
        "Save failed — retrying on next edit"
      )}
    </span>
  );
}

// ---- Pre-action fields -----------------------------------------------------

function AddPreAction({ onAdd }: { onAdd: (action: EditorPreAction) => void }) {
  const [kind, setKind] = useState<PreActionKind>("wholeThreadPrompt");
  return (
    <div className="flex items-center gap-2">
      <NativeSelect
        className="h-8 text-xs"
        value={kind}
        onChange={(event) => setKind(event.target.value as PreActionKind)}
      >
        {PRE_ACTION_LABELS !== undefined &&
          Object.entries(PRE_ACTION_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
      </NativeSelect>
      <Button size="sm" variant="outline" onClick={() => onAdd(newPreAction(kind))}>
        Add
      </Button>
    </div>
  );
}

function PreActionFields({
  action,
  onChange,
}: {
  action: EditorPreAction;
  onChange: (next: EditorPreAction) => void;
}) {
  // Routing and label are not editor fields: every pre-action routes to the
  // question's STATE block, and run-record labels are the server's kind
  // defaults ("Last answer from the model", …). The per-kind fields below
  // are the only ones the user can meaningfully set.
  return (
    <div className="mt-2 grid grid-cols-2 gap-2">
      {action.kind === "recentToolCalls" && (
        <div>
          <Label className="mb-1 block text-xs">Count (1–50)</Label>
          <Input
            className="h-8 text-xs"
            type="number"
            min={1}
            max={50}
            value={action.count}
            onChange={(event) => onChange({ ...action, count: Number(event.target.value) || 1 })}
          />
        </div>
      )}
      {action.kind === "poolEntry" && (
        <div className="col-span-2">
          <Label className="mb-1 block text-xs">Pool entry text</Label>
          <Textarea
            className="text-xs"
            rows={3}
            value={action.content}
            onChange={(event) => onChange({ ...action, content: event.target.value })}
          />
        </div>
      )}
      {action.kind === "docsDocument" && (
        <>
          <div>
            <Label className="mb-1 block text-xs">Docs vault id</Label>
            <Input
              className="h-8 text-xs"
              value={action.vaultId}
              onChange={(event) => onChange({ ...action, vaultId: event.target.value })}
              placeholder="personal"
            />
          </div>
          <div>
            <Label className="mb-1 block text-xs">Document path</Label>
            <Input
              className="h-8 text-xs"
              value={action.path}
              onChange={(event) => onChange({ ...action, path: event.target.value })}
              placeholder="notes/todo.md"
            />
          </div>
        </>
      )}
      {action.kind === "sourceChanges" && (
        <div>
          <Label className="mb-1 block text-xs">Merge-base branch (optional)</Label>
          <Input
            className="h-8 text-xs"
            value={action.mergeBaseBranch ?? ""}
            onChange={(event) =>
              onChange({ ...action, mergeBaseBranch: event.target.value === "" ? undefined : event.target.value })
            }
            placeholder="main"
          />
        </div>
      )}
    </div>
  );
}

// ---- Trigger fields --------------------------------------------------------

function AddTrigger({ onAdd }: { onAdd: (rule: ReturnType<typeof newTrigger>) => void }) {
  const [kind, setKind] = useState<ReturnType<typeof newTrigger>["kind"]>("modelStopped");
  return (
    <div className="flex items-center gap-2">
      <NativeSelect className="h-8 text-xs" value={kind} onChange={(event) => setKind(event.target.value as never)}>
        {TRIGGER_OPTIONS.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </NativeSelect>
      <Button size="sm" variant="outline" onClick={() => onAdd(newTrigger(kind))}>
        Add
      </Button>
    </div>
  );
}

function TriggerFields({
  rule,
  onChange,
}: {
  rule: ReturnType<typeof newTrigger>;
  onChange: (next: ReturnType<typeof newTrigger>) => void;
}) {
  return (
    <span className="text-xs text-muted-foreground">
      {rule.kind === "hung" && (
        <Input
          className="h-6 w-16 text-xs"
          type="number"
          min={1}
          value={rule.minutes}
          onChange={(event) => onChange({ ...rule, minutes: Number(event.target.value) || 1 })}
        />
      )}
      {rule.kind === "contextWindow" && (
        <Input
          className="h-6 w-16 text-xs"
          type="number"
          min={1}
          max={100}
          value={rule.percent}
          onChange={(event) => onChange({ ...rule, percent: Number(event.target.value) || 1 })}
        />
      )}
      {rule.kind === "repetitiveToolCalls" && (
        <>
          ×
          <Input
            className="h-6 w-14 text-xs"
            type="number"
            min={2}
            value={rule.threshold}
            onChange={(event) => onChange({ ...rule, threshold: Number(event.target.value) || 2 })}
          />
          of
          <Input
            className="h-6 w-14 text-xs"
            type="number"
            min={2}
            value={rule.window}
            onChange={(event) => onChange({ ...rule, window: Number(event.target.value) || 6 })}
          />
          <label className="flex items-center gap-1">
            <input
              type="checkbox"
              checked={rule.includeContent}
              onChange={(event) => onChange({ ...rule, includeContent: event.target.checked })}
            />
            inject calls
          </label>
        </>
      )}
      {rule.kind === "agentQuestion" && (
        <label className="flex items-center gap-1">
          <input
            type="checkbox"
            checked={rule.includeContent}
            onChange={(event) => onChange({ ...rule, includeContent: event.target.checked })}
          />
          inject question content
        </label>
      )}
      {rule.kind === "stringMatch" && (
        <Input
          className="h-6 w-64 text-xs"
          value={rule.strings.join(", ")}
          placeholder="comma-delimited, exact case-sensitive"
          onChange={(event) =>
            onChange({ ...rule, strings: event.target.value.split(",").map((s) => s.trim()).filter((s) => s !== "") })
          }
        />
      )}
    </span>
  );
}

// ---- Constraints editor ----------------------------------------------------

function ConstraintsEditor({
  constraints,
  onChange,
  personas,
  lrqs,
}: {
  constraints: EditorConstraints;
  onChange: (next: EditorConstraints) => void;
  personas: Array<{ id: string; name: string; emoji?: string }>;
  lrqs: Array<{ id: string; name: string; color: string }>;
}) {
  return (
    <div className="space-y-2 rounded border border-border p-2">
      <div className="flex items-center gap-2">
        <Label className="text-xs">Question kind</Label>
        <span className="rounded bg-muted px-1.5 py-0.5 text-xs">{constraints.kind}</span>
        <Label className="text-xs">Confidence threshold</Label>
        <Input
          className="h-6 w-20 text-xs"
          type="number"
          min={0}
          max={1}
          step={0.05}
          value={constraints.confidenceThreshold}
          onChange={(event) =>
            onChange({ ...constraints, confidenceThreshold: Number(event.target.value) })
          }
        />
      </div>
      {constraints.kind === "noul" && (
        <div className="space-y-2">
          <SlotEditor label="Success slot" slot={constraints.successSlot} onChange={(slot) => onChange({ ...constraints, successSlot: slot })} personas={personas} lrqs={lrqs} />
          <SlotEditor label="Failure slot" slot={constraints.failureSlot} onChange={(slot) => onChange({ ...constraints, failureSlot: slot })} personas={personas} lrqs={lrqs} />
          <SlotEditor label="Below-threshold slot" slot={constraints.belowThresholdSlot} onChange={(slot) => onChange({ ...constraints, belowThresholdSlot: slot })} personas={personas} lrqs={lrqs} />
        </div>
      )}
      {constraints.kind === "choice" && (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            One slot per choice option (order matches the DMQL entry's choices).
          </p>
          {constraints.choiceSlots.map((slot, index) => (
            <SlotEditor
              key={slot.id}
              label={`Choice ${index + 1}`}
              slot={slot}
              personas={personas}
              lrqs={lrqs}
              onChange={(next) =>
                onChange({ ...constraints, choiceSlots: constraints.choiceSlots.map((s, i) => (i === index ? next : s)) })
              }
              onRemove={
                constraints.choiceSlots.length > 0
                  ? () => onChange({ ...constraints, choiceSlots: constraints.choiceSlots.filter((_, i) => i !== index) })
                  : undefined
              }
            />
          ))}
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              onChange({
                ...constraints,
                choiceSlots: [...constraints.choiceSlots, { id: randomId("slot"), label: `Choice ${constraints.choiceSlots.length + 1}`, sideEffects: [] }],
              })
            }
          >
            Add choice slot
          </Button>
          <SlotEditor label="Below-threshold slot" slot={constraints.belowThresholdSlot} onChange={(slot) => onChange({ ...constraints, belowThresholdSlot: slot })} personas={personas} lrqs={lrqs} />
        </div>
      )}
      {constraints.kind === "score" && (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            One slot per point on the spectrum, ascending (index routes the answer).
          </p>
          {constraints.pointSlots.map((slot, index) => (
            <SlotEditor
              key={slot.id}
              label={`Point ${index}`}
              slot={slot}
              personas={personas}
              lrqs={lrqs}
              onChange={(next) =>
                onChange({ ...constraints, pointSlots: constraints.pointSlots.map((s, i) => (i === index ? next : s)) })
              }
              onRemove={
                constraints.pointSlots.length > 2
                  ? () => onChange({ ...constraints, pointSlots: constraints.pointSlots.filter((_, i) => i !== index) })
                  : undefined
              }
            />
          ))}
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              onChange({
                ...constraints,
                pointSlots: [...constraints.pointSlots, { id: randomId("slot"), label: `Point ${constraints.pointSlots.length}`, sideEffects: [] }],
              })
            }
          >
            Add point slot
          </Button>
          <SlotEditor label="Below-threshold slot" slot={constraints.belowThresholdSlot} onChange={(slot) => onChange({ ...constraints, belowThresholdSlot: slot })} personas={personas} lrqs={lrqs} />
        </div>
      )}
    </div>
  );
}

function SlotEditor({
  label,
  slot,
  onChange,
  onRemove,
  personas,
  lrqs,
}: {
  label: string;
  slot: EditorSlot;
  onChange: (next: EditorSlot) => void;
  onRemove?: () => void;
  personas: Array<{ id: string; name: string; emoji?: string }>;
  lrqs: Array<{ id: string; name: string; color: string }>;
}) {
  return (
    <div className="rounded border border-border/60 p-2">
      <div className="flex items-center gap-2">
        <span className="text-xs font-medium">{label}</span>
        <Input
          className="h-6 w-48 text-xs"
          value={slot.label}
          onChange={(event) => onChange({ ...slot, label: event.target.value })}
        />
        <div className="flex-1" />
        {onRemove !== undefined && (
          <Button variant="ghost" size="sm" onClick={onRemove}>
            Remove
          </Button>
        )}
      </div>
      <div className="mt-1">
        <SideEffectList
          effects={slot.sideEffects}
          onChange={(effects) => onChange({ ...slot, sideEffects: effects })}
          what={`${label} side effect`}
          depth={1}
          personas={personas}
          lrqs={lrqs}
        />
      </div>
    </div>
  );
}

/**
 * One side effect's list, reusable at any nesting depth (the slot's effects,
 * and a userAcceptReject branch's effects). `depth` gates how deep the
 * editor lets userAcceptReject nest; the server normalizer enforces the
 * same cap.
 */
function SideEffectList({
  effects,
  onChange,
  what,
  depth,
  personas,
  lrqs,
}: {
  effects: SideEffect[];
  onChange: (next: SideEffect[]) => void;
  what: string;
  depth: number;
  personas: Array<{ id: string; name: string; emoji?: string }>;
  lrqs: Array<{ id: string; name: string; color: string }>;
}) {
  return (
    <div className="space-y-1">
      <ul className="space-y-1">
        {effects.map((effect, index) => (
          <li key={index} className="rounded border border-border/60 p-1.5">
            <div className="flex items-center gap-2 text-xs">
              <span className="rounded bg-muted px-1.5 py-0.5">{effect.kind}</span>
              <div className="flex-1" />
              {/* Fire order IS semantics (notice before the dequeue, the
                  assign* helpers before their spawn), so the row order is
                  editable: these move one position per click; the autosave
                  persists the new order like any other field edit. */}
              <Button
                variant="ghost"
                size="sm"
                className="h-6"
                disabled={index === 0}
                aria-label={`Move ${effect.kind} effect up`}
                onClick={() => {
                  const next = [...effects];
                  [next[index - 1], next[index]] = [next[index]!, next[index - 1]!];
                  onChange(next);
                }}
              >
                ↑
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-6"
                disabled={index === effects.length - 1}
                aria-label={`Move ${effect.kind} effect down`}
                onClick={() => {
                  const next = [...effects];
                  [next[index + 1], next[index]] = [next[index]!, next[index + 1]!];
                  onChange(next);
                }}
              >
                ↓
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-6"
                onClick={() => onChange(effects.filter((_, i) => i !== index))}
              >
                ✕
              </Button>
            </div>
            <SideEffectFields
              effect={effect}
              depth={depth}
              personas={personas}
              lrqs={lrqs}
              onChange={(next) => onChange(effects.map((e, i) => (i === index ? next : e)))}
            />
          </li>
        ))}
      </ul>
      <div>
        <NativeSelect
          className="h-7 text-xs"
          value=""
          title={`add a ${what}`}
          onChange={(event) => {
            const raw = event.target.value;
            if (raw === "") return;
            const kind = raw as SideEffect["kind"];
            onChange([...effects, newSideEffect(kind)]);
          }}
        >
          <option value="">+ add side effect…</option>
          <option value="bash">a. Bash / tool call</option>
          <option value="steer">b. Steer / nudge</option>
          <option value="spawnThread">c. Spawn new thread</option>
          <option value="assignSameProject">c+. Assign same project in spawned thread</option>
          <option value="assignSameWorktree">c+. Assign same worktree in spawned thread</option>
          <option value="assignSameLrq">c+. Assign same LRQ in spawned thread</option>
          <option value="assignSameSpool">c+. Assign same spool in spawned thread</option>
          <option value="failThread">d. Crash / fail thread</option>
          <option value="moveSection">e. Move to sidenav section</option>
          <option value="noticeUser">f. Raise notice to user</option>
          {depth < 2 && <option value="userAcceptReject">g. User accept / reject</option>}
          <option value="pluginRpc">h. Plugin RPC (extension)</option>
        </NativeSelect>
      </div>
    </div>
  );
}

function SideEffectFields({
  effect,
  onChange,
  depth,
  personas,
  lrqs,
}: {
  effect: SideEffect;
  onChange: (next: SideEffect) => void;
  depth: number;
  personas: Array<{ id: string; name: string; emoji?: string }>;
  lrqs: Array<{ id: string; name: string; color: string }>;
}) {
  switch (effect.kind) {
    case "bash":
      return (
        <Input
          className="h-6 flex-1 text-xs"
          value={effect.command}
          placeholder="bash -lc '…' (bb CLI is on PATH; @thread_id → thread id)"
          onChange={(event) => onChange({ ...effect, command: event.target.value })}
        />
      );
    case "steer":
      return (
        <Input
          className="h-6 flex-1 text-xs"
          value={effect.message}
          placeholder="message to the thread"
          onChange={(event) => onChange({ ...effect, message: event.target.value })}
        />
      );
    case "spawnThread":
      return (
        <div className="flex flex-1 flex-col gap-1">
          <div className="flex items-center gap-1">
            <Input
              className="h-6 flex-1 text-xs"
              value={effect.prompt}
              placeholder="prompt for the new thread"
              onChange={(event) => onChange({ ...effect, prompt: event.target.value })}
            />
            <NativeSelect
              className="h-6 w-44 text-xs"
              value={effect.personaId ?? ""}
              title={personas.length === 0 ? "The Personas plugin is not installed" : "Bind the spawned thread to a persona"}
              onChange={(event) =>
                onChange(
                  event.target.value === ""
                    // Key ABSENT, never `personaId: undefined` — an
                    // explicitly-undefined property makes the autosave's RPC
                    // payload fail the host's JSON validation.
                    ? { kind: effect.kind, prompt: effect.prompt, ...(effect.lrqId !== undefined ? { lrqId: effect.lrqId } : {}) }
                    : { ...effect, personaId: event.target.value },
                )
              }
            >
              <option value="">no persona</option>
              {personas.map((persona) => (
                <option key={persona.id} value={persona.id}>
                  {persona.emoji !== undefined ? `${persona.emoji} ` : ""}
                  {persona.name}
                </option>
              ))}
            </NativeSelect>
          </div>
          <NativeSelect
            className="h-6 w-full text-xs"
            value={effect.lrqId ?? ""}
            title={lrqs.length === 0 ? "The LRQ plugin has no queues" : "Park the spawned thread onto this LRQ when no same-LRQ assignment was staged"}
            onChange={(event) =>
              onChange(
                event.target.value === ""
                  ? { kind: effect.kind, prompt: effect.prompt, ...(effect.personaId !== undefined ? { personaId: effect.personaId } : {}) }
                  : { ...effect, lrqId: event.target.value },
              )
            }
          >
            <option value="">no direct LRQ target (parks only via the assign same LRQ helper)</option>
            {lrqs.map((lrq) => (
              <option key={lrq.id} value={lrq.id}>
                park on "{lrq.name}" if this thread isn't parked
              </option>
            ))}
          </NativeSelect>
        </div>
      );
    case "assignSameProject":
    case "assignSameWorktree":
    case "assignSameLrq":
    case "assignSameSpool":
      return (
        <div className="flex flex-1 items-center gap-2 text-xs text-muted-foreground">
          <label className="flex items-center gap-1">
            <input
              type="checkbox"
              checked={effect.applyToThread !== false}
              onChange={(event) => onChange({ ...effect, applyToThread: event.target.checked })}
            />
            apply to the slot's spawned thread
          </label>
          {effect.kind === "assignSameWorktree" && (
            <span>reuses the running thread's environment (worktree) at spawn</span>
          )}
          {effect.kind === "assignSameProject" && (
            <span>the spawned thread joins the running thread's project</span>
          )}
          {effect.kind === "assignSameLrq" && (
            <>
              <span>parks the spawned thread onto the running thread's LRQ</span>
              <label className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={effect.top === true}
                  onChange={(event) => onChange({ ...effect, top: event.target.checked })}
                />
                top pool
              </label>
            </>
          )}
          {effect.kind === "assignSameSpool" && (
            <span>files the spawned thread into the running thread's spool</span>
          )}
        </div>
      );
    case "failThread":
      return (
        <Input
          className="h-6 flex-1 text-xs"
          value={effect.message}
          placeholder="custom message raised to the user"
          onChange={(event) => onChange({ ...effect, message: event.target.value })}
        />
      );
    case "moveSection":
      return (
        <Input
          className="h-6 flex-1 text-xs"
          value={effect.sectionName}
          placeholder="sidenav section name (exact)"
          onChange={(event) => onChange({ ...effect, sectionName: event.target.value })}
        />
      );
    case "noticeUser":
      return (
        <div className="flex-1 space-y-1">
          <Input
            className="h-6 text-xs"
            value={effect.message}
            placeholder="the notice message raised to the user"
            onChange={(event) => onChange({ ...effect, message: event.target.value })}
          />
          <div className="flex gap-3 text-xs text-muted-foreground">
            <label className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={effect.stopThread ?? true}
                onChange={(event) => onChange({ ...effect, stopThread: event.target.checked })}
              />
              stop thread
            </label>
            <label className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={effect.postToTimeline ?? true}
                onChange={(event) => onChange({ ...effect, postToTimeline: event.target.checked })}
              />
              timeline message
            </label>
            <label className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={effect.notify ?? true}
                onChange={(event) => onChange({ ...effect, notify: event.target.checked })}
              />
              push notification
            </label>
            <label className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={effect.markUnread ?? true}
                onChange={(event) => onChange({ ...effect, markUnread: event.target.checked })}
              />
              attention flag
            </label>
          </div>
        </div>
      );
    case "userAcceptReject":
      return (
        <div className="flex-1 space-y-1">
          <Input
            className="h-6 text-xs"
            value={effect.message}
            placeholder="the decision box's message"
            onChange={(event) => onChange({ ...effect, message: event.target.value })}
          />
          <div className="flex items-center gap-3 text-xs text-muted-foreground">
            <label className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={effect.stopThread ?? true}
                onChange={(event) => onChange({ ...effect, stopThread: event.target.checked })}
              />
              stop thread while waiting
            </label>
            <label className="flex items-center gap-1">
              wait
              <Input
                className="h-6 w-14 text-xs"
                type="number"
                min={1}
                value={effect.timeoutMinutes ?? 60}
                onChange={(event) => onChange({ ...effect, timeoutMinutes: Number(event.target.value) || 60 })}
              />
              min for an answer
            </label>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded border border-border/60 p-1.5">
              <p className="mb-1 text-xs font-medium text-emerald-600">Accept branch</p>
              <SideEffectList
                effects={effect.acceptEffects}
                onChange={(acceptEffects) => onChange({ ...effect, acceptEffects })}
                what="accept branch"
                depth={depth + 1}
                personas={personas}
                lrqs={lrqs}
              />
            </div>
            <div className="rounded border border-border/60 p-1.5">
              <p className="mb-1 text-xs font-medium text-destructive">Reject branch</p>
              <SideEffectList
                effects={effect.rejectEffects}
                onChange={(rejectEffects) => onChange({ ...effect, rejectEffects })}
                what="reject branch"
                depth={depth + 1}
                personas={personas}
                lrqs={lrqs}
              />
            </div>
          </div>
        </div>
      );
    case "pluginRpc":
      return <PluginRpcFields effect={effect} onChange={onChange} />;
  }
}

/**
 * The pluginRpc side effect's fields: plugin id, method, and the JSON
 * INPUT body — the payload the RPC is called with (e.g. the LRQ resolution:
 * `{"threadId": "@thread_id", "resolution": "done"}`). The box holds the
 * text being typed; only a parse that yields a JSON OBJECT propagates into
 * the draft, so an invalid half-typed body never poisons the autosave (the
 * row shows the invalid hint and keeps the last valid input until the JSON
 * parses again). Clearing the box removes the input key entirely.
 */
function PluginRpcFields({
  effect,
  onChange,
}: {
  effect: Extract<SideEffect, { kind: "pluginRpc" }>;
  onChange: (next: SideEffect) => void;
}) {
  const serialized = useMemo(
    () => (effect.input === undefined ? "" : JSON.stringify(effect.input, null, 2)),
    [effect.input],
  );
  const [text, setText] = useState(serialized);
  const [invalid, setInvalid] = useState(false);
  // Adopt outside changes (undo, a stored reload) when the box does not
  // already show them.
  useEffect(() => {
    if (text === serialized) return;
    let parsedCurrent: unknown;
    try {
      parsedCurrent = text.trim() === "" ? undefined : JSON.parse(text);
    } catch {
      return; // mid-edit invalid text: leave it alone
    }
    if (JSON.stringify(parsedCurrent ?? null) === JSON.stringify(effect.input ?? null)) return;
    setText(serialized);
    setInvalid(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serialized]);
  const update = (next: string): void => {
    setText(next);
    if (next.trim() === "") {
      setInvalid(false);
      onChange({ kind: effect.kind, pluginId: effect.pluginId, method: effect.method });
      return;
    }
    try {
      const parsed: unknown = JSON.parse(next);
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        setInvalid(true);
        return;
      }
      setInvalid(false);
      onChange({ kind: effect.kind, pluginId: effect.pluginId, method: effect.method, input: parsed as JsonObject });
    } catch {
      setInvalid(true);
    }
  };
  return (
    <div className="flex-1">
      <div className="flex items-center gap-1">
        <Input
          className="h-6 w-40 text-xs"
          value={effect.pluginId}
          placeholder="plugin id"
          onChange={(event) => onChange({ ...effect, pluginId: event.target.value })}
        />
        <Input
          className="h-6 w-40 text-xs"
          value={effect.method}
          placeholder="rpc method"
          onChange={(event) => onChange({ ...effect, method: event.target.value })}
        />
      </div>
      <textarea
        className="mt-1 h-16 w-full resize-y rounded border border-border/60 bg-transparent p-1.5 font-mono text-xs text-foreground"
        spellCheck={false}
        value={text}
        placeholder={'JSON input, e.g. {"threadId": "@thread_id", "resolution": "done"}'}
        onChange={(event) => update(event.target.value)}
      />
      {invalid && (
        <p className="text-xs text-destructive">
          not valid JSON (must be an object) — fix it; until it parses, the last valid input stays
        </p>
      )}
    </div>
  );
}
