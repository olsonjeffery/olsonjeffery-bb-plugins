// The spool pill's pure pieces: pill extraction from a dispatch's prompt
// blocks, item-id encoding, and the consumption decision (add / move / no-op /
// reject / create).
import { describe, expect, it } from "vitest";
import {
  SPOOL_META_KEYS,
  SPOOLS_PLUGIN_ID,
} from "../components/spooler/spoolStore";
import {
  consumeSpoolPill,
  firstSpoolPill,
  type ServerSpool,
  type SpoolIndex,
} from "./spools-server";
import {
  SPOOL_CREATE_ROW_SUBTITLE,
  SPOOL_CREATE_ROW_TITLE,
  normalizeSpoolItemId,
  spoolItemIdForName,
  spoolNameFromItemId,
} from "./spool-pill-ids";

const PLUGIN_ID = SPOOLS_PLUGIN_ID;

function textBlock(mentions: unknown[]): unknown {
  return { type: "text", text: "hi", mentions };
}

// The WIRE shape: the mention resource sits under `resource`, and the item
// id is provider-namespaced ("spool:s:spool_abc") — the shape Personas'
// dispatch reader documents and the live hook depends on.
function pill(itemId: string, label = "My Spool"): unknown {
  return {
    resource: { kind: "plugin", pluginId: PLUGIN_ID, itemId, label },
  };
}

function otherPill(itemId: string): unknown {
  return {
    resource: { kind: "plugin", pluginId: "other-plugin", itemId, label: "x" },
  };
}

import type { ServerSpoolMember } from "./spools-server";

function member(args: {
  threadId: string;
  joined: number;
  lead?: boolean;
  title?: string | null;
  spoolTitle?: string;
}): ServerSpoolMember {
  return {
    threadId: args.threadId,
    joined: args.joined,
    lead: args.lead ?? false,
    title: args.title ?? null,
    meta: args.spoolTitle ? { spoolTitle: args.spoolTitle } : {},
  };
}

function indexWith(spools: ServerSpool[]): SpoolIndex {
  return {
    spools,
    membershipOf(threadId) {
      for (const spool of spools) {
        const member = spool.members.find((m) => m.threadId === threadId);
        if (member) return { spoolId: spool.id, member };
      }
      return null;
    },
    threadTitle(threadId) {
      for (const spool of spools) {
        const hit = spool.members.find((m) => m.threadId === threadId);
        if (hit?.title) return hit.title;
      }
      return null;
    },
  };
}

describe("firstSpoolPill", () => {
  it("finds the first pill of this plugin across text blocks", () => {
    const blocks = [
      { type: "image", url: "x" },
      textBlock([otherPill("s:zzz"), pill("s:spool_1")]),
      textBlock([pill("s:spool_2")]),
    ];
    expect(firstSpoolPill(PLUGIN_ID, blocks)).toEqual({
      itemId: "s:spool_1",
      label: "My Spool",
    });
  });

  it("ignores other plugins' pills and non-pill mentions", () => {
    const blocks = [
      textBlock([
        { kind: "thread", threadId: "t1" },
        otherPill("s:zzz"),
      ]),
    ];
    expect(firstSpoolPill(PLUGIN_ID, blocks)).toBeNull();
  });

  it("reads the provider-namespaced item id the host composes on the wire", () => {
    const blocks = [textBlock([pill(`spool:s:spool_1`)])];
    expect(firstSpoolPill(PLUGIN_ID, blocks)?.itemId).toBe("s:spool_1");
    // The create pick is namespaced the same way.
    const created = [textBlock([pill(`spool:new:Fix%20the%20build`)])];
    expect(firstSpoolPill(PLUGIN_ID, created)?.itemId).toBe("new:Fix%20the%20build");
  });

  it("accepts a bare item id (older queued rows) and refuses other prefixes", () => {
    expect(firstSpoolPill(PLUGIN_ID, [textBlock([pill("s:spool_1")])])?.itemId).toBe("s:spool_1");
    expect(
      firstSpoolPill(PLUGIN_ID, [textBlock([pill("other:s:spool_1")])]),
    ).toBeNull();
  });

  it("finds nothing without a pill", () => {
    expect(firstSpoolPill(PLUGIN_ID, [textBlock([])])).toBeNull();
    expect(firstSpoolPill(PLUGIN_ID, [])).toBeNull();
  });
});

describe("item id encoding", () => {
  it("round-trips names through the create item id", () => {
    const id = spoolItemIdForName("Fix the build: now");
    expect(id.startsWith("new:")).toBe(true);
    // The name rides percent-encoded: no further ':' past the 'new:' prefix,
    // so the wire id stays '<providerId>:<itemId>'.
    expect(id.slice("new:".length)).not.toContain(":");
    expect(spoolNameFromItemId(id)).toBe("Fix the build: now");
  });

  it("returns null for non-create ids", () => {
    expect(spoolNameFromItemId("s:spool_1")).toBeNull();
  });

  it("keeps the create pick's row text free of the query — always ranked last", () => {
    // The host ranks menu rows by title match (exact > prefix > substring >
    // none); our spool rows always match, so a query-free row can never rank
    // above them.
    expect(SPOOL_CREATE_ROW_TITLE).not.toContain("hel");
    expect(SPOOL_CREATE_ROW_SUBTITLE).not.toContain("hel");
  });

  it("normalizes the provider namespace off the item id", () => {
    expect(normalizeSpoolItemId("spool:s:x")).toBe("s:x");
    expect(normalizeSpoolItemId("spool:new:Name")).toBe("new:Name");
    // Older queued rows may carry the bare id; the plugin-id prefix is not
    // the wire namespace but stays accepted defensively.
    expect(normalizeSpoolItemId("s:x")).toBe("s:x");
    expect(normalizeSpoolItemId("spools:s:x")).toBe("s:x");
    expect(normalizeSpoolItemId("other:s:x")).toBe("other:s:x");
  });
});

describe("consumeSpoolPill", () => {
  const spoolA: ServerSpool = {
    id: "spool_a",
    title: "Alpha",
    leadThreadId: "t1",
    customTitle: null,
    members: [
      member({ threadId: "t1", joined: -100, lead: true, title: "Lead" }),
      member({ threadId: "t2", joined: 5, title: "Second" }),
    ],
  };
  const spoolB: ServerSpool = {
    id: "spool_b",
    title: "Beta",
    leadThreadId: "t3",
    customTitle: "Custom Beta",
    members: [member({ threadId: "t3", joined: -50, lead: true, title: "Three", spoolTitle: "Custom Beta" })],
  };

  const base = {
    threadId: "t9",
    addPosition: "bottom" as const,
    now: 1000,
  };

  it("files an unspooled thread into the pill's spool", () => {
    const decision = consumeSpoolPill({
      ...base,
      itemId: "s:spool_a",
      label: null,
      index: indexWith([spoolA, spoolB]),
    });
    expect(decision.action).toBe("proceed");
    if (decision.action !== "proceed") return;
    expect(decision.writes).toEqual([
      { threadId: "t9", set: { spool: "spool_a", spoolJoined: 1000, spoolLead: false }, remove: ["spoolTitle"] },
    ]);
  });

  it("respects addPosition: top joins with a negative stamp", () => {
    const decision = consumeSpoolPill({
      ...base,
      addPosition: "top",
      itemId: "s:spool_a",
      label: null,
      index: indexWith([spoolA]),
    });
    if (decision.action !== "proceed") throw new Error("unreachable");
    expect(decision.writes[0]!.set).toMatchObject({ spoolJoined: -1000 });
  });

  it("is a no-op when the thread already lives in the pill's spool", () => {
    const index = indexWith([
      {
        ...spoolA,
        members: [
          ...spoolA.members,
          member({ threadId: "t9", joined: 50, title: "Nine" }),
        ],
      },
    ]);
    const decision = consumeSpoolPill({
      ...base,
      itemId: "s:spool_a",
      label: null,
      index,
    });
    expect(decision).toEqual({ action: "proceed", writes: [] });
  });

  it("moves a thread out of another spool, migrating the old lead", () => {
    const index = indexWith([
      spoolA,
      {
        ...spoolB,
        members: [
          ...spoolB.members,
          // t9 is the moving thread AND Beta's lead with a custom title.
          {
            threadId: "t9",
            joined: -40,
            lead: true,
            title: "Nine",
            meta: { spoolTitle: "Custom Beta" },
          },
        ],
      },
    ]);
    const decision = consumeSpoolPill({
      ...base,
      itemId: "s:spool_a",
      label: null,
      index,
    });
    if (decision.action !== "proceed") throw new Error("unreachable");
    expect(decision.writes).toEqual([
      { threadId: "t9", remove: [...SPOOL_META_KEYS] },
      // Beta's next-oldest member becomes the lead and carries the title.
      { threadId: "t3", set: { spoolLead: true, spoolTitle: "Custom Beta" } },
      { threadId: "t9", set: { spool: "spool_a", spoolJoined: 1000, spoolLead: false }, remove: ["spoolTitle"] },
    ]);
  });

  it("rejects when the pill's spool is gone", () => {
    const decision = consumeSpoolPill({
      ...base,
      itemId: "s:spool_gone",
      label: "Ghost",
      index: indexWith([spoolA]),
    });
    expect(decision.action).toBe("reject");
    if (decision.action !== "reject") return;
    expect(decision.message).toContain("no longer exists");
  });

  it("creates the promised spool for the create pick, lead with its name", () => {
    const decision = consumeSpoolPill({
      ...base,
      itemId: spoolItemIdForName("Fresh"),
      label: "Fresh",
      index: indexWith([spoolA]),
    });
    if (decision.action !== "proceed") throw new Error("unreachable");
    expect(decision.writes).toHaveLength(1);
    const set = decision.writes[0]!.set!;
    expect(set["spool"]).toMatch(/^spool_/);
    expect(set["spoolTitle"]).toBe("Fresh");
    expect(set["spoolLead"]).toBe(true);
  });

  it("reuses an existing spool when the create pick matches its title", () => {
    const decision = consumeSpoolPill({
      ...base,
      itemId: spoolItemIdForName("alpha"),
      label: "alpha",
      index: indexWith([spoolA]),
    });
    if (decision.action !== "proceed") throw new Error("unreachable");
    expect(decision.writes[0]!.set).toMatchObject({ spool: "spool_a" });
  });

  it("rejects a create pick without a name", () => {
    const decision = consumeSpoolPill({
      ...base,
      itemId: "new:%20%20",
      label: null,
      index: indexWith([spoolA]),
    });
    expect(decision.action).toBe("reject");
  });
});
