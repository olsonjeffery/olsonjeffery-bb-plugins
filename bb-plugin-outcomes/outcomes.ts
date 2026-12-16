// outcomes.ts — the Outcome data model behind the Outcomes plugin.
//
// An Outcome is ONE rich JSON blob in the plugin's kv storage, free-standing
// from any thread: a semi-automated process that makes qualitative and
// quantitative judgements about an arbitrary corpus of text (the INPUT
// CORPUS) and acts on the answer.
//
// The blob is the Outcome. Every concern — pre-actions, the picked DMQL
// question, trigger rules, answer constraints, side effects — lives on the
// one structure so a downstream plugin can read, validate, and extend it
// without a join.

/** A failure the library raises, carrying a CLI-ready code and hint. */
export class OutcomeError extends Error {
  readonly code: string;
  readonly hint: string | undefined;

  constructor(message: string, options?: { code?: string; hint?: string }) {
    super(message);
    this.name = "OutcomeError";
    this.code = options?.code ?? "invalid_value";
    this.hint = options?.hint;
  }
}

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

export type JsonObject = { [key: string]: JsonValue };

export function isJsonObject(value: unknown): value is JsonObject {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
  );
}

// ---- Pre-actions -----------------------------------------------------------
//
// One-or-more Pre-Actions ran BEFORE question/answer & routing; each
// collects a slice of the thread (or of the Outcome itself) as instruction
// corpus, and routes into a DMQL template gap or the question's STATE block.

export type PreAction =
  | { kind: "compactThread"; label?: string } // I: compact thread, treat as instruction corpus
  | { kind: "wholeThreadPrompt"; label?: string } // II: whole-thread prompt up to now
  | { kind: "recentToolCalls"; count: number; label?: string } // III: N most-recent tool calls + responses
  | { kind: "lastAnswer"; label?: string } // IV: the model's last answer only
  | { kind: "poolEntry"; content: string; label?: string } // V: a custom text blob riding with the Outcome
  | { kind: "docsDocument"; vaultId: string; path: string; label?: string } // VI: a Docs vault document
  | { kind: "sourceChanges"; mergeBaseBranch?: string; label?: string } // VII: diff from forked HEAD within the thread
  | { kind: "github"; label?: string }; // VIII: issue / branch + kind metadata / PR for the thread

/** Where a pre-action's output lands at run time. */
export type PreActionRouting =
  | { type: "gap"; gapName: string } // a templated ${gap} in the picked DMQL entry
  | { type: "state" }; // appended into the STATE block of the question payload

export const PRE_ACTION_KINDS = [
  "compactThread",
  "wholeThreadPrompt",
  "recentToolCalls",
  "lastAnswer",
  "poolEntry",
  "docsDocument",
  "sourceChanges",
  "github",
] as const;
export type PreActionKind = (typeof PRE_ACTION_KINDS)[number];

/** Which pre-actions need a thread to read from. */
export const PRE_ACTION_KINDS_NEED_THREAD: readonly PreActionKind[] = [
  "compactThread",
  "wholeThreadPrompt",
  "recentToolCalls",
  "lastAnswer",
  "sourceChanges",
  "github",
];

// ---- Trigger rules ----------------------------------------------------------
//
// Multi-selection (one-or-more) of fixed frequency rules; OR'd together,
// first-to-match wins, throttled to one evaluation per cooldown.

export type TriggerRule =
  | { kind: "modelStopped" } // I: whenever the model stops responding
  | {
      kind: "agentQuestion"; // II: the model invokes the question tool to engage the user
      includeContent: boolean; // inject the agent-question tool call content into the corpus
    }
  | { kind: "hung"; minutes: number } // III: the model has hung for more than n minutes
  | {
      kind: "repetitiveToolCalls"; // IV: collapsed into repetitive tool calls
      threshold: number; // how many same-tool calls within the recent window count
      window: number; // the recent window, in calls
      includeContent: boolean; // inject the tool call(s) into the corpus
    }
  | { kind: "contextWindow"; percent: number } // V: context window hits n% of token limit
  | { kind: "afterEveryAnswer" } // VI: after every assistant answer
  | { kind: "stringMatch"; strings: string[] }; // VII: exact case-sensitive match anywhere from the agent

export const TRIGGER_KINDS = [
  "modelStopped",
  "agentQuestion",
  "hung",
  "repetitiveToolCalls",
  "contextWindow",
  "afterEveryAnswer",
  "stringMatch",
] as const;
export type TriggerKind = (typeof TRIGGER_KINDS)[number];

// ---- Answer constraints & side effects --------------------------------------

/** One routed-to slot: 1..n side effects fire when this slot wins. */
export interface OutcomeSlot {
  id: string;
  label: string;
  sideEffects: SideEffect[];
}

/**
 * The Answer Constraints: one block per DMQL question kind. Each kind has a
 * confidence threshold and 2+ slots, each slot holding 1..n side effects.
 */
export type AnswerConstraints =
  | {
      kind: "noul";
      confidenceThreshold: number;
      successSlot: OutcomeSlot; // fires on a confident "yes"
      failureSlot: OutcomeSlot; // fires on a confident "no"
      belowThresholdSlot: OutcomeSlot; // fires when the answer misses the threshold
    }
  | {
      kind: "choice";
      confidenceThreshold: number;
      choiceSlots: OutcomeSlot[]; // one per choice option, keyed by the choice's name
      belowThresholdSlot: OutcomeSlot;
    }
  | {
      kind: "score";
      confidenceThreshold: number;
      pointSlots: OutcomeSlot[]; // one per "threshold"/point on the response spectrum, ascending
      belowThresholdSlot: OutcomeSlot;
    };

/**
 * Side Effect kinds. The built-ins cover the plan's a–e list; `pluginRpc`
 * is the extension seam for downstream plugins depending on Outcomes.
 */
export type SideEffect =
  | {
      kind: "bash"; // a. arbitrary bash call; stdout is captured into the run record
      command: string;
      timeoutMs?: number; // default from the plugin's settings
      retries?: number; // default from the plugin's settings
    }
  | { kind: "steer"; message: string } // b. steer/nudge the agent with a message
  | {
      kind: "spawnThread"; // c. spawn a new thread + prompt, optionally as a Persona
      prompt: string;
      personaId?: string; // the Personas plugin's persona id, when set
      /**
       * A DIRECT LRQ target: when the assignSameLrq helper staged nothing
       * (the running thread was not parked — it may have been dequeued in
       * the same turn-end that fired this run), the spawned thread parks
       * onto THIS LRQ instead of landing unparked on the default provider.
       * The helper wins when it staged; this only covers the fallback. */
      lrqId?: string;
    }
  | {
      kind: "assignSameProject"; // spawn-continuity helper: the spawned thread joins the running thread's project
      applyToThread?: boolean; // false = apply to the next spawnThread instead (default true)
    }
  | {
      kind: "assignSameWorktree"; // spawn-continuity helper: the spawned thread reuses the running thread's worktree/environment
      applyToThread?: boolean; // false = apply to the next spawnThread instead (default true)
    }
  | {
      kind: "assignSameLrq"; // spawn-continuity helper: the spawned thread parks onto the running thread's Linear Resource Queue
      applyToThread?: boolean; // false = apply to the next spawnThread instead (default true)
      top?: boolean; // true = park at the top pool (default: the running thread's position)
    }
  | {
      kind: "assignSameSpool"; // spawn-continuity helper: the spawned thread joins the running thread's spool (Spools plugin metadata)
      applyToThread?: boolean; // false = apply to the next spawnThread instead (default true)
    }
  | { kind: "failThread"; message: string } // d. crash/fail the thread, raise a custom message
  | { kind: "moveSection"; sectionName: string } // e. move the thread's ticket to a given sidenav section (core sections; the Spools sidebar reads them)
  | {
      kind: "noticeUser"; // f. raise a notice: attention flag + notification and/or a timeline message
      message: string;
      stopThread?: boolean; // default true
      postToTimeline?: boolean; // default true
      notify?: boolean; // default true (push-notifications plugin, optional)
      markUnread?: boolean; // default true (unread + a "needs attention" row badge)
    }
  | {
      kind: "userAcceptReject"; // g. a user-driven decision point: a decision box, then the chosen branch's side effects
      message: string;
      acceptEffects: SideEffect[];
      rejectEffects: SideEffect[];
      stopThread?: boolean; // default true: the thread stops while the box waits
      timeoutMinutes?: number; // default 60; capped at 7 days
    }
  | {
      kind: "pluginRpc"; // extension: call a downstream plugin's RPC handler
      pluginId: string;
      method: string;
      input?: JsonObject;
    };

export const SIDE_EFFECT_KINDS = [
  "bash",
  "steer",
  "spawnThread",
  "assignSameProject",
  "assignSameWorktree",
  "assignSameLrq",
  "assignSameSpool",
  "failThread",
  "moveSection",
  "noticeUser",
  "userAcceptReject",
  "pluginRpc",
] as const;

/** How deeply a side effect may nest (userAcceptReject branches). */
export const SIDE_EFFECT_MAX_DEPTH = 3;

/** One Outcome, exactly as stored: one rich JSON blob. */
export interface Outcome {
  id: string;
  name: string;
  description: string;
  /** The pitch/summary's proposed icon (a BbIconName). */
  icon: string;
  enabled: boolean;
  /** The picked DMQL entry's unique name in the Basic SystemOne library. */
  dmqlEntry: string;
  preActions: Array<PreAction & { id: string; routing: PreActionRouting }>;
  triggers: TriggerRule[];
  constraints: AnswerConstraints;
  createdAt: number;
  updatedAt: number;
}

/** The parts of an Outcome settable by callers; timestamps come from the store. */
export type OutcomeInput = Omit<Outcome, "createdAt" | "updatedAt">;

export function newId(prefix: string): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${prefix}_${Date.now().toString(36)}${hex}`;
}

function assertNonEmptyString(value: unknown, what: string, options?: { max?: number }): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new OutcomeError(`The Outcome's ${what} must be a non-empty string.`);
  }
  const trimmed = value.trim();
  if (options?.max !== undefined && trimmed.length > options.max) {
    throw new OutcomeError(
      `The Outcome's ${what} must be at most ${options.max} characters.`,
    );
  }
  return trimmed;
}

function assertConfidence(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new OutcomeError(`The ${what} must be a number between 0 and 1.`);
  }
  return value;
}

function normalizePreAction(raw: unknown, index: number): PreAction & { id: string; routing: PreActionRouting } {
  if (!isJsonObject(raw) || typeof raw["kind"] !== "string") {
    throw new OutcomeError(`Pre-action ${index} must be an object with a "kind".`);
  }
  const label =
    typeof raw["label"] === "string" && raw["label"].trim() !== ""
      ? raw["label"].trim().slice(0, 120)
      // The placeholder: every pre-action carries a concrete label, so the
      // stored blob never holds an explicitly-undefined key (the RPC host
      // refuses "…label is not a JSON value") and run records stay legible.
      : `item_${index}`;
  const base = { label };
  let kind: PreActionKind;
  let action: PreAction;
  switch (raw["kind"] as string) {
    case "compactThread":
      kind = "compactThread";
      action = { kind, ...base };
      break;
    case "wholeThreadPrompt":
      kind = "wholeThreadPrompt";
      action = { kind, ...base };
      break;
    case "recentToolCalls": {
      const count = raw["count"];
      if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > 50) {
        throw new OutcomeError(
          `Pre-action ${index} (recentToolCalls) needs an integer "count" between 1 and 50.`,
        );
      }
      kind = "recentToolCalls";
      action = { kind, count, ...base };
      break;
    }
    case "lastAnswer":
      kind = "lastAnswer";
      action = { kind, ...base };
      break;
    case "poolEntry": {
      const content = assertNonEmptyString(raw["content"], "poolEntry pre-action's content", { max: 40_000 });
      kind = "poolEntry";
      action = { kind, content, ...base };
      break;
    }
    case "docsDocument": {
      const vaultId = assertNonEmptyString(raw["vaultId"], "docsDocument pre-action's vaultId");
      const path = assertNonEmptyString(raw["path"], "docsDocument pre-action's path");
      kind = "docsDocument";
      action = { kind, vaultId, path, ...base };
      break;
    }
    case "sourceChanges": {
      const mergeBaseBranch =
        typeof raw["mergeBaseBranch"] === "string" && raw["mergeBaseBranch"].trim() !== ""
          ? raw["mergeBaseBranch"].trim()
          : undefined;
      kind = "sourceChanges";
      action = { kind, ...(mergeBaseBranch !== undefined ? { mergeBaseBranch } : {}), ...base };
      break;
    }
    case "github":
      kind = "github";
      action = { kind, ...base };
      break;
    default:
      throw new OutcomeError(
        `Pre-action ${index} has unknown kind "${raw["kind"]}": the kinds are ${PRE_ACTION_KINDS.join(", ")}.`,
      );
  }
  // Routing: a DMQL template gap, or the question's STATE block.
  const routingRaw = raw["routing"];
  let routing: PreActionRouting;
  if (isJsonObject(routingRaw) && routingRaw["type"] === "gap") {
    routing = { type: "gap", gapName: assertNonEmptyString(routingRaw["gapName"], "routing gapName") };
  } else if (routingRaw === undefined || (isJsonObject(routingRaw) && routingRaw["type"] === "state")) {
    routing = { type: "state" };
  } else {
    throw new OutcomeError(
      `Pre-action ${index} has an invalid routing: use {"type":"gap","gapName":"…"} or {"type":"state"}.`,
    );
  }
  const id = typeof raw["id"] === "string" && raw["id"] !== "" ? raw["id"] : newId("pa");
  return { id, ...action, routing };
}

function normalizeTriggerRule(raw: unknown, index: number): TriggerRule {
  if (!isJsonObject(raw) || typeof raw["kind"] !== "string") {
    throw new OutcomeError(`Trigger rule ${index} must be an object with a "kind".`);
  }
  switch (raw["kind"] as string) {
    case "modelStopped":
      return { kind: "modelStopped" };
    case "agentQuestion":
      return {
        kind: "agentQuestion",
        includeContent: raw["includeContent"] === true,
      };
    case "hung": {
      const minutes = raw["minutes"];
      if (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes <= 0 || minutes > 24 * 60) {
        throw new OutcomeError(
          `Trigger rule ${index} (hung) needs a "minutes" number between 0 and 1440.`,
        );
      }
      return { kind: "hung", minutes };
    }
    case "repetitiveToolCalls": {
      const threshold = raw["threshold"];
      const window = raw["window"];
      if (typeof threshold !== "number" || !Number.isInteger(threshold) || threshold < 2 || threshold > 100) {
        throw new OutcomeError(
          `Trigger rule ${index} (repetitiveToolCalls) needs an integer "threshold" between 2 and 100.`,
        );
      }
      if (typeof window !== "number" || !Number.isInteger(window) || window < threshold || window > 500) {
        throw new OutcomeError(
          `Trigger rule ${index} (repetitiveToolCalls) needs an integer "window" >= threshold and <= 500.`,
        );
      }
      return { kind: "repetitiveToolCalls", threshold, window, includeContent: raw["includeContent"] === true };
    }
    case "contextWindow": {
      const percent = raw["percent"];
      if (typeof percent !== "number" || !Number.isFinite(percent) || percent <= 0 || percent > 100) {
        throw new OutcomeError(`Trigger rule ${index} (contextWindow) needs a "percent" between 0 and 100.`);
      }
      return { kind: "contextWindow", percent };
    }
    case "afterEveryAnswer":
      return { kind: "afterEveryAnswer" };
    case "stringMatch": {
      const strings = raw["strings"];
      if (
        !Array.isArray(strings) ||
        strings.length === 0 ||
        strings.length > 100 ||
        strings.some((s) => typeof s !== "string" || s.length === 0)
      ) {
        throw new OutcomeError(
          `Trigger rule ${index} (stringMatch) needs a non-empty "strings" array of 1..100 non-empty strings.`,
        );
      }
      return { kind: "stringMatch", strings: strings.map((s) => (typeof s === "string" ? s : "")) };
    }
    default:
      throw new OutcomeError(
        `Trigger rule ${index} has unknown kind "${raw["kind"]}": the kinds are ${TRIGGER_KINDS.join(", ")}.`,
      );
  }
}

function normalizeSideEffect(raw: unknown, what: string, depth = 0): SideEffect {
  if (!isJsonObject(raw) || typeof raw["kind"] !== "string") {
    throw new OutcomeError(`A ${what} side effect must be an object with a "kind".`);
  }
  if (depth > SIDE_EFFECT_MAX_DEPTH) {
    throw new OutcomeError(
      `A ${what} side effect nests deeper than ${SIDE_EFFECT_MAX_DEPTH} levels (userAcceptReject branches).`,
    );
  }
  switch (raw["kind"] as string) {
    case "bash": {
      const command = assertNonEmptyString(raw["command"], `${what} bash side effect's command`, { max: 20_000 });
      const timeoutMs = raw["timeoutMs"];
      const retries = raw["retries"];
      if (timeoutMs !== undefined && (typeof timeoutMs !== "number" || !Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 600_000)) {
        throw new OutcomeError(`The ${what} bash side effect's timeoutMs must be an integer between 1000 and 600000.`);
      }
      if (retries !== undefined && (typeof retries !== "number" || !Number.isInteger(retries) || retries < 0 || retries > 5)) {
        throw new OutcomeError(`The ${what} bash side effect's retries must be an integer between 0 and 5.`);
      }
      return { kind: "bash", command, ...(timeoutMs !== undefined ? { timeoutMs } : {}), ...(retries !== undefined ? { retries } : {}) };
    }
    case "steer":
      return { kind: "steer", message: assertNonEmptyString(raw["message"], `${what} steer side effect's message`, { max: 20_000 }) };
    case "spawnThread": {
      const prompt = assertNonEmptyString(raw["prompt"], `${what} spawnThread side effect's prompt`, { max: 20_000 });
      const personaId = typeof raw["personaId"] === "string" && raw["personaId"].trim() !== "" ? raw["personaId"].trim() : undefined;
      const lrqId = typeof raw["lrqId"] === "string" && raw["lrqId"].trim() !== "" ? raw["lrqId"].trim() : undefined;
      return {
        kind: "spawnThread",
        prompt,
        ...(personaId !== undefined ? { personaId } : {}),
        ...(lrqId !== undefined ? { lrqId } : {}),
      };
    }
    case "assignSameProject":
    case "assignSameWorktree":
    case "assignSameSpool": {
      const kind = raw["kind"] as "assignSameProject" | "assignSameWorktree" | "assignSameSpool";
      const applyToThread = raw["applyToThread"] === undefined ? undefined : raw["applyToThread"] !== false;
      return { kind, ...(applyToThread !== undefined ? { applyToThread } : {}) };
    }
    case "assignSameLrq": {
      const applyToThread = raw["applyToThread"] === undefined ? undefined : raw["applyToThread"] !== false;
      const top = raw["top"] === undefined ? undefined : raw["top"] === true;
      return {
        kind: "assignSameLrq",
        ...(applyToThread !== undefined ? { applyToThread } : {}),
        ...(top !== undefined ? { top } : {}),
      };
    }
    case "failThread":
      return { kind: "failThread", message: assertNonEmptyString(raw["message"], `${what} failThread side effect's message`, { max: 20_000 }) };
    case "moveSection":
      return { kind: "moveSection", sectionName: assertNonEmptyString(raw["sectionName"], `${what} moveSection side effect's sectionName`, { max: 120 }) };
    case "noticeUser": {
      const message = assertNonEmptyString(raw["message"], `${what} noticeUser side effect's message`, { max: 20_000 });
      const flag = (key: string): boolean | undefined =>
        raw[key] === undefined ? undefined : raw[key] === true;
      const stopThread = flag("stopThread");
      const postToTimeline = flag("postToTimeline");
      const notify = flag("notify");
      const markUnread = flag("markUnread");
      return {
        kind: "noticeUser",
        message,
        // Absent flags stay absent: an explicit `undefined` value in the
        // stored blob is not a JSON value, and the RPC result serializer
        // refuses the whole save (the engine's `?? true` reads the same
        // defaults either way).
        ...(stopThread !== undefined ? { stopThread } : {}),
        ...(postToTimeline !== undefined ? { postToTimeline } : {}),
        ...(notify !== undefined ? { notify } : {}),
        ...(markUnread !== undefined ? { markUnread } : {}),
      };
    }
    case "userAcceptReject": {
      const message = assertNonEmptyString(raw["message"], `${what} userAcceptReject side effect's message`, { max: 20_000 });
      const acceptEffects = raw["acceptEffects"];
      const rejectEffects = raw["rejectEffects"];
      if (!Array.isArray(acceptEffects) || acceptEffects.length > 20) {
        throw new OutcomeError(`The ${what} userAcceptReject side effect needs an "acceptEffects" array of 0..20 side effects.`);
      }
      if (!Array.isArray(rejectEffects) || rejectEffects.length > 20) {
        throw new OutcomeError(`The ${what} userAcceptReject side effect needs a "rejectEffects" array of 0..20 side effects.`);
      }
      const timeoutMinutes = raw["timeoutMinutes"];
      if (
        timeoutMinutes !== undefined &&
        (typeof timeoutMinutes !== "number" || !Number.isFinite(timeoutMinutes) || timeoutMinutes <= 0 || timeoutMinutes > 7 * 24 * 60)
      ) {
        throw new OutcomeError(
          `The ${what} userAcceptReject side effect's timeoutMinutes must be a number between 0 and ${7 * 24 * 60} (seven days).`,
        );
      }
      return {
        kind: "userAcceptReject",
        message,
        acceptEffects: acceptEffects.map((effect, i) =>
          normalizeSideEffect(effect, `${what} accept branch side effect ${i + 1}`, depth + 1),
        ),
        rejectEffects: rejectEffects.map((effect, i) =>
          normalizeSideEffect(effect, `${what} reject branch side effect ${i + 1}`, depth + 1),
        ),
        stopThread: raw["stopThread"] === undefined ? true : raw["stopThread"] === true,
        ...(timeoutMinutes !== undefined ? { timeoutMinutes } : {}),
      };
    }
    case "pluginRpc": {
      const pluginId = assertNonEmptyString(raw["pluginId"], `${what} pluginRpc side effect's pluginId`);
      const method = assertNonEmptyString(raw["method"], `${what} pluginRpc side effect's method`);
      const input = raw["input"];
      if (input !== undefined && !isJsonObject(input)) {
        throw new OutcomeError(`The ${what} pluginRpc side effect's input must be a JSON object.`);
      }
      return { kind: "pluginRpc", pluginId, method, ...(input !== undefined ? { input } : {}) };
    }
    default:
      throw new OutcomeError(
        `A ${what} side effect has unknown kind "${raw["kind"]}": the kinds are ${SIDE_EFFECT_KINDS.join(", ")}.`,
      );
  }
}

function normalizeSlot(raw: unknown, what: string): OutcomeSlot {
  if (!isJsonObject(raw)) {
    throw new OutcomeError(`The ${what} must be an object.`);
  }
  const sideEffectsRaw = raw["sideEffects"];
  // 0..n side effects: an empty slot is a legitimate no-op outcome branch.
  if (!Array.isArray(sideEffectsRaw) || sideEffectsRaw.length > 20) {
    throw new OutcomeError(`The ${what} needs 0..20 side effects.`);
  }
  return {
    id: typeof raw["id"] === "string" && raw["id"] !== "" ? raw["id"] : newId("slot"),
    label:
      typeof raw["label"] === "string" && raw["label"].trim() !== ""
        ? raw["label"].trim().slice(0, 120)
        : `${what} slot`,
    sideEffects: sideEffectsRaw.map((effect, i) => normalizeSideEffect(effect, `${what} side effect ${i + 1}`)),
  };
}

function normalizeConstraints(raw: unknown): AnswerConstraints {
  if (!isJsonObject(raw) || typeof raw["kind"] !== "string") {
    throw new OutcomeError('The constraints must be an object with a "kind" (noul | choice | score).');
  }
  switch (raw["kind"] as string) {
    case "noul": {
      const confidenceThreshold = assertConfidence(raw["confidenceThreshold"], "noul constraints' confidenceThreshold");
      return {
        kind: "noul",
        confidenceThreshold,
        successSlot: normalizeSlot(raw["successSlot"], "noul success slot"),
        failureSlot: normalizeSlot(raw["failureSlot"], "noul failure slot"),
        belowThresholdSlot: normalizeSlot(raw["belowThresholdSlot"], "noul below-threshold slot"),
      };
    }
    case "choice": {
      const confidenceThreshold = assertConfidence(raw["confidenceThreshold"], "choice constraints' confidenceThreshold");
      const choiceSlots = raw["choiceSlots"];
      if (!Array.isArray(choiceSlots) || choiceSlots.length < 1 || choiceSlots.length > 50) {
        throw new OutcomeError("The choice constraints need 1..50 choiceSlots (one per choice option).");
      }
      return {
        kind: "choice",
        confidenceThreshold,
        choiceSlots: choiceSlots.map((slot, i) => normalizeSlot(slot, `choice slot ${i + 1}`)),
        belowThresholdSlot: normalizeSlot(raw["belowThresholdSlot"], "choice below-threshold slot"),
      };
    }
    case "score": {
      const confidenceThreshold = assertConfidence(raw["confidenceThreshold"], "score constraints' confidenceThreshold");
      const pointSlots = raw["pointSlots"];
      if (!Array.isArray(pointSlots) || pointSlots.length < 2 || pointSlots.length > 50) {
        throw new OutcomeError("The score constraints need 2..50 pointSlots (one per point on the spectrum, ascending).");
      }
      return {
        kind: "score",
        confidenceThreshold,
        pointSlots: pointSlots.map((slot, i) => normalizeSlot(slot, `score point slot ${i + 1}`)),
        belowThresholdSlot: normalizeSlot(raw["belowThresholdSlot"], "score below-threshold slot"),
      };
    }
    default:
      throw new OutcomeError(`Unknown constraints kind "${raw["kind"]}": use noul, choice, or score.`);
  }
}

/** Validate + normalize one caller-supplied Outcome into a storable blob. */
export function normalizeOutcome(
  input: OutcomeInput,
  now: number,
  createdAt?: number,
): Outcome {
  const name = assertNonEmptyString(input.name, "name", { max: 120 });
  const description = typeof input.description === "string" ? input.description.slice(0, 4000) : "";
  const icon = typeof input.icon === "string" && input.icon.trim() !== "" ? input.icon.trim().slice(0, 60) : "Target";
  const dmqlEntry = assertNonEmptyString(input.dmqlEntry, "dmqlEntry (the picked DMQL entry's unique name)");
  if (!Array.isArray(input.preActions)) {
    throw new OutcomeError("The preActions must be an array.");
  }
  const preActions = input.preActions.map((action, i) => normalizePreAction(action, i));
  const seenIds = new Set<string>();
  for (const action of preActions) {
    if (seenIds.has(action.id)) throw new OutcomeError(`Duplicate pre-action id "${action.id}".`);
    seenIds.add(action.id);
  }
  if (!Array.isArray(input.triggers)) {
    throw new OutcomeError("The triggers must be an array.");
  }
  const triggers = input.triggers.map((rule, i) => normalizeTriggerRule(rule, i));
  const constraints = normalizeConstraints(input.constraints);
  // Cross-check: the constraints' kind must match the picked DMQL entry's kind.
  // The store enforces this at execute time against the live library; here we
  // only require the declared kind to be consistent with the slot layout.
  if (typeof input.id !== "string" || input.id === "") {
    throw new OutcomeError("The Outcome's id must be a non-empty string.");
  }
  return {
    id: input.id,
    name,
    description,
    icon,
    enabled: input.enabled === true,
    dmqlEntry,
    preActions,
    triggers,
    constraints,
    createdAt: createdAt ?? now,
    updatedAt: now,
  };
}

/** True when this pre-action needs a live thread to read from. */
export function preActionNeedsThread(kind: PreActionKind): boolean {
  return (PRE_ACTION_KINDS_NEED_THREAD as readonly string[]).includes(kind);
}

/** The human label the UI and CLI show for a pre-action kind. */
export const PRE_ACTION_LABELS: Record<PreActionKind, string> = {
  compactThread: "Compact thread",
  wholeThreadPrompt: "Whole-thread prompt",
  recentToolCalls: "Recent tool calls",
  lastAnswer: "Last answer",
  poolEntry: "Prompt pool entry",
  docsDocument: "Docs vault document",
  sourceChanges: "Source code changes",
  github: "GitHub issue / branch / PR",
};

export const TRIGGER_LABELS: Record<TriggerKind, string> = {
  modelStopped: "Model stopped responding",
  agentQuestion: "Model asks the user a question",
  hung: "Model hung",
  repetitiveToolCalls: "Repetitive tool calls",
  contextWindow: "Context window pressure",
  afterEveryAnswer: "After every answer",
  stringMatch: "String match",
};

export const SIDE_EFFECT_LABELS: Record<(typeof SIDE_EFFECT_KINDS)[number], string> = {
  bash: "Bash / tool call",
  steer: "Steer / nudge",
  spawnThread: "Spawn thread",
  assignSameProject: "Assign same project (spawn)",
  assignSameWorktree: "Assign same worktree (spawn)",
  assignSameLrq: "Assign same LRQ (spawn)",
  assignSameSpool: "Assign same spool (spawn)",
  failThread: "Crash / fail thread",
  moveSection: "Move to sidenav section",
  noticeUser: "Raise notice to user",
  userAcceptReject: "User accept / reject",
  pluginRpc: "Plugin RPC (extension)",
};
