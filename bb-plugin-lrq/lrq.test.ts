// lrq.test.ts — the pure policy: normalization, metadata reads, the top-pool
// position, and the next-to-start choice.

import { describe, expect, it } from "vitest";
import {
  clearBlockedFields,
  effectiveTopPool,
  entryFromMetadata,
  LrqError,
  LRQ_METADATA_KEY,
  LRQ_COLORS,
  nextToStart,
  normalizeLrq,
  queuePositionOf,
  readableTextOn,
  shouldSuppressStart,
  MAX_NUDGES_WITHOUT_PROGRESS,
  NUDGE_SUPPRESS_MS,
  OUTCOME_RUN_SUPPRESS_MS,
  THRASH_MAX_STARTS,
  THRASH_WINDOW_MS,
  type Lrq,
} from "./lrq.js";

describe("normalizeLrq", () => {
  it("fills the defaults", () => {
    const result = normalizeLrq({ name: "Batch", resource: { providerId: "codex", model: "gpt-5" } }, 5);
    expect(result.topPoolSize).toBe(1);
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
    expect(entry).toEqual({ lrqId: "lrq_a", position: 2, queuedAt: 9, blocked: false });
  });

  it("reads the blocked fields", () => {
    const entry = entryFromMetadata({
      [LRQ_METADATA_KEY]: {
        lrqId: "lrq_a",
        position: 1,
        queuedAt: 9,
        blocked: true,
        blockedAt: 42,
        blockedReason: "waiting for your input",
      },
    });
    expect(entry).toEqual({
      lrqId: "lrq_a",
      position: 1,
      queuedAt: 9,
      blocked: true,
      blockedAt: 42,
      blockedReason: "waiting for your input",
    });
    expect(clearBlockedFields({ lrqId: "l", blocked: true, blockedAt: 42, blockedReason: "x", position: 1 })).toEqual({
      lrqId: "l",
      position: 1,
    });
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

  it("reports blocked over the position", () => {
    const metadata = {
      [LRQ_METADATA_KEY]: { lrqId: "l", position: 0, queuedAt: 1, blocked: true },
    };
    expect(queuePositionOf({ threadId: "t", metadata, lrq: definition, index: 0 })).toBe("blocked");
  });
});

describe("effectiveTopPool", () => {
  it("is the first topPoolSize non-blocked threads", () => {
    const pool = effectiveTopPool(
      [
        { threadId: "a" },
        { threadId: "b", blocked: true },
        { threadId: "c" },
        { threadId: "d" },
      ],
      2,
    );
    expect([...pool]).toEqual(["a", "c"]);
  });

  it("returns every non-blocked thread when the pool is larger", () => {
    const pool = effectiveTopPool([{ threadId: "a" }, { threadId: "b", blocked: true }], 3);
    expect([...pool]).toEqual(["a"]);
  });

  it("an archived thread holds no slot: the queue flows around it", () => {
    const pool = effectiveTopPool(
      [
        { threadId: "a", archived: true },
        { threadId: "b" },
        { threadId: "c" },
      ],
      2,
    );
    expect([...pool]).toEqual(["b", "c"]);
  });

  it("a resolved thread holds no slot: its work is over", () => {
    const pool = effectiveTopPool(
      [
        { threadId: "a", resolved: true },
        { threadId: "b" },
        { threadId: "c" },
      ],
      2,
    );
    expect([...pool]).toEqual(["b", "c"]);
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

  it("skips a blocked thread and lets the queue flow around it", () => {
    const next = nextToStart(definition, [
      { threadId: "a", running: false, queued: 0, blocked: true },
      { threadId: "b", running: false, queued: 0 },
      { threadId: "c", running: false, queued: 0 },
    ]);
    // The blocked head holds no slot: b and c fill the top pool of 2.
    expect(next.threadId).toBe("b");
  });

  it("never nudges an archived top-pool thread — the send would refuse", () => {
    const next = nextToStart(definition, [
      { threadId: "a", running: false, queued: 0, archived: true },
      { threadId: "b", running: false, queued: 0 },
    ]);
    // The archived head holds no slot and takes no nudge; b takes it.
    expect(next.threadId).toBe("b");
    const all = nextToStart(definition, [
      { threadId: "a", running: false, queued: 0, archived: true },
    ]);
    expect(all.threadId).toBeNull();
  });

  it("idles when every thread is blocked", () => {
    const next = nextToStart(definition, [
      { threadId: "a", running: false, queued: 0, blocked: true },
      { threadId: "b", running: false, queued: 0, blocked: true },
    ]);
    expect(next.threadId).toBeNull();
    expect(next.reason).toContain("blocked");
  });

  it("bounded by the thrash constants", () => {
    expect(THRASH_MAX_STARTS).toBe(5);
    expect(THRASH_WINDOW_MS).toBe(60_000);
  });
});

describe("shouldSuppressStart", () => {
  it("holds off while the thread's Outcome run is recent", () => {
    const gate = shouldSuppressStart({
      lastOutcomeRunAt: 1_000,
      lastNudgedAt: null,
      now: 1_000 + OUTCOME_RUN_SUPPRESS_MS - 1,
    });
    expect(gate.suppress).toBe(true);
    expect(gate.reason).toContain("Outcome");
  });

  it("nudges when there is no recent run and no recent nudge", () => {
    const gate = shouldSuppressStart({
      lastOutcomeRunAt: null,
      lastNudgedAt: null,
      now: 1_000,
    });
    expect(gate.suppress).toBe(false);
  });

  it("suppresses a repeat nudge inside the window, then lets it through", () => {
    const gate = shouldSuppressStart({
      lastOutcomeRunAt: null,
      lastNudgedAt: 1_000,
      now: 1_000 + NUDGE_SUPPRESS_MS - 1,
    });
    expect(gate.suppress).toBe(true);
    const after = shouldSuppressStart({
      lastOutcomeRunAt: null,
      lastNudgedAt: 1_000,
      now: 1_000 + NUDGE_SUPPRESS_MS,
    });
    expect(after.suppress).toBe(false);
  });

  it("a run past the window no longer holds", () => {
    const gate = shouldSuppressStart({
      lastOutcomeRunAt: 1_000,
      lastNudgedAt: null,
      now: 1_000 + OUTCOME_RUN_SUPPRESS_MS,
    });
    expect(gate.suppress).toBe(false);
  });

  it("holds off while an Outcome run is IN FLIGHT against the thread", () => {
    const gate = shouldSuppressStart({
      lastOutcomeRunAt: null,
      lastNudgedAt: null,
      outcomeRunInFlight: true,
      now: 1_000,
    });
    expect(gate.suppress).toBe(true);
    expect(gate.reason).toContain("in flight");
  });

  it("the progress backstop is a small, legible bound", () => {
    expect(MAX_NUDGES_WITHOUT_PROGRESS).toBe(5);
  });
});

describe("readableTextOn", () => {
  it("picks dark text on light colors and light text on dark ones", () => {
    expect(readableTextOn("#ffffff")).toBe("#111827");
    expect(readableTextOn("#111827")).toBe("#f9fafb");
  });
});
