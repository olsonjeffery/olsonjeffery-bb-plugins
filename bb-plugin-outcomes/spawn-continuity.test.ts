// spawn-continuity.test.ts — the composable spawn-continuity helpers:
// normalization of the assign* side effects, and the engine's composition —
// one thread per slot with any of the chosen assignments applied.

import { describe, expect, it } from "vitest";
import { normalizeOutcome, OutcomeError, type OutcomeInput } from "./outcomes.js";
import { fireSideEffects, type EngineDeps, type SpawnContinuity } from "./engine.js";

function input(constraints: OutcomeInput["constraints"]): OutcomeInput {
  return {
    id: "oc_test",
    name: "Test",
    description: "",
    icon: "Target",
    enabled: true,
    dmqlEntry: "entry",
    preActions: [],
    triggers: [],
    constraints,
  };
}

function noul(successEffects: unknown[]): Extract<OutcomeInput["constraints"], { kind: "noul" }> {
  return {
    kind: "noul",
    confidenceThreshold: 0.5,
    successSlot: { id: "s", label: "yes", sideEffects: successEffects as never },
    failureSlot: { id: "f", label: "no", sideEffects: [] },
    belowThresholdSlot: { id: "b", label: "low", sideEffects: [] },
  };
}

describe("normalizeOutcome: spawn-continuity helpers", () => {
  it("accepts the assign* kinds with their toggles", () => {
    const outcome = normalizeOutcome(
      input(
        noul([
          { kind: "assignSameProject" },
          { kind: "assignSameWorktree", applyToThread: false },
          { kind: "assignSameLrq", top: true },
          { kind: "assignSameSpool" },
        ]),
      ),
      1,
    );
    if (outcome.constraints.kind !== "noul") throw new Error("wrong kind");
    expect(outcome.constraints.successSlot.sideEffects).toEqual([
      { kind: "assignSameProject", applyToThread: undefined },
      { kind: "assignSameWorktree", applyToThread: false },
      { kind: "assignSameLrq", applyToThread: undefined, top: true },
      { kind: "assignSameSpool", applyToThread: undefined },
    ]);
  });

  it("keeps a spawnThread's direct lrqId", () => {
    const outcome = normalizeOutcome(
      input(noul([{ kind: "spawnThread", prompt: "go", lrqId: " lrq_1 " }])),
      1,
    );
    if (outcome.constraints.kind !== "noul") throw new Error("wrong kind");
    const effect = outcome.constraints.successSlot.sideEffects[0]!;
    expect(effect).toMatchObject({ kind: "spawnThread", prompt: "go", lrqId: "lrq_1" });
    // Blank/absent stays absent — never an explicitly-undefined key.
    const bare = normalizeOutcome(
      input(noul([{ kind: "spawnThread", prompt: "go", lrqId: "   " }])),
      1,
    );
    if (bare.constraints.kind !== "noul") throw new Error("wrong kind");
    expect(bare.constraints.successSlot.sideEffects[0]).toEqual({ kind: "spawnThread", prompt: "go" });
  });

  it("keeps an assign* helper nested inside a decision branch", () => {
    const outcome = normalizeOutcome(
      input(
        noul([
          {
            kind: "userAcceptReject",
            message: "spawn?",
            acceptEffects: [{ kind: "assignSameLrq" }, { kind: "spawnThread", prompt: "go" }],
            rejectEffects: [],
          },
        ]),
      ),
      1,
    );
    if (outcome.constraints.kind !== "noul") throw new Error("wrong kind");
    const effect = outcome.constraints.successSlot.sideEffects[0]!;
    if (effect.kind !== "userAcceptReject") throw new Error("wrong kind");
    expect(effect.acceptEffects.map((e) => e.kind)).toEqual(["assignSameLrq", "spawnThread"]);
  });

  it("lists the assign* kinds in the unknown-kind error", () => {
    expect(() =>
      normalizeOutcome(
        input(noul([{ kind: "assignSameEverything", applyToThread: true }])),
        1,
      ),
    ).toThrow(OutcomeError);
    expect(() =>
      normalizeOutcome(
        input(noul([{ kind: "assignSameLrq", applyToThread: true }])),
        1,
      ),
    ).not.toThrow();
  });
});

describe("fireSideEffects: spawn continuity", () => {
    function fakeDeps(overrides: Partial<EngineDeps> = {}): {
    deps: EngineDeps;
    spawns: Array<{ prompt: string; persona: { id: string; name: string } | null; continuity?: SpawnContinuity; sourceThreadId?: string | null }>;
    parks: Array<{ lrqId: string; threadId: string; top: boolean }>;
    joins: Array<{ threadId: string; sourceThreadId: string }>;
  } {
    const spawns: Array<{ prompt: string; persona: { id: string; name: string } | null; continuity?: SpawnContinuity; sourceThreadId?: string | null }> = [];
    const parks: Array<{ lrqId: string; threadId: string; top: boolean }> = [];
    const joins: Array<{ threadId: string; sourceThreadId: string }> = [];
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
      steer: async () => undefined,
      stopThread: async () => undefined,
      spawn: async (
        prompt: string,
        persona: { id: string; name: string } | null,
        continuity?: SpawnContinuity,
        sourceThreadId?: string | null,
      ) => {
        spawns.push({ prompt, persona, continuity, sourceThreadId });
        return "thr_new";
      },
      threadProject: async () => "proj_src",
      threadWorktree: async () => "env_src",
      threadLrq: async () => ({ lrqId: "lrq_1", lrqName: "Review", position: 2, inTopPool: false }),
      parkOnLrq: async (lrqId: string, threadId: string, top: boolean) => {
        parks.push({ lrqId, threadId, top });
      },
      threadSpool: async () => ({ spoolId: "spool_1", spoolTitle: "Big refactor" }),
      joinSpool: async (threadId: string, sourceThreadId: string) => {
        joins.push({ threadId, sourceThreadId });
      },
      failThread: async () => undefined,
      runBash: async () => ({ ok: true, stdout: "", stderr: "", code: 0 }),
      requestUserDecision: async () => "accept",
      recordRunEffect: async () => undefined,
      sections: async () => [],
      moveThread: async () => undefined,
      raiseNoticeFlag: async () => "flagged",
      notify: async () => "sent",
      pluginRpc: async () => null,
      ...overrides,
    } as unknown as EngineDeps;
    return { deps, spawns, parks, joins };
  }

  it("composes all four helpers onto ONE spawned thread", async () => {
    const { deps, spawns } = fakeDeps();
    const results = await fireSideEffects(
      deps,
      {
        id: "s",
        label: "win",
        sideEffects: [
          { kind: "assignSameProject" },
          { kind: "assignSameWorktree" },
          { kind: "assignSameLrq" },
          { kind: "assignSameSpool" },
          { kind: "spawnThread", prompt: "continue the work" },
        ],
      },
      { threadId: "thr_src", runId: "run_1" },
    );
    expect(results.map((r) => r.ok)).toEqual([true, true, true, true, true]);
    expect(spawns).toHaveLength(1);
    expect(spawns[0]?.continuity).toEqual({
      projectId: "proj_src",
      reuseEnvironmentId: "env_src",
      lrq: { lrqId: "lrq_1", lrqName: "Review", top: false, position: 2 },
      spool: { spoolId: "spool_1", spoolTitle: "Big refactor" },
    });
    expect(results[4]?.detail).toContain("spawned thread thr_new");
    expect(results[4]?.detail).toContain("same project");
    expect(results[4]?.detail).toContain("same worktree");
    // The title's PR-prefix read rides on the source thread's id.
    expect(spawns[0]?.sourceThreadId).toBe("thr_src");
  });

  it("parks the spawned thread onto the running thread's LRQ after the spawn", async () => {
    const { deps, parks } = fakeDeps();
    const results = await fireSideEffects(
      deps,
      {
        id: "s",
        label: "win",
        sideEffects: [
          { kind: "assignSameLrq" },
          { kind: "spawnThread", prompt: "go" },
        ],
      },
      { threadId: "thr_src", runId: "run_1" },
    );
    expect(parks).toEqual([{ lrqId: "lrq_1", threadId: "thr_new", top: false }]);
    expect(results[1]?.detail).toContain("parked onto LRQ \"Review\"");
  });

  it("honors the explicit top-pool override and never inherits the source's seat", async () => {
    const { deps, parks } = fakeDeps();
    await fireSideEffects(
      deps,
      {
        id: "s",
        label: "win",
        sideEffects: [
          { kind: "assignSameLrq", top: true },
          { kind: "spawnThread", prompt: "go" },
        ],
      },
      { threadId: "thr_src", runId: "run_1" },
    );
    expect(parks).toEqual([{ lrqId: "lrq_1", threadId: "thr_new", top: true }]);

    // A spawn NEVER jumps the queue: even when the source thread holds a
    // top-pool seat (the head being judged), the spawned thread parks at
    // the BACK unless the effect explicitly said top.
    const headSource = fakeDeps({
      threadLrq: async () => ({ lrqId: "lrq_1", lrqName: "Review", position: 0, inTopPool: true }),
    });
    await fireSideEffects(
      headSource.deps,
      {
        id: "s",
        label: "win",
        sideEffects: [
          { kind: "assignSameLrq" },
          { kind: "spawnThread", prompt: "go" },
        ],
      },
      { threadId: "thr_src", runId: "run_1" },
    );
    expect(headSource.parks).toEqual([{ lrqId: "lrq_1", threadId: "thr_new", top: false }]);
  });

  it("the spawn's direct lrqId covers the dequeue race: source unparked → park the spawn anyway", async () => {
    // The running thread was ALREADY dequeued when this run fired (a sibling
    // effect's shiftOut won the race, or it was never parked): the helper
    // stages nothing, and without a direct target the spawned thread lands
    // unparked on the default provider, outside the queue's discipline.
    const { deps, parks } = fakeDeps({ threadLrq: async () => null });
    const results = await fireSideEffects(
      deps,
      {
        id: "s",
        label: "win",
        sideEffects: [
          { kind: "assignSameLrq" },
          { kind: "spawnThread", prompt: "review it", lrqId: "lrq_fallback" },
        ],
      },
      { threadId: "thr_src", runId: "run_1" },
    );
    expect(parks).toEqual([{ lrqId: "lrq_fallback", threadId: "thr_new", top: false }]);
    expect(results[1]?.ok).toBe(true);
    expect(results[1]?.detail).toContain("parked onto the effect's LRQ lrq_fallback");
  });

  it("the staged helper wins over the spawn's direct lrqId (no double park)", async () => {
    const { deps, parks } = fakeDeps();
    const results = await fireSideEffects(
      deps,
      {
        id: "s",
        label: "win",
        sideEffects: [
          { kind: "assignSameLrq" },
          { kind: "spawnThread", prompt: "go", lrqId: "lrq_fallback" },
        ],
      },
      { threadId: "thr_src", runId: "run_1" },
    );
    expect(parks).toEqual([{ lrqId: "lrq_1", threadId: "thr_new", top: false }]);
    expect(results[1]?.detail).toContain('parked onto LRQ "Review"');
  });

  it("a spawn's direct lrqId parks in a standalone run with no thread", async () => {
    const { deps, parks } = fakeDeps();
    const results = await fireSideEffects(
      deps,
      { id: "s", label: "win", sideEffects: [{ kind: "spawnThread", prompt: "go", lrqId: "lrq_direct" }] },
      { threadId: null, runId: "run_1" },
    );
    expect(parks).toEqual([{ lrqId: "lrq_direct", threadId: "thr_new", top: false }]);
    expect(results[0]?.ok).toBe(true);
  });

  it("does not leak one spawn's continuity into a second spawn", async () => {
    const { deps, spawns } = fakeDeps();
    await fireSideEffects(
      deps,
      {
        id: "s",
        label: "win",
        sideEffects: [
          { kind: "assignSameProject" },
          { kind: "spawnThread", prompt: "first" },
          { kind: "spawnThread", prompt: "second" },
        ],
      },
      { threadId: "thr_src", runId: "run_1" },
    );
    expect(spawns).toHaveLength(2);
    expect(spawns[0]?.continuity).toMatchObject({ projectId: "proj_src" });
    expect(spawns[1]?.continuity).toEqual({});
  });

  it("refuses helpers with no running thread", async () => {
    const { deps } = fakeDeps();
    const results = await fireSideEffects(
      deps,
      {
        id: "s",
        label: "win",
        sideEffects: [
          { kind: "assignSameProject" },
          { kind: "spawnThread", prompt: "go" },
        ],
      },
      { threadId: null, runId: "run_1" },
    );
    expect(results[0]).toMatchObject({ ok: false });
    expect(results[0]?.detail).toContain("no thread to copy an assignment from");
    // The spawn still fires (plain, no continuity).
    expect(results[1]).toMatchObject({ ok: true });
  });

  it("records a helper's no-op when the source thread lacks the assignment", async () => {
    const { deps } = fakeDeps({
      threadLrq: async () => null,
      threadWorktree: async () => null,
      threadProject: async () => null,
      threadSpool: async () => null,
    });
    const results = await fireSideEffects(
      deps,
      {
        id: "s",
        label: "win",
        sideEffects: [
          { kind: "assignSameLrq" },
          { kind: "assignSameWorktree" },
          { kind: "assignSameProject" },
          { kind: "assignSameSpool" },
        ],
      },
      { threadId: "thr_src", runId: "run_1" },
    );
    // A missing assignment is a legible continuity no-op (ok), never an error.
    expect(results.map((r) => r.ok)).toEqual([true, true, true, true]);
    expect(results[0]?.detail).toContain("not parked onto a Linear Resource Queue");
    expect(results[1]?.detail).toContain("no separate worktree/environment");
    expect(results[2]?.detail).toContain("project could not be read");
    expect(results[3]?.detail).toContain("not in a spool");
  });

  it("files the spawned thread into the running thread's spool after the spawn", async () => {
    const { deps, joins } = fakeDeps();
    const results = await fireSideEffects(
      deps,
      {
        id: "s",
        label: "win",
        sideEffects: [
          { kind: "assignSameSpool" },
          { kind: "spawnThread", prompt: "go" },
        ],
      },
      { threadId: "thr_src", runId: "run_1" },
    );
    expect(joins).toEqual([{ threadId: "thr_new", sourceThreadId: "thr_src" }]);
    expect(results[1]?.detail).toContain('filed into spool "Big refactor"');
  });

  it("records a spool join failure on the spawned thread without failing the spawn", async () => {
    const { deps } = fakeDeps({
      joinSpool: async () => {
        throw new Error("Spools plugin unavailable");
      },
    });
    const results = await fireSideEffects(
      deps,
      {
        id: "s",
        label: "win",
        sideEffects: [
          { kind: "assignSameSpool" },
          { kind: "spawnThread", prompt: "go" },
        ],
      },
      { threadId: "thr_src", runId: "run_1" },
    );
    expect(results[1]).toMatchObject({ ok: true });
    expect(results[1]?.detail).toContain("spool join failed: Spools plugin unavailable");
  });

  it("notes staged helpers left without a spawnThread to apply them to", async () => {
    const { deps, spawns } = fakeDeps();
    const results = await fireSideEffects(
      deps,
      {
        id: "s",
        label: "win",
        sideEffects: [{ kind: "assignSameProject" }],
      },
      { threadId: "thr_src", runId: "run_1" },
    );
    expect(spawns).toHaveLength(0);
    expect(results).toHaveLength(2);
    expect(results[1]).toMatchObject({ ok: false });
    expect(results[1]?.detail).toContain("no Spawn thread side effect");
  });

  it("records a park failure on the spawned thread without failing the spawn", async () => {
    const { deps } = fakeDeps({
      parkOnLrq: async () => {
        throw new Error("LRQ vanished");
      },
    });
    const results = await fireSideEffects(
      deps,
      {
        id: "s",
        label: "win",
        sideEffects: [
          { kind: "assignSameLrq" },
          { kind: "spawnThread", prompt: "go" },
        ],
      },
      { threadId: "thr_src", runId: "run_1" },
    );
    expect(results[1]).toMatchObject({ ok: true });
    expect(results[1]?.detail).toContain("LRQ park failed: LRQ vanished");
  });
});