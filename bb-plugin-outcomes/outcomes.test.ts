// outcomes.test.ts — the Outcome data model: normalization, validation,
// and the cross-checks the plan's shape requires.

import { describe, expect, it } from "vitest";
import {
  OutcomeError,
  normalizeOutcome,
  type OutcomeInput,
} from "./outcomes.js";

function validInput(overrides: Partial<OutcomeInput> = {}): OutcomeInput {
  return {
    id: "oc_test",
    name: "Sentiment gate",
    description: "Judges the last answer's sentiment.",
    icon: "Target",
    enabled: true,
    dmqlEntry: "sentiment-polarity",
    preActions: [
      { id: "pa1", kind: "lastAnswer", routing: { type: "state" } },
      { id: "pa2", kind: "poolEntry", content: "Judge harshly.", routing: { type: "state" } },
    ],
    triggers: [{ kind: "afterEveryAnswer" }],
    constraints: {
      kind: "score",
      confidenceThreshold: 0.6,
      pointSlots: [
        { id: "s1", label: "pleasant", sideEffects: [{ kind: "steer", message: "nice" }] },
        { id: "s2", label: "violent", sideEffects: [{ kind: "failThread", message: "too far" }] },
      ],
      belowThresholdSlot: {
        id: "s3",
        label: "Below threshold",
        sideEffects: [{ kind: "steer", message: "unsure" }],
      },
    },
    ...overrides,
  };
}

describe("normalizeOutcome", () => {
  it("a noticeUser side effect with omitted flags stores no undefined values", () => {
    // Hand-authored side effects (the API, a CLI save, a plugin RPC) omit
    // the optional flags; an explicit `undefined` in the stored blob is not
    // a JSON value and the RPC result serializer refuses the save.
    const outcome = normalizeOutcome(
      validInput({
        constraints: {
          kind: "noul",
          confidenceThreshold: 0.75,
          successSlot: {
            id: "s1",
            label: "yes",
            sideEffects: [{ kind: "noticeUser", message: "done" }],
          },
          failureSlot: {
            id: "s2",
            label: "no",
            sideEffects: [{ kind: "steer", message: "not done" }],
          },
          belowThresholdSlot: {
            id: "s3",
            label: "unsure",
            sideEffects: [{ kind: "steer", message: "unsure" }],
          },
        },
      }),
      1000,
      500,
    );
    const noul = outcome.constraints as {
      successSlot: { sideEffects: Array<Record<string, unknown>> };
    };
    const effect = noul.successSlot.sideEffects[0];
    expect(JSON.stringify(effect)).toBe(JSON.stringify({ kind: "noticeUser", message: "done" }));
    expect("stopThread" in effect).toBe(false);
  });

  it("round-trips a valid input, stamping updatedAt", () => {
    const outcome = normalizeOutcome(validInput(), 1000, 500);
    expect(outcome.id).toBe("oc_test");
    expect(outcome.createdAt).toBe(500);
    expect(outcome.updatedAt).toBe(1000);
    expect(outcome.enabled).toBe(true);
    expect(outcome.preActions).toHaveLength(2);
    expect(outcome.triggers).toHaveLength(1);
  });

  it("rejects an empty name, a missing dmqlEntry, and bad constraints", () => {
    expect(() => normalizeOutcome(validInput({ name: "  " }), 1)).toThrow(OutcomeError);
    expect(() => normalizeOutcome(validInput({ dmqlEntry: "" }), 1)).toThrow(OutcomeError);
    expect(() =>
      normalizeOutcome(
        validInput({
          constraints: {
            // @ts-expect-error — bad kind at runtime
            kind: "bananas",
            confidenceThreshold: 0.5,
          },
        }),
        1,
      ),
    ).toThrow(/Unknown constraints kind/);
  });

  it("rejects an out-of-range confidence threshold and a 1-point spectrum", () => {
    expect(() =>
      normalizeOutcome(
        validInput({ constraints: { ...validInput().constraints, confidenceThreshold: 1.5 } as never }),
        1,
      ),
    ).toThrow(/between 0 and 1/);
    const score = validInput().constraints as Extract<ReturnType<typeof validInput>["constraints"], { kind: "score" }>;
    expect(() => normalizeOutcome(validInput({ constraints: { ...score, pointSlots: score.pointSlots.slice(0, 1) } }), 1)).toThrow(
      /2\.\.50 pointSlots/,
    );
  });

  it("rejects unknown pre-action and trigger kinds with the full list", () => {
    expect(() =>
      normalizeOutcome(
        validInput({
          preActions: [{ id: "x", kind: "teleport", routing: { type: "state" } } as never],
        }),
        1,
      ),
    ).toThrow(/unknown kind "teleport"/);
    expect(() =>
      normalizeOutcome(validInput({ triggers: [{ kind: "fullMoon" } as never] }), 1),
    ).toThrow(/unknown kind "fullMoon"/);
  });

  it("defaults the routing to STATE and stamps pre-action ids", () => {
    const outcome = normalizeOutcome(
      validInput({ preActions: [{ kind: "lastAnswer" } as never] }),
      1,
    );
    const action = outcome.preActions[0]!;
    expect(action.routing).toEqual({ type: "state" });
    expect(action.id).toMatch(/^pa_/);
  });

  it("rejects a duplicate pre-action id and a bad gap routing", () => {
    expect(() =>
      normalizeOutcome(
        validInput({
          preActions: [
            { id: "same", kind: "lastAnswer", routing: { type: "state" } },
            { id: "same", kind: "wholeThreadPrompt", routing: { type: "state" } },
          ],
        }),
        1,
      ),
    ).toThrow(/Duplicate pre-action id/);
    expect(() =>
      normalizeOutcome(
        validInput({
          preActions: [{ id: "x", kind: "lastAnswer", routing: { type: "gap", gapName: "" } }],
        }),
        1,
      ),
    ).toThrow(/routing gapName/);
  });

  it("validates the trigger rule parameters", () => {
    expect(() => normalizeOutcome(validInput({ triggers: [{ kind: "hung", minutes: -1 }] }), 1)).toThrow(/minutes/);
    expect(() =>
      normalizeOutcome(validInput({ triggers: [{ kind: "repetitiveToolCalls", threshold: 1, window: 5, includeContent: false }] }), 1),
    ).toThrow(/threshold/);
    expect(() =>
      normalizeOutcome(validInput({ triggers: [{ kind: "contextWindow", percent: 150 }] }), 1),
    ).toThrow(/percent/);
    expect(() =>
      normalizeOutcome(validInput({ triggers: [{ kind: "stringMatch", strings: [] }] }), 1),
    ).toThrow(/strings/);
  });

  it("validates side effects in slots", () => {
    expect(() =>
      normalizeOutcome(
        validInput({
          constraints: {
            kind: "noul",
            confidenceThreshold: 0.5,
            successSlot: { id: "s", label: "yes", sideEffects: ["not-an-object" as unknown as { kind: "steer"; message: string }] },
            failureSlot: { id: "f", label: "no", sideEffects: [{ kind: "steer", message: "m" }] },
            belowThresholdSlot: { id: "b", label: "low", sideEffects: [{ kind: "steer", message: "m" }] },
          },
        }),
        1,
      ),
    ).toThrow(/must be an object with a "kind"/);
    expect(() =>
      normalizeOutcome(
        validInput({
          constraints: {
            kind: "noul",
            confidenceThreshold: 0.5,
            successSlot: { id: "s", label: "yes", sideEffects: [{ kind: "bash", command: "" }] },
            failureSlot: { id: "f", label: "no", sideEffects: [{ kind: "steer", message: "m" }] },
            belowThresholdSlot: { id: "b", label: "low", sideEffects: [{ kind: "steer", message: "m" }] },
          },
        }),
        1,
      ),
    ).toThrow(/bash side effect's command/);
  });
});
