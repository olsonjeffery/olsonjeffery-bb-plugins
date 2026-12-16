// answer.test.ts — the SystemOne answer parser and the constraint router.

import { describe, expect, it } from "vitest";
import { extractAnswerEntry, parseAnswer, routeAnswer } from "./answer.js";
import type { AnswerConstraints, OutcomeSlot } from "./outcomes.js";

function slot(id: string): OutcomeSlot {
  return { id, label: id, sideEffects: [] };
}

const NOUL: AnswerConstraints = {
  kind: "noul",
  confidenceThreshold: 0.6,
  successSlot: slot("yes"),
  failureSlot: slot("no"),
  belowThresholdSlot: slot("low"),
};

const CHOICE: AnswerConstraints = {
  kind: "choice",
  confidenceThreshold: 0.5,
  choiceSlots: [slot("pleasant"), slot("brusque"), slot("violent")],
  belowThresholdSlot: slot("low"),
};

const SCORE: AnswerConstraints = {
  kind: "score",
  confidenceThreshold: 0.5,
  pointSlots: [slot("pleasant"), slot("brusque"), slot("rude"), slot("violent")],
  belowThresholdSlot: slot("low"),
};

describe("extractAnswerEntry", () => {
  it("takes the answers array element in order", () => {
    const entry = extractAnswerEntry({ answers: [{ value: 0.8 }, { value: 0.2 }] }, 1);
    expect(entry).toEqual({ value: 0.2 });
  });

  it("reads object-shaped and answer-wrapped bodies", () => {
    expect(extractAnswerEntry({ answers: { answer: { value: 1 } } }, 0)).toEqual({ value: 1 });
    expect(extractAnswerEntry({ answers: { 0: { value: 2 } } }, 0)).toEqual({ value: 2 });
    expect(extractAnswerEntry({ answer: { value: 3 } }, 0)).toEqual({ value: 3 });
  });

  it("answers null when nothing readable exists", () => {
    expect(extractAnswerEntry({}, 0)).toBeNull();
    expect(extractAnswerEntry({ answers: [] }, 0)).toBeNull();
  });
});

describe("parseAnswer (live shape)", () => {
  it("reads the answers object keyed by the question's uniqueName", () => {
    const response = { answers: { "outcomes-smoke-gate": { type: "noul", noul: 0.53 } } };
    const answer = parseAnswer("noul", response, 0, "outcomes-smoke-gate");
    expect(answer.confidence).toBeCloseTo(0.53);
    expect(answer.yesProbability).toBeCloseTo(0.53);
  });

  it("reads the kind-named field for choice and score", () => {
    const choice = parseAnswer("choice", { answers: { q: { type: "choice", choice: "triage-a" } } }, 0, "q");
    expect(choice.selected).toBe("triage-a");
    const score = parseAnswer("score", { answers: { q: { type: "score", score: 2 } } }, 0, "q");
    expect(score.pointIndex).toBe(2);
  });
});

describe("parseAnswer", () => {
  it("reads confidence and the yes-probability for noul", () => {
    const answer = parseAnswer("noul", { answers: [{ value: 0.9, confidence: 0.7 }] }, 0);
    expect(answer.confidence).toBe(0.7);
    expect(answer.yesProbability).toBeCloseTo(0.9);
  });

  it("a bare probability-only answer's confidence is the dominant verdict's strength", () => {
    // A confident NO (p = 0.04) must read as confidence 0.96 and reach the
    // FAILURE slot — the old derivation (confidence = the raw yes-chance)
    // sent every confident NO to below-threshold and pinned the success bar
    // at "p ≥ threshold", so a queue-judging outcome could never retire its
    // threads in either direction.
    const answer = parseAnswer("noul", { answers: [{ value: 0.4 }] }, 0);
    expect(answer.confidence).toBeCloseTo(0.6);
    expect(answer.yesProbability).toBeCloseTo(0.4);
    const sureNo = parseAnswer("noul", { answers: [{ value: 0.04 }] }, 0);
    expect(sureNo.confidence).toBeCloseTo(0.96);
    expect(routeAnswer({ ...NOUL, confidenceThreshold: 0.75 }, sureNo)).toMatchObject({
      slot: { id: "no" },
      reason: "failure",
    });
    // An explicit confidence field (the model's own claim) is used as-is.
    const explicit = parseAnswer("noul", { answers: [{ value: 0.04, confidence: 0.3 }] }, 0);
    expect(explicit.confidence).toBe(0.3);
  });

  it("defaults to confidence 1.0 when the response carries none", () => {
    const answer = parseAnswer("noul", { answers: [{ value: "yes" }] }, 0);
    expect(answer.confidence).toBe(1.0);
    expect(answer.yesProbability).toBe(1);
  });

  it("reads a choice by label, index, or object", () => {
    expect(parseAnswer("choice", { answers: [{ value: "violent" }] }, 0).selected).toBe("violent");
    expect(parseAnswer("choice", { answers: [{ value: 2 }] }, 0).selected).toBe(2);
    expect(parseAnswer("choice", { answers: [{ value: { name: "brusque" } }] }, 0).selected).toBe("brusque");
  });

  it("reads a score's spectrum point", () => {
    expect(parseAnswer("score", { answers: [{ value: 3 }] }, 0).pointIndex).toBe(3);
    expect(parseAnswer("score", { answers: [{ value: "1" }] }, 0).pointIndex).toBe(1);
    expect(parseAnswer("score", { answers: [{ value: { index: 2 } }] }, 0).pointIndex).toBe(2);
  });
});

describe("routeAnswer", () => {
  it("routes noul by the 0.5 yes-line when confidence passes the threshold", () => {
    const high = parseAnswer("noul", { answers: [{ value: 0.9, confidence: 0.9 }] }, 0);
    expect(routeAnswer(NOUL, high)).toMatchObject({ slot: { id: "yes" }, reason: "success" });
    const low = parseAnswer("noul", { answers: [{ value: 0.2, confidence: 0.9 }] }, 0);
    expect(routeAnswer(NOUL, low)).toMatchObject({ slot: { id: "no" }, reason: "failure" });
  });

  it("routes to the below-threshold slot when confidence misses", () => {
    const shy = parseAnswer("noul", { answers: [{ value: 0.9, confidence: 0.4 }] }, 0);
    expect(routeAnswer(NOUL, shy)).toMatchObject({ slot: { id: "low" }, reason: "below-threshold" });
  });

  it("routes unreadable answers to the below-threshold slot, never crashes", () => {
    const unreadable = parseAnswer("noul", { answers: [{}] }, 0);
    expect(routeAnswer(NOUL, unreadable)).toMatchObject({ slot: { id: "low" }, reason: "unreadable" });
  });

  it("matches choice slots by label, index, and stringified index", () => {
    expect(routeAnswer(CHOICE, parseAnswer("choice", { answers: [{ value: "brusque", confidence: 0.9 }] }, 0)))
      .toMatchObject({ slot: { id: "brusque" } });
    expect(routeAnswer(CHOICE, parseAnswer("choice", { answers: [{ value: 2, confidence: 0.9 }] }, 0)))
      .toMatchObject({ slot: { id: "violent" } });
    expect(routeAnswer(CHOICE, parseAnswer("choice", { answers: [{ value: "no-such-choice", confidence: 0.9 }] }, 0)))
      .toMatchObject({ slot: { id: "low" }, reason: "unreadable" });
  });

  it("clamps a score's point into the spectrum", () => {
    expect(routeAnswer(SCORE, parseAnswer("score", { answers: [{ value: 2, confidence: 0.9 }] }, 0)))
      .toMatchObject({ slot: { id: "rude" } });
    expect(routeAnswer(SCORE, parseAnswer("score", { answers: [{ value: 99, confidence: 0.9 }] }, 0)))
      .toMatchObject({ slot: { id: "violent" } });
    expect(routeAnswer(SCORE, parseAnswer("score", { answers: [{ value: -4, confidence: 0.9 }] }, 0)))
      .toMatchObject({ slot: { id: "pleasant" } });
  });
});
