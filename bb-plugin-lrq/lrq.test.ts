// lrq.test.ts — the pure policy: normalization, metadata reads, the top-pool
// position, and the next-to-start choice.

import { describe, expect, it } from "vitest";
import {
  entryFromMetadata,
  LrqError,
  LRQ_METADATA_KEY,
  LRQ_COLORS,
  lrqOutcomeYieldsToThreadOutcomes,
  nextToStart,
  normalizeLrq,
  queuePositionOf,
  readableTextOn,
  shouldSuppressStart,
  triggerRuleSignature,
  NUDGE_SUPPRESS_MS,
  type Lrq,
} from "./lrq.js";

describe("normalizeLrq", () => {
  it("fills the defaults", () => {
    const result = normalizeLrq({ name: "Batch", resource: { providerId: "codex", model: "gpt-5" } }, 5);
    expect(result.topPoolSize).toBe(1);
    expect(result.outcomeIntervalMinutes).toBe(15);
    expect(result.personaId).toBeNull();
    expect(result.outcomeId).toBeNull();
    expect(result.color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(LRQ_COLORS).toContain(result.color);
  });

  it("trims and validates the name", () => {
    expect(() => normalizeLrq({ name: "   ", resource: { providerId: "p", model: "m" } }, 1)).toThrow(LrqError);
    expect(normalizeLrq({ name: "  ok  ", resource: { providerId: "p", model: "m" } }, 1).name).toBe("ok");
  });

  it("requires a resource", () => {
    expect(() => normalizeLrq({ name: "x", resource: { providerId: "", model: "m" } }, 1)).toThrow(/provider/i);
    expect(() => normalizeLrq({ name: "x", resource: { providerId: "p", model: " " } }, 1)).toThrow(/model/i);
  });

  it("bounds the top-pool size", () => {
    expect(() => normalizeLrq({ name: "x", resource: { providerId: "p", model: "m" }, topPoolSize: 0 }, 1)).toThrow();
    expect(() => normalizeLrq({ name: "x", resource: { providerId: "p", model: "m" }, topPoolSize: 21 }, 1)).toThrow();
    expect(normalizeLrq({ name: "x", resource: { providerId: "p", model: "m" }, topPoolSize: 3 }, 1).topPoolSize).toBe(3);
  });

  it("bounds the outcome interval", () => {
    expect(() =>
      normalizeLrq({ name: "x", resource: { providerId: "p", model: "m" }, outcomeIntervalMinutes: 0 }, 1),
    ).toThrow();
  });

  it("keeps the existing id and createdAt on update", () => {
    const first = normalizeLrq({ id: "lrq_a", name: "x", resource: { providerId: "p", model: "m" } }, 1);
    const second = normalizeLrq({ id: "lrq_a", name: "y", resource: { providerId: "p", model: "m" } }, 2, first);
    expect(second.id).toBe("lrq_a");
    expect(second.createdAt).toBe(1);
    expect(second.updatedAt).toBe(2);
    expect(second.name).toBe("y");
  });
});

describe("entryFromMetadata", () => {
  it("reads a parked row", () => {
    const entry = entryFromMetadata({ [LRQ_METADATA_KEY]: { lrqId: "lrq_a", position: 2, queuedAt: 9 } });
    expect(entry).toEqual({ lrqId: "lrq_a", position: 2, queuedAt: 9 });
  });

  it("ignores unparked and malformed rows", () => {
    expect(entryFromMetadata(null)).toBeNull();
    expect(entryFromMetadata({})).toBeNull();
    expect(entryFromMetadata({ [LRQ_METADATA_KEY]: "nope" })).toBeNull();
    expect(entryFromMetadata({ [LRQ_METADATA_KEY]: { position: 1 } })).toBeNull();
  });
});

describe("queuePositionOf", () => {
  // Top-pool size 2: index 1 is still in the pool, index 2 is queued.
  const definition = normalizeLrq(
    { name: "x", resource: { providerId: "p", model: "m" }, topPoolSize: 2 },
    1,
  );

  it("reports 'none' when unparked", () => {
    expect(queuePositionOf({ threadId: "t", metadata: null, lrq: null, index: -1 })).toBe("none");
  });

  it("reports the top pool by index", () => {
    const metadata = { [LRQ_METADATA_KEY]: { lrqId: "l", position: 0, queuedAt: 1 } };
    expect(queuePositionOf({ threadId: "t", metadata, lrq: definition, index: 1 })).toBe("top-pool");
  });

  it("reports queued below the top pool", () => {
    const metadata = { [LRQ_METADATA_KEY]: { lrqId: "l", position: 0, queuedAt: 1 } };
    expect(queuePositionOf({ threadId: "t", metadata, lrq: definition, index: 2 })).toBe("queued");
  });

  it("reports a resolution over the position", () => {
    const metadata = {
      [LRQ_METADATA_KEY]: { lrqId: "l", position: 0, queuedAt: 1, resolution: "done" },
    };
    expect(queuePositionOf({ threadId: "t", metadata, lrq: definition, index: 0 })).toBe("done");
  });
});

describe("nextToStart", () => {
  const definition = normalizeLrq(
    { name: "x", resource: { providerId: "p", model: "m" }, topPoolSize: 2 },
    1,
  );

  it("says so when the queue is empty", () => {
    const next = nextToStart(definition, []);
    expect(next.threadId).toBeNull();
  });

  it("starts the first idle top-pool thread", () => {
    const next = nextToStart(definition, [
      { threadId: "a", running: true, queued: 0 },
      { threadId: "b", running: false, queued: 0 },
      { threadId: "c", running: false, queued: 0 },
    ]);
    expect(next.threadId).toBe("b");
  });

  it("never reaches below the top pool", () => {
    const next = nextToStart(definition, [
      { threadId: "a", running: true, queued: 0 },
      { threadId: "b", running: true, queued: 0 },
      { threadId: "c", running: false, queued: 0 },
    ]);
    expect(next.threadId).toBeNull();
  });

  it("skips a queued row without a nudge — queued work is work", () => {
    const next = nextToStart(definition, [
      { threadId: "a", running: false, queued: 2 },
      { threadId: "b", running: false, queued: 0 },
    ]);
    expect(next.threadId).toBe("b");
  });

  it("waits when every top-pool thread is running or queued", () => {
    const next = nextToStart(definition, [
      { threadId: "a", running: true, queued: 0 },
      { threadId: "b", running: false, queued: 1 },
    ]);
    expect(next.threadId).toBeNull();
  });

  it("never nudges a resolved (done/failed) top-pool thread", () => {
    const next = nextToStart(definition, [
      { threadId: "a", running: false, queued: 0, resolved: true },
      { threadId: "b", running: false, queued: 0 },
    ]);
    expect(next.threadId).toBe("b");
    const all = nextToStart(definition, [
      { threadId: "a", running: false, queued: 0, resolved: true },
    ]);
    expect(all.threadId).toBeNull();
  });
});

describe("shouldSuppressStart", () => {
  it("holds off when an Outcome run is in flight for an outcome-carrying LRQ", () => {
    const gate = shouldSuppressStart({
      hasOutcome: true,
      outcomeRunInFlight: true,
      lastNudgedAt: null,
      now: 1_000,
    });
    expect(gate.suppress).toBe(true);
    expect(gate.reason).toContain("Outcome");
  });

  it("nudges when nothing is in flight and there is no recent nudge", () => {
    const gate = shouldSuppressStart({
      hasOutcome: true,
      outcomeRunInFlight: false,
      lastNudgedAt: null,
      now: 1_000,
    });
    expect(gate.suppress).toBe(false);
  });

  it("suppresses a repeat inside the window, then lets it through", () => {
    const gate = shouldSuppressStart({
      hasOutcome: true,
      outcomeRunInFlight: false,
      lastNudgedAt: 1_000,
      now: 1_000 + NUDGE_SUPPRESS_MS - 1,
    });
    expect(gate.suppress).toBe(true);
    const after = shouldSuppressStart({
      hasOutcome: true,
      outcomeRunInFlight: false,
      lastNudgedAt: 1_000,
      now: 1_000 + NUDGE_SUPPRESS_MS,
    });
    expect(after.suppress).toBe(false);
  });

  it("an LRQ without an Outcome is never held by run state", () => {
    const gate = shouldSuppressStart({
      hasOutcome: false,
      outcomeRunInFlight: true,
      lastNudgedAt: null,
      now: 1_000,
    });
    expect(gate.suppress).toBe(false);
  });
});

describe("readableTextOn", () => {
  it("picks dark text on light colors and light text on dark ones", () => {
    expect(readableTextOn("#ffffff")).toBe("#111827");
    expect(readableTextOn("#111827")).toBe("#f9fafb");
  });
});

describe("triggerRuleSignature", () => {
  it("signatures a rule by kind plus sorted non-kind fields", () => {
    expect(triggerRuleSignature({ kind: "hung", minutes: 30 })).toBe("hung(minutes=30)");
    // Field order must not matter: the signature sorts the fields.
    expect(triggerRuleSignature({ minutes: 30, kind: "hung" })).toBe("hung(minutes=30)");
  });

  it("returns null for a rule without a usable kind", () => {
    expect(triggerRuleSignature({ minutes: 30 })).toBeNull();
    expect(triggerRuleSignature({ kind: "" })).toBeNull();
  });
});

describe("lrqOutcomeYieldsToThreadOutcomes", () => {
  it("yields when any LRQ trigger kind matches any thread trigger kind", () => {
    expect(
      lrqOutcomeYieldsToThreadOutcomes({
        lrqOutcomeTriggers: [{ kind: "modelStopped" }, { kind: "contextWindow", percent: 80 }],
        threadOutcomeTriggers: [{ kind: "agentQuestion", includeContent: true }],
      }),
    ).toBe(false);
    expect(
      lrqOutcomeYieldsToThreadOutcomes({
        lrqOutcomeTriggers: [{ kind: "modelStopped" }, { kind: "contextWindow", percent: 80 }],
        threadOutcomeTriggers: [{ kind: "afterEveryAnswer" }, { kind: "contextWindow", percent: 90 }],
      }),
    ).toBe(true);
  });

  it("never yields without an LRQ Outcome, thread attachments, or overlap", () => {
    expect(
      lrqOutcomeYieldsToThreadOutcomes({
        lrqOutcomeTriggers: null,
        threadOutcomeTriggers: [{ kind: "modelStopped" }],
      }),
    ).toBe(false);
    expect(
      lrqOutcomeYieldsToThreadOutcomes({
        lrqOutcomeTriggers: [{ kind: "modelStopped" }],
        threadOutcomeTriggers: [],
      }),
    ).toBe(false);
    expect(
      lrqOutcomeYieldsToThreadOutcomes({
        lrqOutcomeTriggers: [{ kind: "hung", minutes: 10 }],
        threadOutcomeTriggers: [{ kind: "stringMatch", strings: ["done"] }],
      }),
    ).toBe(false);
  });
});