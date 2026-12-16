// QuestionTab.tsx — the DMQ Builder's question editor.
//
// The SystemOne question body (WITHOUT state/instructions — DMQL templates
// those in at run time) has one well-typed shape per kind:
// - noul:   optional criteria of { "true": …, "false": … }
// - choice: criteria mapping option names to descriptions (or null)
// - score:  criteria as an ordered list of level descriptions
// The structured editors cover those shapes; the JSON mode edits the whole
// object raw (advanced authoring), and `${name}` tokens typed anywhere are
// the template gaps the Run tab fills before execution.

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { KIND_HINTS, KIND_LABELS } from "@/dmql-ui";
import type { JsonObject } from "@/dm";
import { findDmqlGaps } from "@/dmql";

type DmqlKind = "noul" | "choice" | "score";

interface Props {
  kind: DmqlKind;
  question: JsonObject;
  disabled: boolean;
  onChange: (kind: DmqlKind, question: JsonObject) => void;
}

const GAP_DOC =
  "Type ${name} in any field to make it a template gap — the Run tab (and `dmql run --fill name=value`) fills gaps before executing.";

/** Every non-`criteria`/non-`type` key stays intact across structured edits. */
function otherFields(question: JsonObject): JsonObject {
  const rest: JsonObject = {};
  for (const [key, value] of Object.entries(question)) {
    if (key !== "criteria") rest[key] = value;
  }
  return rest;
}

export function QuestionTab({ kind, question, disabled, onChange }: Props) {
  const [isJsonMode, setIsJsonMode] = useState(false);
  const [jsonText, setJsonText] = useState("");
  const [jsonError, setJsonError] = useState<string | null>(null);

  const setQuestion = (next: JsonObject) => onChange(kind, next);

  const openJsonMode = () => {
    const { type: _type, criteria: _criteria, ...rest } = question;
    setJsonText(
      JSON.stringify({ type: kind, criteria: question["criteria"] ?? null, ...rest }, null, 2),
    );
    setJsonError(null);
    setIsJsonMode(true);
  };

  const applyJson = () => {
    try {
      const parsed: unknown = JSON.parse(jsonText);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        setJsonError("The question must be one JSON object.");
        return;
      }
      const next = parsed as JsonObject;
      const type = next["type"];
      if (typeof type !== "string" || !(["noul", "choice", "score"] as const).includes(type as DmqlKind)) {
        setJsonError(`"type" must be one of "noul", "choice", "score".`);
        return;
      }
      if ("state" in next || "instructions" in next) {
        setJsonError(
          'Remove "state"/"instructions": DMQL templates them from the entry at run time.',
        );
        return;
      }
      setJsonError(null);
      setIsJsonMode(false);
      onChange(type as DmqlKind, next);
    } catch (cause) {
      setJsonError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const gaps = findDmqlGaps(question);

  return (
    <div className="space-y-4">
      <div className="flex items-end justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <Label htmlFor="dmql-kind">Question kind</Label>
          <NativeSelect
            id="dmql-kind"
            value={kind}
            disabled={disabled || isJsonMode}
            onChange={(event) => {
              const nextKind = event.target.value as DmqlKind;
              onChange(nextKind, { type: nextKind });
            }}
          >
            {(Object.keys(KIND_LABELS) as DmqlKind[]).map((value) => (
              <option key={value} value={value}>
                {KIND_LABELS[value]}
              </option>
            ))}
          </NativeSelect>
          <p className="text-xs text-muted-foreground">{KIND_HINTS[kind]}</p>
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={() => (isJsonMode ? applyJson() : openJsonMode())}
        >
          {isJsonMode ? "Apply JSON" : "Edit JSON"}
        </Button>
      </div>

      {isJsonMode ? (
        <div className="space-y-1">
          <Label htmlFor="dmql-question-json">Question body (raw JSON)</Label>
          <Textarea
            id="dmql-question-json"
            value={jsonText}
            onChange={(event) => setJsonText(event.target.value)}
            className="min-h-[240px] font-mono text-xs"
            spellCheck={false}
          />
          {jsonError !== null && (
            <p className="text-xs text-destructive">{jsonError}</p>
          )}
          <p className="text-xs text-muted-foreground">
            {"Applies on “Apply JSON”; “state”/“instructions” stay out — the entry templates them."}
          </p>
        </div>
      ) : (
        <>
          {kind === "noul" && (
            <NoulCriteria
              question={question}
              disabled={disabled}
              onChange={setQuestion}
            />
          )}
          {kind === "choice" && (
            <ChoiceCriteria
              question={question}
              disabled={disabled}
              onChange={setQuestion}
            />
          )}
          {kind === "score" && (
            <ScoreCriteria
              question={question}
              disabled={disabled}
              onChange={setQuestion}
            />
          )}
        </>
      )}

      <div>
        <p className="text-xs font-medium text-muted-foreground">Template gaps</p>
        {gaps.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            None yet. {GAP_DOC}
          </p>
        ) : (
          <div className="mt-1 flex flex-wrap gap-1">
            {gaps.map((gap) => (
              <span
                key={gap}
                className="rounded bg-primary/10 px-1.5 py-0.5 font-mono text-[11px]"
              >
                {`$\${${gap}}`}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function isStringMap(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function NoulCriteria({
  question,
  disabled,
  onChange,
}: {
  question: JsonObject;
  disabled: boolean;
  onChange: (question: JsonObject) => void;
}) {
  const raw = question["criteria"];
  const trueText = isStringMap(raw) && typeof raw["true"] === "string" ? raw["true"] : "";
  const falseText = isStringMap(raw) && typeof raw["false"] === "string" ? raw["false"] : "";
  const update = (nextTrue: string, nextFalse: string) => {
    const rest = otherFields(question);
    if (nextTrue.trim() === "" && nextFalse.trim() === "") {
      onChange({ type: "noul", ...rest });
    } else {
      onChange({
        type: "noul",
        ...rest,
        criteria: { true: nextTrue, false: nextFalse },
      });
    }
  };
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">
        Optional: describe what yes and no mean here. Both descriptions must be
        present to be sent; otherwise a bare yes/no is asked.
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="noul-true">“yes” means</Label>
          <Input
            id="noul-true"
            value={trueText}
            disabled={disabled}
            placeholder="e.g. the patch should be merged"
            onChange={(event) => update(event.target.value, falseText)}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="noul-false">“no” means</Label>
          <Input
            id="noul-false"
            value={falseText}
            disabled={disabled}
            placeholder="e.g. it needs another review"
            onChange={(event) => update(trueText, event.target.value)}
          />
        </div>
      </div>
    </div>
  );
}

function ChoiceCriteria({
  question,
  disabled,
  onChange,
}: {
  question: JsonObject;
  disabled: boolean;
  onChange: (question: JsonObject) => void;
}) {
  const raw = question["criteria"];
  const storedOptions: Array<{ name: string; description: string }> = isStringMap(raw)
    ? Object.entries(raw).map(([name, value]) => ({
        name,
        description: typeof value === "string" ? value : "",
      }))
    : [];
  // The rendered rows live in local state, NOT in the criteria map: criteria
  // keys must be non-empty, so the old render-from-criteria approach dropped
  // a freshly appended {name: ""} row before it ever painted — the
  // "＋ Option" button was inert. Rows encode into criteria on every edit,
  // skipping empty names; the empty rows live only here until named.
  const [rows, setRows] = useState(storedOptions);
  const storedSignature = JSON.stringify(storedOptions);
  useEffect(() => {
    // Adopt OUTSIDE changes only (JSON-mode apply, a kind switch, the stored
    // entry reloading). Edits made here propagate through emitRows, which
    // keeps the encoded criteria and the stored options in step, so this
    // only bites when the question changed underneath the rows.
    setRows(storedOptions);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storedSignature]);
  const emitRows = (next: Array<{ name: string; description: string }>) => {
    setRows(next);
    const criteria: JsonObject = {};
    for (const option of next) {
      const name = option.name.trim();
      if (name === "") continue;
      criteria[name] = option.description.trim() === "" ? null : option.description;
    }
    onChange({ type: "choice", ...otherFields(question), criteria });
  };
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <Label>Options ({rows.length})</Label>
        <Button
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={() => emitRows([...rows, { name: "", description: "" }])}
        >
          ＋ Option
        </Button>
      </div>
      {rows.map((option, index) => (
        <div key={index} className="flex items-start gap-2">
          <Input
            value={option.name}
            disabled={disabled}
            placeholder="name"
            className="w-40 shrink-0 font-mono text-xs"
            onChange={(event) =>
              emitRows(
                rows.map((item, i) =>
                  i === index ? { ...item, name: event.target.value } : item,
                ),
              )
            }
          />
          <Input
            value={option.description}
            disabled={disabled}
            placeholder="description sent with the question (optional)"
            onChange={(event) =>
              emitRows(
                rows.map((item, i) =>
                  i === index ? { ...item, description: event.target.value } : item,
                ),
              )
            }
          />
          <Button
            variant="ghost"
            size="icon"
            disabled={disabled}
            aria-label={`Remove option ${option.name || index + 1}`}
            onClick={() => emitRows(rows.filter((_, i) => i !== index))}
          >
            ✕
          </Button>
        </div>
      ))}
    </div>
  );
}

function ScoreCriteria({
  question,
  disabled,
  onChange,
}: {
  question: JsonObject;
  disabled: boolean;
  onChange: (question: JsonObject) => void;
}) {
  const raw = question["criteria"];
  const levels: string[] = Array.isArray(raw)
    ? raw.map((level) => (typeof level === "string" ? level : JSON.stringify(level)))
    : [];
  const emit = (next: string[]) => {
    onChange({
      type: "score",
      ...otherFields(question),
      criteria: next,
    });
  };
  const move = (index: number, delta: number) => {
    const next = [...levels];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target]!, next[index]!];
    emit(next);
  };
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <Label>Levels, ordered ({levels.length})</Label>
        <Button
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={() => emit([...levels, ""])}
        >
          ＋ Level
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Escalating descriptions along one spectrum, first to last (2–10 levels).
      </p>
      {levels.map((level, index) => (
        <div key={index} className="flex items-center gap-1">
          <span className="w-6 shrink-0 text-center text-xs text-muted-foreground">
            {index}
          </span>
          <Input
            value={level}
            disabled={disabled}
            placeholder={`level ${index} description`}
            className="flex-1"
            onChange={(event) =>
              emit(levels.map((item, i) => (i === index ? event.target.value : item)))
            }
          />
          <Button
            variant="ghost"
            size="icon"
            disabled={disabled || index === 0}
            aria-label="Move level up"
            onClick={() => move(index, -1)}
          >
            ↑
          </Button>
          <Button
            variant="ghost"
            size="icon"
            disabled={disabled || index === levels.length - 1}
            aria-label="Move level down"
            onClick={() => move(index, 1)}
          >
            ↓
          </Button>
          <Button
            variant="ghost"
            size="icon"
            disabled={disabled}
            aria-label="Remove level"
            onClick={() => emit(levels.filter((_, i) => i !== index))}
          >
            ✕
          </Button>
        </div>
      ))}
    </div>
  );
}
