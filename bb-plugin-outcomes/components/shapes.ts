// shapes.ts — client-side draft factories for the Outcome editor. The wire
// types come from the server model; these helpers only build defaults the
// editor can bind to.

import type {
  AnswerConstraints,
  Outcome,
  OutcomeSlot,
  PreAction,
  PreActionKind,
  SideEffect,
  TriggerRule,
} from "@/outcomes.js";

export type EditorOutcome = Omit<Outcome, "createdAt" | "updatedAt"> & {
  createdAt?: number;
  updatedAt?: number;
};

export type EditorPreAction = PreAction & {
  id: string;
  routing: { type: "gap"; gapName: string } | { type: "state" };
  label?: string;
};

export function randomId(prefix: string): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${prefix}_${Date.now().toString(36)}${hex}`;
}

export const PRE_ACTION_KIND_OPTIONS: Array<{ value: PreActionKind; label: string }> = [
  { value: "compactThread", label: "I. Compact thread" },
  { value: "wholeThreadPrompt", label: "II. Whole-thread prompt" },
  { value: "recentToolCalls", label: "III. Recent tool calls" },
  { value: "lastAnswer", label: "IV. Last answer" },
  { value: "poolEntry", label: "V. Prompt pool entry" },
  { value: "docsDocument", label: "VI. Docs vault document" },
  { value: "sourceChanges", label: "VII. Source code changes" },
  { value: "github", label: "VIII. GitHub issue / branch / PR" },
];

export function newPreAction(kind: PreActionKind): EditorPreAction {
  const id = randomId("pa");
  switch (kind) {
    case "compactThread":
      return { id, kind, routing: { type: "state" } };
    case "wholeThreadPrompt":
      return { id, kind, routing: { type: "state" } };
    case "recentToolCalls":
      return { id, kind, count: 5, routing: { type: "state" } };
    case "lastAnswer":
      return { id, kind, routing: { type: "state" } };
    case "poolEntry":
      return { id, kind, content: "", routing: { type: "state" } };
    case "docsDocument":
      return { id, kind, vaultId: "", path: "", routing: { type: "state" } };
    case "sourceChanges":
      return { id, kind, routing: { type: "state" } };
    case "github":
      return { id, kind, routing: { type: "state" } };
  }
}

export type EditorSideEffect = SideEffect;

export const SIDE_EFFECT_KIND_OPTIONS: Array<{ value: SideEffect["kind"]; label: string }> = [
  { value: "bash", label: "a. Bash / tool call" },
  { value: "steer", label: "b. Steer / nudge" },
  { value: "spawnThread", label: "c. Spawn new thread" },
  { value: "failThread", label: "d. Crash / fail thread" },
  { value: "moveSection", label: "e. Move to sidenav section" },
  { value: "pluginRpc", label: "f. Plugin RPC (extension)" },
];

export function newSideEffect(kind: SideEffect["kind"]): EditorSideEffect {
  switch (kind) {
    case "bash":
      return { kind, command: "" };
    case "steer":
      return { kind, message: "" };
    case "spawnThread":
      return { kind, prompt: "" };
    case "assignSameProject":
      return { kind, applyToThread: true };
    case "assignSameWorktree":
      return { kind, applyToThread: true };
    case "assignSameLrq":
      return { kind, applyToThread: true, top: false };
    case "assignSameSpool":
      return { kind, applyToThread: true };
    case "failThread":
      return { kind, message: "" };
    case "moveSection":
      return { kind, sectionName: "" };
    case "noticeUser":
      return { kind, message: "" };
    case "userAcceptReject":
      return { kind, message: "", acceptEffects: [], rejectEffects: [] };
    case "pluginRpc":
      // NO `input: undefined` key: an explicitly-undefined property makes the
      // whole saveOutcome RPC payload fail the host's JSON-value validation
      // ("rpc input at $input.outcome…input is not a JSON value") before the
      // transport ever drops it. Optional keys are simply absent.
      return { kind, pluginId: "", method: "" };
  }
}

/**
 * Strip every explicitly-undefined property, deep. The editor drafts are
 * hand-built objects, and one `{ ...effect, optionalField: undefined }`
 * anywhere makes the autosave's RPC payload non-JSON (the host refuses it
 * with a cryptic "…is not a JSON value" error). wireOutcome runs every
 * payload through this as the backstop; draft factories simply never mint
 * undefined keys.
 */
export function dropUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) return value.map(dropUndefinedDeep) as unknown as T;
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (item === undefined) continue;
      out[key] = dropUndefinedDeep(item);
    }
    return out as T;
  }
  return value;
}

export type EditorSlot = OutcomeSlot;

export function emptySlot(label: string): EditorSlot {
  return { id: randomId("slot"), label, sideEffects: [] };
}

export type EditorConstraints = AnswerConstraints;

export type EditorTrigger = TriggerRule;

export const TRIGGER_OPTIONS: Array<{ value: TriggerRule["kind"]; label: string }> = [
  { value: "modelStopped", label: "I. Model stops responding" },
  { value: "agentQuestion", label: "II. Model invokes the question tool" },
  { value: "hung", label: "III. Model hung for n minutes" },
  { value: "repetitiveToolCalls", label: "IV. Repetitive tool calls" },
  { value: "contextWindow", label: "V. Context window at n%" },
  { value: "afterEveryAnswer", label: "VI. After every answer" },
  { value: "stringMatch", label: "VII. String match" },
];

export function newTrigger(kind: TriggerRule["kind"]): EditorTrigger {
  switch (kind) {
    case "modelStopped":
      return { kind };
    case "agentQuestion":
      return { kind, includeContent: false };
    case "hung":
      return { kind, minutes: 10 };
    case "repetitiveToolCalls":
      return { kind, threshold: 3, window: 6, includeContent: false };
    case "contextWindow":
      return { kind, percent: 80 };
    case "afterEveryAnswer":
      return { kind };
    case "stringMatch":
      return { kind, strings: [""] };
  }
}

export function newDraft(dmqlEntry: string, kind: "noul" | "choice" | "score"): EditorOutcome {
  const constraints: EditorConstraints = blankConstraints(kind);
  return {
    id: randomId("oc"),
    name: "",
    description: "",
    icon: "Target",
    enabled: false,
    dmqlEntry,
    preActions: [],
    triggers: [],
    constraints,
  };
}

/** A fresh constraint layout for one question kind, with default slots. */
export function blankConstraints(kind: "noul" | "choice" | "score"): EditorConstraints {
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
export function constraintsForKind(kind: "noul" | "choice" | "score", current: EditorConstraints): EditorConstraints {
  if (current.kind === kind) return current;
  const fresh = blankConstraints(kind);
  // Keep the confidence threshold across the re-key.
  return { ...fresh, confidenceThreshold: current.confidenceThreshold };
}
