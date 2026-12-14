// server.test.ts — the LRQ server against the fake plugin host: save/list/
// delete, park FIFO, top-pool parking, shift out, move into the top pool,
// the CLI's mark resolutions, the rosters, and the sweep's pruning.

import { beforeEach, describe, expect, it } from "vitest";
import { createFakePluginHost, makeMessageDispatchHookContext, makeQueueEntry, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import plugin from "./server.js";
import type { rpcContract } from "./contract.js";

type Contract = typeof rpcContract;
type Output<M extends keyof Contract> = ReturnType<Contract[M]["output"]["parse"]>;

/** The fake host's callRpc, validated against the contract's output schemas. */
function rpc<M extends keyof Contract>(host: Host, method: M, input: unknown): Promise<Output<M>> {
  return host.harness.behavior.callRpc(method, input) as Promise<Output<M>>;
}

interface FakeThread {
  id: string;
  title: string | null;
  status: string;
  metadata: Record<string, unknown> | null;
}

function makeHost(threads: FakeThread[] = []) {
  const store = new Map<string, FakeThread>(threads.map((thread) => [thread.id, thread]));
  const queued = new Map<string, Array<Record<string, unknown>>>();
  const sent: Array<{ threadId?: string; model?: string; input?: unknown }> = [];
  const outcomeRuns: Array<{ id?: string; threadId?: string; cause?: string }> = [];
  /** Thread-attached outcome ids (the Outcomes plugin's attachment store). */
  const attachments = new Map<string, string[]>();
  /** Outcome id → trigger rules (the Outcomes library's definitions). */
  const outcomeTriggers = new Map<string, Array<Record<string, unknown>>>([
    ["oc_1", [{ kind: "modelStopped" }]],
  ]);
  /** Persona id → attached outcome ids (the Personas plugin's binding). */
  const personaOutcomes = new Map<string, string[]>([]);
  /** When armed, the outcomes `execute` RPC blocks until released. */
  let outcomeGateArmed = false;
  let releaseOutcomeGate: (() => void) | null = null;
  const waitForOutcomeGate = () =>
    new Promise<void>((resolve) => {
      releaseOutcomeGate = resolve;
    });
  const { bb, harness } = createFakePluginHost({
    pluginId: "lrq",
    sdk: {
      threads: {
        get: async ({ threadId }: { threadId: string }) => {
          const thread = store.get(threadId);
          if (thread === undefined) throw new Error(`thread_not_found: ${threadId}`);
          return makeThreadResponse({
            id: thread.id,
            title: thread.title,
            status: thread.status as never,
          });
        },
        list: async () => [...store.values()].map((thread) => ({ id: thread.id })),
        getPluginMetadata: async ({ threadId }: { threadId: string }) =>
          store.get(threadId)?.metadata ?? null,
        updatePluginMetadata: async ({
          threadId,
          set,
          remove,
        }: {
          threadId: string;
          set?: Record<string, unknown>;
          remove?: string[];
        }) => {
          const thread = store.get(threadId);
          if (thread === undefined) throw new Error(`thread_not_found: ${threadId}`);
          const metadata = { ...(thread.metadata ?? {}) };
          for (const key of remove ?? []) delete metadata[key];
          Object.assign(metadata, set ?? {});
          thread.metadata = metadata;
          return metadata;
        },
        update: async () => ({}),
        stop: async () => ({}),
        send: async (args: { threadId?: string; model?: string; input?: unknown }) => {
          sent.push(args);
          return {};
        },
        markUnread: async () => ({}),
        queuedMessages: {
          list: async ({ threadId }: { threadId: string }) => queued.get(threadId) ?? [],
        },
        experimental_listPluginMetadata: async ({ threadIds }: { threadIds: readonly string[] }) => ({
          threads: threadIds
            .map((threadId) => ({ threadId, metadata: store.get(threadId)?.metadata ?? null }))
            .filter((row) => row.metadata !== null),
        }),
      },
      providers: {
        list: async () => [
          { id: "codex", displayName: "Codex", available: true },
          { id: "gone", displayName: "Gone", available: false },
        ],
        models: async () => ({
          models: [
            {
              id: "m1",
              model: "gpt-5",
              displayName: "GPT-5",
              isDefault: true,
              defaultReasoningEffort: "medium",
              description: "",
              reasoningDiscovery: "unknown",
            },
          ],
          modelLoadError: null,
        }),
      },
      plugins: {
        callRpc: async ({ pluginId, method, input }: { pluginId: string; method: string; input?: unknown }) => {
          if (pluginId === "outcomes" && method === "runnableOutcomes") {
            return { outcomes: [{ id: "oc_1", name: "Judge", icon: "Target" }] };
          }
          if (pluginId === "outcomes" && method === "listAttachments") {
            const threadId = (input as { threadId?: string } | undefined)?.threadId;
            return {
              attachments: [...attachments.entries()]
                .filter(([id]) => threadId === undefined || id === threadId)
                .map(([threadIdKey, outcomeIds]) => ({ threadId: threadIdKey, outcomeIds })),
            };
          }
          if (pluginId === "outcomes" && method === "listOutcomes") {
            return {
              outcomes: [...outcomeTriggers.entries()].map(([id, triggers]) => ({ id, triggers })),
            };
          }
          if (pluginId === "outcomes" && method === "execute") {
            outcomeRuns.push((input ?? {}) as { id?: string; threadId?: string; cause?: string });
            if (outcomeGateArmed) await waitForOutcomeGate();
            return { run: { id: "run_1", status: "success", slotLabel: "done" } };
          }
          if (pluginId === "personas" && method === "listPersonas") {
            return {
              personas: [{ id: "per_1", name: "Worker", emoji: "🤖", outcomeIds: personaOutcomes.get("per_1") ?? [] }],
            };
          }
          throw new Error(`plugin_not_found: ${pluginId}`);
        },
      },
    },
  });
  return {
    bb,
    harness,
    store,
    queued,
    sent,
    outcomeRuns,
    attachments,
    outcomeTriggers,
    personaOutcomes,
    setOutcomeGate: (armed: boolean) => {
      outcomeGateArmed = armed;
      if (!armed) {
        releaseOutcomeGate?.();
        releaseOutcomeGate = null;
      }
    },
  };
}

/**
 * Let every pending microtask/timeout flush, so fire-and-forget server
 * work (the park's `void scheduleStart(...)`) lands before assertions.
 */
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

async function load() {
  const host = makeHost([
    { id: "th_a", title: "Alpha", status: "idle", metadata: null },
    { id: "th_b", title: "Beta", status: "idle", metadata: null },
  ]);
  await plugin(host.bb);
  return host;
}

type Host = Awaited<ReturnType<typeof load>>;

async function saveLrq(host: Host, overrides: Record<string, unknown> = {}) {
  const saved = await rpc(host, "saveLrq", {
    lrq: {
      name: "Nightly",
      resource: { providerId: "codex", model: "gpt-5" },
      ...overrides,
    },
  });
  return saved.lrq;
}

describe("the LRQ server", () => {
  let host: Host;

  beforeEach(async () => {
    host = await load();
  });

  it("saves, lists, and deletes an LRQ", async () => {
    const lrq = await saveLrq(host);
    expect(lrq.name).toBe("Nightly");
    expect(lrq.topPoolSize).toBe(1);

    const list = await rpc(host, "listLrqs", null);
    expect(list.lrqs).toHaveLength(1);

    const deleted = await rpc(host, "deleteLrq", { id: lrq.id });
    expect(deleted.deleted).toBe(true);
    expect((await rpc(host, "listLrqs", null)).lrqs).toHaveLength(0);
  });

  it("rejects an LRQ without a resource", async () => {
    await expect(
      rpc(host, "saveLrq", {
        lrq: { name: "Bad", resource: { providerId: "", model: "" } },
      }),
    ).rejects.toThrow(/provider/i);
  });

  it("parks a thread FIFO and reports its queue position", async () => {
    const lrq = await saveLrq(host);
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_b" });

    const first = await rpc(host, "queueStatus", { threadId: "th_a" });
    expect(first.position).toBe("top-pool");
    expect(first.index).toBe(0);
    const second = await rpc(host, "queueStatus", { threadId: "th_b" });
    expect(second.position).toBe("queued");
    expect(second.index).toBe(1);

    const list = await rpc(host, "listLrqs", null);
    expect(list.lrqs[0]?.queued.map((entry) => entry.threadId)).toEqual(["th_a", "th_b"]);
  });

  it("parks at the head with top: true", async () => {
    const lrq = await saveLrq(host);
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_b", top: true });
    const head = await rpc(host, "queueStatus", { threadId: "th_b" });
    const tail = await rpc(host, "queueStatus", { threadId: "th_a" });
    expect(head.index).toBeLessThan(tail.index ?? 0);
    expect(head.position).toBe("top-pool");
  });

  it("reports batched assignments with live queue position and top-pool state", async () => {
    const lrq = await saveLrq(host, { topPoolSize: 1 });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_b" });
    await host.harness.behavior.runCli(["mark", "th_b", "--resolution", "done"]);

    const read = await rpc(host, "threadAssignments", { threadIds: ["th_a", "th_b"] });
    const byThread = new Map(read.assignments.map((row) => [row.threadId, row]));
    expect(byThread.get("th_a")).toMatchObject({
      lrqId: lrq.id,
      position: 0,
      inTopPool: true,
      lrqName: "Nightly",
      lrqColor: lrq.color,
      topPoolSize: 1,
      resolution: null,
    });
    expect(byThread.get("th_b")).toMatchObject({
      position: 1,
      inTopPool: false,
      resolution: "done",
    });

    // An unparked thread carries no assignment.
    const unparked = await rpc(host, "threadAssignments", { threadIds: ["th_c"] });
    expect(unparked.assignments).toHaveLength(0);
  });

  it("shifts a thread out", async () => {
    const lrq = await saveLrq(host);
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    const removed = await rpc(host, "shiftOut", { threadId: "th_a" });
    expect(removed.removed).toBe(true);
    const status = await rpc(host, "queueStatus", { threadId: "th_a" });
    expect(status.position).toBe("none");
    expect((await rpc(host, "shiftOut", { threadId: "th_a" })).removed).toBe(false);
  });

  it("moves a parked thread into the top pool", async () => {
    const lrq = await saveLrq(host, { topPoolSize: 1 });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_b" });
    const moved = await rpc(host, "moveIntoTopPool", { threadId: "th_b" });
    expect(moved.moved).toBe(true);
    expect(moved.index).toBe(0);
    const status = await rpc(host, "queueStatus", { threadId: "th_b" });
    expect(status.position).toBe("top-pool");
  });

  it("deleting an LRQ unparks its threads", async () => {
    const lrq = await saveLrq(host);
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await rpc(host, "deleteLrq", { id: lrq.id });
    const status = await rpc(host, "queueStatus", { threadId: "th_a" });
    expect(status.position).toBe("none");
  });

  it("resolves a thread through the CLI's mark command", async () => {
    const lrq = await saveLrq(host);
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    const done = await host.harness.behavior.runCli([
      "mark",
      "th_a",
      "--resolution",
      "done",
      "--message",
      "ship it",
    ]);
    expect(done.exitCode).toBe(0);
    const status = await rpc(host, "queueStatus", { threadId: "th_a" });
    expect(status.position).toBe("done");
    expect(host.store.get("th_a")?.metadata?.["lrq"]).toMatchObject({ resolution: "done" });
  });

  it("the CLI lists, pushes, shifts, and reports status", async () => {
    const lrq = await saveLrq(host);
    const pushed = await host.harness.behavior.runCli([
      "push",
      "th_a",
      "--lrq",
      lrq.id,
    ]);
    expect(pushed.exitCode).toBe(0);
    const status = await host.harness.behavior.runCli(["status", "th_a", "--json"]);
    expect(status.exitCode).toBe(0);
    const parsed = JSON.parse(status.stdout) as { position: string };
    expect(parsed.position).toBe("top-pool");
    const list = await host.harness.behavior.runCli(["list"]);
    expect(list.stdout).toContain("Nightly");
    const shifted = await host.harness.behavior.runCli(["shift", "th_a"]);
    expect(shifted.exitCode).toBe(0);
    expect(shifted.stdout).toContain("Shifted");
  });

  it("offers the resource, outcome, and persona rosters", async () => {
    const resources = await rpc(host, "agentOptions", null);
    expect(resources.options).toHaveLength(1);
    expect(resources.options[0]).toMatchObject({ providerId: "codex", model: "gpt-5" });
    const outcomes = await rpc(host, "outcomeOptions", null);
    expect(outcomes.outcomes).toHaveLength(1);
    const personas = await rpc(host, "personaOptions", null);
    expect(personas.personas).toHaveLength(1);
  });

  it("reports dependency status", async () => {
    const status = await rpc(host, "status", null);
    expect(status.outcomesAvailable).toBe(true);
    expect(status.personasAvailable).toBe(true);
    expect(status.lrqCount).toBe(0);
  });

  it("the sweep prunes vanished threads", async () => {
    const lrq = await saveLrq(host);
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_b" });
    host.store.delete("th_a");
    await host.harness.behavior.runSchedule("lrq-sweep");
    const list = await rpc(host, "listLrqs", null);
    expect(list.lrqs[0]?.queued).toHaveLength(1);
    expect(list.lrqs[0]?.queued[0]?.threadId).toBe("th_b");
  });

  it("the start nudge carries the LRQ's model", async () => {
    const lrq = await saveLrq(host);
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await settle(); // the park's start nudge runs behind a floating promise
    const nudge = host.sent.find((send) => send.threadId === "th_a");
    expect(nudge).toBeDefined();
    expect(nudge?.model).toBe("gpt-5");
    expect(JSON.stringify(nudge?.input)).toContain("entered the top pool");
  });

  it("the dispatch hook holds a non-top-pool thread's rows", async () => {
    const lrq = await saveLrq(host);
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_b" });
    const hook = host.harness.inspection.registrations["hooks"]["message.dispatch"];
    expect(hook).not.toBeNull();
    const held = hook?.(makeMessageDispatchHookContext({ thread: makeThreadResponse({ id: "th_b" }) }));
    expect(held).toMatchObject({ action: "wait" });
    const top = hook?.(makeMessageDispatchHookContext({ thread: makeThreadResponse({ id: "th_a" }) }));
    expect(top).toMatchObject({ action: "proceed" });
  });

  it("the dispatch hook holds a queued row on a thread already running", async () => {
    const lrq = await saveLrq(host);
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await host.harness.behavior.emitThreadEvent("thread.active", {
      thread: makeThreadResponse({ id: "th_a" }),
    });
    const hook = host.harness.inspection.registrations.hooks["message.dispatch"];
    expect(hook).not.toBeNull();
    const held = hook?.(makeMessageDispatchHookContext({ thread: makeThreadResponse({ id: "th_a" }) }));
    expect(held).toMatchObject({ action: "wait" });
    // The thread goes idle: its own turn is over, so the row may go.
    await host.harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "th_a" }),
      lastAssistantText: null,
    });
    const released = hook?.(makeMessageDispatchHookContext({ thread: makeThreadResponse({ id: "th_a" }) }));
    expect(released).toMatchObject({ action: "proceed" });
  });

  it("a queued row counts as work: the scheduler will not nudge over it", async () => {
    const lrq = await saveLrq(host);
    // One row is already waiting before the thread parks: parkThread's own
    // count refresh sees it, so no start nudge fires over the queued work.
    host.queued.set("th_a", [makeQueueEntry({ threadId: "th_a" })] as never);
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    const nudges = host.sent.filter((send) => send.threadId === "th_a");
    expect(nudges).toHaveLength(0);
  });

  it("an armed pending park parks the next thread created in the project", async () => {
    const lrq = await saveLrq(host);
    host.store.set("th_new", { id: "th_new", title: "New", status: "idle", metadata: null });
    const armed = await rpc(host, "armPendingPark", { projectId: "project-1", lrqId: lrq.id });
    expect(armed.armed).toBe(true);
    await host.harness.behavior.emitThreadEvent("thread.created", {
      thread: makeThreadResponse({ id: "th_new", projectId: "project-1", createdAt: Date.now() }),
    });
    // The park runs behind the event handler; give it a beat to land.
    await new Promise((resolve) => setTimeout(resolve, 25));
    const status = await rpc(host, "queueStatus", { threadId: "th_new" });
    expect(status.position).toBe("top-pool");
  });

  // — The lrq-changed channel covers every state change readers hold —
  //
  // Spools' Group By LRQ (and the composer badge) repaint on the channel;
  // a write path that forgot to announce would leave those readers stale
  // until the next navigation. These pin the announce to the paths that
  // change state WITHOUT going through the queue-state refresh.

  it("saves and deletes announce on the lrq-changed channel", async () => {
    const lrq = await saveLrq(host);
    expect(
      host.harness.inspection.realtimeSignals.some(
        (signal) => signal.channel === "lrq-changed",
      ),
    ).toBe(true);

    host.harness.inspection.realtimeSignals.length = 0;
    const deleted = await rpc(host, "deleteLrq", { id: lrq.id });
    expect(deleted.deleted).toBe(true);
    expect(
      host.harness.inspection.realtimeSignals.some(
        (signal) => signal.channel === "lrq-changed",
      ),
    ).toBe(true);
  });

  it("the sweep announces even when nothing moved", async () => {
    await saveLrq(host);
    await rpc(host, "pushOnto", { lrqId: (await rpc(host, "listLrqs", null)).lrqs[0]!.lrq.id, threadId: "th_a" });
    host.harness.inspection.realtimeSignals.length = 0;
    await host.harness.behavior.runSchedule("lrq-sweep");
    // A no-op sweep still announces: readers reconcile against the
    // authoritative queue state on every pass, not just on visible changes.
    expect(
      host.harness.inspection.realtimeSignals.some(
        (signal) => signal.channel === "lrq-changed",
      ),
    ).toBe(true);
  });

  it("a thread going idle announces (the scheduler may start the next)", async () => {
    const lrq = await saveLrq(host);
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_b" });
    host.harness.inspection.realtimeSignals.length = 0;
    await host.harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "th_b" }),
      lastAssistantText: null,
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(
      host.harness.inspection.realtimeSignals.some(
        (signal) => signal.channel === "lrq-changed",
      ),
    ).toBe(true);
  });

  // — Turn-end outcome run: the LRQ judges a parked thread the moment its
  // turn ends, on top of the interval poll — so the queue never loops start
  // nudges against a thread with no work left. —

  it("a top-pool thread going idle runs the LRQ's Outcome at turn end", async () => {
    const lrq = await saveLrq(host, { outcomeId: "oc_1" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    host.outcomeRuns.length = 0; // drop the poll the park may have kicked
    await host.harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "th_a" }),
      lastAssistantText: null,
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(
      host.outcomeRuns.some(
        (run) => run.threadId === "th_a" && run.cause === "lrq turn-end" && run.id === "oc_1",
      ),
    ).toBe(true);
  });

  it("a queued (non-top-pool) thread going idle does not trigger the turn-end run", async () => {
    const lrq = await saveLrq(host, { outcomeId: "oc_1" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_b" });
    host.outcomeRuns.length = 0;
    await host.harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "th_b" }),
      lastAssistantText: null,
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(host.outcomeRuns).toHaveLength(0);
  });

  it("an LRQ without an Outcome does not run anything at turn end", async () => {
    await saveLrq(host);
    await rpc(host, "pushOnto", { lrqId: "", threadId: "th_a" }).catch(() => undefined);
    const lrq = (await rpc(host, "listLrqs", null)).lrqs[0]!;
    await rpc(host, "pushOnto", { lrqId: lrq.lrq.id, threadId: "th_a" });
    host.outcomeRuns.length = 0;
    await host.harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "th_a" }),
      lastAssistantText: null,
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(host.outcomeRuns).toHaveLength(0);
  });

  // — The churn guard: the queue never restarts a thread over an Outcome
  // run it started itself, and never repeats a nudge whose turn or
  // resolution has not landed yet. —

  it("never nudges a top-pool thread the outcome just marked done", async () => {
    const lrq = await saveLrq(host, { outcomeId: "oc_1" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await settle(); // the park's async start nudge lands first
    await host.harness.behavior.runCli(["mark", "th_a", "--resolution", "done"]);
    host.sent.length = 0;
    await host.harness.behavior.runSchedule("lrq-sweep");
    expect(host.sent.filter((send) => send.threadId === "th_a")).toHaveLength(0);
  });

  it("holds the start nudge while an Outcome run is in flight", async () => {
    const lrq = await saveLrq(host, { outcomeId: "oc_1", topPoolSize: 1 });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await host.harness.behavior.runCli(["mark", "th_a", "--resolution", "keep"]);
    host.sent.length = 0;

    // A blocked interval poll: the LRQ's run state flips to running.
    host.setOutcomeGate(true);
    const poll = host.harness.behavior.runSchedule("lrq-sweep");
    await settle();

    // Mid-poll: idle and nothing queued, but the run is in flight — no nudge.
    await host.harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "th_a" }),
      lastAssistantText: null,
    });
    await settle();
    expect(host.sent.filter((send) => send.threadId === "th_a")).toHaveLength(0);

    // The run lands: the scheduler re-asks right after it ends, and the
    // suppression window has not expired, so the nudge stays held.
    host.setOutcomeGate(false);
    await poll;
    await settle();
    expect(host.sent.filter((send) => send.threadId === "th_a")).toHaveLength(0);
    host.setOutcomeGate(false);
  });

  it("does not repeat the same start nudge twice", async () => {
    const lrq = await saveLrq(host);
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await settle();
    expect(host.sent.filter((send) => send.threadId === "th_a")).toHaveLength(1);
    // The thread stays idle (no queued rows, no active turn): sweeps re-ask
    // the scheduler, but the suppression window holds the repeat nudge.
    await host.harness.behavior.runSchedule("lrq-sweep");
    await host.harness.behavior.runSchedule("lrq-sweep");
    expect(host.sent.filter((send) => send.threadId === "th_a")).toHaveLength(1);
  });

  // — The per-thread Outcome override: a thread's own attached Outcomes
  // (direct, or through the persona it runs as) disable the LRQ's assigned
  // Outcome on that thread whenever they share a trigger rule with it —
  // the thread's armed triggers judge it instead of the queue's poll. —

  it("the LRQ outcome yields at turn end when a directly attached outcome overlaps", async () => {
    const lrq = await saveLrq(host, { outcomeId: "oc_1" }); // modelStopped
    host.outcomeTriggers.set("oc_2", [{ kind: "modelStopped" }]);
    host.attachments.set("th_a", ["oc_2"]);
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    host.outcomeRuns.length = 0;
    await host.harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "th_a" }),
      lastAssistantText: null,
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(host.outcomeRuns).toHaveLength(0);
  });

  it("the LRQ outcome still runs when the attached outcome shares no trigger", async () => {
    const lrq = await saveLrq(host, { outcomeId: "oc_1" }); // modelStopped
    host.outcomeTriggers.set("oc_2", [{ kind: "stringMatch", strings: ["ship it"] }]);
    host.attachments.set("th_a", ["oc_2"]);
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    host.outcomeRuns.length = 0;
    await host.harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "th_a" }),
      lastAssistantText: null,
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(
      host.outcomeRuns.some(
        (run) => run.threadId === "th_a" && run.cause === "lrq turn-end" && run.id === "oc_1",
      ),
    ).toBe(true);
  });

  it("a persona's attached outcomes also disable the LRQ outcome on overlap", async () => {
    const lrq = await saveLrq(host, { outcomeId: "oc_1", personaId: "per_1" });
    host.outcomeTriggers.set("oc_2", [{ kind: "contextWindow", percent: 90 }]);
    host.personaOutcomes.set("per_1", ["oc_2"]);
    host.outcomeTriggers.set("oc_1", [{ kind: "contextWindow", percent: 80 }]);
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    host.outcomeRuns.length = 0;
    await host.harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "th_a" }),
      lastAssistantText: null,
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(host.outcomeRuns).toHaveLength(0);
  });

  it("the LRQ outcome yields in the interval poll for overridden threads only", async () => {
    const lrq = await saveLrq(host, { outcomeId: "oc_1", topPoolSize: 2 }); // modelStopped
    host.outcomeTriggers.set("oc_2", [{ kind: "modelStopped" }]);
    host.attachments.set("th_a", ["oc_2"]);
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_b" });
    // The interval poll is due one minute after the LRQ was saved (its
    // run state starts with lastRunAt = 0 only after the first poll; a
    // fresh LRQ's state is { lastRunAt: null, running: false }, and the
    // due check reads lastRunAt ?? 0 — so the poll is due immediately).
    host.outcomeRuns.length = 0;
    await host.harness.behavior.runSchedule("lrq-sweep");
    await new Promise((resolve) => setTimeout(resolve, 25));
    // th_a is overridden (its attached outcome shares modelStopped): the
    // poll skips it; th_b keeps the LRQ's outcome.
    expect(host.outcomeRuns.every((run) => run.threadId !== "th_a")).toBe(true);
    expect(host.outcomeRuns.some((run) => run.threadId === "th_b" && run.id === "oc_1")).toBe(true);
  });

  it("the sweep records the override notes and the CLI reads them", async () => {
    const lrq = await saveLrq(host, { outcomeId: "oc_1" }); // modelStopped
    host.outcomeTriggers.set("oc_2", [{ kind: "modelStopped" }]);
    host.attachments.set("th_a", ["oc_2"]);
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await host.harness.behavior.runSchedule("lrq-sweep");
    const list = await rpc(host, "listLrqs", null);
    expect(list.lrqs[0]?.overrides).toEqual([
      { threadId: "th_a", outcomeIds: ["oc_2"], sharedTriggerKinds: ["modelStopped"] },
    ]);
    const cli = await host.harness.behavior.runCli(["overrides", lrq.id]);
    expect(cli.exitCode).toBe(0);
    expect(cli.stdout).toContain("th_a");
    expect(cli.stdout).toContain("modelStopped");
  });

  it("the override notes clear when the attachment goes away", async () => {
    const lrq = await saveLrq(host, { outcomeId: "oc_1" });
    host.outcomeTriggers.set("oc_2", [{ kind: "modelStopped" }]);
    host.attachments.set("th_a", ["oc_2"]);
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await host.harness.behavior.runSchedule("lrq-sweep");
    expect((await rpc(host, "listLrqs", null)).lrqs[0]?.overrides).toHaveLength(1);
    host.attachments.delete("th_a");
    await host.harness.behavior.runSchedule("lrq-sweep");
    expect((await rpc(host, "listLrqs", null)).lrqs[0]?.overrides).toHaveLength(0);
  });
});