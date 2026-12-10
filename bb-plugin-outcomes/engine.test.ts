// engine.test.ts — the pure engine pieces: corpus caps, pre-action routing
// into gaps vs STATE, and the side-effect firing contract.

import { describe, expect, it } from "vitest";
import {
  buildRuntimeState,
  capCorpusBlock,
  fireSideEffects,
  routePreActions,
  type EngineDeps,
} from "./engine.js";
import { normalizeOutcome, type OutcomeInput } from "./outcomes.js";

function input(overrides: Partial<OutcomeInput> = {}): OutcomeInput {
  return {
    id: "oc_test",
    name: "Test",
    description: "",
    icon: "Target",
    enabled: true,
    dmqlEntry: "entry",
    preActions: [
      { id: "pa1", kind: "lastAnswer", routing: { type: "gap", gapName: "answer" } },
      { id: "pa2", kind: "poolEntry", content: "extra", routing: { type: "state" } },
      { id: "pa3", kind: "wholeThreadPrompt", routing: { type: "gap", gapName: "ghost" } },
    ],
    triggers: [],
    constraints: {
      kind: "noul",
      confidenceThreshold: 0.5,
      successSlot: { id: "s1", label: "yes", sideEffects: [] },
      failureSlot: { id: "s2", label: "no", sideEffects: [] },
      belowThresholdSlot: { id: "s3", label: "low", sideEffects: [] },
    },
    ...overrides,
  };
}

const outcome = normalizeOutcome(input(), 1);

describe("capCorpusBlock", () => {
  it("passes short text through unmarked", () => {
    expect(capCorpusBlock("hello")).toEqual({ text: "hello", truncated: false });
  });
  it("marks a truncated tail, never silently", () => {
    const capped = capCorpusBlock("x".repeat(12_500), 12_000);
    expect(capped.truncated).toBe(true);
    expect(capped.text).toContain("truncated at 12000");
  });
});

describe("routePreActions", () => {
  it("fills declared gaps, appends the rest to STATE in order", () => {
    const result = routePreActions(
      outcome,
      [
        { id: "pa1", label: "Last answer", content: "the answer", source: "thread" },
        { id: "pa2", label: "Pool entry", content: "extra", source: "pool" },
      ],
      ["answer"],
    );
    expect(result.fills).toEqual({ answer: "the answer" });
    expect(result.stateParts).toHaveLength(1);
    expect(result.stateParts[0]).toContain("extra");
    expect(result.unassigned).toHaveLength(0);
    expect(result.blocks[0]).toMatchObject({ routedTo: "gap:answer" });
    expect(result.blocks[1]).toMatchObject({ routedTo: "state" });
  });

  it("falls back to STATE (with a note) when the gap is undeclared", () => {
    const result = routePreActions(
      outcome,
      [{ id: "pa3", label: "Whole-thread prompt", content: "prompt", source: "thread" }],
      ["answer"],
    );
    expect(result.fills).toEqual({});
    expect(result.unassigned).toHaveLength(1);
    expect(result.unassigned[0]).toContain("ghost");
    expect(result.stateParts[0]).toContain("prompt");
  });

  it("first-to-fill wins on a contested gap; the loser goes to STATE", () => {
    const contested = normalizeOutcome(
      input({
        preActions: [
          { id: "a", kind: "lastAnswer", routing: { type: "gap", gapName: "answer" } },
          { id: "b", kind: "wholeThreadPrompt", routing: { type: "gap", gapName: "answer" } },
        ],
      }),
      1,
    );
    const result = routePreActions(
      contested,
      [
        { id: "a", label: "A", content: "first", source: "s" },
        { id: "b", label: "B", content: "second", source: "s" },
      ],
      ["answer"],
    );
    expect(result.fills).toEqual({ answer: "first" });
    expect(result.stateParts[0]).toContain("second");
    expect(result.unassigned).toHaveLength(1);
  });
});

describe("buildRuntimeState", () => {
  it("joins parts with separators and caps the body", () => {
    expect(buildRuntimeState(["one", "two"])).toBe("one\n\n---\n\ntwo");
    expect(buildRuntimeState([], "")).toBe("");
    const huge = buildRuntimeState(["y".repeat(50_000)]);
    expect(huge.length).toBeLessThanOrEqual(48_039);
    expect(huge).toContain("STATE truncated");
    expect(huge).toContain("STATE truncated");
  });
});

describe("fireSideEffects", () => {
  function fakeDeps(overrides: Partial<EngineDeps["pluginRpc"]> = {}): { deps: EngineDeps; log: string[] } {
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
      pluginRpc: async () => "rpc-ok",
      sections: async () => [{ id: "sec1", name: "Done" }],
      moveThread: async () => undefined,
      steer: async () => undefined,
      spawn: async () => "thr_new",
      failThread: async () => undefined,
      runBash: async () => ({ ok: true, stdout: "out", stderr: "", code: 0 }),
      stopThread: async () => undefined,
      raiseNoticeFlag: async () => "flagged",
      notify: async () => "notification sent to desktop",
      requestUserDecision: async () => "accept",
      recordRunEffect: async () => undefined,
      ...overrides,
    } as unknown as EngineDeps;
    return { deps, log };
  }

  it("fires each side effect in order and records results", async () => {
    const { deps } = fakeDeps();
    const results = await fireSideEffects(
      deps,
      {
        id: "s",
        label: "win",
        sideEffects: [
          { kind: "bash", command: "echo hi" },
          { kind: "steer", message: "go" },
          { kind: "moveSection", sectionName: "Done" },
          { kind: "pluginRpc", pluginId: "x", method: "y" },
        ],
      },
      { threadId: "thr_1", runId: "run_t" },
    );
    expect(results.map((r) => r.ok)).toEqual([true, true, true, true]);
    expect(results[0]?.detail).toContain("out");
    expect(results[3]?.detail).toContain("rpc-ok");
  });

  it("records failures instead of throwing, and keeps firing the rest", async () => {
    const { deps } = fakeDeps({
      pluginRpc: async () => {
        throw new Error("downstream is down");
      },
    });
    const results = await fireSideEffects(
      deps,
      {
        id: "s",
        label: "win",
        sideEffects: [
          { kind: "pluginRpc", pluginId: "x", method: "y" },
          { kind: "steer", message: "still goes" },
        ],
      },
      { threadId: "thr_1", runId: "run_t" },
    );
    expect(results[0]).toMatchObject({ ok: false });
    expect(results[1]).toMatchObject({ ok: true });
  });

  it("refuses thread-requiring effects with no thread, legibly", async () => {
    const { deps } = fakeDeps();
    const results = await fireSideEffects(
      deps,
      { id: "s", label: "win", sideEffects: [{ kind: "steer", message: "go" }] },
      { threadId: null, runId: "run_t" },
    );
    expect(results[0]).toMatchObject({ ok: false });
    expect(results[0]?.detail).toContain("no thread to steer");
  });
});
