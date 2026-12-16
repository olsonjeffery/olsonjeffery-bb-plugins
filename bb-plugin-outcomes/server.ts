// bb-plugin-outcomes — the Outcomes server: the Outcome library, the
// execution engine's SDK wiring, the trigger system, the RPC contract, and
// the `bb outcomes` CLI.
//
// The library is free-standing persistable data: one rich JSON blob per
// Outcome in the plugin's kv storage. The Basic SystemOne plugin owns the
// decision-model designation and the DMQL question library — this plugin
// adopts both over RPC and never stores credentials of its own.

import { z } from "zod";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { rpcContract } from "./contract.js";
import {
  isJsonObject,
  normalizeOutcome,
  newId,
  OutcomeError,
  type JsonObject,
  type Outcome,
  type OutcomeInput,
} from "./outcomes.js";
import {
  collectInputs,
  executeOutcome,
  runBashCommand,
  type CorpusBlock,
  type EngineDeps,
  type RunRecord,
  type SideEffectResult,
} from "./engine.js";
import {
  AUTO_RUN_SUSPEND_MS,
  AUTO_RUN_WINDOW_MS,
  autoRunGate,
  outcomeHasRuleFor,
  rulesMatchingKind,
  triggerCause,
  TriggerCooldown,
  type TriggerSnapshot,
} from "./triggers.js";
import { buildOutcomesCli } from "./cli.js";

const OUTCOME_KEY = "outcome:";
const RUN_KEY = "run:";
const ATTACH_KEY = "attach:";

/**
 * The Outcome library is free-standing persistable data; the plugin's own
 * SQLite database holds the blobs (outcomes and run records) as JSON rows —
 * a dataset, not kv-sized state.
 */
function createJsonKv(db: import("better-sqlite3").Database) {
  const getStmt = () => db.prepare("SELECT value FROM plugin_kv WHERE key = ?");
  return {
    async get<T>(key: string): Promise<T | null> {
      const row = getStmt().get(key) as { value: string } | undefined;
      return row === undefined ? null : (JSON.parse(row.value) as T);
    },
    async set(key: string, value: unknown): Promise<void> {
      db
        .prepare(
          "INSERT INTO plugin_kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        )
        .run(key, JSON.stringify(value));
    },
    async delete(key: string): Promise<void> {
      db.prepare("DELETE FROM plugin_kv WHERE key = ?").run(key);
    },
    async list(prefix: string): Promise<Array<{ key: string; value: unknown }>> {
      const rows = db
        .prepare("SELECT key, value FROM plugin_kv WHERE key LIKE ? ORDER BY key")
        .all(`${prefix}%`) as Array<{ key: string; value: string }>;
      return rows.map((row) => ({ key: row.key, value: JSON.parse(row.value) }));
    },
  };
}

interface PrEntry {
  number?: unknown;
  title?: unknown;
  state?: unknown;
  url?: unknown;
}

// ---- Loose schemas for the plugins Outcomes depends on ----------------------

const systemoneStatusOutput = z.object({
  enabled: z.boolean(),
  disabledReason: z.string().nullable().optional(),
}).passthrough();

const systemoneDmqlGetOutput = z.object({
  entry: z
    .object({ kind: z.string() })
    .passthrough()
    .nullable(),
  gaps: z.array(z.string()),
}).passthrough();

const systemoneDmqlRunOutput = z.object({
  request: z.record(z.string(), z.unknown()),
  response: z.record(z.string(), z.unknown()),
}).passthrough();

const systemoneDmqlListOutput = z.object({
  entries: z.array(
    z.object({
      uniqueName: z.string(),
      kind: z.string(),
      instruction: z.string(),
      gapNames: z.array(z.string()),
    }).passthrough(),
  ),
}).passthrough();

const docsReadOutput = z.object({ content: z.string().optional() }).passthrough();

const gitDiffOutput = z.object({}).passthrough();

const gitStatusOutput = z.record(z.string(), z.unknown());

const prListOutput = z.record(z.string(), z.unknown());

function entryKindOf(kind: string | undefined): "noul" | "choice" | "score" | null {
  if (kind === "noul") return "noul";
  if (kind === "choice") return "choice";
  if (kind === "score") return "score";
  return null;
}

export default async function plugin(bb: BbPluginApi) {
  bb.log.info("loading");

  const settings = bb.settings.define({
    autoTriggersEnabled: {
      type: "boolean",
      label: "Auto-triggers enabled",
      // Triggers ARE the Outcome system: an attached Outcome whose turn-end /
      // hang / string-match rules never evaluate is a silent no-op (the LRQ
      // integration rides exactly these triggers). Manual-only by default
      // stranded every attachment; opt OUT explicitly instead.
      default: true,
    },
    triggerCooldownMs: {
      type: "number",
      label: "Trigger cooldown (ms)",
      // One evaluation per (thread, outcome) per window. The default covers
      // the common Outcome run length; the auto-run circuit breaker below is
      // the backstop that bounds what the cooldown alone cannot.
      default: 60_000,
    },
    maxAutoRunsPerThread: {
      type: "number",
      label: "Max auto-runs per (thread, Outcome) per 15 minutes",
      // The runaway-loop backstop: an Outcome whose side effects cause the
      // very turn-ends its triggers fire on (a steer that starts a turn, a
      // mark that resolves and re-arms) must not spin forever. When a pair
      // reaches this many auto-runs inside 15 minutes, its auto-triggers are
      // suspended for 30 minutes and the user is noticed once.
      default: 10,
    },
    bashTimeoutMs: {
      type: "number",
      label: "Bash side-effect timeout (ms)",
      default: 60_000,
    },
    bashRetries: {
      type: "number",
      label: "Bash side-effect retries",
      default: 1,
    },
  });

  const readEngineSettings = async () => {
    const values = await settings.get();
    return {
      bashTimeoutMs: typeof values.bashTimeoutMs === "number" ? values.bashTimeoutMs : 60_000,
      bashRetries: typeof values.bashRetries === "number" ? values.bashRetries : 1,
      autoTriggersEnabled: values.autoTriggersEnabled === true,
      triggerCooldownMs:
        typeof values.triggerCooldownMs === "number" && values.triggerCooldownMs >= 1000
          ? values.triggerCooldownMs
          : 60_000,
      maxAutoRunsPerThread:
        typeof values.maxAutoRunsPerThread === "number" && values.maxAutoRunsPerThread >= 1
          ? Math.floor(values.maxAutoRunsPerThread)
          : 10,
    };
  };

  // ---- The Outcome library -------------------------------------------------

  const db = bb.storage.database();
  bb.storage.migrate(db, [
    "CREATE TABLE IF NOT EXISTS plugin_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
  ]);
  const jsonKv = createJsonKv(db);

  const readOutcome = async (id: string): Promise<Outcome | null> => {
    return jsonKv.get<Outcome>(`${OUTCOME_KEY}${id}`);
  };
  const listOutcomes = async (): Promise<Outcome[]> => {
    const rows = await jsonKv.list(OUTCOME_KEY);
    return rows.map((row) => row.value as Outcome).sort((a, b) => a.name.localeCompare(b.name));
  };
  const saveOutcome = async (input: OutcomeInput): Promise<Outcome> => {
    const now = Date.now();
    const existing = await readOutcome(input.id);
    const outcome = normalizeOutcome(input, now, existing?.createdAt);
    await jsonKv.set(`${OUTCOME_KEY}${outcome.id}`, outcome);
    bb.log.info(`saved outcome ${outcome.id} ("${outcome.name}")`);
    return outcome;
  };
  const deleteOutcome = async (id: string): Promise<boolean> => {
    const existing = await readOutcome(id);
    if (existing === null) return false;
    await jsonKv.delete(`${OUTCOME_KEY}${id}`);
    bb.log.info(`deleted outcome ${id}`);
    return true;
  };

  // ---- Outcome↔thread attachments (the armed triggers) ---------------------

  const readAttachments = async (threadId: string): Promise<string[]> => {
    const stored = await jsonKv.get<{ outcomeIds: string[] }>(`${ATTACH_KEY}${threadId}`);
    return stored?.outcomeIds ?? [];
  };
  const listAttachments = async (
    threadId?: string,
  ): Promise<Array<{ threadId: string; outcomeIds: string[] }>> => {
    const rows = await jsonKv.list(ATTACH_KEY);
    const all = rows.map((row) => ({
      threadId: row.key.slice(ATTACH_KEY.length),
      outcomeIds: ((row.value as { outcomeIds?: unknown }).outcomeIds as string[]) ?? [],
    }));
    return threadId === undefined ? all : all.filter((row) => row.threadId === threadId);
  };
  const attachOutcome = async (threadId: string, outcomeId: string): Promise<boolean> => {
    const outcome = await readOutcome(outcomeId);
    if (outcome === null) throw new OutcomeError(`No outcome ${outcomeId}.`, { code: "not_found" });
    const current = await readAttachments(threadId);
    if (!current.includes(outcomeId)) {
      await jsonKv.set(`${ATTACH_KEY}${threadId}`, { outcomeIds: [...current, outcomeId], updatedAt: Date.now() });
      bb.log.info(`attached outcome ${outcomeId} to thread ${threadId}`);
    }
    return true;
  };
  const detachOutcome = async (threadId: string, outcomeId: string): Promise<boolean> => {
    const current = await readAttachments(threadId);
    if (!current.includes(outcomeId)) return false;
    const next = current.filter((id) => id !== outcomeId);
    if (next.length === 0) await jsonKv.delete(`${ATTACH_KEY}${threadId}`);
    else await jsonKv.set(`${ATTACH_KEY}${threadId}`, { outcomeIds: next, updatedAt: Date.now() });
    bb.log.info(`detached outcome ${outcomeId} from thread ${threadId}`);
    return true;
  };

  // ---- The engine's SDK wiring --------------------------------------------

  async function callSystemone<T>(method: string, input: unknown, output: z.ZodType<T>): Promise<T> {
    return bb.sdk.plugins.callRpc({
      pluginId: "basic-systemone",
      method,
      input: input as never,
      outputSchema: output,
    });
  }

  async function threadEnvironment(threadId: string): Promise<string | null> {
    try {
      const thread = await bb.sdk.threads.get({ threadId });
      return thread.environmentId ?? null;
    } catch {
      return null;
    }
  }

  /**
   * The pull request associated with the thread's environment (the GitHub
   * PR Status plugin's read), or null when none is evident — no PR, no
   * environment, or the plugin absent. Number-or-numeric-string tolerated;
   * the title prefix only needs to print.
   */
  async function threadPullRequestNumber(threadId: string): Promise<number | null> {
    try {
      const environmentId = await threadEnvironment(threadId);
      if (environmentId === null) return null;
      const read = await bb.sdk.plugins.callRpc<Record<string, unknown>>({
        pluginId: "bb--github-pr-status",
        method: "pullRequests",
        input: { keys: [environmentId] } as never,
        outputSchema: prListOutput as never,
      });
      const entry = read[environmentId];
      if (!isJsonObject(entry) || !isJsonObject(entry["pullRequest"])) return null;
      const number = (entry["pullRequest"] as Record<string, unknown>)["number"];
      if (typeof number === "number" && Number.isFinite(number)) return number;
      if (typeof number === "string" && /^\d+$/.test(number)) return Number(number);
      return null;
    } catch {
      return null;
    }
  }

  /** Walk the timeline tree, collecting conversation text and tool calls. */
  function walkTimeline(
    rows: readonly unknown[],
    conversation: string[],
    toolCalls: Array<{ toolName: string; args: string; output: string; at: number }>,
    everything: string[],
  ): void {
    for (const row of rows) {
      if (!isJsonObject(row)) continue;
      if (row["kind"] === "conversation" && typeof row["text"] === "string") {
        const role = typeof row["role"] === "string" ? row["role"] : "unknown";
        conversation.push(`${role}: ${row["text"]}`);
        everything.push(row["text"]);
      }
      if (
        row["kind"] === "work" &&
        row["workKind"] === "tool" &&
        typeof row["toolName"] === "string"
      ) {
        toolCalls.push({
          toolName: row["toolName"],
          args: JSON.stringify(row["toolArgs"] ?? {}).slice(0, 2_000),
          output:
            typeof row["output"] === "string" ? row["output"].slice(0, 6_000) : "",
          at: typeof row["createdAt"] === "number" ? row["createdAt"] : 0,
        });
        everything.push(row["toolName"]);
        everything.push(JSON.stringify(row["toolArgs"] ?? {}));
      }
      if (Array.isArray(row["children"])) {
        walkTimeline(row["children"] as unknown[], conversation, toolCalls, everything);
      }
    }
  }

  const deps: EngineDeps = {
    dmqlGet: async (uniqueName) =>
      callSystemone("dmqlGet", { uniqueName }, systemoneDmqlGetOutput),
    dmqlRun: async (input) =>
      callSystemone("dmqlRun", input, systemoneDmqlRunOutput),
    docsRead: async (vaultId, path) => {
      const read = await bb.sdk.plugins.callRpc({
        pluginId: "docs",
        method: "readDocument",
        input: { vaultId, path },
        outputSchema: docsReadOutput,
      });
      return read.content ?? "";
    },
    gitDiff: async (environmentId, mergeBaseBranch) => {
      const target =
        mergeBaseBranch !== undefined
          ? { type: "all", mergeBaseBranch }
          : { type: "uncommitted" };
      const read = await bb.sdk.plugins.callRpc<Record<string, unknown>>({
        pluginId: "bb--git",
        method: "diff",
        input: { environmentId, target } as never,
        outputSchema: gitDiffOutput as never,
      });
      const parts: string[] = [];
      if (typeof read["shortstat"] === "string" && read["shortstat"].trim() !== "") {
        parts.push(read["shortstat"] as string);
      }
      if (typeof read["diff"] === "string" && read["diff"] !== "") {
        parts.push(read["diff"].slice(0, 20_000));
      }
      if (typeof read["error"] === "string") parts.push(`git: ${read["error"]}`);
      return parts.join("\n\n") || "(no source changes)";
    },
    githubContext: async (environmentId) => {
      const parts: string[] = [];
      try {
        const status = await bb.sdk.plugins.callRpc<Record<string, unknown>>({
          pluginId: "bb--git",
          method: "status",
          input: { keys: [environmentId] } as never,
          outputSchema: gitStatusOutput as never,
        });
        const entry = status[environmentId];
        if (isJsonObject(entry) && isJsonObject(entry["workspace"])) {
          const workspace = entry["workspace"] as JsonObject;
          const checkout = workspace["checkout"];
          if (isJsonObject(checkout)) {
            if (typeof checkout["branchName"] === "string") {
              parts.push(`branch: ${checkout["branchName"]}`);
            }
            if (typeof checkout["headSha"] === "string") parts.push(`head: ${checkout["headSha"]}`);
          }
        }
      } catch (cause) {
        bb.log.debug(`git status unavailable for ${environmentId}: ${cause instanceof Error ? cause.message : String(cause)}`);
      }
      try {
        const prs = await bb.sdk.plugins.callRpc<Record<string, unknown>>({
          pluginId: "bb--github-pr-status",
          method: "pullRequests",
          input: { keys: [environmentId] } as never,
          outputSchema: prListOutput as never,
        });
        const entry = prs[environmentId];
        if (isJsonObject(entry) && isJsonObject(entry["pullRequest"])) {
          const pr = entry["pullRequest"] as PrEntry;
          parts.push(
            `pull request: #${pr.number ?? "?"} "${pr.title ?? ""}" (${pr.state ?? "?"}) ${pr.url ?? ""}`,
          );
        }
      } catch {
        // The GitHub PR Status plugin is optional.
      }
      return parts.length === 0 ? "(no branch/PR metadata available for this thread's environment)" : parts.join("\n");
    },
    timelineCorpus: async (threadId) => {
      const timeline = await bb.sdk.threads.timeline({ threadId });
      const conversation: string[] = [];
      const toolCalls: Array<{ toolName: string; args: string; output: string; at: number }> = [];
      const everything: string[] = [];
      walkTimeline((timeline as { rows?: unknown[] }).rows ?? [], conversation, toolCalls, everything);
      const wholePrompt = conversation.join("\n\n");
      const lastAnswer = [...conversation].reverse().find((line) => line.startsWith("assistant: ")) ?? "";
      return {
        wholePrompt,
        lastAnswer: lastAnswer.replace(/^assistant: /, ""),
        toolCalls: toolCalls.sort((a, b) => a.at - b.at),
        allText: everything.join("\n"),
      };
    },
    headState: async (threadId) => {
      try {
        const head = await bb.sdk.threads.experimental_headState({ threadId });
        const usage = (head as { contextWindowUsage?: { usedTokens?: unknown; contextWindowTokens?: unknown } })
          .contextWindowUsage;
        if (usage === undefined) return null;
        return {
          usedTokens: typeof usage.usedTokens === "number" ? usage.usedTokens : null,
          contextWindowTokens:
            typeof usage.contextWindowTokens === "number" ? usage.contextWindowTokens : null,
        };
      } catch {
        return null;
      }
    },
    compact: async (threadId) => {
      await bb.sdk.threads.compact({ threadId });
    },
    threadEnvironment,
    runBash: (command, timeoutMs) => runBashCommand(command, timeoutMs),
    steer: async (threadId, message) => {
      await bb.sdk.threads.send({
        threadId,
        input: [{ type: "text", text: message, mentions: [] }],
        mode: "steer-if-active",
        originPluginId: bb.pluginId,
      });
    },
    spawn: async (prompt, persona, continuity, sourceThreadId) => {
      // Placement: the running thread's project (the assignSameProject
      // helper staged it), else this plugin's default — the first project.
      let projectId: string | undefined;
      if (continuity?.projectId !== undefined) {
        projectId = continuity.projectId;
      } else {
        try {
          const projects = await bb.sdk.projects.list();
          projectId = projects[0]?.id;
        } catch {
          projectId = undefined;
        }
      }
      if (projectId === undefined) throw new Error("no project available to spawn a thread in");
      // Environment: the assignSameWorktree helper reuses the running
      // thread's environment (its worktree) verbatim; the default is the
      // project's default environment.
      const environment: { type: "project-default" } | { type: "reuse"; environmentId: string } =
        continuity?.reuseEnvironmentId !== undefined
          ? { type: "reuse", environmentId: continuity.reuseEnvironmentId }
          : { type: "project-default" };
      const input: Array<{ type: "text"; text: string; mentions: unknown[] }> = [];
      if (persona !== null) {
        // A persona spawn rides the Personas plugin's mention pill: the
        // first dispatch binds the new thread to the persona (the same
        // wire shape the composer pill produces).
        input.push({
          type: "text",
          text: `@${persona.name}: ${prompt}`,
          mentions: [
            {
              start: 0,
              end: persona.name.length + 1,
              resource: {
                kind: "plugin",
                pluginId: "personas",
                itemId: `personas:${persona.id}`,
                label: persona.name,
              },
            },
          ],
        });
      }
      // The title: the source thread's associated pull request, when one is
      // evident (its environment's PR through the GitHub PR Status plugin),
      // prefixed as "PR #N: …" so a spawned thread names the work item it
      // belongs to; with no PR evident the prompt stands alone. A lookup
      // failure is a missing PR, never a spawn failure.
      let title = prompt.slice(0, 60);
      if (sourceThreadId != null) {
        const prNumber = await threadPullRequestNumber(sourceThreadId);
        if (prNumber !== null) title = `PR #${prNumber}: ${title}`;
      }
      const spawnArgs: Record<string, unknown> = {
        projectId,
        environment,
        ...(input.length > 0 ? { input } : { prompt }),
        title,
      };
      const thread = await bb.sdk.threads.spawn(spawnArgs as never);
      // The assignSameLrq park happens after the spawn returns, in the
      // engine's spawnThread case (deps.parkOnLrq), so the run record keeps
      // one owner for the park's success/failure legibility.
      return thread.id;
    },
    threadProject: async (threadId) => {
      try {
        const thread = await bb.sdk.threads.get({ threadId });
        return thread.projectId ?? null;
      } catch {
        return null;
      }
    },
    threadWorktree: async (threadId) => threadEnvironment(threadId),
    threadLrq: async (threadId) => {
      try {
        const read = await bb.sdk.plugins.callRpc<{
          assignments: Array<{
            threadId: string;
            lrqId: string;
            position: number | null;
            inTopPool: boolean;
            lrqName: string | null;
          }>;
        }>({
          pluginId: "lrq",
          method: "threadAssignments",
          input: { threadIds: [threadId] } as never,
          outputSchema: z.unknown() as never,
        });
        const row = read.assignments.find((entry) => entry.threadId === threadId);
        if (row === undefined) return null;
        return {
          lrqId: row.lrqId,
          lrqName: row.lrqName ?? null,
          position: row.position ?? null,
          inTopPool: row.inTopPool === true,
        };
      } catch (cause) {
        bb.log.debug(`LRQ assignment read failed: ${cause instanceof Error ? cause.message : String(cause)}`);
        return null;
      }
    },
    parkOnLrq: async (lrqId, threadId, top) => {
      await bb.sdk.plugins.callRpc({
        pluginId: "lrq",
        method: "pushOnto",
        // No halt: the spawned thread's in-flight turn IS its queued work,
        // and halting it would kill the spawn and fire every Outcome
        // attached to it on the resulting idle.
        input: { lrqId, threadId, top, halt: false } as never,
        outputSchema: z.unknown() as never,
      });
    },
    threadSpool: async (threadId) => {
      try {
        const read = await bb.sdk.plugins.callRpc<{
          spoolId: string;
          title: string;
        } | null>({
          pluginId: "spools",
          method: "spool_for_thread",
          input: { threadId } as never,
          outputSchema: z.unknown() as never,
        });
        if (read === null || read === undefined) return null;
        return { spoolId: read.spoolId, spoolTitle: read.title };
      } catch (cause) {
        bb.log.debug(`spool membership read failed: ${cause instanceof Error ? cause.message : String(cause)}`);
        return null;
      }
    },
    joinSpool: async (threadId, sourceThreadId) => {
      // File the freshly spawned thread into the running thread's spool
      // through the Spools plugin's own join rpc (its metadata shape, add
      // position and realtime publish all stay the Spools plugin's own).
      const result = await bb.sdk.plugins.callRpc<{
        spoolId: string;
        title: string;
      } | null>({
        pluginId: "spools",
        method: "spool_join_same_as",
        input: { threadId, sourceThreadId } as never,
        outputSchema: z.unknown() as never,
      });
      if (result === null || result === undefined) {
        throw new Error("the source thread's spool membership could not be resolved");
      }
    },
    stopThread: async (threadId) => {
      noteThreadStopped(threadId);
      await bb.sdk.threads.stop({ threadId });
    },
    raiseNoticeFlag: async (threadId, message, runId) => {
      // The attention flag: unread (the row draws attention the sidebar
      // already styles) plus the plugin's metadata notice, which the
      // frontend's thread-row metadata renders as a "Needs attention" badge.
      // The badge clears when the thread is read (the listener below).
      await bb.sdk.threads.markUnread({ threadId });
      await bb.sdk.threads.updatePluginMetadata({
        threadId,
        set: { notice: { message, at: Date.now(), runId } },
      });
      return "thread marked unread with a needs-attention flag";
    },
    notify: async (title, body, threadId) => {
      try {
        const read = await bb.sdk.plugins.callRpc<{ channels?: unknown }>({
          pluginId: "push-notifications",
          method: "notifications.send",
          input: { title, body, ...(threadId !== null ? { threadId } : {}) } as never,
          outputSchema: z.object({ ok: z.literal(true), channels: z.array(z.string()) }).passthrough() as never,
        });
        const channels = Array.isArray(read.channels) ? read.channels.join(", ") : "";
        return channels === "" ? "notification sent (no channel delivered)" : `notification sent to ${channels}`;
      } catch {
        return "notification skipped (the push-notifications plugin is unavailable)";
      }
    },
    requestUserDecision: async (threadId, message, timeoutMs) => {
      const result = await bb.ui.requestInput(
        {
          threadId,
          rendererId: "accept-reject",
          title: "Outcome decision",
          payload: { message },
          timeoutMs,
          presentation: {
            label: {
              pending: "Waiting for a decision",
              completed: "Decision recorded",
            },
          },
        },
        {},
      );
      if (result.outcome !== "submitted") return null;
      const value = result.value;
      if (isJsonObject(value) && (value["decision"] === "accept" || value["decision"] === "reject")) {
        return value["decision"];
      }
      return null;
    },
    recordRunEffect: async (runId, result) => {
      const stored = await jsonKv.get<RunRecord>(`${RUN_KEY}${runId}`);
      if (stored === null) return;
      stored.sideEffectResults.push(result);
      stored.finishedAt = Date.now();
      await jsonKv.set(`${RUN_KEY}${runId}`, stored);
    },
    failThread: async (threadId, message) => {
      // Raise the custom message to the user first (visible when the thread
      // is mid-turn), then stop the thread.
      try {
        await deps.steer(threadId, `[Outcomes] The thread is being failed: ${message}`);
      } catch (cause) {
        bb.log.debug(`failThread message skipped: ${cause instanceof Error ? cause.message : String(cause)}`);
      }
      noteThreadStopped(threadId);
      await bb.sdk.threads.stop({ threadId });
    },
    sections: async () => {
      const sections = await bb.sdk.threadSections.list();
      return sections.map((section) => ({ id: section.id, name: section.name }));
    },
    moveThread: async (threadId, sectionId) => {
      await bb.sdk.threads.update({ threadId, sectionId });
    },
    pluginRpc: async (pluginId, method, input) =>
      bb.sdk.plugins.callRpc({
        pluginId,
        method,
        input: input as never,
        outputSchema: z.unknown() as never,
      }),
    pluginDb: jsonKv,
    settings: await readEngineSettings(),
    log: bb.log,
    newId,
    now: () => Date.now(),
  };

  // ---- The RPC handlers ---------------------------------------------------

  const outcomeSummary = (outcome: Outcome) => ({
    id: outcome.id,
    name: outcome.name,
    description: outcome.description,
    icon: outcome.icon,
    enabled: outcome.enabled,
    dmqlEntry: outcome.dmqlEntry,
    questionKind: outcome.constraints.kind,
    preActionCount: outcome.preActions.length,
    triggerCount: outcome.triggers.length,
    createdAt: outcome.createdAt,
    updatedAt: outcome.updatedAt,
  });

  const runRecordDto = (record: RunRecord) => ({
    id: record.id,
    outcomeId: record.outcomeId,
    outcomeName: record.outcomeName,
    dmqlEntry: record.dmqlEntry,
    threadId: record.threadId,
    cause: record.cause,
    startedAt: record.startedAt,
    finishedAt: record.finishedAt,
    status: record.status,
    inputs: record.inputs,
    fills: record.fills,
    answerSummary: record.answerSummary,
    routingNote: record.routingNote,
    slotLabel: record.slotLabel,
    sideEffectResults: record.sideEffectResults,
    error: record.error,
  });

  // Kept in memory: kv reads of run records (the engine persists them).
  const listRuns = async (outcomeId?: string): Promise<RunRecord[]> => {
    const rows = await jsonKv.list(RUN_KEY);
    const records = rows.map((row) => row.value as RunRecord).sort((a, b) => b.startedAt - a.startedAt);
    return outcomeId === undefined ? records : records.filter((record) => record.outcomeId === outcomeId);
  };

  bb.rpc.register(rpcContract, {
    async status() {
      let systemoneEnabled = false;
      let systemoneDetail = "Basic SystemOne is not running";
      try {
        const status = await callSystemone("status", null, systemoneStatusOutput);
        systemoneEnabled = status.enabled;
        systemoneDetail = status.enabled
          ? "decision model designated"
          : `SystemOne is disabled: ${status.disabledReason === "no-provider" ? "no provider designated" : "no decision model designated"}`;
      } catch (cause) {
        systemoneDetail = `Basic SystemOne unavailable: ${cause instanceof Error ? cause.message : String(cause)}`;
      }
      const engine = await readEngineSettings();
      let spoolsAvailable = false;
      try {
        await bb.sdk.plugins.callRpc({
          pluginId: "spools",
          method: "spool_for_thread",
          input: { threadId: "" },
          outputSchema: z.unknown() as never,
        });
        spoolsAvailable = true;
      } catch (cause) {
        spoolsAvailable = !(cause instanceof Error && /plugin_not_(found|running)/.test(cause.message));
      }
      const names = new Map((await listOutcomes()).map((outcome) => [outcome.id, outcome.name]));
      return {
        systemoneEnabled,
        systemoneDetail,
        outcomeCount: (await listOutcomes()).length,
        autoTriggersEnabled: engine.autoTriggersEnabled,
        spoolsAvailable,
        autoRunsInFlight: [...inFlightRuns.values()].reduce((sum, count) => sum + count, 0),
        suspendedAutoRuns: [...autoRunSuspendedAt.entries()].map(([key, suspendedAt]) => {
          const separator = key.indexOf(":");
          const threadId = key.slice(0, separator);
          const outcomeId = key.slice(separator + 1);
          return {
            threadId,
            outcomeId,
            outcomeName: names.get(outcomeId) ?? outcomeId,
            suspendedAt,
          };
        }),
      };
    },

    /** The threadIds with an Outcome run in flight (LRQ's start gate reads it). */
    async activeRuns() {
      return { threadIds: [...inFlightRuns.keys()] };
    },

    /**
     * Request one auto run of an attached Outcome against a thread — the
     * seam downstream plugins (the LRQ's head-finished-a-turn judgment) use
     * when the Outcome's own trigger rules don't cover the moment. Shares
     * EVERY auto-run discipline with the trigger system: enabled + attached
     * + auto-triggers on, the one-run-per-thread flight guard, the cooldown,
     * and the circuit breaker (a request counts toward the cap and can be
     * suspended by it; it is NOT a manual run and never re-arms a pair).
     */
    async requestRun({ threadId, outcomeId, cause }) {
      const outcome = await readOutcome(outcomeId);
      if (outcome === null) return { requested: false, reason: `no outcome ${outcomeId}` };
      if (!outcome.enabled) return { requested: false, reason: "the outcome is disabled" };
      const engine = await readEngineSettings();
      if (!engine.autoTriggersEnabled) return { requested: false, reason: "auto-triggers are disabled" };
      const attached = await readAttachments(threadId);
      if (!attached.includes(outcomeId)) {
        return { requested: false, reason: "the outcome is not attached to the thread" };
      }
      if ((inFlightRuns.get(threadId) ?? 0) > 0) {
        return { requested: false, reason: "an Outcome run is already in flight against this thread" };
      }
      if (!activeCooldown.tryFire(threadId, outcomeId, Date.now())) {
        return { requested: false, reason: "the (thread, outcome) pair is inside its cooldown" };
      }
      const admitted = admitAutoRun(threadId, outcome, engine);
      if (!admitted.admitted) return { requested: false, reason: admitted.reason ?? "held" };
      bb.log.info(`outcome "${outcome.name}" firing on request: ${cause ?? "downstream plugin request"} on ${threadId}`);
      void runWithFlightGuard(threadId, () =>
        executeOutcome(deps, {
          outcome,
          threadId,
          cause: cause ?? "downstream plugin request",
        }),
      ).catch((runCause) => {
        bb.log.warn(`requested run failed: ${runCause instanceof Error ? runCause.message : String(runCause)}`);
      });
      return { requested: true, reason: null };
    },

    async listOutcomes() {
      return { outcomes: (await listOutcomes()).map(outcomeSummary) };
    },

    async getOutcome({ id }) {
      const outcome = await readOutcome(id);
      if (outcome === null) return { outcome: null, gaps: [], entryKind: null };
      try {
        const entry = await callSystemone("dmqlGet", { uniqueName: outcome.dmqlEntry }, systemoneDmqlGetOutput);
        return {
          outcome,
          gaps: entry.gaps,
          entryKind: entryKindOf(entry.entry?.kind),
        };
      } catch {
        return { outcome, gaps: [], entryKind: null };
      }
    },

    async saveOutcome({ outcome: raw }) {
      if (!isJsonObject(raw)) throw new OutcomeError("The outcome must be a JSON object.");
      const input = raw as unknown as OutcomeInput;
      const outcome = await saveOutcome(input);
      return { id: outcome.id, outcome };
    },

    async deleteOutcome({ id }) {
      return { deleted: await deleteOutcome(id) };
    },

    async dmqlEntries() {
      const read = await callSystemone("dmqlList", null, systemoneDmqlListOutput);
      return {
        entries: read.entries
          .filter((entry) => entry.kind === "noul" || entry.kind === "choice" || entry.kind === "score")
          .map((entry) => ({
            uniqueName: entry.uniqueName,
            kind: entry.kind as "noul" | "choice" | "score",
            instruction: entry.instruction,
            gapNames: entry.gapNames,
          })),
      };
    },

    async listSections() {
      return { sections: await deps.sections() };
    },

    async personaOptions() {
      try {
        const read = await bb.sdk.plugins.callRpc<{
          personas: Array<{ id: string; name: string; emoji?: string }>;
        }>({
          pluginId: "personas",
          method: "listPersonas",
          input: null,
          outputSchema: z.unknown() as never,
        });
        return {
          personas: read.personas
            .filter((persona) => persona.name.trim() !== "")
            .map((persona) => ({
              id: persona.id,
              name: persona.name,
              ...(typeof persona.emoji === "string" ? { emoji: persona.emoji } : {}),
            })),
        };
      } catch {
        return { personas: [] };
      }
    },

    async lrqOptions() {
      try {
        const read = await bb.sdk.plugins.callRpc<{
          lrqs: Array<{ lrq: { id: string; name: string; color: string } }>;
        }>({
          pluginId: "lrq",
          method: "listLrqs",
          input: null,
          outputSchema: z.unknown() as never,
        });
        return {
          lrqs: read.lrqs.map((row) => ({
            id: row.lrq.id,
            name: row.lrq.name,
            color: row.lrq.color,
          })),
        };
      } catch {
        return { lrqs: [] };
      }
    },

    async previewInputs({ id, threadId }) {
      const outcome = await readOutcome(id);
      if (outcome === null) throw new OutcomeError(`No outcome ${id}.`, { code: "not_found" });
      const collected = await collectInputs(deps, outcome, threadId ?? null);
      let gaps: string[] = [];
      try {
        const entry = await deps.dmqlGet(outcome.dmqlEntry);
        gaps = entry.gaps;
      } catch {
        gaps = [];
      }
      return {
        inputs: collected.map((item) => ({
          label: item.label,
          source: item.source,
          chars: item.content.length,
          error: item.error ?? null,
        })),
        gaps,
      };
    },

    async execute(input) {
      const outcome = await readOutcome(input.id);
      if (outcome === null) throw new OutcomeError(`No outcome ${input.id}.`, { code: "not_found" });
      // A manual run is an explicit human decision: re-arm a suspended pair
      // and share the one-run-per-thread flight guard with auto triggers.
      if (input.threadId !== undefined) clearAutoSuspension(input.threadId, outcome.id);
      const record = await runWithFlightGuard(input.threadId ?? null, () =>
        executeOutcome(deps, {
          outcome,
          threadId: input.threadId ?? null,
          cause: input.cause ?? "manual run",
          fills: input.fills,
          runtimeStateExtra: input.runtimeStateExtra,
        }),
      );
      return { run: runRecordDto(record) };
    },

    async listRuns({ outcomeId }) {
      const runs = await listRuns(outcomeId).then((records) => records.slice(0, 50));
      return { runs: runs.map(runRecordDto) };
    },

    async runnableOutcomes() {
      const outcomes = (await listOutcomes()).filter((outcome) => outcome.enabled);
      return {
        outcomes: outcomes.map((outcome) => ({
          id: outcome.id,
          name: outcome.name,
          icon: outcome.icon,
          description: outcome.description,
        })),
      };
    },

    async listAttachments({ threadId }) {
      return { attachments: await listAttachments(threadId) };
    },

    async attachOutcome({ threadId, outcomeId }) {
      return { attached: await attachOutcome(threadId, outcomeId) };
    },

    async detachOutcome({ threadId, outcomeId }) {
      return { attached: await detachOutcome(threadId, outcomeId) };
    },
  });

  // ---- The trigger system -------------------------------------------------

  // The throttle: one evaluation per (thread, outcome) per cooldown window;
  // the cooldown is rebuilt when the setting changes.
  let activeCooldown = new TriggerCooldown(
    await readEngineSettings().then((s) => s.triggerCooldownMs),
  );
  settings.onChange((next) => {
    const window =
      typeof next.triggerCooldownMs === "number" && next.triggerCooldownMs >= 1000
        ? next.triggerCooldownMs
        : 30_000;
    activeCooldown = new TriggerCooldown(window);
  });

  // The self-stop loop guard: when one of this plugin's OWN side effects
  // stops a thread (failThread, noticeUser's stopThread, userAcceptReject's
  // stop), the stop's thread.idle is a turn-end moment — and judging the
  // thread again right there (its Outcome firing its stop again, steering it
  // back to life, ...) is a self-feedback loop that keeps a thread the user
  // or the Outcome itself just stopped. Turn-end evaluations for a thread
  // this plugin stopped within the window are held.
  const SELF_STOP_SUPPRESS_MS = 2 * 60_000;
  const selfStoppedAt = new Map<string, number>();
  const noteThreadStopped = (threadId: string): void => {
    selfStoppedAt.set(threadId, Date.now());
  };

  // ---- The auto-run circuit breaker (the runaway-loop backstop) -----------
  //
  // An Outcome whose side effects cause the very trigger moments it fires on
  // (a steer that starts a turn whose turn-end fires the Outcome again, a
  // mark that resolves a thread the queue then re-nudges) is a feedback loop:
  // every cycle burns a decision-model call and injects a message into the
  // thread. The breaker bounds it three ways:
  //
  // 1. ONE run per thread at a time (any Outcome, auto or manual): stacked
  //    runs on one thread double-judge it and interleave their side effects.
  // 2. A sliding-window cap per (thread, outcome) auto-run count.
  // 3. A suspension when the cap rejects: the pair stops auto-evaluating for
  //    AUTO_RUN_SUSPEND_MS, the user is noticed ONCE with the reason, and
  //    the suspension clears when the user reads the thread or runs the
  //    Outcome manually (an explicit human decision re-arms the triggers).
  const autoRunHistory = new Map<string, number[]>();
  const autoRunSuspendedAt = new Map<string, number>();
  const autoRunNoticed = new Set<string>();
  const inFlightRuns = new Map<string, number>();
  const pairKey = (threadId: string, outcomeId: string) => `${threadId}:${outcomeId}`;

  const recordRunHistory = (threadId: string, outcomeId: string): void => {
    const now = Date.now();
    const key = pairKey(threadId, outcomeId);
    const history = (autoRunHistory.get(key) ?? []).filter((at) => now - at < AUTO_RUN_WINDOW_MS);
    history.push(now);
    autoRunHistory.set(key, history);
    if (autoRunHistory.size > 4_000) {
      for (const [key, stamps] of autoRunHistory) {
        if (stamps.every((at) => now - at >= AUTO_RUN_WINDOW_MS)) autoRunHistory.delete(key);
      }
    }
  };

  /** One run in flight per thread: manual and auto runs share the guard. */
  async function runWithFlightGuard<T>(threadId: string | null, run: () => Promise<T>): Promise<T> {
    if (threadId !== null) {
      inFlightRuns.set(threadId, (inFlightRuns.get(threadId) ?? 0) + 1);
    }
    try {
      return await run();
    } finally {
      if (threadId !== null) {
        const left = (inFlightRuns.get(threadId) ?? 1) - 1;
        if (left <= 0) inFlightRuns.delete(threadId);
        else inFlightRuns.set(threadId, left);
      }
    }
  }

  /** A manual run (or the user reading the thread) re-arms a suspended pair. */
  const clearAutoSuspension = (threadId: string, outcomeId?: string): void => {
    for (const key of [...autoRunSuspendedAt.keys()]) {
      if (!key.startsWith(`${threadId}:`)) continue;
      if (outcomeId !== undefined && !key.endsWith(`:${outcomeId}`)) continue;
      autoRunSuspendedAt.delete(key);
      autoRunNoticed.delete(key);
    }
  };

  /**
   * The auto-run admission both the trigger system and the LRQ's judgment
   * requests share: the circuit-breaker gate (cap + suspension), the
   * suspension side effects (first breach suspends and notices), and the
   * history record on admit. The in-flight guard and cooldown are the
   * caller's (they differ per path).
   */
  function admitAutoRun(
    threadId: string,
    outcome: Outcome,
    engine: { maxAutoRunsPerThread: number },
  ): { admitted: boolean; reason: string | null } {
    const key = pairKey(threadId, outcome.id);
    const gate = autoRunGate({
      history: autoRunHistory.get(key) ?? [],
      suspendedAt: autoRunSuspendedAt.get(key) ?? null,
      now: Date.now(),
      maxRuns: engine.maxAutoRunsPerThread,
    });
    if (!gate.allow) {
      // First cap rejection suspends the pair and notices the user once;
      // later rejections during the suspension stay quiet debug lines.
      if (!autoRunSuspendedAt.has(key)) {
        autoRunSuspendedAt.set(key, Date.now());
        bb.log.warn(
          `auto-run circuit breaker: outcome "${outcome.name}" on ${threadId} — ${gate.reason}; suspending auto-runs for 30 minutes (opening the thread or a manual run re-arms them)`,
        );
        if (!autoRunNoticed.has(key)) {
          autoRunNoticed.add(key);
          void deps
            .raiseNoticeFlag(
              threadId,
              `Outcomes suspended auto-runs of "${outcome.name}" on this thread: ${gate.reason}. ` +
                `Check the thread and the Outcome's triggers — opening the thread clears the suspension.`,
              "auto-run-breaker",
            )
            .catch((cause) => {
              bb.log.debug(
                `breaker notice failed for ${threadId}: ${cause instanceof Error ? cause.message : String(cause)}`,
              );
            });
        }
      } else {
        bb.log.debug(`auto-run held for "${outcome.name}" on ${threadId}: ${gate.reason}`);
      }
      return { admitted: false, reason: gate.reason };
    }
    // The suspension expired and the gate allows again: drop the stale
    // suspension (and its notice latch, so a NEW cap breach notifies).
    if (autoRunSuspendedAt.has(key)) {
      autoRunSuspendedAt.delete(key);
      autoRunNoticed.delete(key);
    }
    recordRunHistory(threadId, outcome.id);
    return { admitted: true, reason: null };
  }

  async function evaluateSnapshot(snapshot: TriggerSnapshot): Promise<void> {
    const engine = await readEngineSettings();
    if (!engine.autoTriggersEnabled) return;
    if (snapshot.kind === "turn-end") {
      const stoppedAt = selfStoppedAt.get(snapshot.threadId);
      if (stoppedAt !== undefined) {
        if (Date.now() - stoppedAt < SELF_STOP_SUPPRESS_MS) {
          bb.log.debug(
            `turn-end evaluation held for ${snapshot.threadId}: this plugin's own side effect stopped it ${Math.round((Date.now() - stoppedAt) / 1000)}s ago`,
          );
          return;
        }
        selfStoppedAt.delete(snapshot.threadId);
      }
    }
    // The flight guard: one Outcome run per thread at a time. A run in
    // flight is about to act on the thread (steer, stop, resolve) — judging
    // it again before that lands double-fires side effects and stacks
    // corpus reads.
    if ((inFlightRuns.get(snapshot.threadId) ?? 0) > 0) {
      bb.log.debug(`trigger evaluation held for ${snapshot.threadId}: an Outcome run is already in flight`);
      return;
    }
    // The attachment gate: an Outcome's triggers watch only the threads it
    // is attached to (the "Attach Outcome to this Thread" surfaces arm it).
    const attached = new Set(await readAttachments(snapshot.threadId));
    const outcomes = (await listOutcomes()).filter(
      (outcome) =>
        outcome.enabled && attached.has(outcome.id) && outcomeHasRuleFor(outcome.triggers, snapshot.kind),
    );
    for (const outcome of outcomes) {
      const match = rulesMatchingKind(outcome.triggers, snapshot);
      if (match === null) continue;
      if (!activeCooldown.tryFire(snapshot.threadId, outcome.id, Date.now())) continue;
      const admitted = admitAutoRun(snapshot.threadId, outcome, engine);
      if (!admitted.admitted) continue;
      bb.log.info(`outcome "${outcome.name}" firing: ${triggerCause(match.rule)} on ${snapshot.threadId}`);
      const extra = [
        `[Outcomes auto-trigger] ${triggerCause(match.rule)}`,
        match.captured !== "" ? `Captured content:\n${match.captured}` : "",
      ]
        .filter(Boolean)
        .join("\n");
      void runWithFlightGuard(snapshot.threadId, () =>
        executeOutcome(deps, {
          outcome,
          threadId: snapshot.threadId,
          cause: triggerCause(match.rule),
          runtimeStateExtra: extra,
        }),
      ).catch((cause) => {
        bb.log.warn(`trigger execution failed: ${cause instanceof Error ? cause.message : String(cause)}`);
      });
    }
  }

  bb.events.on("thread.idle", ({ thread, lastAssistantText }) => {
    void (async () => {
      try {
        const [corpus, head, dormant] = await Promise.all([
          deps.timelineCorpus(thread.id),
          deps.headState(thread.id),
          threadDormancy(thread.id),
        ]);
        let contextUsagePercent: number | null = null;
        if (
          head !== null &&
          head.usedTokens !== null &&
          head.contextWindowTokens !== null &&
          head.contextWindowTokens > 0
        ) {
          contextUsagePercent = (head.usedTokens / head.contextWindowTokens) * 100;
        }
        await evaluateSnapshot({
          kind: "turn-end",
          threadId: thread.id,
          lastAssistantText,
          toolCalls: corpus.toolCalls.map((call) => ({ toolName: call.toolName, args: call.args, output: call.output })),
          contextUsagePercent,
          interactionContent: null,
          newEventText: "",
          threadDormant: dormant,
        });
      } catch (cause) {
        bb.log.warn(`turn-end trigger evaluation failed: ${cause instanceof Error ? cause.message : String(cause)}`);
      }
    })();
  });

  /**
   * The dormant check behind the widened `modelStopped`: the thread just
   * went idle — it is dormant when NOTHING is pending: no queued messages
   * (a user's next prompt, or another plugin's held dispatch rows), no
   * pending interaction (the agent mid-question to the user), no running
   * background tasks. Any of these means more work is about to happen and
   * the quiet-moment judgment must wait. An unreadable signal counts as
   * "nothing pending" for interactions/tasks (they are optional surfaces)
   * and as "work pending" for queued messages (core, and the one that
   * matters — a held row is work about to run).
   */
  async function threadDormancy(threadId: string): Promise<boolean> {
    try {
      const queued = await bb.sdk.threads.queuedMessages.list({ threadId });
      if ((queued as { length?: unknown }).length !== 0) return false;
    } catch {
      return false;
    }
    const [interactions, tasks] = await Promise.all([
      bb.sdk.threads.interactions
        .list({ threadId } as never)
        .then((rows) => (Array.isArray(rows) ? rows.length : 0))
        .catch(() => 0),
      bb.sdk.threads.experimental_backgroundTasks
        .list({ threadId } as never)
        .then((read) =>
          Array.isArray((read as { backgroundTasks?: unknown[] })?.backgroundTasks)
            ? (read as { backgroundTasks: unknown[] }).backgroundTasks.length
            : 0,
        )
        .catch(() => 0),
    ]);
    return interactions === 0 && tasks === 0;
  }

  bb.events.on("interaction.pending", ({ thread, interaction }) => {
    void (async () => {
      try {
        const content =
          typeof interaction === "object" && interaction !== null
            ? JSON.stringify(interaction).slice(0, 8_000)
            : "";
        await evaluateSnapshot({
          kind: "interaction",
          threadId: thread.id,
          lastAssistantText: null,
          toolCalls: [],
          contextUsagePercent: null,
          interactionContent: content,
          newEventText: "",
        });
      } catch (cause) {
        bb.log.warn(`interaction trigger evaluation failed: ${cause instanceof Error ? cause.message : String(cause)}`);
      }
    })();
  });

  // The "needs attention" flag clears when the thread is read: the user
  // opened it (or marked it read), so the row badge goes away. Reading the
  // thread also re-arms any auto-run suspensions on it — the user has seen
  // the breaker notice and made a conscious visit.
  bb.events.on("experimental_thread.read", ({ thread }) => {
    clearAutoSuspension(thread.id);
    void bb.sdk.threads
      .getPluginMetadata({ threadId: thread.id })
      .then((metadata) => {
        if (metadata === null || metadata["notice"] === undefined) return;
        return bb.sdk.threads.updatePluginMetadata({
          threadId: thread.id,
          remove: ["notice"],
        });
      })
      .catch((cause) => {
        bb.log.debug(
          `notice-flag clear failed: ${cause instanceof Error ? cause.message : String(cause)}`,
        );
      });
  });

  // stringMatch over fresh agent output: the events stream notifies at most
  // once per second per thread; track each thread's last-seen seq.
  const eventCursors = new Map<string, number>();
  bb.events.on("experimental_thread.events", ({ thread, sequence }) => {
    void (async () => {
      try {
        const last = eventCursors.get(thread.id);
        if (last !== undefined && sequence <= last) return;
        eventCursors.set(thread.id, sequence);
        const events = await bb.sdk.threads.events.list({
          threadId: thread.id,
          order: "desc",
          limit: "50",
        });
        const fresh = events
          .filter((row) => last === undefined || row.seq > last)
          .filter(isAgentOutputRow)
          .map((row) => stringifyEventData(row["data"]));
        await evaluateSnapshot({
          kind: "events",
          threadId: thread.id,
          lastAssistantText: null,
          toolCalls: [],
          contextUsagePercent: null,
          interactionContent: null,
          newEventText: fresh.join("\n").slice(0, 100_000),
        });
      } catch (cause) {
        bb.log.debug(`events trigger scan failed: ${cause instanceof Error ? cause.message : String(cause)}`);
      }
    })();
  });

  /**
   * The events-stream stringMatch scans FRESH AGENT OUTPUT — tool calls,
   * agent message deltas, command output — never the user's or a plugin's
   * own messages. Scanning everything made a trigger self-fire: an LRQ's
   * start nudge ("[LRQ] This thread entered the top pool…") is a user
   * message row, and an Outcome whose needle matched it judged the thread's
   * STALE last answer seconds after the nudge, before the nudged turn had
   * even run. item/started and item/completed rows carry an item whose
   * type discriminates userMessage from agentMessage/toolCall/plan; the
   * item/* delta and progress rows are agent-produced by construction, and
   * every non-item row (turn/*, system/*, provider/*, client/*, thread/*)
   * is lifecycle noise, not output.
   */
  function isAgentOutputRow(row: { type?: unknown; data?: unknown }): boolean {
    if (typeof row["type"] !== "string" || !row["type"].startsWith("item/")) return false;
    const data = row["data"];
    if (isJsonObject(data) && isJsonObject(data["item"]) && data["item"]["type"] === "userMessage") {
      return false;
    }
    return true;
  }

  function stringifyEventData(data: unknown): string {
    if (data === null || data === undefined) return "";
    if (typeof data === "string") return data;
    if (typeof data === "number" || typeof data === "boolean") return String(data);
    if (Array.isArray(data)) return data.map(stringifyEventData).join(" ");
    if (isJsonObject(data)) {
      return Object.values(data).map(stringifyEventData).join(" ");
    }
    return "";
  }

  // hung: a background schedule scans running threads each minute.
  bb.background.schedule("hung-watch", "*/1 * * * *", async () => {
    try {
      const running = await bb.sdk.threads.listRunning();
      for (const thread of running.slice(0, 200)) {
        try {
          const events = await bb.sdk.threads.events.list({ threadId: thread.id, order: "desc", limit: "1" });
          const newest = events[0]?.createdAt ?? 0;
          const idleMs = Date.now() - newest;
          await evaluateSnapshot({
            kind: "tick",
            threadId: thread.id,
            lastAssistantText: null,
            toolCalls: [],
            contextUsagePercent: null,
            interactionContent: null,
            newEventText: "",
            hungIdleMs: idleMs,
          } as TriggerSnapshot & { hungIdleMs: number });
        } catch {
          // A thread whose events can't be read is skipped this tick.
        }
      }
    } catch (cause) {
      bb.log.debug(`hung watch failed: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  });

  // ---- The CLI ------------------------------------------------------------

  bb.cli.register(
    buildOutcomesCli({
      listOutcomes,
      readOutcome,
      saveOutcome,
      deleteOutcome,
      dmqlEntries: async () => {
        const read = await callSystemone("dmqlList", null, systemoneDmqlListOutput);
        return read.entries.map((entry) => ({
          uniqueName: entry.uniqueName,
          kind: entry.kind,
          instruction: entry.instruction,
          gapNames: entry.gapNames,
        }));
      },
      execute: async (id, threadId, fills) => {
        const outcome = await readOutcome(id);
        if (outcome === null) throw new OutcomeError(`No outcome ${id}.`, { code: "not_found" });
        if (threadId !== undefined) clearAutoSuspension(threadId, outcome.id);
        const record = await runWithFlightGuard(threadId ?? null, () =>
          executeOutcome(deps, {
            outcome,
            threadId: threadId ?? null,
            cause: "cli run",
            fills,
          }),
        );
        return runRecordDto(record);
      },
      listRuns: async (outcomeId) => (await listRuns(outcomeId)).slice(0, 20).map(runRecordDto),
      attachOutcome,
      detachOutcome,
      listAttachments,
      settings: async () => {
        const engine = await readEngineSettings();
        const names = new Map((await listOutcomes()).map((outcome) => [outcome.id, outcome.name]));
        return {
          ...engine,
          autoRunsInFlight: [...inFlightRuns.values()].reduce((sum, count) => sum + count, 0),
          suspendedAutoRuns: [...autoRunSuspendedAt.entries()].map(([key, suspendedAt]) => {
            const separator = key.indexOf(":");
            const outcomeId = key.slice(separator + 1);
            return {
              threadId: key.slice(0, separator),
              outcomeId,
              outcomeName: names.get(outcomeId) ?? outcomeId,
              suspendedAt,
            };
          }),
        };
      },
    }),
  );

  bb.log.info("loaded");
}
