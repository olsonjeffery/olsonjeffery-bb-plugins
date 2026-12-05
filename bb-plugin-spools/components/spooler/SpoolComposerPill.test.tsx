// @vitest-environment jsdom
// The composer spool pill's frontend pieces: the context row's segment
// (chip + "New thread in this Env./Spool" button) and the app-wide pill
// seeder that consumes the button's seed.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as pluginSdk from "@get-bb/plugin-sdk/app";
import {
  clearSpoolSeed,
  getSpoolSeed,
  requestSpoolSeed,
  subscribeSpoolSeed,
} from "./spoolSeedBus";

vi.mock("@get-bb/plugin-sdk/app", async (importOriginal) => ({
  ...await importOriginal<typeof pluginSdk>(),
}));

const { SpoolPillSeeder, SpoolSegmentAction, SpoolSegmentSummary } = await import(
  "./SpoolComposerPill"
);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  // Drain any seed a test left behind.
  const seed = getSpoolSeed();
  if (seed) clearSpoolSeed(seed.token);
});

const segmentProps = (threadId: string, projectId: string) =>
  ({
    threadId,
    projectId,
    environment: null,
    segments: [],
    isExpanded: false,
    onToggle: () => {},
  }) as unknown as Parameters<typeof SpoolSegmentAction>[0];

function fakeSdk(spool: { spoolId: string; title: string } | null) {
  return {
    plugins: {
      callRpc: async (args: { method: string }) => {
        if (args.method !== "spool_for_thread") throw new Error(`unexpected ${args.method}`);
        return spool;
      },
    },
  } as unknown as pluginSdk.PluginBrowserBbSdk;
}

describe("the context row's spool segment", () => {
  it("chips the spool and hides itself for an unspooled thread", async () => {
    vi.spyOn(pluginSdk, "useSdk").mockReturnValue(fakeSdk(null) as never);
    vi.spyOn(pluginSdk, "useBbNavigate").mockReturnValue({} as never);
    vi.spyOn(pluginSdk, "useRealtime").mockReturnValue(undefined as never);

    const { container, rerender } = render(
      createElement(SpoolSegmentSummary, segmentProps("t-spooled", "proj")),
    );
    await waitFor(() =>
      expect(container.querySelector(".spooler-context-spool-chip")).toBeNull(),
    );
  });

  it("names the thread's spool and seeds the pill on click", async () => {
    const toCompose = vi.fn();
    vi.spyOn(pluginSdk, "useSdk").mockReturnValue(
      fakeSdk({ spoolId: "spool_a", title: "Build Fix" }) as never,
    );
    vi.spyOn(pluginSdk, "useBbNavigate").mockReturnValue({
      toCompose,
    } as never);
    vi.spyOn(pluginSdk, "useRealtime").mockReturnValue(undefined as never);

    const { container } = render(
      createElement(SpoolSegmentAction, segmentProps("t1", "proj_a")),
    );
    const button = await waitFor(() => {
      const el = container.querySelector<HTMLButtonElement>(
        ".spooler-context-spool-new",
      );
      expect(el).not.toBeNull();
      return el!;
    });
    expect(button.getAttribute("aria-label")).toBe("New thread in this Env./Spool");

    fireEvent.click(button);
    const seed = getSpoolSeed();
    expect(seed).toMatchObject({
      spoolId: "spool_a",
      label: "Build Fix",
      projectId: "proj_a",
    });
    expect(toCompose).toHaveBeenCalledWith({
      projectId: "proj_a",
      focusPrompt: true,
    });
    // Cleanup for the next test's isolation.
    if (seed) clearSpoolSeed(seed.token);
  });
});

describe("the pill seeder", () => {
  beforeEach(() => {
    vi.spyOn(pluginSdk, "useSdk").mockReturnValue(fakeSdk(null) as never);
    vi.spyOn(pluginSdk, "useRealtime").mockReturnValue(undefined as never);
  });

  it("inserts the spool pill into the empty new-thread composer once it mounts", async () => {
    let composers: pluginSdk.PluginComposerApi[] = [];
    vi.spyOn(pluginSdk, "useComposers").mockImplementation(() => composers);
    const insert = vi.fn();
    const composer = {
      scope: { kind: "new-thread", projectId: "proj_a" },
      isEmpty: true,
      draft: { text: "", mentions: [], attachments: [] },
      insert,
    } as unknown as pluginSdk.PluginComposerApi;
    composers = [];

    const view = render(createElement(SpoolPillSeeder));
    const seed = requestSpoolSeed({
      spoolId: "spool_a",
      label: "Build Fix",
      projectId: "proj_a",
    });

    // Not yet: the composer screen has not mounted.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(insert).not.toHaveBeenCalled();
    expect(getSpoolSeed()).not.toBeNull();

    // The navigation lands; the composer appears.
    composers = [composer];
    view.rerender(createElement(SpoolPillSeeder));
    await waitFor(() => expect(insert).toHaveBeenCalled());
    expect(insert).toHaveBeenCalledWith(
      [{ provider: "spool", id: "s:spool_a", label: "Build Fix" }, " "],
      { at: "end" },
    );
    expect(getSpoolSeed()).toBeNull();
    // The seed is consumed exactly once.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(insert).toHaveBeenCalledTimes(1);
  });

  it("gives up when no empty new-thread composer appears", async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(pluginSdk, "useComposers").mockReturnValue([]);
      render(createElement(SpoolPillSeeder));
      requestSpoolSeed({ spoolId: "spool_a", label: "Build Fix", projectId: null });
      expect(getSpoolSeed()).not.toBeNull();
      vi.advanceTimersByTime(4000);
      await vi.runAllTimersAsync();
      expect(getSpoolSeed()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("never stomps a draft the user already has — it gives up at once", async () => {
    const insert = vi.fn();
    const composer = {
      scope: { kind: "new-thread", projectId: "proj_a" },
      isEmpty: false,
      draft: { text: "already typed", mentions: [], attachments: [] },
      insert,
    } as unknown as pluginSdk.PluginComposerApi;
    vi.spyOn(pluginSdk, "useComposers").mockReturnValue([composer]);
    render(createElement(SpoolPillSeeder));
    requestSpoolSeed({
      spoolId: "spool_a",
      label: "Build Fix",
      projectId: "proj_a",
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(insert).not.toHaveBeenCalled();
    // The draft stands; the seed is dropped rather than left waiting.
    expect(getSpoolSeed()).toBeNull();
  });
});

describe("seed bus", () => {
  it("notifies subscribers and replaces an unconsumed seed", () => {
    const seen: (string | null)[] = [];
    const unsubscribe = subscribeSpoolSeed(() => {
      seen.push(getSpoolSeed()?.spoolId ?? null);
    });
    const first = requestSpoolSeed({ spoolId: "spool_a", label: "A", projectId: null });
    const second = requestSpoolSeed({ spoolId: "spool_b", label: "B", projectId: null });
    expect(first.token).not.toBe(second.token);
    clearSpoolSeed(first.token);
    // A stale token does not clear the newer seed.
    expect(getSpoolSeed()?.spoolId).toBe("spool_b");
    clearSpoolSeed(second.token);
    expect(getSpoolSeed()).toBeNull();
    // Notifications fire on state changes only: a stale token's clear is a
    // no-op, not a change.
    expect(seen).toEqual(["spool_a", "spool_b", null]);
    unsubscribe();
  });
});

describe("create-pill label fixup", () => {
  it("re-labels the create pill to the promised name and rebases neighbors", async () => {
    const { fixupCreatePillLabels } = await import("./SpoolComposerPill");
    // Draft: a create pill then a second pill after it. The @ trigger sits
    // OUTSIDE the mention range: the pill's span is its label text only.
    const draft = {
      text: "hey @Create a new spool and @Build Fix",
      mentions: [
        {
          kind: "plugin" as const,
          pluginId: "spools",
          provider: "spool",
          id: "new:Fix%20the%20build",
          label: "Create a new spool",
          from: 5,
          to: 23,
        },
        {
          kind: "plugin" as const,
          pluginId: "spools",
          provider: "spool",
          id: "s:spool_a",
          label: "Build Fix",
          from: 29,
          to: 38,
        },
      ],
      attachments: [],
    } as unknown as pluginSdk.ComposerDraftSnapshot;

    const next = fixupCreatePillLabels(draft)!;
    // The create pill's label shrinks 18 → 13 characters: "Fix the build".
    expect(next.text).toBe("hey @Fix the build and @Build Fix");
    expect(next.mentions![0]).toMatchObject({
      label: "Fix the build",
      from: 5,
      to: 18,
    });
    // The later pill shifts by the label delta (-5).
    expect(next.mentions![1]).toMatchObject({ from: 24, to: 33 });
  });

  it("is a no-op for drafts with no stale create pill", async () => {
    const { fixupCreatePillLabels } = await import("./SpoolComposerPill");
    const draft = {
      text: "@Build Fix",
      mentions: [
        {
          kind: "plugin" as const,
          pluginId: "spools",
          provider: "spool",
          id: "s:spool_a",
          label: "Build Fix",
          from: 0,
          to: 10,
        },
      ],
      attachments: [],
    } as unknown as pluginSdk.ComposerDraftSnapshot;
    expect(fixupCreatePillLabels(draft)).toBeNull();
  });

  it("fixes the live composer draft through the seeder overlay", async () => {
    const insert = vi.fn();
    const replace = vi.fn();
    let draft = {
      text: "@Create a new spool",
      mentions: [
        {
          kind: "plugin",
          pluginId: "spools",
          provider: "spool",
          id: "new:Ideation%20queue",
          label: "Create a new spool",
          from: 1,
          to: 19,
        },
      ],
      attachments: [],
    } as unknown as pluginSdk.ComposerDraftSnapshot;
    const composer = {
      scope: { kind: "new-thread", projectId: "proj_a" },
      isEmpty: false,
      get draft() {
        return draft;
      },
      insert,
      replace: (next: unknown) => {
        replace(next);
        draft = next as typeof draft;
      },
    } as unknown as pluginSdk.PluginComposerApi;
    vi.spyOn(pluginSdk, "useComposers").mockReturnValue([composer]);
    render(createElement(SpoolPillSeeder));
    await waitFor(() => expect(replace).toHaveBeenCalled());
    expect(draft.text).toBe("@Ideation queue");
    expect(draft.mentions[0]).toMatchObject({ label: "Ideation queue" });
    // Settled: a settled label is never rewritten again.
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(replace).toHaveBeenCalledTimes(1);
  });
});
