// EntryList.tsx — the Question Library's master list: one row per DMQL
// entry (name, kind chip, gaps, state sources), a search box, and a kind
// filter. Rows open the entry's editor; New starts a blank one.

import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { KIND_LABELS } from "@/dmql-ui";
import type { DmqlSummary } from "@/contract";

function KindChip({ kind }: { kind: string }) {
  const tone =
    kind === "noul"
      ? "bg-blue-500/15 text-blue-600 dark:text-blue-400"
      : kind === "choice"
        ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
        : "bg-amber-500/15 text-amber-600 dark:text-amber-400";
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded px-1.5 py-0.5 text-[11px] font-medium ${tone}`}
    >
      {KIND_LABELS[kind] ?? kind}
    </span>
  );
}

export function EntryList({
  entries,
  selectedName,
  onSelect,
  onNew,
}: {
  entries: DmqlSummary[];
  selectedName: string | null;
  onSelect: (uniqueName: string) => void;
  onNew: () => void;
}) {
  const [search, setSearch] = useState("");
  const [kindFilter, setKindFilter] = useState("");

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return entries.filter((entry) => {
      if (kindFilter !== "" && entry.kind !== kindFilter) return false;
      if (needle === "") return true;
      return (
        entry.uniqueName.toLowerCase().includes(needle) ||
        entry.instruction.toLowerCase().includes(needle)
      );
    });
  }, [entries, search, kindFilter]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 space-y-2 border-b border-border p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-semibold">Question Library</span>
          <Button size="sm" onClick={onNew}>
            ＋ New
          </Button>
        </div>
        <Input
          placeholder="Search name or instruction…"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          className="h-8"
        />
        <NativeSelect
          value={kindFilter}
          onChange={(event) => setKindFilter(event.target.value)}
          className="h-8 text-xs"
          aria-label="Filter by question kind"
        >
          <option value="">All kinds</option>
          <option value="noul">Noul (yes/no)</option>
          <option value="choice">Choice</option>
          <option value="score">Score</option>
        </NativeSelect>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {filtered.length === 0 ? (
          <p className="p-4 text-center text-sm text-muted-foreground">
            {entries.length === 0
              ? "No DMQL entries yet. ＋ New starts a templated question."
              : "No entries match the search or filter."}
          </p>
        ) : (
          <ul className="space-y-1">
            {filtered.map((entry) => (
              <li key={entry.uniqueName}>
                <button
                  type="button"
                  onClick={() => onSelect(entry.uniqueName)}
                  aria-current={entry.uniqueName === selectedName ? "true" : undefined}
                  className={`w-full rounded-md px-2 py-2 text-left ${
                    entry.uniqueName === selectedName ? "bg-accent" : "hover:bg-accent/60"
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium">
                      {entry.uniqueName}
                    </span>
                    <KindChip kind={entry.kind} />
                  </div>
                  <div className="mt-0.5 truncate text-xs text-muted-foreground">
                    {entry.instruction}
                  </div>
                  <div className="mt-0.5 text-[11px] text-muted-foreground">
                    {entry.gapNames.length > 0
                      ? `${entry.gapNames.length} gap${entry.gapNames.length === 1 ? "" : "s"}: ${entry.gapNames.join(", ")}`
                      : "no gaps"}
                    {" · "}
                    {entry.stateSourceCount} state source
                    {entry.stateSourceCount === 1 ? "" : "s"}
                  </div>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

export { KindChip };
