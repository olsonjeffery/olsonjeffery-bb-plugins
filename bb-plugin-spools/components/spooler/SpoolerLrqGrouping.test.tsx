// @vitest-environment jsdom
// Group By LRQ: the grouping widget carries the new mode when the LRQ plugin
// is live, the derivation buckets parked threads in queue order with the
// Non-LRQ bucket last, and the top pool's rows carry the active tint.
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { createElement, Fragment } from "react";
import type { PluginSidebarThread, PluginSidebarThreadsState } from "@get-bb/plugin-sdk/app";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  loadPluginApp,
  renderSlot,
  type RenderedSlot,
} from "@get-bb/plugin-sdk/testing/app";
import * as pluginSdk from "@get-bb/plugin-sdk/app";
import { makeProject, makeSection, makeThread } from "./fixtures";
import { entryFromMetadata, LRQ_NON_GROUP_ID, type LrqBucket, type LrqRowInfo } from "./useLrq";

vi.mock("@get-bb/plugin-sdk/app", async (importOriginal) => ({
  ...await importOriginal<typeof pluginSdk>(),
}));

// One stable sdk per render: the list reads it through useSdk(), and a fresh
// object per render would re-probe the LRQ availability forever.
let pinnedSdk: Record<string, unknown> | null = null;
vi.spyOn(pluginSdk, "useSdk").mockImplementation(
  () => pinnedSdk as never,
);
function pinSdk(lrqAvailable: boolean): void {
  pinnedSdk = sdkFakes(lrqAvailable);
}

const app = await loadPluginApp(() => import("../../app"));
const threadList = app.threadLists[0]!;

const LRQ_ID = "lrq_test";
const lrq: LrqBucket = {
  id: LRQ_ID,
  name: "Local Ollama",
  color: "#84cc16",
  resource: "pi/local-ollama/qwen4-35b-a3b",
  topPoolSize: 1,
};
const positions = new Map<string, LrqRowInfo>([
  ["thr_top", { lrqId: LRQ_ID, index: 0, topPool: true, blocked: false }],
  ["thr_queued", { lrqId: LRQ_ID, index: 1, topPool: false, blocked: false }],
]);

const buckets = [lrq];

let listPluginsCalls = 0;

// The parked positions read through the CORE bulk thread-metadata route (the
// same read the spool membership uses): the lrq plugin's `lrq` key per thread.
const lrqMetadataThreads: Array<{
  threadId: string;
  metadata: { lrq: Record<string, unknown> };
}> = [
  {
    threadId: "thr_top",
    metadata: { lrq: { lrqId: LRQ_ID, position: 0, queuedAt: 0 } },
  },
  {
    threadId: "thr_queued",
    metadata: { lrq: { lrqId: LRQ_ID, position: 1, queuedAt: 1 } },
  },
];

function sdkFakes(lrqAvailable: boolean) {
  return {
    subscribe: () => () => {},
    threads: {
      update: async () => ({ ok: true }),
      archive: async () => ({ ok: true }),
      unarchive: async () => ({ ok: true }),
      pin: async () => ({ ok: true }),
      unpin: async () => ({ ok: true }),
      markRead: async () => ({ ok: true }),
      markUnread: async () => ({ ok: true }),
      context: async () => ({ usage: null }),
      defaultExecutionOptions: async () => null,
      experimental_listPluginMetadata: async (args: {
        pluginId: string;
        threadIds?: readonly string[];
      }) => ({
        threads:
          args.pluginId === "lrq"
            ? lrqMetadataThreads.filter((row) => {
                if (!args.threadIds) return true;
                // The ids must be REAL thread ids — a composite state
                // signature (`id:updatedAt:...`) leaking into the request
                // is exactly the 0.17.3 bug that emptied every bucket.
                return args.threadIds.includes(row.threadId);
              })
            : [],
      }),
      updatePluginMetadata: async () => ({ ok: true }),
    },
    providers: { models: async () => ({ models: [] }) },
    system: {
      uiPreferences: {
        list: async () => ({ preferences: {} }),
        set: async () => ({ revision: 1, value: [] }),
      },
    },
    plugins: {
      list: async () => {
        listPluginsCalls += 1;
        return {
          plugins: lrqAvailable
          ? [
              {
                id: "lrq",
                enabled: true,
                status: "running",
                version: "0.1.0",
              },
            ]
          : [],
        };
      },
      // The roster read runs through plugins.callRpc (the Thread Tags route);
      // it serves the plugin's real listLrqs payload.
      callRpc: async (args: { method: string }) => {
        if (args.method === "listLrqs") return listLrqsPayload;
        throw new Error(`unexpected rpc ${args.method}`);
      },
    },
  };
}

// The queue read runs through the typed rpc-query hook (the proven
// cross-plugin read); stub it with the plugin's real listLrqs payload.
const listLrqsPayload = {
  lrqs: [
    {
      lrq: {
        id: lrq.id,
        name: lrq.name,
        color: lrq.color,
        topPoolSize: lrq.topPoolSize,
        resource: {
          providerId: "pi",
          model: "local-ollama/qwen4-35b-a3b",
        },
        personaId: null,
        outcomeId: null,
        outcomeIntervalMinutes: 0,
        createdAt: 0,
        updatedAt: 0,
      },
      queued: [
        {
          threadId: "thr_top",
          title: "Top",
          lrqId: lrq.id,
          position: 0,
          queuedAt: 0,
          resolution: null,
        },
        {
          threadId: "thr_queued",
          title: "Queued",
          lrqId: lrq.id,
          position: 1,
          queuedAt: 1,
          resolution: null,
        },
      ],
      outcome: null,
    },
  ],
};



function render(
  lrqAvailable: boolean,
  options: {
    grouping?: string;
    threads?: (Partial<Parameters<typeof makeThread>[0]> & { id: string })[];
  } = {},
): RenderedSlot {
  const sidebarThreads = options.threads
    ? options.threads.map((thread) => makeThread(thread))
    : [
        makeThread({ id: "thr_top", title: "Top of queue" }),
        makeThread({ id: "thr_queued", title: "Next in queue" }),
        makeThread({ id: "thr_free", title: "Free runner" }),
      ];
  return renderSlot(
    threadList,
    {
      activeThreadId: null,
      activeProjectId: "proj_a",
      isCompactViewport: false,
      onNavigate: () => {},
      experimental_scrollElement: document.createElement("div"),
    },
    {
      sdk: sdkFakes(lrqAvailable) as never,
      settings: {},
      sidebarThreads: {
        status: "ready",
        threads: sidebarThreads,
        projects: [makeProject({ id: "proj_a" })],
        sections: [makeSection({ id: "sec-a", name: "Lab" })],
        experimental_archived: null,
      },
    },
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("Group By LRQ", () => {
  beforeEach(() => {
    localStorage.clear();
    // The live-reload tests mutate the shared metadata fixture; every test
    // starts from the same two parked threads.
    lrqMetadataThreads.length = 0;
    lrqMetadataThreads.push(
      {
        threadId: "thr_top",
        metadata: { lrq: { lrqId: LRQ_ID, position: 0, queuedAt: 0 } },
      },
      {
        threadId: "thr_queued",
        metadata: { lrq: { lrqId: LRQ_ID, position: 1, queuedAt: 1 } },
      },
    );
  });



  it("offers the mode only while the LRQ plugin is live", async () => {
    // Live: the widget appears (the probe settles on "available"), and the
    // mode button wears the queue-bucket glyph — not the spool stack.
    pinSdk(true);
    const live = render(true);
    const lrqButton = await waitFor(() => {
      const found = live.container.querySelector(
        '[aria-label="Group by LRQ"]',
      );
      expect(found).not.toBeNull();
      return found!;
    });
    expect(lrqButton.querySelector('[data-icon="Bucket"]')).not.toBeNull();
    expect(lrqButton.querySelector('[data-icon="Spool"]')).toBeNull();
    cleanup();
    localStorage.clear();

    // Absent: the plugin registry does not list the LRQ, so the grouping
    // widget never offers the mode in the list that renders.
    pinSdk(false);
    listPluginsCalls = 0;
    const absent = render(false);
    await waitFor(() =>
      expect(
        absent.container.querySelector('[data-sidebar-thread-id="thr_free"]'),
      ).not.toBeNull(),
    );
    expect(listPluginsCalls).toBeGreaterThanOrEqual(1);
    await waitFor(() =>
      expect(
        absent.container.querySelector('[aria-label="Group by LRQ"]'),
      ).toBeNull(),
    );
    cleanup();
    localStorage.clear();
  });

  it("buckets parked threads in queue order with the Non-LRQ bucket last", async () => {
    pinSdk(true);
    const slot = render(true);
    const button = await screen.findByRole("button", { name: "Group by LRQ" });
    fireEvent.click(button);
    await waitFor(() => expect(slot.container.querySelector(".spooler-lrq-dot")).not.toBeNull());

    // The bucket's identity is the queue-bucket glyph — an LRQ is a queue,
    // NOT a spool: no spool glyph anywhere in an LRQ bucket header.
    const lrqSection = await waitFor(() => {
      const found = Array.from(
        slot.container.querySelectorAll(".spooler-group"),
      ).find((group) => group.getAttribute("aria-label") === "Local Ollama");
      expect(found).toBeDefined();
      return found!;
    });
    expect(
      lrqSection.querySelector('.spooler-group-toggle [data-icon="Bucket"]'),
    ).not.toBeNull();
    expect(lrqSection.querySelector('[data-icon="Spool"]')).toBeNull();

    const captions = Array.from(
      slot.container.querySelectorAll(".spooler-group"),
    ).map((node) => ({
      label: node.getAttribute("aria-label"),
      rows: Array.from(
        node.querySelectorAll("[data-sidebar-thread-id]"),
      ).map((row) => row.getAttribute("data-sidebar-thread-id")),
    }));

    // The LRQ bucket leads, rows in queue order (top pool first); the
    // Non-LRQ bucket rides last.
    const lrqBucket = captions.find((caption) => caption.label === "Local Ollama");
    expect(lrqBucket).toBeDefined();
    // The bucket holds BOTH parked threads (in queue order); the top pool's
    // row carries the active tint (asserted on the row below).
    expect(lrqBucket!.rows.slice(0, 2)).toEqual(["thr_top", "thr_queued"]);
    const nonBucket = captions.find(
      (caption) => caption.label === "Non-LRQ Threads",
    );
    expect(nonBucket).toBeDefined();
    expect(nonBucket!.rows).toEqual(["thr_free"]);
    expect(captions.at(-1)!.label).toBe("Non-LRQ Threads");

    // The top pool's row carries the active tint; the queued row only the
    // parked tint.
    const rowOf = (id: string) =>
      slot.container
        .querySelector(`[data-sidebar-thread-id="${id}"]`)!
        .closest(".spooler-row") as HTMLElement | null;
    const topRow = rowOf("thr_top");
    const queuedRow = rowOf("thr_queued");
    expect(topRow).not.toBeNull();
    expect(queuedRow).not.toBeNull();
    expect(topRow!.className).toContain("spooler-row-lrq-top");
    expect(topRow!.className).toContain("spooler-row-lrq");
    expect(queuedRow!.className).toContain("spooler-row-lrq");
    expect(queuedRow!.className).not.toContain("spooler-row-lrq-top");
    expect(
      slot.container
        .querySelector('[data-sidebar-thread-id="thr_free"]')!
        .closest(".spooler-row")!
        .className,
    ).not.toContain("spooler-row-lrq");

    // The bucket header shows the LRQ's name and resource.
    expect(slot.container.textContent).toContain("Local Ollama");
    expect(slot.container.textContent).toContain(
      "pi/local-ollama/qwen4-35b-a3b",
    );
  });


  it("renders a blocked parked thread as a read-only 'Blocked/Inactive' row", async () => {
    pinSdk(true);
    lrqMetadataThreads.push({
      threadId: "thr_blocked",
      metadata: {
        lrq: {
          lrqId: LRQ_ID,
          position: 2,
          queuedAt: 2,
          blocked: true,
          blockedAt: 99,
          blockedReason: "waiting for your input",
        },
      },
    });
    const slot = render(true, {
      threads: [
        { id: "thr_top", title: "Top of queue" },
        { id: "thr_queued", title: "Next in queue" },
        { id: "thr_blocked", title: "Stalled thread" },
        { id: "thr_free", title: "Free runner" },
      ],
    });
    const button = await screen.findByRole("button", { name: "Group by LRQ" });
    fireEvent.click(button);
    await waitFor(() =>
      expect(slot.container.querySelector(".spooler-row-lrq-blocked")).not.toBeNull(),
    );
    const row = slot.container
      .querySelector('[data-sidebar-thread-id="thr_blocked"]')!
      .closest(".spooler-row") as HTMLElement;
    // Read-only coded row: the blocked class, and the sub-head is the static
    // text — no status glyph, provider, model, or activity time.
    expect(row.className).toContain("spooler-row-lrq-blocked");
    expect(row.className).not.toContain("spooler-row-lrq-top");
    const sub = row.querySelector(".spooler-row-sub");
    expect(sub?.textContent).toContain("Blocked/Inactive");
    expect(sub?.querySelector(".spooler-status-glyph")).toBeNull();
    expect(sub?.querySelector(".spooler-row-sub-prov")).toBeNull();
    expect(sub?.querySelector(".spooler-row-sub-model")).toBeNull();
    expect(sub?.querySelector(".spooler-row-time")).toBeNull();
    // The unblocked parked rows keep their normal sub-heads.
    const topRow = slot.container
      .querySelector('[data-sidebar-thread-id="thr_top"]')!
      .closest(".spooler-row") as HTMLElement;
    expect(topRow.className).not.toContain("spooler-row-lrq-blocked");
    expect(topRow.querySelector(".spooler-row-time")).not.toBeNull();
  });

  it("folds like a section: the caption collapses and expands the bucket", async () => {
    pinSdk(true);
    const slot = render(true);
    const button = await screen.findByRole("button", { name: "Group by LRQ" });
    fireEvent.click(button);
    const toggle = await waitFor(() => {
      const el = screen.queryByRole("button", { name: /Local Ollama/ });
      expect(el).not.toBeNull();
      return el!;
    });
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(
        slot.container.querySelector('[data-sidebar-thread-id="thr_top"]'),
      ).toBeNull(),
    );
    fireEvent.click(screen.getByRole("button", { name: /Local Ollama/ }));
    await waitFor(() =>
      expect(
        slot.container.querySelector('[data-sidebar-thread-id="thr_top"]'),
      ).not.toBeNull(),
    );
  });

  // — The live reload: the view follows queue state without a navigation ——
  //
  // Every path an out-of-band change takes to the buckets goes through the
  // bulk metadata read: a park made from the CLI/agent tools writes metadata
  // without touching the thread list (an id-only cache key would never
  // notice — the state-signature re-read carries it), and the 15s poll
  // settles anything whose channel publish was missed.

  const listProps = {
    activeThreadId: null,
    activeProjectId: "proj_a",
    isCompactViewport: false,
    onNavigate: () => {},
    experimental_scrollElement: document.createElement("div"),
  };

  /** Mount in Group By LRQ and wait for the queue read to land. */
  async function mountLrqView(threads: PluginSidebarThread[]) {
    const state: PluginSidebarThreadsState = {
      status: "ready",
      threads,
      projects: [makeProject({ id: "proj_a" })],
      sections: [makeSection({ id: "sec-a", name: "Lab" })],
      experimental_archived: null,
    };
    const snapshot = vi
      .spyOn(pluginSdk, "experimental_useSidebarThreads")
      .mockReturnValue(state);
    const slot = renderSlot(threadList, listProps, {
      sdk: sdkFakes(true) as never,
      settings: {},
      sidebarThreads: state,
    });
    const button = await screen.findByRole("button", { name: "Group by LRQ" });
    fireEvent.click(button);
    await waitFor(() => expect(slot.container.querySelector(".spooler-lrq-dot")).not.toBeNull());
    return { slot, snapshot, state };
  }

  /** Swap the host's thread list under the mounted slot. */
  function withThreads(
    snapshot: ReturnType<typeof vi.spyOn>,
    slot: RenderedSlot,
    state: PluginSidebarThreadsState,
    threads: PluginSidebarThread[],
  ) {
    const next = { ...state, threads };
    snapshot.mockReturnValue(next);
    slot.rerender(createElement(threadList.component, listProps));
  }

  async function bucketRowsOf(slot: RenderedSlot, label: string, timeout = 4_000) {
    const node = await waitFor(() => {
      const found = Array.from(slot.container.querySelectorAll(".spooler-group")).find(
        (group) => group.getAttribute("aria-label") === label,
      );
      expect(found).toBeDefined();
      return found!;
    }, { timeout });
    return Array.from(
      node.querySelectorAll("[data-sidebar-thread-id]"),
    ).map((row) => row.getAttribute("data-sidebar-thread-id"));
  }

  it("re-reads parked positions when the thread list changes with no channel signal", async () => {
    pinSdk(true);
    const base = [
      makeThread({ id: "thr_top", title: "Top of queue" }),
      makeThread({ id: "thr_queued", title: "Next in queue" }),
      makeThread({ id: "thr_free", title: "Free runner" }),
    ];
    const { slot, snapshot, state } = await mountLrqView(base);
    expect(await bucketRowsOf(slot, "Non-LRQ Threads")).toEqual(["thr_free"]);

    // A thread the agent created lands unparked — and it parks itself through
    // the CLI seconds later. The sidebar sees the new thread WITHOUT any
    // lrq-changed signal (the CLI's park raced the host's list update), so
    // only the state-signature re-read can move it into the queue's bucket.
    lrqMetadataThreads.push({
      threadId: "thr_late",
      metadata: { lrq: { lrqId: LRQ_ID, position: 2, queuedAt: 2 } },
    });
    withThreads(snapshot, slot, state, [
      ...base,
      makeThread({ id: "thr_late", title: "Late arrival", updatedAt: Date.now() + 5_000 }),
    ]);
    expect(await bucketRowsOf(slot, "Local Ollama")).toEqual([
      "thr_top",
      "thr_queued",
      "thr_late",
    ]);
    expect(await bucketRowsOf(slot, "Non-LRQ Threads")).toEqual(["thr_free"]);
  });

  it(
    "settles a missed park on the live poll",
    async () => {
      pinSdk(true);
      const base = [
        makeThread({ id: "thr_top", title: "Top of queue" }),
        makeThread({ id: "thr_queued", title: "Next in queue" }),
        makeThread({ id: "thr_free", title: "Free runner" }),
      ];
      const { slot } = await mountLrqView(base);
      expect(await bucketRowsOf(slot, "Non-LRQ Threads")).toEqual(["thr_free"]);

      // The park lands server-side with NO signal and NO list change: the
      // thread keeps its identity, the channel never fired, the host's list
      // is untouched. Only the live poll's periodic re-read can move it —
      // the real 15s interval fires below (the assertion's generous timeout
      // carries the wait; a mocked clock cannot drive the slot's commit).
      lrqMetadataThreads.push({
        threadId: "thr_free",
        metadata: { lrq: { lrqId: LRQ_ID, position: 2, queuedAt: 2 } },
      });
      // waitFor would poll on ITS OWN fake clock; poll the DOM directly
      // until the bucket holds the freshly parked thread.
      const deadline = Date.now() + 25_000;
      let rows: (string | null)[] = [];
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        const node = Array.from(slot.container.querySelectorAll(".spooler-group")).find(
          (group) => group.getAttribute("aria-label") === "Local Ollama",
        );
        rows = node
          ? Array.from(
              node.querySelectorAll("[data-sidebar-thread-id]"),
            ).map((row) => row.getAttribute("data-sidebar-thread-id"))
          : [];
        if (rows.includes("thr_free")) break;
      }
      expect(rows).toEqual(["thr_top", "thr_queued", "thr_free"]);
    },
    40_000,
  );
});

describe("useLrq pure helpers", () => {
  it("exports the Non-LRQ bucket id", () => {
    expect(LRQ_NON_GROUP_ID).toBe("lrq:__non__");
  });

  it("entryFromMetadata reads the blocked fields", () => {
    const plain = entryFromMetadata({
      lrq: { lrqId: LRQ_ID, position: 0, queuedAt: 0 },
    });
    expect(plain).toEqual({
      lrqId: LRQ_ID,
      position: 0,
      queuedAt: 0,
      blocked: false,
      blockedAt: null,
      blockedReason: null,
    });
    const blocked = entryFromMetadata({
      lrq: {
        lrqId: LRQ_ID,
        position: 2,
        queuedAt: 5,
        blocked: true,
        blockedAt: 42,
        blockedReason: "waiting for your input",
      },
    });
    expect(blocked).toEqual({
      lrqId: LRQ_ID,
      position: 2,
      queuedAt: 5,
      blocked: true,
      blockedAt: 42,
      blockedReason: "waiting for your input",
    });
  });
});

describe("Group By LRQ — selection emphasis", () => {
  it("ctrl-clicking an LRQ row arms the selection highlight like any other row", async () => {
    pinSdk(true);
    const slot = render(true);
    fireEvent.click(await screen.findByRole("button", { name: "Group by LRQ" }));
    await waitFor(() =>
      expect(slot.container.querySelector(".spooler-lrq-dot")).not.toBeNull(),
    );
    // The row's main anchor CARRIES the data-sidebar-thread-id (the selector
    // must not look for a descendant row-main inside it — the first version
    // of this test did and never found the row).
    const rowMain = (await waitFor(() => {
      const found = slot.container.querySelector(
        '[data-sidebar-thread-id="thr_top"].spooler-row-main',
      ) as HTMLElement | null;
      expect(found).not.toBeNull();
      return found!;
    })) as HTMLElement;
    const row = rowMain.closest(".spooler-row") as HTMLElement;
    fireEvent.click(rowMain, { ctrlKey: true });
    await waitFor(() => expect(row.className).toContain("spooler-row-selected"));
  });
});
