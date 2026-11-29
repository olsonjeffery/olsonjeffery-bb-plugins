// dmql.test.ts — the DMQL library's failure-prone policy: entry validation,
// `${gap}` extraction and filling, request-part assembly, and the KV store
// (including kept runs). Storage runs against the real DmqlStore over an
// in-memory KV shaped exactly like bb.storage.kv.

import { describe, expect, it } from "vitest";
import {
  DmqlStore,
  buildDmqlRunParts,
  fillDmqlGaps,
  findDmqlGaps,
  memoryKv,
  normalizeDmqlEntry,
  summarizeDmqlEntry,
  validateUniqueName,
  type DmqlEntry,
} from "./dmql.js";

const NOW = "2026-11-12T00:00:00.000Z";

function entryInput(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    uniqueName: "sentiment-polarity",
    kind: "score",
    question: { type: "score", criteria: { pleasant: "kind", rude: "hostile" } },
    stateSources: [{ type: "text", content: "Release notes for v2.1" }],
    instruction: "classify user sentiment",
    ...overrides,
  };
}

describe("validateUniqueName", () => {
  it("trims and accepts CLI-friendly names", () => {
    expect(validateUniqueName("  sentiment-polarity ")).toBe("sentiment-polarity");
    expect(validateUniqueName("a.b_c-1")).toBe("a.b_c-1");
  });

  it("rejects empty and slash/space names", () => {
    expect(() => validateUniqueName("   ")).toThrow(/must not be empty/);
    expect(() => validateUniqueName("has space")).toThrow(/no spaces or/);
    expect(() => validateUniqueName("a/b")).toThrow(/no spaces or/);
    expect(() => validateUniqueName("-x")).toThrow(/no spaces or/);
  });
});

describe("normalizeDmqlEntry", () => {
  it("normalizes a valid entry with timestamps", () => {
    const entry = normalizeDmqlEntry(entryInput(), NOW);
    expect(entry).toMatchObject({
      uniqueName: "sentiment-polarity",
      kind: "score",
      instruction: "classify user sentiment",
      createdAt: NOW,
      updatedAt: NOW,
    });
    expect(entry.stateSources).toEqual([{ type: "text", content: "Release notes for v2.1" }]);
  });

  it("rejects unknown kinds", () => {
    expect(() => normalizeDmqlEntry(entryInput({ kind: "essay" }), NOW)).toThrow(
      /the DMQL kinds are/,
    );
  });

  it("rejects reserved state/instructions fields on the question", () => {
    expect(() =>
      normalizeDmqlEntry(entryInput({ question: { type: "score", instructions: "x" } }), NOW),
    ).toThrow(/must not carry a "instructions"/);
    expect(() =>
      normalizeDmqlEntry(entryInput({ question: { type: "score", state: "x" } }), NOW),
    ).toThrow(/must not carry a "state"/);
  });

  it("keeps question.type consistent with the kind", () => {
    expect(() =>
      normalizeDmqlEntry(entryInput({ question: { type: "choice" } }), NOW),
    ).toThrow(/must match the entry's kind/);
  });

  it("requires a non-empty instruction label", () => {
    expect(() => normalizeDmqlEntry(entryInput({ instruction: "  " }), NOW)).toThrow(
      /non-empty plain-language label/,
    );
  });

  it("validates each state source", () => {
    expect(() =>
      normalizeDmqlEntry(entryInput({ stateSources: [{ type: "link" }] }), NOW),
    ).toThrow(/unknown type "link"/);
    expect(() =>
      normalizeDmqlEntry(entryInput({ stateSources: [{ type: "text", content: "  " }] }), NOW),
    ).toThrow(/non-empty "content"/);
    expect(() =>
      normalizeDmqlEntry(
        entryInput({ stateSources: [{ type: "docs", vaultId: "personal" }] }),
        NOW,
      ),
    ).toThrow(/needs a "vaultId" and a "path"/);
  });
});

describe("findDmqlGaps", () => {
  it("finds gaps anywhere in the question JSON, sorted and unique", () => {
    const question = {
      text: "Assess ${topic} for ${audience}.",
      nested: [{ deep: "compare ${topic} with ${baseline}" }],
      literal: "costs $5 and ${topic}",
    };
    expect(findDmqlGaps(question)).toEqual(["audience", "baseline", "topic"]);
  });

  it("returns nothing for a gap-free question", () => {
    expect(findDmqlGaps({ type: "noul" })).toEqual([]);
  });

  it("ignores malformed tokens", () => {
    expect(findDmqlGaps({ text: "${1bad} ${} $good ${ok_name} ${a.b-c}" })).toEqual([
      "a.b-c",
      "ok_name",
    ]);
  });
});

describe("fillDmqlGaps", () => {
  const question = { text: "Assess ${topic}.", tag: "${audience}" };

  it("replaces every gap with its fill value", () => {
    expect(fillDmqlGaps(question, { topic: "pricing", audience: "enterprise" })).toEqual({
      text: "Assess pricing.",
      tag: "enterprise",
    });
  });

  it("repeats a fill for a gap that appears multiple times", () => {
    expect(
      fillDmqlGaps({ text: "${x} vs ${x}" }, { x: "left" }),
    ).toEqual({ text: "left vs left" });
  });

  it("fails naming the missing gaps when any are unfilled", () => {
    expect(() => fillDmqlGaps(question, { topic: "pricing" })).toThrow(
      /unfilled template gaps: \$\{audience\}/,
    );
  });

  it("fails naming fills that match no gap", () => {
    expect(() => fillDmqlGaps({ text: "static" }, { nope: "v" })).toThrow(
      /named no template gap in this entry: nope/,
    );
  });

  it("leaves non-string JSON values untouched", () => {
    const filled = fillDmqlGaps({ count: 3, flag: true, nil: null }, {});
    expect(filled).toEqual({ count: 3, flag: true, nil: null });
  });
});

describe("buildDmqlRunParts", () => {
  const entry: DmqlEntry = normalizeDmqlEntry(
    entryInput({
      question: {
        type: "score",
        text: "Rate the tone of ${subject}.",
        criteria: { pleasant: "kind", violent: "furious" },
      },
      stateSources: [
        { type: "text", content: "  transcript body  " },
        { type: "docs", vaultId: "personal", path: "notes.md" },
      ],
    }),
    NOW,
  );

  it("builds filled question, concatenated state, and instructions", () => {
    const parts = buildDmqlRunParts(entry, {
      fills: { subject: "the reply" },
      runtimeState: "extra context",
      runtimeInstruction: "be strict",
      resolvedDocs: { 1: "note content" },
    });
    expect(parts.instructions).toBe("classify user sentiment\n\nbe strict");
    expect(parts.state).toBe("transcript body\n\n# docs: personal/notes.md\n\nnote content\n\nextra context");
    expect(parts.question).toEqual({
      type: "score",
      text: "Rate the tone of the reply.",
      criteria: { pleasant: "kind", violent: "furious" },
      instructions: "classify user sentiment\n\nbe strict",
    });
  });

  it("omits empty state and instructions cleanly", () => {
    const bare: DmqlEntry = normalizeDmqlEntry(
      entryInput({
        kind: "noul",
        stateSources: [],
        question: { type: "noul" },
        instruction: "yes/no",
      }),
      NOW,
    );
    const parts = buildDmqlRunParts(bare, {});
    expect(parts.state).toBe("");
    expect(parts.instructions).toBe("yes/no");
  });

  it("throws when a docs source was never resolved", () => {
    expect(() => buildDmqlRunParts(entry, { fills: { subject: "x" } })).toThrow(
      /was not resolved before the run/,
    );
  });

  it("propagates unfilled-gap errors to the caller", () => {
    expect(() => buildDmqlRunParts(entry, {})).toThrow(/unfilled template gaps: \$\{subject\}/);
  });
});

describe("DmqlStore", () => {
  it("stores, lists, gets, and deletes entries keyed by uniqueName", async () => {
    const store = new DmqlStore(memoryKv());
    const first = await store.set(entryInput());
    await store.set(entryInput({ uniqueName: "is-urgent", kind: "noul", instruction: "urgency", question: { type: "noul" } }));
    const list = await store.list();
    expect(list.map((row) => row.uniqueName)).toEqual(["is-urgent", "sentiment-polarity"]);
    expect(list[1]).toMatchObject({
      kind: "score",
      stateSourceCount: 1,
      gapNames: [],
    });
    expect(typeof list[1]!.createdAt).toBe("string");
    expect(await store.get("sentiment-polarity")).toEqual(first);
    // Updates keep the original createdAt but stamp a fresh updatedAt.
    await store.set(entryInput({ instruction: "classify the tone" }));
    const updated = await store.get("sentiment-polarity");
    expect(updated!.createdAt).toBe(first.createdAt);
    expect(updated!.updatedAt).not.toBe(NOW);
    expect(await store.delete("sentiment-polarity")).toBe(true);
    expect(await store.get("sentiment-polarity")).toBeNull();
    expect(await store.delete("sentiment-polarity")).toBe(false);
  });

  it("surfaces gap names in summaries", async () => {
    const store = new DmqlStore(memoryKv());
    await store.set(
      entryInput({
        kind: "noul",
        question: { type: "noul", text: "Is ${topic} urgent?" },
      }),
    );
    expect(summarizeDmqlEntry((await store.get("sentiment-polarity"))!)).toMatchObject({
      gapNames: ["topic"],
    });
  });

  it("rejects overwriting with an invalid entry without touching the stored blob", async () => {
    const store = new DmqlStore(memoryKv());
    await store.set(entryInput());
    expect(() => store.set(entryInput({ kind: "wrong" }))).rejects.toThrow(/DMQL kinds/);
    expect((await store.get("sentiment-polarity"))!.kind).toBe("score");
  });

  it("keeps and manages runs opt-in, newest first", async () => {
    const store = new DmqlStore(memoryKv());
    await store.set(entryInput());
    expect(await store.listRuns("sentiment-polarity")).toEqual([]);

    const keptA = await store.keepRun({
      uniqueName: "sentiment-polarity",
      request: { questions: {} },
      response: { answers: { a: 1 } },
      modelId: "d1.2",
    });
    const keptB = await store.keepRun({
      uniqueName: "sentiment-polarity",
      request: { questions: {} },
      response: { answers: { b: 2 } },
      modelId: "d1.2",
    });
    const runs = await store.listRuns("sentiment-polarity");
    expect(runs.map((run) => run.runId)).toEqual([keptB.runId, keptA.runId]);
    expect(runs[0]).toMatchObject({ uniqueName: "sentiment-polarity", modelId: "d1.2" });

    expect(await store.deleteRun("sentiment-polarity", keptB.runId)).toBe(true);
    expect(await store.listRuns("sentiment-polarity")).toHaveLength(1);
    expect(await store.deleteRun("sentiment-polarity", "gone")).toBe(false);

    // Runs are namespaced per entry; other entries see none of them.
    expect(await store.listRuns("is-urgent")).toEqual([]);
  });
});
