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
  /** Set to make the thread archived (the sweep must unpark it). */
  archivedAt?: number | null;
  /** Set to give the thread a retryable failed turn. */
  failedTurn?: { inputAccepted: boolean; retryQueued: boolean; turnRequestId: string } | null;
}

function makeHost(threads: FakeThread[] = []) {
  const store = new Map<string, FakeThread>(threads.map((thread) => [thread.id, thread]));
  const queued = new Map<string, Array<Record<string, unknown>>>();
  const sent: Array<{ threadId?: string; model?: string; input?: unknown }> = [];
  /** The threads the plugin asked core to stop (the park's entry halt). */
  const stops: string[] = [];
  /** The failed turns the plugin asked core to re-submit. */
  const retries: Array<{ threadId?: string; reason?: string }> = [];
  const outcomeRuns: Array<{ id?: string; threadId?: string; cause?: string }> = [];
  /** Completed run records the Outcomes library reports (runId → row). */
  const outcomeRunsStore = new Map<string, { threadId: string | null; startedAt: number }>();
  /** Thread-attached outcome ids (the Outcomes plugin's attachment store). */
  const attachments = new Map<string, string[]>();
  /** Outcome id → trigger rules (the Outcomes library's definitions). */
  const outcomeTriggers = new Map<string, Array<Record<string, unknown>>>([
    ["oc_1", [{ kind: "modelStopped" }]],
  ]);
  /** Persona id → attached outcome ids (the Personas plugin's binding). */
  const personaOutcomes = new Map<string, string[]>([]);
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
            archivedAt: thread.archivedAt ?? null,
            failedTurn: (thread.failedTurn ?? null) as never,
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
        stop: async (args: { threadId?: string }) => {
          stops.push(args.threadId ?? "");
          return {};
        },
        retry: async (args: { threadId?: string; reason?: string }) => {
          retries.push(args);
          return {};
        },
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
            return { run: { id: "run_1", status: "success", slotLabel: "done" } };
          }
          if (pluginId === "outcomes" && method === "attachOutcome") {
            const ids = attachments.get((input as { threadId: string }).threadId) ?? [];
            const outcomeId = (input as { outcomeId: string }).outcomeId;
            if (!ids.includes(outcomeId)) attachments.set((input as { threadId: string }).threadId, [...ids, outcomeId]);
            return { attached: true };
          }
          if (pluginId === "outcomes" && method === "detachOutcome") {
            const threadId = (input as { threadId: string }).threadId;
            const outcomeId = (input as { outcomeId: string }).outcomeId;
            const ids = attachments.get(threadId) ?? [];
            const next = ids.filter((id) => id !== outcomeId);
            if (next.length === 0) attachments.delete(threadId);
            else attachments.set(threadId, next);
            return { attached: false };
          }
          if (pluginId === "outcomes" && method === "listRuns") {
            const outcomeId = (input as { outcomeId?: string } | undefined)?.outcomeId;
            void outcomeId;
            return {
              runs: [...outcomeRunsStore.entries()].map(([id, row]) => ({ id, ...row })),
            };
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
    stops,
    retries,
    outcomeRuns,
    outcomeRunsStore,
    attachments,
    outcomeTriggers,
    personaOutcomes,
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

  it("the sweep unparks an archived thread (a parked head must not jam the queue)", async () => {
    const lrq = await saveLrq(host);
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_b" });
    await settle(); // the head's start nudge lands
    host.store.get("th_a")!.archivedAt = Date.now();
    await host.harness.behavior.runSchedule("lrq-sweep");
    const list = await rpc(host, "listLrqs", null);
    expect(list.lrqs[0]?.queued).toHaveLength(1);
    expect(list.lrqs[0]?.queued[0]?.threadId).toBe("th_b");
    // The Outcome the LRQ attached to the head detaches with the park.
    expect(host.attachments.get("th_a")).toBeUndefined();
    // The queue moves on: the same sweep's scheduler nudges the promoted
    // thread instead of the archived head it just unparked.
    expect(host.sent.some((send) => send.threadId === "th_b")).toBe(true);
  });

  it("the scheduler never nudges an archived head between sweeps", async () => {
    const lrq = await saveLrq(host);
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await settle();
    host.sent.length = 0;
    host.store.get("th_a")!.archivedAt = Date.now();
    // An idle event on the archived head (it can still emit one while parked)
    // re-asks the scheduler: the thread is archived, so no nudge may go to it.
    await host.harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "th_a", archivedAt: Date.now() }),
      lastAssistantText: null,
    });
    await settle();
    expect(host.sent.some((send) => send.threadId === "th_a")).toBe(false);
  });

  it("parking an archived thread fails legibly", async () => {
    const lrq = await saveLrq(host);
    host.store.get("th_a")!.archivedAt = Date.now();
    await expect(rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" })).rejects.toThrow(
      /archived/,
    );
    const list = await rpc(host, "listLrqs", null);
    expect(list.lrqs[0]?.queued).toHaveLength(0);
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

  it("the pending park does not halt the fresh thread's spawn turn", async () => {
    const lrq = await saveLrq(host);
    host.store.set("th_new", { id: "th_new", title: "New", status: "idle", metadata: null });
    await rpc(host, "armPendingPark", { projectId: "project-1", lrqId: lrq.id });
    await host.harness.behavior.emitThreadEvent("thread.created", {
      thread: makeThreadResponse({ id: "th_new", projectId: "project-1", createdAt: Date.now() }),
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    // The in-flight spawn turn IS the queued work: halting it kills the
    // spawn and fires every Outcome attached to the thread on the idle.
    expect(host.stops).not.toContain("th_new");
  });

  it("an explicit push onto an LRQ still halts the thread's in-flight turn", async () => {
    const lrq = await saveLrq(host);
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    expect(host.stops).toContain("th_a");
    // The spawn-continuity park opts out of the halt explicitly.
    host.stops.length = 0;
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_b", halt: false });
    expect(host.stops).not.toContain("th_b");
  });

  it("blocking a thread demotes it to the BACK of its queue", async () => {
    const lrq = await saveLrq(host, { topPoolSize: 2 });
    host.store.set("th_c", { id: "th_c", title: "Gamma", status: "idle", metadata: null });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_b" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_c" });
    await host.harness.behavior.runCli(["block", "th_a"]);
    const list = await rpc(host, "listLrqs", null);
    const ids = list.lrqs[0]?.queued.map((row) => row.threadId);
    // The blocked head sinks to the bottom: b and c fill the pool of 2.
    expect(ids).toEqual(["th_b", "th_c", "th_a"]);
  });

  it("marking a thread done demotes it to the BACK and promotes the next", async () => {
    const lrq = await saveLrq(host);
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_b" });
    await host.harness.behavior.runCli(["mark", "th_a", "--resolution", "done"]);
    const list = await rpc(host, "listLrqs", null);
    const rows = list.lrqs[0]?.queued ?? [];
    // The resolved head sinks to the bottom, wearing its resolution; the
    // queue behind it promotes into the vacated pool slot.
    expect(rows.map((row) => row.threadId)).toEqual(["th_b", "th_a"]);
    expect(rows[1]?.resolution).toBe("done");
  });

  it("a resolved head holds no top-pool slot: the queue promotes past it", async () => {
    const lrq = await saveLrq(host);
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_b" });
    await host.harness.behavior.runCli(["mark", "th_a", "--resolution", "done"]);
    // The demoted resolved thread sits below the pool; the scheduler's next
    // pass starts the promoted thread, never the resolved one.
    host.sent.length = 0;
    await host.harness.behavior.runSchedule("lrq-sweep");
    expect(host.sent.some((send) => send.threadId === "th_b")).toBe(true);
    expect(host.sent.some((send) => send.threadId === "th_a")).toBe(false);
  });

  it("a single-thread assignment read reports the true position and pool state", async () => {
    // The chat badge fetches only its own thread: the batch once filtered
    // the queue to the wanted ids first, so a lone below-pool thread looked
    // like head #1 in the top pool.
    const lrq = await saveLrq(host);
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_b" });
    const lone = await rpc(host, "threadAssignments", { threadIds: ["th_b"] });
    expect(lone.assignments[0]?.position).toBe(1);
    expect(lone.assignments[0]?.inTopPool).toBe(false);
  });

  it("a deferred-parked thread whose turn is running below the pool is halted at entry", async () => {
    const lrq = await saveLrq(host);
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    // The fresh thread parks with its spawn turn already active (status
    // active at the read) and lands below the pool of 1: the park stops it.
    host.store.get("th_b")!.status = "active";
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_b", halt: false });
    expect(host.stops.filter((id) => id === "th_b")).toHaveLength(1);
  });

  it("a thread going active below the top pool is halted (the fresh spawn's turn)", async () => {
    const lrq = await saveLrq(host);
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_b", halt: false });
    host.stops.length = 0;
    // The deferred park left the spawn turn provisioning; the turn goes
    // active (input accepted) while the thread sits below the pool.
    host.store.get("th_b")!.status = "active";
    await host.harness.behavior.emitThreadEvent("thread.active", {
      thread: makeThreadResponse({ id: "th_b", status: "active" }),
    });
    await settle();
    expect(host.stops).toContain("th_b");
    // The top-pool thread's own turn is never touched.
    host.stops.length = 0;
    await host.harness.behavior.emitThreadEvent("thread.active", {
      thread: makeThreadResponse({ id: "th_a", status: "active" }),
    });
    await settle();
    expect(host.stops).not.toContain("th_a");
  });

  it("the promotion re-submits a thread's interrupted turn instead of nudging", async () => {
    const lrq = await saveLrq(host);
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_b" });
    // th_b's turn was interrupted by the queue-discipline halt (or a stop):
    // its input was accepted, so the failed turn is retryable. th_a shifts
    // out, th_b promotes into the vacated slot.
    host.store.get("th_b")!.failedTurn = {
      inputAccepted: true,
      retryQueued: false,
      turnRequestId: "creq_1",
    };
    await rpc(host, "shiftOut", { threadId: "th_a" });
    host.sent.length = 0;
    host.retries.length = 0;
    await host.harness.behavior.runSchedule("lrq-sweep");
    expect(host.retries.some((r) => r.threadId === "th_b")).toBe(true);
    // The re-submit IS the start: no nudge on top of it.
    expect(host.sent.some((send) => send.threadId === "th_b")).toBe(false);
  });

  it("a promoted thread without a failed turn takes the ordinary nudge", async () => {
    const lrq = await saveLrq(host);
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_b" });
    await rpc(host, "shiftOut", { threadId: "th_a" });
    host.retries.length = 0;
    host.sent.length = 0;
    await host.harness.behavior.runSchedule("lrq-sweep");
    expect(host.retries).toHaveLength(0);
    expect(host.sent.some((send) => send.threadId === "th_b")).toBe(true);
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

  // — The Outcome attachment: the LRQ's assigned Outcome rides the parked
  // threads through the Outcomes plugin's own attachment store — its own
  // triggers judge them, as with every other use of Outcomes. —

  it("parking a thread attaches the LRQ's Outcome to it", async () => {
    const lrq = await saveLrq(host, { outcomeId: "oc_1" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await settle();
    expect(host.attachments.get("th_a")).toEqual(["oc_1"]);
  });

  it("an LRQ without an Outcome attaches nothing", async () => {
    const lrq = await saveLrq(host);
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await settle();
    expect(host.attachments.has("th_a")).toBe(false);
  });

  it("shifting a thread out detaches the LRQ's Outcome", async () => {
    const lrq = await saveLrq(host, { outcomeId: "oc_1" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await settle();
    expect(host.attachments.get("th_a")).toEqual(["oc_1"]);
    await rpc(host, "shiftOut", { threadId: "th_a" });
    expect(host.attachments.has("th_a")).toBe(false);
  });

  it("a thread's own attachments survive the shift; the LRQ's does not", async () => {
    const lrq = await saveLrq(host, { outcomeId: "oc_1" });
    host.attachments.set("th_a", ["oc_2"]); // attached before the park
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await settle();
    expect(host.attachments.get("th_a")).toEqual(["oc_2", "oc_1"]);
    await rpc(host, "shiftOut", { threadId: "th_a" });
    expect(host.attachments.get("th_a")).toEqual(["oc_2"]);
  });

  it("saving a different Outcome re-arms the pool only", async () => {
    const lrq = await saveLrq(host, { outcomeId: "oc_1" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_b" });
    await settle();
    // The top pool is 1: only the head (th_a) carries the Outcome; the
    // queued th_b carries none.
    expect(host.attachments.get("th_a")).toEqual(["oc_1"]);
    expect(host.attachments.has("th_b")).toBe(false);
    await rpc(host, "saveLrq", { lrq: { ...lrq, outcomeId: "oc_2" } });
    await settle();
    expect(host.attachments.get("th_a")).toEqual(["oc_2"]);
    expect(host.attachments.has("th_b")).toBe(false);
  });

  it("a queued thread below the top pool carries no Outcome", async () => {
    host.store.set("th_c", { id: "th_c", title: "Gamma", status: "idle", metadata: null });
    const lrq = await saveLrq(host, { outcomeId: "oc_1", topPoolSize: 2 });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_b" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_c" });
    await settle();
    expect(host.attachments.get("th_a")).toEqual(["oc_1"]);
    expect(host.attachments.get("th_b")).toEqual(["oc_1"]);
    expect(host.attachments.has("th_c")).toBe(false);
  });

  it("promotion attaches, demotion detaches", async () => {
    const lrq = await saveLrq(host, { outcomeId: "oc_1", topPoolSize: 1 });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_b" });
    await settle();
    expect(host.attachments.get("th_a")).toEqual(["oc_1"]);
    expect(host.attachments.has("th_b")).toBe(false);
    // th_a shifts out: th_b is promoted into the pool and picks the Outcome up.
    await rpc(host, "shiftOut", { threadId: "th_a" });
    await settle();
    expect(host.attachments.get("th_b")).toEqual(["oc_1"]);
    // th_a parks back at the head: th_b is demoted (detached), th_a re-arms.
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a", top: true });
    await settle();
    expect(host.attachments.get("th_a")).toEqual(["oc_1"]);
    expect(host.attachments.has("th_b")).toBe(false);
  });

  it("moving a parked thread to the head swaps the pool attachment", async () => {
    host.store.set("th_c", { id: "th_c", title: "Gamma", status: "idle", metadata: null });
    const lrq = await saveLrq(host, { outcomeId: "oc_1", topPoolSize: 1 });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_b" });
    await settle();
    expect(host.attachments.get("th_a")).toEqual(["oc_1"]);
    expect(host.attachments.has("th_b")).toBe(false);
    // th_b (queued) moves to the head: th_a is demoted (detached), th_b arms.
    await rpc(host, "moveIntoTopPool", { threadId: "th_b" });
    await settle();
    expect(host.attachments.get("th_b")).toEqual(["oc_1"]);
    expect(host.attachments.has("th_a")).toBe(false);
  });

  it("a growing top pool attaches the newly admitted threads", async () => {
    const lrq = await saveLrq(host, { outcomeId: "oc_1", topPoolSize: 1 });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_b" });
    await settle();
    expect(host.attachments.get("th_a")).toEqual(["oc_1"]);
    expect(host.attachments.has("th_b")).toBe(false);
    await rpc(host, "saveLrq", { lrq: { ...lrq, topPoolSize: 2 } });
    await settle();
    expect(host.attachments.get("th_b")).toEqual(["oc_1"]);
  });

  it("deleting the LRQ detaches its Outcome from the unparked threads", async () => {
    const lrq = await saveLrq(host, { outcomeId: "oc_1" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await settle();
    await rpc(host, "deleteLrq", { id: lrq.id });
    expect(host.attachments.has("th_a")).toBe(false);
  });

  // — The churn guard: the queue never restarts a thread right after its
  // Outcome judged it, and never repeats a nudge whose turn or resolution
  // has not landed yet. —

  it("never nudges a top-pool thread the outcome just marked done", async () => {
    const lrq = await saveLrq(host, { outcomeId: "oc_1" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await settle(); // the park's async start nudge lands first
    await host.harness.behavior.runCli(["mark", "th_a", "--resolution", "done"]);
    host.sent.length = 0;
    await host.harness.behavior.runSchedule("lrq-sweep");
    expect(host.sent.filter((send) => send.threadId === "th_a")).toHaveLength(0);
  });

  it("holds the start nudge right after the thread's Outcome ran against it", async () => {
    const lrq = await saveLrq(host, { outcomeId: "oc_1", topPoolSize: 1 });
    // Queued work counts as work: the park itself never sends a nudge, so
    // the only gate input below is the run's recency.
    host.queued.set("th_a", [makeQueueEntry({ threadId: "th_a" })] as never);
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await settle();
    host.sent.length = 0;
    host.queued.set("th_a", [] as never);
    // The Outcomes library reports a run against this thread that just
    // finished: its verdict may still be landing, so the nudge holds.
    host.outcomeRunsStore.set("run_1", { threadId: "th_a", startedAt: Date.now() });
    await host.harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "th_a" }),
      lastAssistantText: null,
    });
    await settle();
    expect(host.sent.filter((send) => send.threadId === "th_a")).toHaveLength(0);
  });

  it("the start nudge recovers once the Outcome run is past the window", async () => {
    const lrq = await saveLrq(host, { outcomeId: "oc_1", topPoolSize: 1 });
    // Queued work counts as work: the park itself never sends a nudge, so
    // the only gate input below is the run's recency.
    host.queued.set("th_a", [makeQueueEntry({ threadId: "th_a" })] as never);
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await settle();
    host.sent.length = 0;
    host.queued.set("th_a", [] as never);
    // The only run against this thread is long past the suppression window.
    host.outcomeRunsStore.set("run_1", {
      threadId: "th_a",
      startedAt: Date.now() - 10 * 60_000,
    });
    await host.harness.behavior.runSchedule("lrq-sweep");
    await settle();
    expect(host.sent.filter((send) => send.threadId === "th_a")).toHaveLength(1);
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

  // — Blocked / inactive: a parked thread set aside pending user activity.
  // It stays parked (it still counts for the bucket), the scheduler skips
  // it, the dispatch hook holds its rows, and unblocking returns it to the
  // BACK of the queue. —

  it("the CLI blocks a parked thread and status reports it", async () => {
    const lrq = await saveLrq(host);
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await settle();
    const blocked = await host.harness.behavior.runCli(["block", "th_a", "--reason", "needs a decision"]);
    expect(blocked.exitCode).toBe(0);
    const status = await rpc(host, "queueStatus", { threadId: "th_a" });
    expect(status.position).toBe("blocked");
    expect(status.blocked).toBe(true);
    // The user's attention is raised: unread + the notice badge.
    const row = host.store.get("th_a")?.metadata ?? {};
    expect(row["notice"]).toMatchObject({ message: expect.stringContaining("needs a decision") });
  });

  // — A blocked thread is INERT until the user intervenes: the LRQ's
  // attached Outcome detaches with it (no Outcome evaluates an inactive
  // thread — blocked and Outcome judgment are orthogonal), and unblocking
  // re-arms the LRQ's CURRENT assignment. —

  it("blocking detaches the LRQ's Outcome; unblocking re-arms it", async () => {
    const lrq = await saveLrq(host, { outcomeId: "oc_1" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await settle();
    expect(host.attachments.get("th_a")).toEqual(["oc_1"]);
    await rpc(host, "blockThread", { threadId: "th_a", reason: "stalled" });
    expect(host.attachments.has("th_a")).toBe(false);
    await rpc(host, "unblockThread", { threadId: "th_a" });
    expect(host.attachments.get("th_a")).toEqual(["oc_1"]);
  });

  it("unblocking re-arms the Outcome the user picked while the thread was blocked", async () => {
    const lrq = await saveLrq(host, { outcomeId: "oc_1" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await settle();
    await rpc(host, "blockThread", { threadId: "th_a", reason: "stalled" });
    expect(host.attachments.has("th_a")).toBe(false);
    // The user swaps the Outcome while the thread is blocked: the blocked
    // thread stays inert — the new Outcome does not arm onto it.
    await rpc(host, "saveLrq", { lrq: { ...lrq, outcomeId: "oc_2" } });
    await settle();
    expect(host.attachments.has("th_a")).toBe(false);
    // Unblocking re-arms the CURRENT assignment.
    await rpc(host, "unblockThread", { threadId: "th_a" });
    expect(host.attachments.get("th_a")).toEqual(["oc_2"]);
  });

  it("re-blocking an already blocked thread re-detaches nothing", async () => {
    const lrq = await saveLrq(host, { outcomeId: "oc_1" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await settle();
    await rpc(host, "blockThread", { threadId: "th_a", reason: "stalled" });
    expect(host.attachments.has("th_a")).toBe(false);
    await rpc(host, "blockThread", { threadId: "th_a", reason: "still stalled" });
    expect(host.attachments.has("th_a")).toBe(false);
  });

  it("an LRQ without an Outcome blocks and unblocks with no attachments", async () => {
    const lrq = await saveLrq(host);
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await settle();
    await rpc(host, "blockThread", { threadId: "th_a", reason: "stalled" });
    expect(host.attachments.has("th_a")).toBe(false);
    await rpc(host, "unblockThread", { threadId: "th_a" });
    expect(host.attachments.has("th_a")).toBe(false);
  });

  it("blocking a thread that is not parked fails legibly", async () => {
    const result = await host.harness.behavior.runCli(["block", "th_a"]).catch((error: unknown) => error as { exitCode?: number });
    expect((result as { exitCode?: number }).exitCode).not.toBe(0);
  });

  it("the dispatch hook holds a blocked thread's rows and the message unblocks it", async () => {
    const lrq = await saveLrq(host);
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_b" });
    await rpc(host, "blockThread", { threadId: "th_a", reason: "stalled" });
    const hook = host.harness.inspection.registrations["hooks"]["message.dispatch"];
    const held = hook?.(makeMessageDispatchHookContext({ thread: makeThreadResponse({ id: "th_a" }) }));
    expect(held).toMatchObject({ action: "wait" });
    expect((held as { reason?: string }).reason).toContain("Blocked");
    // The unblock (the hook's own side path, or the CLI) re-queues at the back.
    const unblocked = await rpc(host, "unblockThread", { threadId: "th_a" });
    expect(unblocked.unblocked).toBe(true);
    await settle();
    const queue = (await rpc(host, "listLrqs", null)).lrqs[0]!.queued;
    expect(queue.map((entry) => entry.threadId)).toEqual(["th_b", "th_a"]);
    const status = await rpc(host, "queueStatus", { threadId: "th_a" });
    expect(status.position).toBe("queued");
    expect(status.blocked).toBe(false);
  });

  it("a blocked thread holds no top-pool slot: the queue flows around it", async () => {
    host.store.set("th_c", { id: "th_c", title: "Gamma", status: "idle", metadata: null });
    const lrq = await saveLrq(host, { topPoolSize: 2 });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_b" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_c" });
    await settle(); // the park's start nudges land for a and b
    host.sent.length = 0;
    await rpc(host, "blockThread", { threadId: "th_a", reason: "stalled" });
    // th_a held a top-pool slot; blocked, it holds none — th_c is promoted.
    const assignments = await rpc(host, "threadAssignments", { threadIds: ["th_a", "th_b", "th_c"] });
    const byThread = new Map(assignments.assignments.map((row) => [row.threadId, row]));
    expect(byThread.get("th_a")?.blocked).toBe(true);
    expect(byThread.get("th_a")?.inTopPool).toBe(false);
    expect(byThread.get("th_c")?.inTopPool).toBe(true);
    // And the queue never nudges a blocked thread, even at the head.
    await host.harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "th_a" }),
      lastAssistantText: null,
    });
    await settle();
    expect(host.sent.filter((send) => send.threadId === "th_a")).toHaveLength(0);
  });

  it("a queue whose every thread is blocked idles until one is unblocked", async () => {
    const lrq = await saveLrq(host, { topPoolSize: 1 });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_b" });
    await settle();
    await rpc(host, "blockThread", { threadId: "th_a", reason: "stalled" });
    await rpc(host, "blockThread", { threadId: "th_b", reason: "stalled" });
    host.sent.length = 0;
    await host.harness.behavior.runSchedule("lrq-sweep");
    await settle();
    expect(host.sent).toHaveLength(0);
    // Unblocking one re-queues it at the back, behind nothing — the queue
    // starts it again.
    await rpc(host, "unblockThread", { threadId: "th_a" });
    await settle();
    expect(host.sent.filter((send) => send.threadId === "th_a")).toHaveLength(1);
  });

  it("marking a blocked thread done or failed clears the blocked state", async () => {
    const lrq = await saveLrq(host);
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await settle();
    await rpc(host, "blockThread", { threadId: "th_a", reason: "stalled" });
    await host.harness.behavior.runCli(["mark", "th_a", "--resolution", "done"]);
    const status = await rpc(host, "queueStatus", { threadId: "th_a" });
    expect(status.position).toBe("done");
    expect(status.blocked).toBe(false);
  });

  it("a top-pool thread asking a question auto-blocks", async () => {
    host.store.set("th_c", { id: "th_c", title: "Gamma", status: "idle", metadata: null });
    const lrq = await saveLrq(host, { topPoolSize: 1 });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_b" });
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_c" });
    await settle();
    await host.harness.behavior.emitThreadEvent("interaction.pending", {
      thread: makeThreadResponse({ id: "th_a" }),
      interaction: { kind: "user_question", payload: { question: "Which database?" } } as never,
    });
    await settle();
    const status = await rpc(host, "queueStatus", { threadId: "th_a" });
    expect(status.position).toBe("blocked");
    expect(status.blocked).toBe(true);
    const row = host.store.get("th_a")?.metadata ?? {};
    expect((row["notice"] as { message?: string } | undefined)?.message).toContain("question");
    // A queued (non-top-pool) thread never runs, so it never auto-blocks.
    // (th_b was PROMOTED when th_a blocked — the queue flows around the
    // blocked head — so the still-queued th_c is the never-ran thread.)
    await host.harness.behavior.emitThreadEvent("interaction.pending", {
      thread: makeThreadResponse({ id: "th_c" }),
      interaction: { kind: "user_question", payload: { question: "Which port?" } } as never,
    });
    await settle();
    expect((await rpc(host, "queueStatus", { threadId: "th_c" })).blocked).toBe(false);
  });

  it("the CLI lists blocked threads with their reason", async () => {
    const lrq = await saveLrq(host);
    await rpc(host, "pushOnto", { lrqId: lrq.id, threadId: "th_a" });
    await settle();
    await rpc(host, "blockThread", { threadId: "th_a", reason: "waiting on specs" });
    const listed = await host.harness.behavior.runCli(["list"]);
    expect(listed.stdout).toContain("BLOCKED");
    expect(listed.stdout).toContain("waiting on specs");
  });
});
