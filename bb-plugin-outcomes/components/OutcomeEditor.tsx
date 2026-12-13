// OutcomeEditor.tsx — the Outcome editor: definition, pre-actions with
// routing, trigger rules, answer constraints with slots and side effects.
// The editor autosaves nothing; Save validates server-side and reports
// the first failure verbatim.

import { useState } from "react";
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
import { PRE_ACTION_LABELS, TRIGGER_LABELS, type PreActionKind, type SideEffect } from "@/outcomes.js";
import { rpcErrorMessage, useOutcomesQuery, useOutcomesRpc, type OutcomesRpc } from "@/components/use-outcomes.js";
import {
  TRIGGER_OPTIONS,
  newPreAction,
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
  stored: EditorOutcome | null;
  entries: DmqlEntrySummary[];
  rpc: OutcomesRpc;
  onSaved: (id: string) => void;
  /** Called after a successful delete (the Outcome is gone server-side). */
  onDeleted: () => void;
}

export function OutcomeEditor({ stored, entries, rpc, onSaved, onDeleted }: OutcomeEditorProps) {
  const [draft, setDraft] = useState<EditorOutcome>(
    stored ?? { id: randomId("oc"), name: "", description: "", icon: "Target", enabled: false, dmqlEntry: "", preActions: [], triggers: [], constraints: blankConstraints("noul") },
  );
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const selectedEntry = entries.find((entry) => entry.uniqueName === draft.dmqlEntry) ?? null;
  // The persona and LRQ dropdowns: loaded once, empty when their plugins
  // are absent (the spawn side effect then shows no picker).
  const personas = useOutcomesQuery(async () => (await rpc.call("personaOptions", null)).personas, "personas");
  const lrqs = useOutcomesQuery(async () => (await rpc.call("lrqOptions", null)).lrqs, "lrqs");

  const patch = (next: Partial<EditorOutcome>) => setDraft((current) => ({ ...current, ...next }));

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const body = {
        ...draft,
        preActions: draft.preActions,
        triggers: draft.triggers,
        constraints: draft.constraints,
      } as unknown as Record<string, unknown>;
      const response = await rpc.call("saveOutcome", { outcome: body });
      onSaved(response.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (stored === null) return;
    setDeleteOpen(false);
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
        <div className="flex shrink-0 gap-2">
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
          <Button size="sm" disabled={saving} onClick={() => void save()}>
            {saving ? "Saving…" : "Save Outcome"}
          </Button>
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
                  gapNames={selectedEntry?.gapNames ?? []}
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

function blankConstraints(kind: "noul" | "choice" | "score"): EditorConstraints {
  if (kind === "noul") {
    return {
      kind,
      confidenceThreshold: 0.6,
      successSlot: { id: randomId("slot"), label: "Success (confident yes)", sideEffects: [] },
      failureSlot: { id: randomId("slot"), label: "Failure (confident no)", sideEffects: [] },
      belowThresholdSlot: { id: randomId("slot"), label: "Below threshold", sideEffects: [] },
    };
  }
  if (kind === "choice") {
    return {
      kind,
      confidenceThreshold: 0.6,
      choiceSlots: [],
      belowThresholdSlot: { id: randomId("slot"), label: "Below threshold", sideEffects: [] },
    };
  }
  return {
    kind,
    confidenceThreshold: 0.6,
    pointSlots: [],
    belowThresholdSlot: { id: randomId("slot"), label: "Below threshold", sideEffects: [] },
  };
}

/** Re-key the constraints when the picked DMQL entry's kind changes. */
function constraintsForKind(kind: "noul" | "choice" | "score", current: EditorConstraints): EditorConstraints {
  if (current.kind === kind) return current;
  const fresh = blankConstraints(kind);
  // Keep the below-threshold side effects when the shape allows.
  return { ...fresh, confidenceThreshold: current.confidenceThreshold };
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
  gapNames,
  onChange,
}: {
  action: EditorPreAction;
  gapNames: string[];
  onChange: (next: EditorPreAction) => void;
}) {
  return (
    <div className="mt-2 grid grid-cols-2 gap-2">
      <div>
        <Label className="mb-1 block text-xs">Label (optional)</Label>
        <Input
          className="h-8 text-xs"
          value={action.label ?? ""}
          onChange={(event) => onChange({ ...action, label: event.target.value === "" ? undefined : event.target.value })}
        />
      </div>
      <div>
        <Label className="mb-1 block text-xs">Routing</Label>
        <NativeSelect
          className="h-8 text-xs"
          value={action.routing.type === "gap" ? `gap:${action.routing.gapName}` : "state"}
          onChange={(event) => {
            const value = event.target.value;
            onChange({
              ...action,
              routing: value === "state" ? { type: "state" } : { type: "gap", gapName: value.slice(4) },
            });
          }}
        >
          <option value="state">→ STATE block</option>
          {gapNames.map((gap) => (
            <option key={gap} value={`gap:${gap}`}>
              → gap {gap}
            </option>
          ))}
        </NativeSelect>
      </div>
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
        <div className="flex flex-1 items-center gap-1">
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
              onChange({ ...effect, personaId: event.target.value === "" ? undefined : event.target.value })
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
      );
    case "assignSameProject":
    case "assignSameWorktree":
    case "assignSameLrq":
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
      return (
        <div className="flex flex-1 items-center gap-1">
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
      );
  }
}
