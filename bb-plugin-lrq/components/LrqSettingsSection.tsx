// LrqSettingsSection.tsx — the LRQ editor: one card per Linear Resource
// Queue on the plugin's settings page (there is no sidebar; the settings page
// IS the UI). Each card carries the CRUD fields — name, color, top-pool
// size, the provider+model resource, the optional persona, and the Outcomes
// plugin Outcome + poll interval — plus the live FIFO queue it owns, with
// move-to-top and shift-out per row.

import { useState } from "react";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { Label } from "@/components/ui/label.js";
import { NativeSelect } from "@/components/ui/native-select.js";
import { useLrqQuery, useLrqRpc, rpcErrorMessage } from "@/components/use-lrq.js";
import { randomId, randomColorFrom } from "@/components/shapes.js";
import { LRQ_COLORS, readableTextOn, type Lrq } from "@/lrq.js";import type { LrqSummary, ResourceOption, OutcomeOption, OutcomeOverrideNote } from "@/contract.js";

interface LrqCardProps {
  summary: LrqSummary | null;
  resources: ResourceOption[];
  outcomes: OutcomeOption[];
  personas: Array<{ id: string; name: string; icon: string }>;
  rpc: ReturnType<typeof useLrqRpc>;
  onChanged: () => void;
}

interface Draft {
  id: string;
  name: string;
  color: string;
  topPoolSize: number;
  providerId: string;
  model: string;
  personaId: string | null;
  outcomeId: string | null;
  outcomeIntervalMinutes: number;
}

function draftFromLrq(lrq: Lrq): Draft {
  return {
    id: lrq.id,
    name: lrq.name,
    color: lrq.color,
    topPoolSize: lrq.topPoolSize,
    providerId: lrq.resource.providerId,
    model: lrq.resource.model,
    personaId: lrq.personaId,
    outcomeId: lrq.outcomeId,
    outcomeIntervalMinutes: lrq.outcomeIntervalMinutes,
  };
}

function draftFromResource(option: ResourceOption | undefined): Draft {
  return {
    id: randomId("lrq"),
    name: "",
    color: randomColorFrom(LRQ_COLORS),
    topPoolSize: 1,
    providerId: option?.providerId ?? "",
    model: option?.model ?? "",
    personaId: null,
    outcomeId: null,
    outcomeIntervalMinutes: 15,
  };
}

export function LrqSettingsSection() {
  const rpc = useLrqRpc();
  const list = useLrqQuery(async () => (await rpc.call("listLrqs", null)).lrqs, "lrqs");
  const resources = useLrqQuery(async () => (await rpc.call("agentOptions", null)).options, "resources");
  const outcomes = useLrqQuery(async () => (await rpc.call("outcomeOptions", null)).outcomes, "outcomes");
  const personas = useLrqQuery(async () => (await rpc.call("personaOptions", null)).personas, "personas");
  const status = useLrqQuery(async () => rpc.call("status", null), "status");
  const [draft, setDraft] = useState<Draft | null>(null);

  const reload = () => {
    list.reload();
    resources.reload();
    outcomes.reload();
    personas.reload();
    status.reload();
  };

  const lrqs = list.data ?? [];
  const resourceOptions = resources.data ?? [];
  const outcomeOptions = outcomes.data ?? [];
  const personaOptions = personas.data ?? [];

  // Group the resource options by provider so the picker reads as
  // "provider › model" while the stored value stays provider+model.
  const byProvider = new Map<string, ResourceOption[]>();
  for (const option of resourceOptions) {
    const bucket = byProvider.get(option.providerName) ?? [];
    bucket.push(option);
    byProvider.set(option.providerName, bucket);
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-xs text-muted-foreground">
          {status.data === null
            ? "Checking dependencies…"
            : status.data.outcomesAvailable
              ? `Outcomes plugin: ready · ${status.data.lrqCount} LRQ(s), ${status.data.parkedCount} thread(s) parked.`
              : `Blocked: ${status.data.outcomesDetail}`}
        </p>
        <Button size="sm" onClick={() => setDraft(draftFromResource(resourceOptions[0]))}>
          Add LRQ
        </Button>
      </div>

      {list.error !== null && (
        <p className="text-sm text-destructive">{rpcErrorMessage(list.error)}</p>
      )}
      {list.isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}

      {draft !== null && (
        <LrqEditor
          draft={draft}
          setDraft={setDraft}
          byProvider={byProvider}
          outcomes={outcomeOptions}
          personas={personaOptions}
          rpc={rpc}
          onSaved={() => {
            setDraft(null);
            reload();
          }}
          onCancel={() => setDraft(null)}
        />
      )}

      {lrqs.length === 0 && draft === null && (
        <p className="text-sm text-muted-foreground">
          No LRQs yet. An LRQ is a bucket: park threads into it and only the top
          of its queue runs at a time, on the resource you designate.
        </p>
      )}

      {lrqs.map((summary) => (
        <LrqCard
          key={summary.lrq.id}
          summary={summary}
          resources={resourceOptions}
          outcomes={outcomeOptions}
          personas={personaOptions}
          rpc={rpc}
          onEdit={() => setDraft(draftFromLrq(summary.lrq))}
          onChanged={reload}
        />
      ))}
    </div>
  );
}

function LrqEditor({
  draft,
  setDraft,
  byProvider,
  outcomes,
  personas,
  rpc,
  onSaved,
  onCancel,
}: {
  draft: Draft;
  setDraft: (draft: Draft) => void;
  byProvider: Map<string, ResourceOption[]>;
  outcomes: OutcomeOption[];
  personas: Array<{ id: string; name: string; icon: string }>;
  rpc: ReturnType<typeof useLrqRpc>;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const draftResource = [...byProvider.values()]
    .flat()
    .find((option) => option.providerId === draft.providerId && option.model === draft.model);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      await rpc.call("saveLrq", {
        lrq: {
          id: draft.id,
          name: draft.name,
          color: draft.color,
          topPoolSize: draft.topPoolSize,
          resource: { providerId: draft.providerId, model: draft.model },
          personaId: draft.personaId,
          outcomeId: draft.outcomeId,
          outcomeIntervalMinutes: draft.outcomeIntervalMinutes,
        },
      });
      onSaved();
    } catch (cause) {
      setError(rpcErrorMessage(cause instanceof Error ? cause.message : String(cause)));
      setSaving(false);
    }
  }

  return (
    <div className="space-y-3 rounded-lg border border-border bg-background p-4">
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label className="mb-1 block text-xs">Name</Label>
          <Input
            value={draft.name}
            placeholder="Nightly batch"
            onChange={(event) => setDraft({ ...draft, name: event.target.value })}
          />
        </div>
        <div>
          <Label className="mb-1 block text-xs">Color</Label>
          <div className="flex flex-wrap gap-1.5">
            {LRQ_COLORS.map((color) => (
              <button
                key={color}
                type="button"
                aria-label={`Color ${color}`}
                onClick={() => setDraft({ ...draft, color })}
                className={`h-6 w-6 rounded-full border ${draft.color === color ? "ring-2 ring-ring" : ""}`}
                style={{ backgroundColor: color }}
              />
            ))}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label className="mb-1 block text-xs">Resource (provider + model)</Label>
          <NativeSelect
            value={draftResource === undefined ? "" : `${draft.providerId}\u0000${draft.model}`}
            onChange={(event) => {
              const [providerId, model] = event.target.value.split("\u0000");
              setDraft({ ...draft, providerId: providerId ?? "", model: model ?? "" });
            }}
          >
            <option value="" disabled>
              {byProvider.size === 0 ? "No providers with models found" : "Pick a resource…"}
            </option>
            {[...byProvider.entries()].map(([providerName, options]) => (
              <optgroup key={providerName} label={providerName}>
                {options.map((option) => (
                  <option key={`${option.providerId}\u0000${option.model}`} value={`${option.providerId}\u0000${option.model}`}>
                    {option.displayName}
                  </option>
                ))}
              </optgroup>
            ))}
          </NativeSelect>
        </div>
        <div>
          <Label className="mb-1 block text-xs">Top-pool size</Label>
          <Input
            type="number"
            min={1}
            max={20}
            value={draft.topPoolSize}
            onChange={(event) =>
              setDraft({ ...draft, topPoolSize: Math.max(1, Number(event.target.value) || 1) })
            }
          />
          <p className="mt-1 text-xs text-muted-foreground">
            How many threads run on this LRQ at once. 1 = only the head runs.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-3">
        <div>
          <Label className="mb-1 block text-xs">Persona (optional)</Label>
          <NativeSelect
            value={draft.personaId ?? ""}
            onChange={(event) => setDraft({ ...draft, personaId: event.target.value === "" ? null : event.target.value })}
          >
            <option value="">No persona</option>
            {personas.map((persona) => (
              <option key={persona.id} value={persona.id}>
                {persona.icon} {persona.name}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div>
          <Label className="mb-1 block text-xs">Outcome (Outcomes plugin)</Label>
          <NativeSelect
            value={draft.outcomeId ?? ""}
            onChange={(event) => setDraft({ ...draft, outcomeId: event.target.value === "" ? null : event.target.value })}
          >
            <option value="">No outcome</option>
            {outcomes.map((outcome) => (
              <option key={outcome.id} value={outcome.id}>
                {outcome.name}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div>
          <Label className="mb-1 block text-xs">Outcome poll interval (minutes)</Label>
          <Input
            type="number"
            min={1}
            value={draft.outcomeIntervalMinutes}
            onChange={(event) =>
              setDraft({ ...draft, outcomeIntervalMinutes: Math.max(1, Number(event.target.value) || 1) })
            }
          />
          <p className="mt-1 text-[10px] text-muted-foreground">
            The Outcome also runs whenever a parked thread&apos;s turn ends — this is the interval floor on top of that.
          </p>
        </div>
      </div>

      {error !== null && <p className="text-xs text-destructive">{error}</p>}
      <div className="flex gap-2">
        <Button size="sm" disabled={saving || draft.name.trim() === "" || draft.providerId === ""} onClick={() => void save()}>
          {saving ? "Saving…" : "Save LRQ"}
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function LrqCard({
  summary: initial,
  resources,
  outcomes,
  personas,
  rpc,
  onEdit,
  onChanged,
}: LrqCardProps & { onEdit: () => void }) {
  if (initial === null) return null;
  const summary = initial;
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const lrq = summary.lrq;
  const outcome = outcomes.find((option) => option.id === lrq.outcomeId);
  const overrides: OutcomeOverrideNote[] = summary.overrides ?? [];
  const resource = resources.find(
    (option) => option.providerId === lrq.resource.providerId && option.model === lrq.resource.model,
  );

  async function act(label: string, fn: () => Promise<unknown>) {
    setBusy(label);
    setError(null);
    try {
      await fn();
      onChanged();
    } catch (cause) {
      setError(rpcErrorMessage(cause instanceof Error ? cause.message : String(cause)));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="rounded-lg border border-border bg-background">
      <div className="flex items-center gap-3 border-b border-border p-3">
        <span
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-sm font-bold"
          style={{ backgroundColor: lrq.color, color: readableTextOn(lrq.color) }}
          title={lrq.color}
        >
          {lrq.name.slice(0, 1).toUpperCase()}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{lrq.name}</p>
          <p className="truncate text-xs text-muted-foreground">
            top pool {lrq.topPoolSize} · {resource ? `${resource.providerName} / ${resource.displayName}` : `${lrq.resource.providerId} / ${lrq.resource.model}`}
            {lrq.personaId !== null ? ` · persona ${personas.find((p) => p.id === lrq.personaId)?.name ?? lrq.personaId}` : ""}
            {outcome !== undefined ? ` · outcome "${outcome.name}" every ${lrq.outcomeIntervalMinutes}m` : lrq.outcomeId !== null ? " · outcome (missing)" : ""}
          </p>
        </div>
        <Button size="sm" variant="ghost" onClick={onEdit}>
          Edit
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy !== null}
          onClick={() => void act("delete", async () => (await rpc.call("deleteLrq", { id: lrq.id })).deleted)}
        >
          {busy === "delete" ? "Deleting…" : "Delete"}
        </Button>
      </div>
      <div className="p-3">
        <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
          Queue ({summary.queued.length})
        </p>
        {summary.queued.length === 0 && (
          <p className="text-xs text-muted-foreground">
            Empty. Park threads with the composer's "Push into LRQ" action or{" "}
            <code className="text-[11px]">bb lrq push &lt;threadId&gt; --lrq {lrq.id}</code>.
          </p>
        )}
        <ul className="space-y-1">
          {summary.queued.map((entry, index) => (
            <li
              key={entry.threadId}
              className="flex items-center gap-2 rounded px-2 py-1 text-sm hover:bg-state-hover"
            >
              <span className="w-6 shrink-0 text-right text-xs text-muted-foreground">{index + 1}</span>
              <span className="min-w-0 flex-1 truncate">{entry.title}</span>
              {index < lrq.topPoolSize && entry.resolution === null && (
                <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                  top pool
                </span>
              )}
              {entry.resolution !== null && (
                <span
                  className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                    entry.resolution === "done"
                      ? "bg-blue-500/15 text-blue-600 dark:text-blue-400"
                      : "bg-rose-500/15 text-rose-600 dark:text-rose-400"
                  }`}
                >
                  {entry.resolution}
                </span>
              )}
              <Button
                size="sm"
                variant="ghost"
                disabled={busy !== null || index === 0}
                onClick={() =>
                  void act(`move:${entry.threadId}`, () => rpc.call("moveIntoTopPool", { threadId: entry.threadId }))
                }
              >
                ↑ Top
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy !== null}
                onClick={() => void act(`shift:${entry.threadId}`, () => rpc.call("shiftOut", { threadId: entry.threadId }))}
              >
                Shift out
              </Button>
            </li>
          ))}
        </ul>
        {summary.outcome !== null && (
          <p className="mt-2 text-xs text-muted-foreground">
            {summary.outcome.running
              ? "Outcome run in flight for this LRQ — the timer resets when it finishes."
              : summary.outcome.nextRunAt !== null
                ? `Outcome next polls ${new Date(summary.outcome.nextRunAt).toLocaleTimeString()}.`
                : "Outcome armed; it polls on the next sweep."}
          </p>
        )}
        {overrides.length > 0 && (
          <p className="mt-2 text-xs text-muted-foreground">
            The LRQ outcome yields on {overrides.length} thread{overrides.length === 1 ? "" : "s"} judged by their own attached outcomes:
            {overrides.map((note) => ` ${note.threadId} (triggers ${note.sharedTriggerKinds.join(", ")})`).join(",")}
            .
          </p>
        )}
        {error !== null && <p className="mt-2 text-xs text-destructive">{error}</p>}
      </div>
    </div>
  );
}