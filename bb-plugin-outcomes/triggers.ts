// triggers.ts — the Outcome frequency rules.
//
// The plan's rule list is OR'd, first-to-match wins, throttled: when a
// trigger moment lands on a thread, every enabled Outcome whose rules
// include a rule matching that moment is evaluated (at most one call per
// outcome per cooldown window), the first matching rule supplies the
// captured content, and the Outcome executes against the thread.
//
// Rule → moment mapping:
// - turn-end (thread.idle): modelStopped, afterEveryAnswer,
//   repetitiveToolCalls, contextWindow, stringMatch (over the recent
//   timeline)
// - interaction (interaction.pending): agentQuestion
// - events stream (experimental_thread.events): stringMatch over fresh
//   agent output — the "ANYTHING from the agent" scan
// - tick (background schedule): hung

import type { TriggerRule } from "./outcomes.js";

/** A pure, testable snapshot of one trigger moment. */
export interface TriggerSnapshot {
  kind: "turn-end" | "interaction" | "tick" | "events";
  threadId: string;
  lastAssistantText: string | null;
  toolCalls: Array<{ toolName: string; args: string; output: string }>;
  /** 0..100 when known. */
  contextUsagePercent: number | null;
  /** The pending interaction's content, when the moment is an interaction. */
  interactionContent: string | null;
  /** Fresh agent output text the events stream just delivered. */
  newEventText: string;
  /** For tick snapshots: how long the thread has been without activity. */
  hungIdleMs?: number;
  /**
   * Turn-end snapshots only: the thread went idle with NOTHING pending — no
   * queued messages (a user's or a plugin's held rows), no pending
   * interaction (the agent is not mid-question), no running background
   * tasks. This is "the model finished its answer, had no follow-up, and
   * the thread is now stopped" — the dormant state orchestrators judge.
   */
  threadDormant?: boolean;
}

/** The captured content a matched rule contributes, or null when no match. */
export function matchRule(rule: TriggerRule, snapshot: TriggerSnapshot): string | null {
  switch (rule.kind) {
    case "modelStopped":
      // "The model stopped responding": the thread went DORMANT at turn end
      // — either the turn ended WITHOUT an answer (a halt, a crash, a stop),
      // or the model gave its answer, had no follow-up, and the thread is
      // now stopped with nothing pending: no queued messages, no pending
      // interaction, no running background tasks. A thread still holding
      // queued/held rows (work is about to continue) or awaiting a user's
      // answer is NOT dormant, and answering turns that feed more work never
      // fire it — only the quiet moment where an orchestrator should judge.
      return snapshot.kind === "turn-end" &&
        (snapshot.lastAssistantText === null || snapshot.threadDormant === true)
        ? ""
        : null;
    case "afterEveryAnswer":
      return snapshot.kind === "turn-end" && snapshot.lastAssistantText !== null ? "" : null;
    case "agentQuestion":
      if (snapshot.kind !== "interaction") return null;
      return rule.includeContent ? (snapshot.interactionContent ?? "") : "";
    case "hung":
      if (snapshot.kind !== "tick") return null;
      // "More than n minutes": the thread's newest event must be older.
      return (snapshot.hungIdleMs ?? 0) > rule.minutes * 60_000 ? "" : null;
    case "repetitiveToolCalls": {
      if (snapshot.kind !== "turn-end") return null;
      const recent = snapshot.toolCalls.slice(-rule.window);
      // A run of the same tool name at least `threshold` long counts as
      // "collapsed into repetitive tool calls".
      let run: string | null = null;
      let runLength = 0;
      let best: { name: string; length: number } | null = null;
      for (const call of recent) {
        if (call.toolName === run) {
          runLength++;
        } else {
          run = call.toolName;
          runLength = 1;
        }
        if (best === null || runLength > best.length) best = { name: run, length: runLength };
      }
      if (best === null || best.length < rule.threshold) return null;
      if (!rule.includeContent) return "";
      const matched = recent.filter((call) => call.toolName === best!.name).slice(-rule.threshold);
      return matched
        .map((call) => `${call.toolName}(${call.args})\n→ ${call.output}`)
        .join("\n");
    }
    case "contextWindow": {
      if (snapshot.kind !== "turn-end") return null;
      if (snapshot.contextUsagePercent === null) return null;
      if (snapshot.contextUsagePercent < rule.percent) return null;
      return `context window at ${snapshot.contextUsagePercent.toFixed(1)}% (rule: ${rule.percent}%)`;
    }
    case "stringMatch": {
      const text = snapshot.kind === "events" ? snapshot.newEventText : snapshot.lastAssistantText ?? "";
      if (text === "") return null;
      for (const needle of rule.strings) {
        const index = text.indexOf(needle);
        if (index >= 0) {
          const start = Math.max(0, index - 100);
          const end = Math.min(text.length, index + needle.length + 100);
          return text.slice(start, end);
        }
      }
      return null;
    }
  }
}

/** The rules of one moment that a snapshot can possibly match. */
export function rulesMatchingKind(
  rules: TriggerRule[],
  snapshot: TriggerSnapshot,
): { rule: TriggerRule; captured: string } | null {
  for (const rule of rules) {
    const captured = matchRule(rule, snapshot);
    if (captured !== null) return { rule, captured };
  }
  return null;
}

/** True when this rule's kind is live at a given snapshot kind. */
export function ruleAppliesTo(rule: TriggerRule, snapshotKind: TriggerSnapshot["kind"]): boolean {
  switch (snapshotKind) {
    case "turn-end":
      return ["modelStopped", "afterEveryAnswer", "repetitiveToolCalls", "contextWindow", "stringMatch"].includes(rule.kind);
    case "interaction":
      return rule.kind === "agentQuestion";
    case "tick":
      return rule.kind === "hung";
    case "events":
      return rule.kind === "stringMatch";
  }
}

/** True when the outcome has at least one rule live at the snapshot kind. */
export function outcomeHasRuleFor(
  rules: TriggerRule[],
  snapshotKind: TriggerSnapshot["kind"],
): boolean {
  return rules.some((rule) => ruleAppliesTo(rule, snapshotKind));
}

/** Human name for a rule, used in run causes and logs. */
export function triggerCause(rule: TriggerRule): string {
  switch (rule.kind) {
    case "modelStopped":
      return "trigger: model stopped (thread dormant)";
    case "agentQuestion":
      return "trigger: model asked the user a question";
    case "hung":
      return `trigger: model hung ${rule.minutes}m`;
    case "repetitiveToolCalls":
      return `trigger: repetitive ${"tool calls"} (×${rule.threshold})`;
    case "contextWindow":
      return `trigger: context window ${rule.percent}%`;
    case "afterEveryAnswer":
      return "trigger: after every answer";
    case "stringMatch":
      return `trigger: string match ${JSON.stringify(rule.strings[0])}`;
  }
}

// ---- The auto-run circuit breaker ------------------------------------------

/** The sliding window the per-(thread, outcome) auto-run cap counts over. */
export const AUTO_RUN_WINDOW_MS = 15 * 60_000;
/** How long a capped (thread, outcome) pair stops being auto-evaluated. */
export const AUTO_RUN_SUSPEND_MS = 30 * 60_000;

export interface AutoRunGateInput {
  /** The pair's recent auto-run timestamps (epoch ms), oldest first. */
  history: readonly number[];
  /** When the pair was suspended, if it currently is (epoch ms). */
  suspendedAt: number | null;
  now: number;
  /** The max auto-runs allowed within the window. */
  maxRuns: number;
}

/**
 * The runaway-loop backstop: an Outcome whose triggers re-fire on the runs
 * they cause (a steer that starts a turn, a turn-end that fires the Outcome
 * again) must converge or stop. The gate allows an auto-run only while the
 * pair is under its window cap and not suspended; the caller records the
 * run's timestamp when the gate allows it and suspends the pair when the
 * cap rejects it.
 */
export function autoRunGate(input: AutoRunGateInput): { allow: boolean; reason: string } {
  if (input.suspendedAt !== null && input.now - input.suspendedAt < AUTO_RUN_SUSPEND_MS) {
    const left = Math.ceil((AUTO_RUN_SUSPEND_MS - (input.now - input.suspendedAt)) / 60_000);
    return {
      allow: false,
      reason: `auto-runs are suspended for ${left} more minute(s) after too many runs in a row`,
    };
  }
  const recent = input.history.filter((at) => input.now - at < AUTO_RUN_WINDOW_MS);
  if (recent.length >= input.maxRuns) {
    return {
      allow: false,
      reason: `reached the cap of ${input.maxRuns} auto-runs in the last 15 minutes`,
    };
  }
  return { allow: true, reason: "" };
}

// ---- Cooldown --------------------------------------------------------------

/** The throttle: one evaluation per (thread, outcome) per cooldown window. */
export class TriggerCooldown {
  private lastFired = new Map<string, number>();

  constructor(private readonly windowMs: number) {}

  /** Returns true (and records the fire) when the pair is allowed to run. */
  tryFire(threadId: string, outcomeId: string, now: number): boolean {
    const key = `${threadId}:${outcomeId}`;
    const last = this.lastFired.get(key);
    if (last !== undefined && now - last < this.windowMs) return false;
    this.lastFired.set(key, now);
    if (this.lastFired.size > 4_000) {
      // Prune stale entries so a long-lived server doesn't grow forever.
      for (const [key, at] of this.lastFired) {
        if (now - at > this.windowMs * 4) this.lastFired.delete(key);
      }
    }
    return true;
  }
}
