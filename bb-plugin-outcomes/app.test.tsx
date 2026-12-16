// @vitest-environment jsdom
// app.test.tsx — the dashboard's frontend contract: the New button, the
// editor's autosave, and the run surface's registration. Rendered through
// the SDK's app test harness (loadPluginApp + renderSlot), same pattern as
// the Personas plugin's app.test.tsx.

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";

const STORED_OUTCOME = {
  id: "oc_stored",
  name: "Sentiment gate",
  description: "Judges the thread's sentiment.",
  icon: "Target",
  enabled: true,
  dmqlEntry: "sentiment.noul",
  preActions: [
    { kind: "wholeThreadPrompt", id: "pa_1", routing: { type: "state" } },
  ],
  triggers: [{ kind: "modelStopped" }],
  constraints: {
    kind: "noul",
    confidenceThreshold: 0.6,
    successSlot: { id: "slot_ok", label: "Success (confident yes)", sideEffects: [] },
    failureSlot: { id: "slot_no", label: "Failure (confident no)", sideEffects: [] },
    belowThresholdSlot: { id: "slot_low", label: "Below threshold", sideEffects: [] },
  },
  createdAt: 100,
  updatedAt: 200,
};

/** The host's JSON-value walk: an explicitly-undefined property anywhere in
 * the payload is a refusal, not a silently-dropped key. */
function assertJsonClean(value: unknown, path: string): void {
  if (value === undefined) throw new Error(`rpc input at ${path} is not a JSON value (undefined)`);
  if (value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertJsonClean(item, `${path}[${index}]`));
    return;
  }
  for (const [key, item] of Object.entries(value)) assertJsonClean(item, `${path}.${key}`);
}

function summaryOf(outcome: typeof STORED_OUTCOME) {
  return {
    id: outcome.id,
    name: outcome.name,
    description: outcome.description,
    icon: outcome.icon,
    enabled: outcome.enabled,
    dmqlEntry: outcome.dmqlEntry,
    questionKind: "noul" as const,
    preActionCount: outcome.preActions.length,
    triggerCount: outcome.triggers.length,
    createdAt: outcome.createdAt,
    updatedAt: outcome.updatedAt,
  };
}

/** A library with one stored Outcome; saveOutcome mutates the store. */
function makeFixtures() {
  const store = new Map<string, typeof STORED_OUTCOME>([[STORED_OUTCOME.id, { ...STORED_OUTCOME }]]);
  const rpc = {
    status: () => ({
      systemoneEnabled: true,
      systemoneDetail: "",
      outcomeCount: store.size,
      autoTriggersEnabled: false,
      spoolsAvailable: false,
    }),
    listOutcomes: () => ({ outcomes: [...store.values()].map(summaryOf) }),
    getOutcome: (input: unknown) => {
      const { id } = input as { id: string };
      const outcome = store.get(id) ?? null;
      return { outcome, gaps: [], entryKind: outcome === null ? null : "noul" };
    },
    saveOutcome: (input: unknown) => {
      const { outcome } = input as { outcome: Record<string, unknown> };
      // The host refuses RPC payloads carrying explicitly-undefined values
      // ("rpc input at … is not a JSON value") — mimic that here so a draft
      // factory regression fails the test, not the user's screen.
      assertJsonClean(input, "$input");
      const stored = {
        ...(outcome as object),
        createdAt: store.get(outcome.id as string)?.createdAt ?? 0,
        updatedAt: Date.now(),
      } as typeof STORED_OUTCOME;
      store.set(stored.id, stored);
      return { id: stored.id, outcome: stored };
    },
    deleteOutcome: (input: unknown) => {
      const { id } = input as { id: string };
      const deleted = store.delete(id);
      return { deleted };
    },
    dmqlEntries: () => ({
      entries: [
        {
          uniqueName: "sentiment.noul",
          kind: "noul" as const,
          instruction: "Judge the sentiment.",
          gapNames: [],
        },
      ],
    }),
    listRuns: () => ({ runs: [] }),
    listSections: () => ({ sections: [] }),
    personaOptions: () => ({ personas: [] }),
    lrqOptions: () => ({ lrqs: [] }),
    runnableOutcomes: () => ({ outcomes: [] }),
  };
  return { store, rpc };
}

async function loadPanel() {
  const app = await loadPluginApp(() => import("./app"));
  const [panel] = app.navPanels;
  expect(panel).toBeDefined();
  return panel!;
}

afterEach(() => {
  act(() => {
    cleanup();
  });
  vi.useRealTimers();
});

describe("outcomes nav panel", () => {
  it("registers one panel at the outcomes path", async () => {
    const panel = await loadPanel();
    expect(panel.id).toBe("outcomes");
    expect(panel.path).toBe("outcomes");
    expect(panel.title).toBe("Outcomes");
  });

  it("renders the library rail with the stored Outcome and a New button", async () => {
    const panel = await loadPanel();
    const { rpc } = makeFixtures();
    const slot = renderSlot(panel, { subPath: "" }, { rpc });
    await slot.findByText("Sentiment gate");
    expect(slot.getByRole("button", { name: "New" })).toBeDefined();
    slot.lifecycle.unmount();
  });

  it("the New button clears the editor to a blank draft while an Outcome is open", async () => {
    const panel = await loadPanel();
    const { rpc } = makeFixtures();
    const slot = renderSlot(panel, { subPath: "oc_stored" }, { rpc });

    // The stored Outcome's name is on the form…
    await slot.findByDisplayValue("Sentiment gate");
    // …and the New button navigates to a fresh new-draft route.
    fireEvent.click(slot.getByRole("button", { name: "New" }));
    const navigate = [...slot.inspection.navigateCalls]
      .reverse()
      .find((call) => call.method === "toPluginPanel");
    expect(navigate?.options?.subPath).toMatch(/^new#\d+$/);

    slot.lifecycle.unmount();
  });

  it("rendered at the new-draft route the form is blank, with no Delete", async () => {
    const panel = await loadPanel();
    const { rpc } = makeFixtures();
    const slot = renderSlot(panel, { subPath: "new" }, { rpc });
    await slot.findByText("New Outcome");
    expect(slot.getByPlaceholderText("e.g. Sentiment gate")).toBeDefined();
    expect(slot.queryByRole("button", { name: "Delete" })).toBeNull();
    slot.lifecycle.unmount();
  });

  it("re-clicking New while already on a draft walks the route so the editor remounts blank", async () => {
    const panel = await loadPanel();
    const { rpc } = makeFixtures();
    const slot = renderSlot(panel, { subPath: "new" }, { rpc });
    await slot.findByText("New Outcome");
    // Type something into the draft's name field…
    fireEvent.change(slot.getByPlaceholderText("e.g. Sentiment gate"), {
      target: { value: "half-typed" },
    });
    // …then hit New again: the route moves to a fresh new-draft route, so
    // the editor remounts with the half-typed draft gone.
    fireEvent.click(slot.getByRole("button", { name: "New" }));
    const last = [...slot.inspection.navigateCalls]
      .reverse()
      .find((call) => call.method === "toPluginPanel");
    expect(last?.options?.subPath).toMatch(/^new#\d+$/);
    slot.lifecycle.unmount();
  });

  it("autosaves a name edit after the debounce and adopts the stored blob", async () => {
    const panel = await loadPanel();
    const { store, rpc } = makeFixtures();
    const slot = renderSlot(panel, { subPath: "oc_stored" }, { rpc });
    await slot.findByDisplayValue("Sentiment gate");

    // Install fake timers right before the edit that arms the debounce, so
    // the effect's setTimeout(…, 600ms) is captured by the fake clock.
    vi.useFakeTimers();
    try {
      fireEvent.change(slot.getByDisplayValue("Sentiment gate"), {
        target: { value: "Sentiment gate v2" },
      });
      await vi.advanceTimersByTimeAsync(600);

      const saveCall = slot.inspection.rpcCalls.find(
        (call) => call.method === "saveOutcome",
      );
      expect(saveCall).toBeDefined();
      const sent = (saveCall?.input as { outcome: { id: string; name: string } }).outcome;
      expect(sent.id).toBe("oc_stored");
      expect(sent.name).toBe("Sentiment gate v2");
      // The stored row advanced…
      expect(store.get("oc_stored")?.name).toBe("Sentiment gate v2");
      // …and the header's status indicator reports the save landed.
      vi.useRealTimers();
      await waitFor(() => {
        expect(slot.getByText(/Saved/)).toBeDefined();
      });
      vi.useFakeTimers();
    } finally {
      vi.useRealTimers();
    }

    slot.lifecycle.unmount();
  });

  it("leaves a blank untouched draft alone — no saveOutcome round trip", async () => {
    const panel = await loadPanel();
    const { rpc } = makeFixtures();
    const slot = renderSlot(panel, { subPath: "new" }, { rpc });
    await slot.findByText("New Outcome");

    vi.useFakeTimers();
    try {
      // A change that keeps the gate (still no name) must not save.
      fireEvent.change(slot.getByPlaceholderText("e.g. Sentiment gate"), {
        target: { value: "x" },
      });
      await vi.advanceTimersByTimeAsync(1200);
      expect(
        slot.inspection.rpcCalls.find((call) => call.method === "saveOutcome"),
      ).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }

    slot.lifecycle.unmount();
  });

  it("a pluginRpc side effect edits its JSON input and autosaves a JSON-clean payload", async () => {
    const panel = await loadPanel();
    const { store, rpc } = makeFixtures();
    const slot = renderSlot(panel, { subPath: "oc_stored" }, { rpc });
    await slot.findByDisplayValue("Sentiment gate");

    // Add a pluginRpc side effect to the first slot's list (the adder
    // selects are titled "add a <slot label> side effect").
    const adders = slot.getAllByTitle(/^add a /);
    expect(adders.length).toBeGreaterThanOrEqual(3);
    fireEvent.change(adders[0]!, { target: { value: "pluginRpc" } });

    // The fields exist — plugin id, method, AND the JSON input body the
    // earlier build lacked entirely.
    const pluginId = slot.getByPlaceholderText("plugin id");
    const method = slot.getByPlaceholderText("rpc method");
    const body = slot.getByPlaceholderText(/JSON input/);
    fireEvent.change(pluginId, { target: { value: "lrq" } });
    fireEvent.change(method, { target: { value: "markThread" } });

    // Half-typed JSON shows the local hint and never poisons the autosave:
    // the payload stays JSON-clean (the fixture's assertJsonClean would
    // refuse the call otherwise).
    fireEvent.change(body, { target: { value: '{"threadId": ' } });
    expect(slot.getByText(/not valid JSON/)).toBeDefined();

    // A valid body lands in the stored blob.
    vi.useFakeTimers();
    try {
      fireEvent.change(body, {
        target: { value: '{"threadId": "@thread_id", "resolution": "done"}' },
      });
      await vi.advanceTimersByTimeAsync(600);
      const stored = store.get("oc_stored");
      const effect = (stored?.constraints as { successSlot: { sideEffects: Array<Record<string, unknown>> } })
        .successSlot.sideEffects[0];
      expect(effect).toMatchObject({
        kind: "pluginRpc",
        pluginId: "lrq",
        method: "markThread",
        input: { threadId: "@thread_id", resolution: "done" },
      });
    } finally {
      vi.useRealTimers();
    }

    slot.lifecycle.unmount();
  });

  it("flushes a pending edit on unmount so the tail of typing is never lost", async () => {
    const panel = await loadPanel();
    const { store, rpc } = makeFixtures();
    const slot = renderSlot(panel, { subPath: "oc_stored" }, { rpc });
    await slot.findByDisplayValue("Sentiment gate");

    fireEvent.change(slot.getByDisplayValue("Sentiment gate"), {
      target: { value: "flushed name" },
    });
    // Unmount right away — the debounced save has NOT fired yet — so the
    // unmount flush must be what lands the tail of the user's typing.
    act(() => {
      slot.lifecycle.unmount();
    });
    await waitFor(
      () => {
        expect(store.get("oc_stored")?.name).toBe("flushed name");
      },
      { timeout: 5000 },
    );
  });
});