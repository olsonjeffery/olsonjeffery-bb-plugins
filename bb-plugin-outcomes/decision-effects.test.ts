// decision-effects.test.ts — the noticeUser and userAcceptReject side
// effects: normalization (recursion, depth cap) and the engine's firing
// paths, including the decision box's async continuation.

import { describe, expect, it } from "vitest";
import { normalizeOutcome, OutcomeError, type OutcomeInput } from "./outcomes.js";
import { fireSideEffects, type EngineDeps, type SideEffectResult } from "./engine.js";

function input(constraints: OutcomeInput["constraints"], preActions: OutcomeInput["preActions"] = []): OutcomeInput {
  return {
    id: "oc_test",
    name: "Test",
    description: "",
    icon: "Target",
    enabled: true,
    dmqlEntry: "entry",
    preActions,
    triggers: [],
    constraints,
  };
}

describe("normalizeOutcome: noticeUser", () => {
  it("accepts the message with the step toggles", () => {
    const outcome = normalizeOutcome(
      input({
        kind: "noul",
        confidenceThreshold: 0.5,
        successSlot: {
          id: "s",
          label: "yes",
          sideEffects: [{ kind: "noticeUser", message: "look at this", stopThread: false, notify: false }],
        },
        failureSlot: { id: "f", label: "no", sideEffects: [] },
        belowThresholdSlot: { id: "b", label: "low", sideEffects: [] },
      }),
      1,
    );
    if (outcome.constraints.kind !== "noul") throw new Error("wrong kind");
    const effect = outcome.constraints.successSlot.sideEffects[0]!;
    expect(effect).toMatchObject({ kind: "noticeUser", message: "look at this", stopThread: false, notify: false });
  });

  it("refuses an empty message", () => {
    expect(() =>
      normalizeOutcome(
        input({
          kind: "noul",
          confidenceThreshold: 0.5,
          successSlot: { id: "s", label: "yes", sideEffects: [{ kind: "noticeUser", message: "" }] },
          failureSlot: { id: "f", label: "no", sideEffects: [] },
          belowThresholdSlot: { id: "b", label: "low", sideEffects: [] },
        }),
        1,
      ),
    ).toThrow(OutcomeError);
  });
});

describe("normalizeOutcome: userAcceptReject", () => {
  const constraints = (
    successEffects: unknown[],
  ): Extract<OutcomeInput["constraints"], { kind: "noul" }> => ({
    kind: "noul",
    confidenceThreshold: 0.5,
    successSlot: {
      id: "s",
      label: "yes",
      sideEffects: [
        {
          kind: "userAcceptReject",
          message: "ship it?",
          acceptEffects: successEffects as never,
          rejectEffects: [],
        },
      ],
    },
    failureSlot: { id: "f", label: "no", sideEffects: [] },
    belowThresholdSlot: { id: "b", label: "low", sideEffects: [] },
  });

  it("normalizes the nested branches recursively", () => {
    const outcome = normalizeOutcome(
      input(constraints([{ kind: "steer", message: "shipping" }])),
      1,
    );
    if (outcome.constraints.kind !== "noul") throw new Error("wrong kind");
    const effect = outcome.constraints.successSlot.sideEffects[0]!;
    if (effect.kind !== "userAcceptReject") throw new Error("wrong kind");
    expect(effect.acceptEffects).toEqual([{ kind: "steer", message: "shipping" }]);
    expect(effect.rejectEffects).toEqual([]);
    expect(effect.stopThread).toBe(true);
    expect(effect.timeoutMinutes).toBeUndefined();
  });

  it("caps nesting depth at 3", () => {
    // Build an over-deep chain iteratively (a recursive builder would blow
    // the stack constructing the object before normalization ever ran).
    let nested: unknown = { kind: "steer", message: "bottom" };
    for (let i = 0; i < 6; i++) {
      nested = { kind: "userAcceptReject", message: `level ${i}`, acceptEffects: [nested], rejectEffects: [] };
    }
    expect(() => normalizeOutcome(input(constraints([nested])), 1)).toThrow(/nests deeper than 3/);
  });

  it("refuses missing branch arrays and a bad timeout", () => {
    expect(() =>
      normalizeOutcome(
        input({
          kind: "noul",
          confidenceThreshold: 0.5,
          successSlot: {
            id: "s",
            label: "yes",
            sideEffects: [
              { kind: "userAcceptReject", message: "m", acceptEffects: undefined, rejectEffects: [] } as never,
            ],
          },
          failureSlot: { id: "f", label: "no", sideEffects: [] },
          belowThresholdSlot: { id: "b", label: "low", sideEffects: [] },
        }),
        1,
      ),
    ).toThrow(/acceptEffects/);
    expect(() =>
      normalizeOutcome(
        input({
          kind: "noul",
          confidenceThreshold: 0.5,
          successSlot: {
            id: "s",
            label: "yes",
            sideEffects: [
              { kind: "userAcceptReject", message: "m", acceptEffects: [], rejectEffects: [], timeoutMinutes: 0 },
            ],
          },
          failureSlot: { id: "f", label: "no", sideEffects: [] },
          belowThresholdSlot: { id: "b", label: "low", sideEffects: [] },
        }),
        1,
      ),
    ).toThrow(/timeoutMinutes/);
  });
});

describe("fireSideEffects: noticeUser", () => {
  function fakeDeps(overrides: Partial<EngineDeps> = {}): { deps: EngineDeps; log: string[] } {
    const log: string[] = [];
    const deps = {
      pluginDb: {
        get: async () => null,
        set: async () => undefined,
        list: async () => [],
        delete: async () => undefined,
      },
      settings: { bashTimeoutMs: 1000, bashRetries: 0 },
      log: {
        info: (m: string) => log.push(m),
        warn: (m: string) => log.push(m),
        error: (m: string) => log.push(m),
      },
      newId: (p: string) => p,
      now: () => 0,
      steer: async () => undefined,
      stopThread: async () => undefined,
      raiseNoticeFlag: async () => "flagged",
      notify: async () => "notification sent to desktop",
      sections: async () => [],
      moveThread: async () => undefined,
      spawn: async () => "thr_new",
      failThread: async () => undefined,
      runBash: async () => ({ ok: true, stdout: "", stderr: "", code: 0 }),
      requestUserDecision: async () => "accept",
      recordRunEffect: async () => undefined,
      pluginRpc: async () => null,
      ...overrides,
    } as unknown as EngineDeps;
    return { deps, log };
  }

  it("flags, posts, stops, and notifies — in that order", async () => {
    const calls: string[] = [];
    const { deps } = fakeDeps({
      raiseNoticeFlag: async () => {
        calls.push("flag");
        return "flagged";
      },
      steer: async () => {
        calls.push("timeline");
      },
      stopThread: async () => {
        calls.push("stop");
      },
      notify: async () => {
        calls.push("notify");
        return "notification sent";
      },
    });
    const results = await fireSideEffects(
      deps,
      {
        id: "s",
        label: "win",
        sideEffects: [{ kind: "noticeUser", message: "check the diff" }],
      },
      { threadId: "thr_1", runId: "run_1" },
    );
    expect(calls).toEqual(["flag", "timeline", "stop", "notify"]);
    expect(results[0]?.ok).toBe(true);
    expect(results[0]?.detail).toContain("thread stopped");
    expect(results[0]?.detail).toContain("notification sent");
  });

  it("skips thread-bound steps without a thread and still notifies", async () => {
    const { deps } = fakeDeps();
    const results = await fireSideEffects(
      deps,
      { id: "s", label: "win", sideEffects: [{ kind: "noticeUser", message: "m" }] },
      { threadId: null, runId: "run_1" },
    );
    expect(results[0]?.ok).toBe(true);
    expect(results[0]?.detail).toContain("notification sent");
    expect(results[0]?.detail).not.toContain("thread stopped");
  });

  it("keeps going when one step fails and names the failures", async () => {
    const { deps } = fakeDeps({
      stopThread: async () => {
        throw new Error("already stopped");
      },
    });
    const results = await fireSideEffects(
      deps,
      { id: "s", label: "win", sideEffects: [{ kind: "noticeUser", message: "m" }] },
      { threadId: "thr_1", runId: "run_1" },
    );
    expect(results[0]?.ok).toBe(true);
    expect(results[0]?.detail).toContain("already stopped");
  });
});

describe("fireSideEffects: userAcceptReject", () => {
  function fakeDeps(answer: "accept" | "reject" | null): {
    deps: EngineDeps;
    recorded: SideEffectResult[];
    fired: string[];
  } {
    const recorded: SideEffectResult[] = [];
    const fired: string[] = [];
    const deps = {
      pluginDb: {
        get: async () => null,
        set: async () => undefined,
        list: async () => [],
        delete: async () => undefined,
      },
      settings: { bashTimeoutMs: 1000, bashRetries: 0 },
      log: { info: () => undefined, warn: () => undefined, error: () => undefined },
      newId: (p: string) => p,
      now: () => 0,
      steer: async (_threadId: string, message: string) => {
        fired.push(`steer:${message}`);
      },
      stopThread: async () => {
        fired.push("stop");
      },
      raiseNoticeFlag: async () => "flagged",
      notify: async () => "sent",
      sections: async () => [],
      moveThread: async () => undefined,
      spawn: async () => "thr_new",
      failThread: async () => undefined,
      runBash: async () => ({ ok: true, stdout: "", stderr: "", code: 0 }),
      requestUserDecision: async () => answer,
      recordRunEffect: async (_runId: string, result: SideEffectResult) => {
        recorded.push(result);
      },
      pluginRpc: async () => null,
    } as unknown as EngineDeps;
    return { deps, recorded, fired };
  }

  it("stops the thread, raises the box, and fires the chosen branch as continuations", async () => {
    const { deps, recorded, fired } = fakeDeps("reject");
    const results = await fireSideEffects(
      deps,
      {
        id: "s",
        label: "win",
        sideEffects: [
          {
            kind: "userAcceptReject",
            message: "ship it?",
            acceptEffects: [{ kind: "steer", message: "shipping" }],
            rejectEffects: [{ kind: "steer", message: "holding" }],
          },
        ],
      },
      { threadId: "thr_1", runId: "run_1" },
    );
    // The fake deps settle the continuation synchronously enough that the
    // reject branch's steer has already fired by the time the call returns.
    expect(fired).toEqual(["stop", "steer:holding"]);
    expect(results[0]?.ok).toBe(true);
    expect(results[0]?.detail).toContain("awaiting the user's accept/reject");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(recorded.some((r) => r.detail.includes("the user chose reject"))).toBe(true);
    expect(recorded.some((r) => r.detail.includes("the user chose reject"))).toBe(true);
  });

  it("records a dismissed box without firing either branch", async () => {
    const { deps, recorded, fired } = fakeDeps(null);
    await fireSideEffects(
      deps,
      {
        id: "s",
        label: "win",
        sideEffects: [
          {
            kind: "userAcceptReject",
            message: "ship it?",
            acceptEffects: [{ kind: "steer", message: "shipping" }],
            rejectEffects: [{ kind: "steer", message: "holding" }],
          },
        ],
      },
      { threadId: "thr_1", runId: "run_1" },
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fired).toEqual(["stop"]);
    expect(recorded.some((r) => r.detail.includes("dismissed or expired"))).toBe(true);
    expect(fired).not.toContain("steer:shipping");
  });

  it("refuses to raise the box without a thread", async () => {
    const { deps } = fakeDeps("accept");
    const results = await fireSideEffects(
      deps,
      {
        id: "s",
        label: "win",
        sideEffects: [
          { kind: "userAcceptReject", message: "m", acceptEffects: [], rejectEffects: [] },
        ],
      },
      { threadId: null, runId: "run_1" },
    );
    expect(results[0]?.ok).toBe(false);
    expect(results[0]?.detail).toContain("no thread to raise the decision box");
  });
});
