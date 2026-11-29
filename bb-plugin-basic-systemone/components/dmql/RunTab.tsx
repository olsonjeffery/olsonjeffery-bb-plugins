// RunTab.tsx — the standardized fill-in-the-gaps + experiment surface.
//
// Every template gap the entry's question declares gets one input here;
// runtime state and instruction text append to the entry's own; Run posts
// through the designated decision model and shows the echoed response JSON
// beside the exact request that was sent. Runs are ephemeral: nothing is
// stored unless "Keep run" persists one, and kept runs are managed (export,
// delete) right here.

import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { experimental_copyToClipboard } from "@get-bb/plugin-sdk/app";
import { findDmqlGaps } from "@/dmql";
import type { DmqlEntry, DmqlKeptRun } from "@/contract";
import { KIND_HINTS } from "@/dmql-ui";
import { rpcErrorMessage, useDmqlQuery, useDmqlRpc } from "./use-dmql";

export function RunTab({ entry, disabled }: { entry: DmqlEntry; disabled: boolean }) {
  const rpc = useDmqlRpc();
  const gaps = useMemo(() => findDmqlGaps(entry.question), [entry.question]);

  const [fills, setFills] = useState<Record<string, string>>({});
  const [runtimeState, setRuntimeState] = useState("");
  const [runtimeInstruction, setRuntimeInstruction] = useState("");
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<{
    request: Record<string, unknown>;
    response: Record<string, unknown>;
    modelId: string;
  } | null>(null);
  const [showRequest, setShowRequest] = useState(false);
  const [keepNonce, setKeepNonce] = useState(0);

  const kept = useDmqlQuery(
    async () =>
      (await rpc.call("dmqlRunsList", { uniqueName: entry.uniqueName })).runs,
    `runs:${entry.uniqueName}:${keepNonce}`,
  );

  const missing = gaps.filter((gap) => (fills[gap] ?? "").trim() === "");

  const run = async () => {
    setRunning(true);
    try {
      const response = await rpc.call("dmqlRun", {
        uniqueName: entry.uniqueName,
        fills,
        ...(runtimeState.trim() === "" ? {} : { runtimeState }),
        ...(runtimeInstruction.trim() === "" ? {} : { runtimeInstruction }),
      });
      setResult(response);
      toast.success(`Ran "${entry.uniqueName}" on ${response.modelId}`);
    } catch (cause) {
      toast.error(rpcErrorMessage(cause));
    } finally {
      setRunning(false);
    }
  };

  const keep = async () => {
    if (result === null) return;
    try {
      await rpc.call("dmqlRunKeep", {
        uniqueName: entry.uniqueName,
        run: { ...result, requestUrl: "" },
      });
      toast.success("Run kept");
      setKeepNonce((nonce) => nonce + 1);
    } catch (cause) {
      toast.error(rpcErrorMessage(cause));
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <p className="text-xs font-medium text-muted-foreground">
          Kind · {KIND_HINTS[entry.kind]}
        </p>
      </div>

      {/* ---- The standardized fill-in-the-gaps panel ---- */}
      <div className="space-y-2 rounded-md border border-border p-3">
        <p className="text-sm font-semibold">
          Fill the template gaps ({gaps.length})
        </p>
        {gaps.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            This question has no ${"{gap}"} tokens; it runs as stored.
          </p>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2">
            {gaps.map((gap) => (
              <div key={gap} className="space-y-1">
                <Label htmlFor={`gap-${gap}`} className="font-mono text-xs">
                  {`$\${${gap}}`}
                </Label>
                <Input
                  id={`gap-${gap}`}
                  value={fills[gap] ?? ""}
                  disabled={disabled || running}
                  placeholder={`value for ${gap}`}
                  className="h-8"
                  onChange={(event) =>
                    setFills((current) => ({ ...current, [gap]: event.target.value }))
                  }
                />
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ---- Runtime additions ---- */}
      <div className="space-y-2">
        <Label htmlFor="dmql-runtime-state">Runtime state (appended to the entry's sources)</Label>
        <Textarea
          id="dmql-runtime-state"
          value={runtimeState}
          disabled={disabled || running}
          placeholder="Optional state text for this run only — never saved with the entry…"
          className="min-h-[70px]"
          onChange={(event) => setRuntimeState(event.target.value)}
        />
        <Label htmlFor="dmql-runtime-instruction">
          Runtime instruction (appended to the label)
        </Label>
        <Input
          id="dmql-runtime-instruction"
          value={runtimeInstruction}
          disabled={disabled || running}
          placeholder="Optional extra instruction text for this run…"
          onChange={(event) => setRuntimeInstruction(event.target.value)}
        />
      </div>

      <div className="flex items-center gap-2">
        <Button onClick={run} disabled={disabled || running || missing.length > 0}>
          {running ? "Running…" : "▶ Run"}
        </Button>
        {missing.length > 0 && (
          <span className="text-xs text-muted-foreground">
            Fill {missing.map((gap) => gap).join(", ")} first.
          </span>
        )}
      </div>

      {/* ---- Result ---- */}
      {result !== null && (
        <div className="space-y-3">
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <Label>Response · {result.modelId}</Label>
              <div className="flex gap-1">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    experimental_copyToClipboard({ text: JSON.stringify(result.response, null, 2) })
                  }
                >
                  Copy
                </Button>
                <Button variant="outline" size="sm" onClick={keep}>
                  Keep run
                </Button>
              </div>
            </div>
            <pre className="max-h-72 overflow-auto rounded-md border border-border bg-muted/40 p-2 text-xs">
              {JSON.stringify(result.response, null, 2)}
            </pre>
          </div>
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <Label>Request sent</Label>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setShowRequest((current) => !current)}
              >
                {showRequest ? "Hide" : "Show"}
              </Button>
            </div>
            {showRequest && (
              <pre className="max-h-72 overflow-auto rounded-md border border-border bg-muted/40 p-2 text-xs">
                {JSON.stringify(result.request, null, 2)}
              </pre>
            )}
          </div>
        </div>
      )}

      {/* ---- Kept runs ---- */}
      <div className="space-y-2">
        <Label>Kept runs ({kept.data?.length ?? 0})</Label>
        <p className="text-xs text-muted-foreground">
          Runs are ephemeral until kept. Export copies the full run JSON
          (request + response) to your clipboard.
        </p>
        {kept.error !== null && (
          <p className="text-xs text-destructive">{kept.error}</p>
        )}
        {(kept.data ?? []).map((runItem) => (
          <KeptRunRow
            key={runItem.runId}
            runItem={runItem}
            onDelete={async () => {
              try {
                await rpc.call("dmqlRunDelete", {
                  uniqueName: entry.uniqueName,
                  runId: runItem.runId,
                });
                setKeepNonce((nonce) => nonce + 1);
              } catch (cause) {
                toast.error(rpcErrorMessage(cause));
              }
            }}
          />
        ))}
      </div>
    </div>
  );
}

function KeptRunRow({
  runItem,
  onDelete,
}: {
  runItem: DmqlKeptRun;
  onDelete: () => Promise<void>;
}) {
  const exported = JSON.stringify(
    { keptAt: runItem.keptAt, uniqueName: runItem.uniqueName, modelId: runItem.modelId, request: runItem.request, response: runItem.response },
    null,
    2,
  );
  return (
    <div className="flex items-center justify-between gap-2 rounded-md border border-border px-2 py-1.5">
      <div className="min-w-0">
        <div className="truncate text-xs">
          {new Date(runItem.keptAt).toLocaleString()} · {runItem.modelId}
        </div>
        <div className="truncate text-[11px] text-muted-foreground">
          {JSON.stringify(runItem.response).slice(0, 90)}…
        </div>
      </div>
      <div className="flex shrink-0 gap-1">
        <Button
          variant="outline"
          size="sm"
          onClick={() => experimental_copyToClipboard({ text: exported })}
        >
          Export
        </Button>
        <Button variant="ghost" size="sm" onClick={() => void onDelete()}>
          Delete
        </Button>
      </div>
    </div>
  );
}
