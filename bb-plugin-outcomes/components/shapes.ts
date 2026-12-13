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
    case "failThread":
      return { kind, message: "" };
    case "moveSection":
      return { kind, sectionName: "" };
    case "noticeUser":
      return { kind, message: "" };
    case "userAcceptReject":
      return { kind, message: "", acceptEffects: [], rejectEffects: [] };
    case "pluginRpc":
      return { kind, pluginId: "", method: "", input: undefined };
  }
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
  const constraints: EditorConstraints =
    kind === "noul"
      ? {
          kind: "noul",
          confidenceThreshold: 0.6,
          successSlot: { ...emptySlot("Success (confident yes)"), sideEffects: [] },
          failureSlot: { ...emptySlot("Failure (confident no)"), sideEffects: [] },
          belowThresholdSlot: { ...emptySlot("Below threshold"), sideEffects: [] },
        }
      : kind === "choice"
        ? {
            kind: "choice",
            confidenceThreshold: 0.6,
            choiceSlots: [],
            belowThresholdSlot: { ...emptySlot("Below threshold"), sideEffects: [] },
          }
        : {
            kind: "score",
            confidenceThreshold: 0.6,
            pointSlots: [],
            belowThresholdSlot: { ...emptySlot("Below threshold"), sideEffects: [] },
          };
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
