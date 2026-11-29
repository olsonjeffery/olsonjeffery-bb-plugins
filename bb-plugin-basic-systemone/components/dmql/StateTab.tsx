// StateTab.tsx — pre-packed state sources (manual text or a Docs vault
// document) and the plain-language instruction label. Docs documents resolve
// at run time through the server, so an entry always sees the document's
// CURRENT content — not a frozen copy.

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { useDmqlQuery, useDmqlRpc } from "./use-dmql";
import type { DmqlStateSource } from "@/contract";

type StateSource = DmqlStateSource;

interface Props {
  stateSources: StateSource[];
  instruction: string;
  disabled: boolean;
  onChange: (stateSources: StateSource[], instruction: string) => void;
}

export function StateTab({ stateSources, instruction, disabled, onChange }: Props) {
  const rpc = useDmqlRpc();
  const [isPickingDocs, setIsPickingDocs] = useState(false);

  const update = (next: StateSource[]) => onChange(next, instruction);

  return (
    <div className="space-y-5">
      <div className="space-y-1">
        <Label htmlFor="dmql-instruction">Instruction label</Label>
        <Input
          id="dmql-instruction"
          value={instruction}
          disabled={disabled}
          placeholder="e.g. classify user sentiment"
          onChange={(event) => onChange(stateSources, event.target.value)}
        />
        <p className="text-xs text-muted-foreground">
          Sent to the decision model as the question's `instructions`. Runtime
          additions from the Run tab (or CLI --instruction) are appended after it.
        </p>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <Label>Pre-packed state sources ({stateSources.length})</Label>
          <Button
            variant="outline"
            size="sm"
            disabled={disabled}
            onClick={() => update([...stateSources, { type: "text", content: "" }])}
          >
            ＋ Text
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          State content shipped with the template. At run time the sources are
          concatenated in order, then any runtime state follows. Docs documents
          resolve fresh at every run.
        </p>

        {stateSources.map((source, index) => (
          <div key={index} className="rounded-md border border-border p-2">
            <div className="mb-1 flex items-center justify-between">
              <span className="text-xs font-medium text-muted-foreground">
                {source.type === "text"
                  ? `Text · source ${index + 1}`
                  : `Docs · ${source.vaultId}/${source.path}`}
              </span>
              <div className="flex items-center gap-1">
                {source.type === "docs" && (
                  <Button
                    variant="ghost"
                    size="icon"
                    disabled={disabled}
                    aria-label="Convert to editable text"
                    onClick={() => setIsPickingDocs(true)}
                  >
                    ＋
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="icon"
                  disabled={disabled}
                  aria-label="Remove state source"
                  onClick={() => update(stateSources.filter((_, i) => i !== index))}
                >
                  ✕
                </Button>
              </div>
            </div>
            {source.type === "text" ? (
              <Textarea
                value={source.content}
                disabled={disabled}
                placeholder="State text shipped with this template…"
                className="min-h-[90px] text-sm"
                onChange={(event) =>
                  update(
                    stateSources.map((item, i) =>
                      i === index && item.type === "text"
                        ? { type: "text", content: event.target.value }
                        : item,
                    ),
                  )
                }
              />
            ) : (
              <DocsSourceRow source={source} />
            )}
          </div>
        ))}

        <DocsPicker
          open={isPickingDocs}
          disabled={disabled}
          onClose={() => setIsPickingDocs(false)}
          onPick={(picked) => {
            update([...stateSources, picked]);
            setIsPickingDocs(false);
          }}
        />
      </div>
    </div>
  );
}

function DocsSourceRow({ source }: { source: Extract<StateSource, { type: "docs" }> }) {
  return (
    <p className="text-xs text-muted-foreground">
      Resolves to the document's current content when the entry runs. Re-pick
      it if the vault moved.
    </p>
  );
}

interface DocsVault {
  id: string;
  name: string;
}

interface DocsNote {
  path: string;
  title: string;
  preview: string;
}

/** The docs-vault document picker: vault select + note list + preview. */
function DocsPicker({
  open,
  disabled,
  onClose,
  onPick,
}: {
  open: boolean;
  disabled: boolean;
  onClose: () => void;
  onPick: (picked: { type: "docs"; vaultId: string; path: string }) => void;
}) {
  const rpc = useDmqlRpc();
  const [vaultId, setVaultId] = useState<string>("");
  const docs = useDmqlQuery(
    async () =>
      (await rpc.call("dmqlDocsList", vaultId === "" ? {} : { vaultId })) as {
        vaults: DocsVault[];
        notes: DocsNote[];
      },
    open ? `docs:${vaultId}` : "closed",
  );

  if (!open) return null;

  const vaults = docs.data?.vaults ?? [];
  const effectiveVault = vaultId === "" ? (vaults[0]?.id ?? "") : vaultId;
  const notes = docs.data?.notes ?? [];

  return (
    <div className="rounded-md border border-border p-3">
      <div className="mb-2 flex items-center justify-between">
        <Label>Attach a Docs vault document</Label>
        <Button variant="ghost" size="sm" onClick={onClose}>
          Cancel
        </Button>
      </div>
      {docs.error !== null && (
        <p className="mb-2 text-xs text-destructive">{docs.error}</p>
      )}
      <div className="mb-2">
        <NativeSelect
          value={effectiveVault}
          disabled={disabled || docs.isLoading}
          aria-label="Docs vault"
          onChange={(event) => setVaultId(event.target.value)}
        >
          {vaults.map((vault) => (
            <option key={vault.id} value={vault.id}>
              {vault.name}
            </option>
          ))}
        </NativeSelect>
      </div>
      <div className="max-h-48 space-y-1 overflow-y-auto">
        {notes.map((note) => (
          <button
            key={note.path}
            type="button"
            disabled={disabled}
            className="w-full rounded px-2 py-1 text-left hover:bg-accent"
            onClick={() =>
              onPick({ type: "docs", vaultId: effectiveVault, path: note.path })
            }
          >
            <div className="truncate text-sm">{note.title || note.path}</div>
            <div className="truncate text-[11px] text-muted-foreground">
              {note.path}
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}
