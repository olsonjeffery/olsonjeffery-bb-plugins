// answer.ts — reading a SystemOne decision response and routing it into the
// Outcome's answer constraints.
//
// The SystemOne response body is `{ model, answers, usage }`; `answers`
// carries one entry per question, in order. The exact per-answer fields have
// drifted across SystemOne builds, so this module parses defensively: it
// looks for the confidence in `confidence` / `score` / `probability`, and for
// the selection in `value` / `choice` / `selected` / `answer`, accepting both
// indexes and labels, and falls back to a confidence of 1.0 when the field
// is absent. The raw answer is always echoed into the run record so nothing
// is lost when a new shape lands.

import { isJsonObject, type JsonObject, type JsonValue } from "./outcomes.js";
import type { AnswerConstraints, OutcomeSlot } from "./outcomes.js";

/** A parsed answer, ready to route into constraints. */
export interface ParsedAnswer {
  kind: AnswerConstraints["kind"];
  /** Confidence in 0..1 (1.0 when the response carries none). */
  confidence: number;
  /** For noul: the yes-probability in 0..1 (null when unreadable). */
  yesProbability: number | null;
  /** For choice: the selected choice's label or index (as the response stated it). */
  selected: string | number | null;
  /** For score: the selected point on the spectrum, 0-based ascending. */
  pointIndex: number | null;
  /** The raw answer object exactly as received, for the run record. */
  raw: JsonObject | null;
  /** Human-readable summary for the UI/CLI. */
  summary: string;
}

function num(value: JsonValue | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function str(value: JsonValue | undefined): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * Pull the answer entry out of a SystemOne response. The live API answers
 * with an OBJECT keyed by the question's uniqueName; array-shaped and
 * index-keyed bodies are accepted as fallbacks.
 */
export function extractAnswerEntry(
  response: Record<string, unknown>,
  index: number,
  uniqueName?: string,
): JsonObject | null {
  const answers = response["answers"];
  if (Array.isArray(answers) && answers.length > 0) {
    const at = answers[index] ?? answers[0];
    if (isJsonObject(at)) return at;
    // Some builds answer with plain scalars.
    if (typeof at === "number" || typeof at === "string") return { value: at };
  }
  if (isJsonObject(answers)) {
    // The live shape: answers.<uniqueName>.<kind>.
    if (uniqueName !== undefined && isJsonObject(answers[uniqueName])) {
      return answers[uniqueName] as JsonObject;
    }
    const byIndex = answers[String(index)];
    if (isJsonObject(byIndex)) return byIndex;
    if (isJsonObject(answers["answer"])) return answers["answer"] as JsonObject;
    return answers;
  }
  // Degenerate response: treat the top-level scalar-ish fields as the answer.
  if (isJsonObject(response["answer"])) return response["answer"] as JsonObject;
  return null;
}

function firstDefined(entry: JsonObject, keys: string[]): JsonValue | undefined {
  for (const key of keys) {
    if (entry[key] !== undefined) return entry[key];
  }
  return undefined;
}

/** Parse one SystemOne answer entry for the constraints' question kind. */
export function parseAnswer(
  kind: AnswerConstraints["kind"],
  response: Record<string, unknown>,
  index: number,
  uniqueName?: string,
): ParsedAnswer {
  const entry = extractAnswerEntry(response, index, uniqueName);
  const confidenceRaw = entry ? firstDefined(entry, ["confidence", "score", "probability", "certainty"]) : undefined;
  let confidence = num(confidenceRaw);
  // Whether the confidence was the response's OWN certainty claim or was
  // derived below from the answer value. For noul the derivation matters:
  // see the dominant-verdict note in the branch.
  const confidenceExplicit = confidence !== null;
  // The live noul/choice/score answer carries its value under the kind-named
  // field (e.g. {"type":"noul","noul":0.53}).
  const valueRaw = entry
    ? firstDefined(entry, ["value", "noul", "choice", "selected", "answer", "probability", "result", "score", "point", "index"])
    : undefined;
  if (!confidenceExplicit && typeof valueRaw === "number") {
    confidence = valueRaw >= 0 && valueRaw <= 1 ? valueRaw : null;
  }

  if (kind === "noul") {
    const yes =
      num(valueRaw) ??
      (typeof valueRaw === "boolean" ? (valueRaw ? 1 : 0) : null) ??
      (str(valueRaw) !== null ? (["yes", "true"].includes((str(valueRaw) ?? "").toLowerCase()) ? 1 : str(valueRaw) !== null ? 0 : null) : null);
    const yesProbability = yes !== null ? Math.min(Math.max(yes, 0), 1) : null;
    // The confidence in a bare probability-only noul answer is the strength
    // of the DOMINANT verdict — max(p, 1−p) — never the raw yes-chance.
    // Using the raw probability as the confidence made a CONFIDENT NO
    // (p = 0.04) land in the below-threshold slot instead of the failure
    // slot, and pushed the success bar to "the model must say p ≥
    // threshold"; a queue-judging outcome could then never retire its
    // threads in either direction. An explicit confidence field (the
    // model's own certainty claim) is used as-is.
    const effectiveConfidence = confidenceExplicit
      ? (confidence as number)
      : yesProbability !== null
        ? Math.max(yesProbability, 1 - yesProbability)
        : 1.0;
    const base = {
      kind,
      confidence: effectiveConfidence,
      raw: entry,
    };
    return {
      ...base,
      yesProbability,
      selected: null,
      pointIndex: null,
      summary: `yes-probability ${yesProbability === null ? "unreadable" : yesProbability.toFixed(2)}, confidence ${effectiveConfidence.toFixed(2)}${!confidenceExplicit && yesProbability !== null ? " (dominant-verdict strength)" : ""}`,
    };
  }

  const effectiveConfidence = confidence ?? 1.0;

  const base = {
    kind,
    confidence: effectiveConfidence,
    raw: entry,
  };

  if (kind === "choice") {
    let selected: string | number | null = null;
    if (typeof valueRaw === "number") selected = valueRaw;
    else if (typeof valueRaw === "string") selected = valueRaw;
    else if (typeof valueRaw === "boolean") selected = valueRaw ? "true" : "false";
    else if (isJsonObject(valueRaw)) {
      const name = str(valueRaw["name"]) ?? str(valueRaw["label"]) ?? str(valueRaw["id"]);
      selected = name ?? null;
    }
    return {
      ...base,
      yesProbability: null,
      selected,
      pointIndex: null,
      summary: `selected ${selected === null ? "unreadable" : JSON.stringify(selected)}, confidence ${effectiveConfidence.toFixed(2)}`,
    };
  }

  // score: the answer is a point on an ascending spectrum.
  let pointIndex: number | null = null;
  if (typeof valueRaw === "number") pointIndex = valueRaw;
  else if (typeof valueRaw === "string") {
    const asNumber = Number(valueRaw);
    pointIndex = Number.isFinite(asNumber) ? asNumber : null;
  } else if (isJsonObject(valueRaw)) {
    pointIndex = num(valueRaw["index"]) ?? num(valueRaw["point"]) ?? num(valueRaw["value"]);
  }
  return {
    ...base,
    yesProbability: null,
    selected: null,
    pointIndex,
    summary: `spectrum point ${pointIndex === null ? "unreadable" : pointIndex}, confidence ${effectiveConfidence.toFixed(2)}`,
  };
}

/** Which slot(s) the constraints route a parsed answer into, and why. */
export interface AnswerRouting {
  slot: OutcomeSlot | null;
  /** "success" | "failure" | "choice" | "point" | "below-threshold" | "unreadable" */
  reason: string;
  note: string;
}

/** Route one parsed answer through the Outcome's answer constraints. */
export function routeAnswer(
  constraints: AnswerConstraints,
  answer: ParsedAnswer,
): AnswerRouting {
  const meets = answer.confidence >= constraints.confidenceThreshold;
  if (!meets) {
    return {
      slot: constraints.belowThresholdSlot,
      reason: "below-threshold",
      note: `confidence ${answer.confidence.toFixed(2)} < threshold ${constraints.confidenceThreshold.toFixed(2)}`,
    };
  }
  switch (constraints.kind) {
    case "noul": {
      if (answer.yesProbability === null) {
        return {
          slot: constraints.belowThresholdSlot,
          reason: "unreadable",
          note: "the answer's yes-probability could not be read from the response",
        };
      }
      const yes = answer.yesProbability >= 0.5;
      return {
        slot: yes ? constraints.successSlot : constraints.failureSlot,
        reason: yes ? "success" : "failure",
        note: `yes-probability ${answer.yesProbability.toFixed(2)} → ${yes ? "success" : "failure"} slot`,
      };
    }
    case "choice": {
      const selected = answer.selected;
      if (selected === null) {
        return {
          slot: constraints.belowThresholdSlot,
          reason: "unreadable",
          note: "the answer's selected choice could not be read from the response",
        };
      }
      const slot =
        constraints.choiceSlots.find(
          (slot, index) =>
            (typeof selected === "number" && selected === index) ||
            (typeof selected === "string" &&
              (selected === slot.label ||
                selected === slot.id ||
                selected === String(index))),
        ) ?? null;
      if (slot === null) {
        return {
          slot: constraints.belowThresholdSlot,
          reason: "unreadable",
          note: `no choice slot matches the selected answer ${JSON.stringify(selected)}`,
        };
      }
      return { slot, reason: "choice", note: `matched choice slot "${slot.label}"` };
    }
    case "score": {
      const point = answer.pointIndex;
      if (point === null) {
        return {
          slot: constraints.belowThresholdSlot,
          reason: "unreadable",
          note: "the answer's spectrum point could not be read from the response",
        };
      }
      const clamped = Math.min(Math.max(Math.round(point), 0), constraints.pointSlots.length - 1);
      const slot = constraints.pointSlots[clamped] ?? null;
      return {
        slot,
        reason: "point",
        note: `spectrum point ${point} → slot "${slot?.label ?? "?"}"`,
      };
    }
  }
}
