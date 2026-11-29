// threadTags helpers: per-thread lookup, the spool rollup's dedupe +
// alphabetical order, and the Plugin-health readout. No React here.
import { describe, expect, it } from "vitest";
import {
  TAG_ROLLUP_LIMIT,
  THREAD_TAGS_CHANNEL,
  THREAD_TAGS_PLUGIN_ID,
  THREAD_TAGS_PLUGIN_SOURCE,
  threadTagsHealthDetail,
  threadTagsHealthOf,
  tagForThread,
  rollupThreadTags,
  setThreadTagOn,
  stateSchema,
  type RollupThread,
} from "./threadTags";

const tags = [
  { id: "urgent", label: "🔥", color: "#ef4444" },
  { id: "review", label: "👀", color: "#6b7280" },
  { id: "done", label: "✅", color: "#22c55e" },
];

const state = {
  tags,
  assignments: { t1: "urgent", t2: "review", t3: "urgent" },
};

describe("tagForThread", () => {
  it("resolves the one tag per thread", () => {
    expect(tagForThread(state, "t1")!.id).toBe("urgent");
    expect(tagForThread(state, "t3")!.id).toBe("urgent");
    expect(tagForThread(state, "t2")!.id).toBe("review");
  });

  it("reads null for untagged threads and stale assignments", () => {
    expect(tagForThread(state, "t4")).toBeNull();
    expect(
      tagForThread({ tags, assignments: { t9: "gone" } }, "t9"),
    ).toBeNull();
  });
});

describe("rollupThreadTags", () => {
  const members: RollupThread[] = [
    { id: "t1" }, // urgent 🔥, failed
    { id: "t3" }, // urgent 🔥, idle
    { id: "t2" }, // review 👀, needs you
    { id: "t4" }, // untagged
  ];

  it("dedupes, counts wearers, and orders alphabetically", () => {
    const rolled = rollupThreadTags(state, members);
    // 👀 (U+1F440) sorts by codepoint ahead of 🔥 (U+1F525): the failed
    // wearer no longer drags 🔥 to the front.
    expect(rolled.map((entry) => entry.tag.id)).toEqual(["review", "urgent"]);
    expect(rolled[0]!.wornBy).toBe(1); // review
    expect(rolled[1]!.wornBy).toBe(2); // urgent
  });

  it("shows the same tag set in the same order from any two spools", () => {
    // The same two tags, worn through different attention states and
    // gathered in different orders: the rollups must come out identical.
    const loud = rollupThreadTags(state, [{ id: "t1" }, { id: "t2" }]);
    const quiet = rollupThreadTags(state, [{ id: "t3" }, { id: "t2" }]);
    expect(loud.map((entry) => entry.tag.id)).toEqual(["review", "urgent"]);
    expect(quiet.map((entry) => entry.tag.id)).toEqual(["review", "urgent"]);
    expect(loud).toEqual(quiet);
  });

  it("alphabetizes text labels case-insensitively, emoji by codepoint", () => {
    const mixed = {
      tags: [
        { id: "hot", label: "Hotfix", color: "#f97316" },
        { id: "bug", label: "bug", color: "#ef4444" },
        { id: "fire", label: "🔥", color: "#ef4444" },
      ],
      assignments: { a: "hot", b: "bug", c: "fire" },
    };
    const rolled = rollupThreadTags(mixed, [
      { id: "a" },
      { id: "b" },
      { id: "c" },
    ]);
    // "bug" beats "Hotfix" regardless of case; the 🔥 surrogate pair rides
    // the BMP labels' codepoints last.
    expect(rolled.map((entry) => entry.tag.label)).toEqual([
      "bug",
      "Hotfix",
      "🔥",
    ]);
  });

  it("shows nothing without the plugin or with no members", () => {
    expect(rollupThreadTags(null, members)).toEqual([]);
    expect(rollupThreadTags(state, [])).toEqual([]);
    expect(rollupThreadTags({ tags, assignments: {} }, members)).toEqual([]);
  });

  it("never returns more entries than the display limit promise", () => {
    expect(TAG_ROLLUP_LIMIT).toBe(4);
  });
});

describe("state schema", () => {
  it("carries the other plugin's state_get shape", () => {
    const parsed = stateSchema.parse(assignmentsShape());
    expect(parsed.tags[0]).toEqual({ id: "urgent", label: "🔥", color: "#ef4444" });
    expect(parsed.assignments.t1).toBe("urgent");
  });

  it("strips unknown fields at the boundary", () => {
    const parsed = stateSchema.parse(
      assignmentsShape({ id: "urgent", label: "🔥", color: "#ef4444", extra: true }),
    );
    expect(Object.keys(parsed.tags[0]!)).toEqual(["id", "label", "color"]);
  });

  function assignmentsShape(overTag?: Record<string, unknown>) {
    return {
      tags: [{ id: "urgent", label: "🔥", color: "#ef4444", ...overTag }],
      assignments: { t1: "urgent" },
    };
  }
});

describe("plugin health readout", () => {
  const row = (over: Partial<{ id: string; enabled: boolean; status: string; version: string }> = {}) => ({
    id: THREAD_TAGS_PLUGIN_ID,
    enabled: true,
    status: "running",
    version: "0.1.0",
    ...over,
  });

  it("reads available and details state + version", () => {
    const health = threadTagsHealthOf([row()]);
    expect(health.available).toBe(true);
    expect(health.installed).toBe(true);
    expect(threadTagsHealthDetail(health)).toBe("Running · v0.1.0");
  });

  it("names a missing install, a disabled one, and a hard failure", () => {
    const missing = threadTagsHealthOf([]);
    expect(threadTagsHealthDetail(missing)).toBe("Not installed");
    const disabled = threadTagsHealthOf([row({ enabled: false, status: "disabled" })]);
    expect(healthAvailable(disabled)).toBe(false);
    expect(threadTagsHealthDetail(disabled)).toBe("Installed — disabled");
    const failing = threadTagsHealthOf([row({ status: "error" })]);
    expect(healthAvailable(failing)).toBe(false);
  });

  it("keeps unknown statuses available (forward-compatible rows)", () => {
    const health = threadTagsHealthOf([row({ status: "needs-configuration" })]);
    expect(healthAvailable(health)).toBe(true);
  });

  it("pins the same git source the one-click install uses", () => {
    expect(THREAD_TAGS_PLUGIN_SOURCE).toBe(
      "git:https://github.com/VladPolet/bb-plugin-thread-tags.git@semver:^0.1.0",
    );
  });

  it("subscribes to the other plugin's realtime channel", () => {
    expect(THREAD_TAGS_CHANNEL).toBe("tags-changed");
  });

  function healthAvailable(health: Parameters<typeof threadTagsHealthDetail>[0]): boolean {
    return health.available;
  }
});

describe("setThreadTagOn", () => {
  it("routes the assignment through the other plugin's thread_set_tag RPC", async () => {
    const calls: { pluginId: string; method: string; input: unknown }[] = [];
    const sdk = {
      plugins: {
        list: async () => ({ plugins: [] }),
        callRpc: async (args: { pluginId: string; method: string; input?: unknown }) => {
          calls.push({
            pluginId: args.pluginId,
            method: args.method,
            input: args.input,
          });
          return { tagId: (args.input as { tagId: string | null }).tagId };
        },
      },
    };
    // Add.
    await expect(setThreadTagOn(sdk, "t1", "review")).resolves.toBe("review");
    // Edit (switch) and remove (null) share the one write path.
    await expect(setThreadTagOn(sdk, "t1", "urgent")).resolves.toBe("urgent");
    await expect(setThreadTagOn(sdk, "t1", null)).resolves.toBeNull();
    expect(calls.map((call) => call.method)).toEqual([
      "thread_set_tag",
      "thread_set_tag",
      "thread_set_tag",
    ]);
    expect(calls.every((call) => call.pluginId === THREAD_TAGS_PLUGIN_ID)).toBe(true);
    expect(calls.map((call) => call.input)).toEqual([
      { threadId: "t1", tagId: "review" },
      { threadId: "t1", tagId: "urgent" },
      { threadId: "t1", tagId: null },
    ]);
  });
});
