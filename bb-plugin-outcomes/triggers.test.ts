// triggers.test.ts — the trigger rules' matching and the cooldown throttle.

import { describe, expect, it } from "vitest";
import {
  AUTO_RUN_SUSPEND_MS,
  AUTO_RUN_WINDOW_MS,
  autoRunGate,
  matchRule,
  outcomeHasRuleFor,
  rulesMatchingKind,
  triggerCause,
  TriggerCooldown,
  type TriggerSnapshot,
} from "./triggers.js";
import type { TriggerRule } from "./outcomes.js";

function snapshot(overrides: Partial<TriggerSnapshot> = {}): TriggerSnapshot {
  return {
    kind: "turn-end",
    threadId: "thr_1",
    lastAssistantText: "assistant says hi",
    toolCalls: [],
    contextUsagePercent: null,
    interactionContent: null,
    newEventText: "",
    ...overrides,
  };
}

describe("matchRule", () => {
  it("modelStopped matches an answerless turn-end OR a dormant thread", () => {
    // "The model stopped responding": the thread went dormant at turn end —
    // an answerless end (halt, crash, stop), OR an answered end with nothing
    // pending (no queued rows, no pending interaction, no background tasks).
    expect(matchRule({ kind: "modelStopped" }, snapshot({ lastAssistantText: null }))).toBe("");
    // An answered end on a DORMANT thread fires too — the model gave its
    // answer, had no follow-up, and the thread is stopped.
    expect(matchRule({ kind: "modelStopped" }, snapshot({ threadDormant: true }))).toBe("");
    // An answered end with work still pending (held/queued rows, a pending
    // interaction, background tasks) does NOT: the quiet moment hasn't come.
    expect(matchRule({ kind: "modelStopped" }, snapshot({ threadDormant: false }))).toBeNull();
    expect(matchRule({ kind: "modelStopped" }, snapshot())).toBeNull();
    expect(matchRule({ kind: "modelStopped" }, snapshot({ kind: "interaction", threadDormant: true }))).toBeNull();
    // afterEveryAnswer stays the plain complement: every answered turn-end,
    // dormant or not.
    expect(matchRule({ kind: "afterEveryAnswer" }, snapshot())).toBe("");
    expect(matchRule({ kind: "afterEveryAnswer" }, snapshot({ threadDormant: false }))).toBe("");
    expect(
      matchRule({ kind: "afterEveryAnswer" }, snapshot({ lastAssistantText: null })),
    ).toBeNull();
  });

  it("agentQuestion matches interactions, with or without content", () => {
    const interaction = snapshot({ kind: "interaction", interactionContent: "what next?" });
    expect(matchRule({ kind: "agentQuestion", includeContent: false }, interaction)).toBe("");
    expect(matchRule({ kind: "agentQuestion", includeContent: true }, interaction)).toBe("what next?");
    expect(matchRule({ kind: "agentQuestion", includeContent: true }, snapshot())).toBeNull();
  });

  it("hung matches ticks whose idle age exceeds the minutes", () => {
    const idle = { kind: "tick", threadId: "t", lastAssistantText: null, toolCalls: [], contextUsagePercent: null, interactionContent: null, newEventText: "", hungIdleMs: 11 * 60 * 1000 } as TriggerSnapshot;
    expect(matchRule({ kind: "hung", minutes: 10 }, idle)).toBe("");
    expect(matchRule({ kind: "hung", minutes: 12 }, idle)).toBeNull();
  });

  it("repetitiveToolCalls detects a run of the same tool within the window", () => {
    const calls = Array.from({ length: 5 }, (_, i) => ({
      toolName: i < 4 ? "read" : "bash",
      args: "{}",
      output: "ok",
    }));
    const rule = { kind: "repetitiveToolCalls", threshold: 3, window: 6, includeContent: false } as const;
    expect(matchRule(rule, snapshot({ toolCalls: calls }))).toBe("");
    expect(matchRule(rule, snapshot({ toolCalls: calls.slice(3) }))).toBeNull();
    const withContent = { ...rule, includeContent: true } as const;
    const captured = matchRule(withContent, snapshot({ toolCalls: calls }));
    expect(captured).toContain("read");
  });

  it("contextWindow matches at or above the percent", () => {
    expect(matchRule({ kind: "contextWindow", percent: 80 }, snapshot({ contextUsagePercent: 80.5 }))).toContain("80.5");
    expect(matchRule({ kind: "contextWindow", percent: 80 }, snapshot({ contextUsagePercent: 70 }))).toBeNull();
    expect(matchRule({ kind: "contextWindow", percent: 80 }, snapshot({ contextUsagePercent: null }))).toBeNull();
  });

  it("stringMatch scans exact case-sensitive needles with context", () => {
    const rule: TriggerRule = { kind: "stringMatch", strings: ["DEPLOY FAILED"] };
    const text = "the build ran, DEPLOY FAILED in 3s, sorry";
    expect(matchRule(rule, snapshot({ lastAssistantText: text }))).toContain("DEPLOY FAILED");
    expect(matchRule(rule, snapshot({ lastAssistantText: text.toLowerCase() }))).toBeNull();
    const events = snapshot({ kind: "events", newEventText: "tool output: DEPLOY FAILED now" });
    expect(matchRule(rule, events)).toContain("DEPLOY FAILED");
  });
});

describe("rulesMatchingKind", () => {
  it("first-to-match wins in declaration order", () => {
    const match = rulesMatchingKind(
      [
        { kind: "stringMatch", strings: ["nope"] },
        { kind: "afterEveryAnswer" },
        { kind: "modelStopped" },
      ],
      snapshot(),
    );
    expect(match).toEqual({ rule: { kind: "afterEveryAnswer" }, captured: "" });
  });
});

describe("outcomeHasRuleFor", () => {
  it("gates the evaluation by snapshot kind", () => {
    expect(outcomeHasRuleFor([{ kind: "afterEveryAnswer" }], "turn-end")).toBe(true);
    expect(outcomeHasRuleFor([{ kind: "afterEveryAnswer" }], "tick")).toBe(false);
    expect(outcomeHasRuleFor([{ kind: "hung", minutes: 5 }], "tick")).toBe(true);
    expect(outcomeHasRuleFor([{ kind: "agentQuestion", includeContent: false }], "interaction")).toBe(true);
    expect(outcomeHasRuleFor([{ kind: "stringMatch", strings: ["x"] }], "events")).toBe(true);
  });
});

describe("autoRunGate", () => {
  const max = 3;
  it("allows runs under the window cap", () => {
    const now = 1_000_000;
    const gate = autoRunGate({ history: [now - 1000, now - 2000], suspendedAt: null, now, maxRuns: max });
    expect(gate.allow).toBe(true);
  });
  it("rejects at the cap with the cap reason", () => {
    const now = 1_000_000;
    const history = [now - 1000, now - 2000, now - 3000];
    const gate = autoRunGate({ history, suspendedAt: null, now, maxRuns: max });
    expect(gate.allow).toBe(false);
    expect(gate.reason).toContain("cap of 3");
  });
  it("ages history out of the window", () => {
    const now = 1_000_000;
    const history = [now - AUTO_RUN_WINDOW_MS - 1, now - AUTO_RUN_WINDOW_MS - 2, now - AUTO_RUN_WINDOW_MS - 3];
    expect(autoRunGate({ history, suspendedAt: null, now, maxRuns: max }).allow).toBe(true);
  });
  it("rejects while suspended, with the remaining time", () => {
    const now = 1_000_000;
    const gate = autoRunGate({
      history: [],
      suspendedAt: now - (AUTO_RUN_SUSPEND_MS - 60_000),
      now,
      maxRuns: max,
    });
    expect(gate.allow).toBe(false);
    expect(gate.reason).toContain("suspended");
  });
  it("re-allows after the suspension expires", () => {
    const now = 1_000_000;
    expect(
      autoRunGate({ history: [], suspendedAt: now - AUTO_RUN_SUSPEND_MS, now, maxRuns: max }).allow,
    ).toBe(true);
  });
});

describe("TriggerCooldown", () => {
  it("allows one fire per window per (thread, outcome)", () => {
    const cooldown = new TriggerCooldown(10_000);
    expect(cooldown.tryFire("thr_1", "oc_1", 1000)).toBe(true);
    expect(cooldown.tryFire("thr_1", "oc_1", 5000)).toBe(false);
    expect(cooldown.tryFire("thr_1", "oc_2", 5000)).toBe(true); // another outcome
    expect(cooldown.tryFire("thr_2", "oc_1", 5000)).toBe(true); // another thread
    expect(cooldown.tryFire("thr_1", "oc_1", 12_000)).toBe(true); // window passed
  });
});

describe("triggerCause", () => {
  it("names every rule kind readably", () => {
    expect(triggerCause({ kind: "modelStopped" })).toContain("model");
    expect(triggerCause({ kind: "hung", minutes: 7 })).toContain("7m");
    expect(triggerCause({ kind: "stringMatch", strings: ["boom"] })).toContain("boom");
  });
});
