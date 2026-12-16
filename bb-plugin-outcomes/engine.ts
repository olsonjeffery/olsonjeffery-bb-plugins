// engine.ts — executing one Outcome.
//
// The engine is the plugin's core path, shared by the run modal, the CLI,
// and the trigger system: collect the pre-actions' corpus, route it into
// the picked DMQL entry (template gaps or the STATE block), run the
// question through the designated decision model (via the Basic SystemOne
// plugin's RPC), read the answer, route it through the answer constraints,
// and fire the winning slot's side effects.
//
// Every step is recorded into a RunRecord so the user can see exactly what
// was passed in and what happened — the "legible decision" contract.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  isJsonObject,
  type JsonObject,
  type JsonValue,
  type Outcome,
  type OutcomeSlot,
  type SideEffect,
} from "./outcomes.js";
import { parseAnswer, routeAnswer, type ParsedAnswer } from "./answer.js";

const execFileAsync = promisify(execFile);

/** Per-corpus-block cap; keeps a single pre-action from eating the STATE. */
export const CORPUS_BLOCK_CAP = 12_000;

/** Cap on the whole runtime STATE body appended to the question payload. */
export const RUNTIME_STATE_CAP = 48_000;

// ---- Run records -----------------------------------------------------------

export interface CorpusBlock {
  label: string;
  source: string;
  chars: number;
  /** Where the block was routed: a gap name, "state", or "unassigned". */
  routedTo: string;
  truncated: boolean;
}

export interface SideEffectResult {
  kind: string;
  label: string;
  ok: boolean;
  detail: string;
}

export interface RunRecord {
  id: string;
  outcomeId: string;
  outcomeName: string;
  dmqlEntry: string;
  threadId: string | null;
  /** "manual" or the trigger rule that fired it. */
  cause: string;
  startedAt: number;
  finishedAt: number;
  status: "success" | "error";
  inputs: CorpusBlock[];
  fills: Record<string, string>;
  answer: ParsedAnswer | null;
  answerSummary: string;
  routingNote: string;
  slotLabel: string | null;
  sideEffectResults: SideEffectResult[];
  error: string | null;
}

/** The slice of the Docs plugin's readDocument output this plugin reads. */
interface DocsReadOutput {
  content?: unknown;
}

/** The slice of the bb--git diff RPC output this plugin reads. */
interface GitDiffOutput {
  diff?: unknown;
  shortstat?: unknown;
  error?: unknown;
}

/** The slice of the bb--github-pr-status pullRequests RPC output. */
interface PrStatusOutput {
  pullRequest?: {
    number?: unknown;
    title?: unknown;
    state?: unknown;
    url?: unknown;
    headRefName?: unknown;
    baseRefName?: unknown;
  } | null;
}

export interface EngineDeps {
  /** SystemOne's dmqlGet output. */
  dmqlGet: (uniqueName: string) => Promise<{ entry: { kind: string } | null; gaps: string[] }>;
  /** SystemOne's dmqlRun output. */
  dmqlRun: (input: {
    uniqueName: string;
    fills?: Record<string, string>;
    runtimeState?: string;
    runtimeInstruction?: string;
  }) => Promise<{ request: Record<string, unknown>; response: Record<string, unknown> }>;
  docsRead: (vaultId: string, path: string) => Promise<string>;
  gitDiff: (
    environmentId: string,
    mergeBaseBranch: string | undefined,
  ) => Promise<string>;
  githubContext: (environmentId: string) => Promise<string>;
  timelineCorpus: (threadId: string) => Promise<{
    wholePrompt: string;
    lastAnswer: string;
    toolCalls: Array<{ toolName: string; args: string; output: string; at: number }>;
    allText: string;
  }>;
  headState: (
    threadId: string,
  ) => Promise<{ usedTokens: number | null; contextWindowTokens: number | null } | null>;
  threadEnvironment: (threadId: string) => Promise<string | null>;
  compact: (threadId: string) => Promise<void>;
  runBash: (
    command: string,
    timeoutMs: number,
  ) => Promise<{ ok: boolean; stdout: string; stderr: string; code: number | null }>;
  steer: (threadId: string, message: string) => Promise<void>;
  /**
   * Spawn a thread. `continuity` carries the spawn-continuity helpers the
   * slot's assign* side effects resolved (see fireSpawnThread): project and
   * environment placement beyond the default, and the LRQ the spawned thread
   * parks onto (applied by the server after the spawn returns).
   * `sourceThreadId` is the running thread the spawn effect fired against
   * (null in a standalone run) — the title's pull-request prefix reads it.
   */
  spawn: (
    prompt: string,
    persona: { id: string; name: string } | null,
    continuity?: SpawnContinuity,
    sourceThreadId?: string | null,
  ) => Promise<string | null>;
  /**
   * The running thread's project id, for the assignSameProject helper.
   * Null when the thread (or its project link) cannot be read.
   */
  threadProject: (threadId: string) => Promise<string | null>;
  /**
   * The running thread's environment id (its worktree), for the
   * assignSameWorktree helper. Null when the thread has no environment.
   */
  threadWorktree: (threadId: string) => Promise<string | null>;
  /**
   * The running thread's LRQ assignment (lrqId + queue position + top-pool
   * flag), for the assignSameLrq helper. Null when the thread is not parked
   * or the LRQ plugin is unavailable.
   */
  threadLrq: (
    threadId: string,
  ) => Promise<{ lrqId: string; lrqName: string | null; position: number | null; inTopPool: boolean } | null>;
  /** Park a spawned thread onto an LRQ (the assignSameLrq helper). */
  parkOnLrq: (
    lrqId: string,
    threadId: string,
    top: boolean,
  ) => Promise<void>;
  /**
   * The running thread's spool membership (id + title), for the
   * assignSameSpool helper. Null when the thread is unspooled or the Spools
   * plugin is unavailable.
   */
  threadSpool: (threadId: string) => Promise<{ spoolId: string; spoolTitle: string | null } | null>;
  /**
   * File a freshly spawned thread into the spool its source thread belongs
   * to (the assignSameSpool helper). The source is the running thread, so
   * the Spools plugin's join rpc can resolve the membership fresh and write
   * the same metadata shapes the sidebar writes. Throws when the membership
   * cannot be resolved; the caller records that, never swallows it.
   */
  joinSpool: (
    threadId: string,
    sourceThreadId: string,
  ) => Promise<void>;
  failThread: (threadId: string, message: string) => Promise<void>;
  /** Plain stop, without a raised message (the notice/decision side effects use it). */
  stopThread: (threadId: string) => Promise<void>;
  /**
   * The "needs user attention" flag: mark the thread unread and write the
   * plugin's metadata notice (the frontend draws the row badge from it).
   */
  raiseNoticeFlag: (threadId: string, message: string, runId: string) => Promise<string>;
  /** Push a notification through the push-notifications plugin (optional). */
  notify: (title: string, body: string, threadId: string | null) => Promise<string>;
  /**
   * The user decision box: raise it (renderer "accept-reject") and await the
   * user's answer. Resolves "accept"/"reject" on submit, null on dismiss or
   * expiry. This call waits as long as the box is open — callers run it in a
   * continuation, never inline in the run record's path.
   */
  requestUserDecision: (
    threadId: string,
    message: string,
    timeoutMs: number,
  ) => Promise<"accept" | "reject" | null>;
  /** Append a continuation result to a stored run record (the run already closed). */
  recordRunEffect: (runId: string, result: SideEffectResult) => Promise<void>;
  sections: () => Promise<Array<{ id: string; name: string }>>;
  moveThread: (threadId: string, sectionId: string) => Promise<void>;
  pluginRpc: (
    pluginId: string,
    method: string,
    input: JsonObject | undefined,
  ) => Promise<unknown>;
  pluginDb: {
    get<T>(key: string): Promise<T | null>;
    set(key: string, value: unknown): Promise<void>;
    list(prefix: string): Promise<Array<{ key: string; value: unknown }>>;
    delete(key: string): Promise<void>;
  };
  settings: { bashTimeoutMs: number; bashRetries: number };
  log: { info(message: string): void; warn(message: string): void; error(message: string): void };
  newId: (prefix: string) => string;
  now: () => number;
}

const RUN_KEY = "run:";
const RUN_KEEP = 200;

// ---- Spawn continuity --------------------------------------------------------

/**
 * The spawn-continuity helpers a slot resolved: the assign* side effects
 * produce ONE thread with any of the chosen helpers applied, so they never
 * spawn on their own — they configure the slot's next spawnThread (or the
 * running thread itself, the default).
 */
export interface SpawnContinuity {
  /** The running thread's project id (assignSameProject). */
  projectId?: string;
  /** The running thread's environment/worktree id (assignSameWorktree). */
  reuseEnvironmentId?: string;
  /** The running thread's LRQ assignment (assignSameLrq). */
  lrq?: {
    lrqId: string;
    lrqName: string | null;
    /** True = force the top pool; otherwise the spawned thread parks at
     * the BACK of the queue — a spawn never jumps the queue. */
    top: boolean;
    position: number | null;
  };
  /** The running thread's spool (assignSameSpool). */
  spool?: { spoolId: string; spoolTitle: string | null };
}

// ---- Corpus assembly (pure, testable) --------------------------------------

/** Cap one corpus block; a truncated tail is marked, never silent. */
export function capCorpusBlock(text: string, cap = CORPUS_BLOCK_CAP): { text: string; truncated: boolean } {
  if (text.length <= cap) return { text, truncated: false };
  return {
    text: `${text.slice(0, cap - 1)}\n… [truncated at ${cap} characters]`,
    truncated: true,
  };
}

export interface RoutingResult {
  fills: Record<string, string>;
  stateParts: string[];
  unassigned: string[];
  blocks: CorpusBlock[];
}

/**
 * Route the collected pre-action outputs into the picked DMQL entry: a
 * pre-action routed to a known gap fills that gap; everything else is
 * appended into the STATE block, in order, under a labeled heading. A gap
 * routing to a name the entry doesn't declare falls back to STATE with a
 * warning (the entry's gaps are known at execute time).
 */
export function routePreActions(
  outcome: Outcome,
  collected: Array<{ id: string; label: string; content: string; source: string }>,
  gapNames: string[],
): RoutingResult {
  const fills: Record<string, string> = {};
  const stateParts: string[] = [];
  const unassigned: string[] = [];
  const blocks: CorpusBlock[] = [];
  const gaps = new Set(gapNames);
  for (const item of collected) {
    const action = outcome.preActions.find((a) => a.id === item.id);
    const capped = capCorpusBlock(item.content);
    let routedTo = "state";
    if (action?.routing.type === "gap" && gaps.has(action.routing.gapName)) {
      if (fills[action.routing.gapName] !== undefined) {
        // Two pre-actions claim one gap: the first wins, the rest go to STATE.
        stateParts.push(`${item.label} (also routed to gap "${action.routing.gapName}", already filled):\n${capped.text}`);
        unassigned.push(`${item.label} → gap "${action.routing.gapName}" already filled`);
      } else {
        fills[action.routing.gapName] = capped.text;
        routedTo = `gap:${action.routing.gapName}`;
      }
    } else {
      if (action?.routing.type === "gap") {
        unassigned.push(`${item.label} → gap "${action.routing.gapName}" is not declared by "${outcome.dmqlEntry}"`);
      }
      stateParts.push(`${item.label}:\n${capped.text}`);
    }
    blocks.push({
      label: item.label,
      source: item.source,
      chars: item.content.length,
      routedTo,
      truncated: capped.truncated,
    });
  }
  return { fills, stateParts, unassigned, blocks };
}

/** The STATE body appended to the question payload. */
export function buildRuntimeState(stateParts: string[], extra?: string): string {
  const joined = [...stateParts, ...(extra ? [extra] : [])]
    .filter((part) => part.trim() !== "")
    .join("\n\n---\n\n");
  if (joined.length <= RUNTIME_STATE_CAP) return joined;
  return `${joined.slice(0, RUNTIME_STATE_CAP - 1)}\n… [STATE truncated at ${RUNTIME_STATE_CAP} characters]`;
}

// ---- Side effects ----------------------------------------------------------

// ---- The @thread_id token --------------------------------------------------

/** The token substituted with the running thread's ID in side-effect inputs. */
export const THREAD_ID_TOKEN = "@thread_id";

/**
 * Replace every `@thread_id` in `text` with `threadId`. With no thread in
 * the run the text passes through untouched — the run record's note says so.
 */
export function substituteThreadTokens(text: string, threadId: string | null): string {
  if (threadId === null || !text.includes(THREAD_ID_TOKEN)) return text;
  return text.split(THREAD_ID_TOKEN).join(threadId);
}

/**
 * Substitute the token through one side effect's inputs: the bash command,
 * the steer/notice/decision messages, the spawned thread's prompt, and the
 * pluginRpc input (deep — strings inside nested objects and arrays).
 * userAcceptReject branches are NOT walked here: they fire through
 * fireSideEffects as continuations and are substituted there.
 */
export function applyThreadIdTokens(
  effect: SideEffect,
  threadId: string | null,
): { effect: SideEffect; tokenUsed: boolean } {
  let tokenUsed = false;
  const sub = (text: string): string => {
    if (text.includes(THREAD_ID_TOKEN)) tokenUsed = true;
    return substituteThreadTokens(text, threadId);
  };
  const deep = (value: unknown): unknown => {
    if (typeof value === "string") return sub(value);
    if (Array.isArray(value)) return value.map(deep);
    if (isJsonObject(value)) {
      const out: JsonObject = {};
      for (const [key, item] of Object.entries(value)) out[key] = deep(item) as JsonValue;
      return out;
    }
    return value;
  };
  switch (effect.kind) {
    case "bash":
      return { effect: { ...effect, command: sub(effect.command) }, tokenUsed };
    case "steer":
      return { effect: { ...effect, message: sub(effect.message) }, tokenUsed };
    case "spawnThread":
      return { effect: { ...effect, prompt: sub(effect.prompt) }, tokenUsed };
    case "failThread":
      return { effect: { ...effect, message: sub(effect.message) }, tokenUsed };
    case "noticeUser":
      return { effect: { ...effect, message: sub(effect.message) }, tokenUsed };
    case "userAcceptReject":
      return { effect: { ...effect, message: sub(effect.message) }, tokenUsed };
    case "pluginRpc":
      return {
        effect:
          effect.input === undefined ? effect : { ...effect, input: deep(effect.input) as JsonObject },
        tokenUsed,
      };
    // The assign* helpers and moveSection carry no @thread_id token carriers.
    case "moveSection":
    case "assignSameProject":
    case "assignSameWorktree":
    case "assignSameLrq":
    case "assignSameSpool":
      return { effect, tokenUsed };
  }
}

function describeSideEffect(effect: SideEffect, slotLabel: string): string {
  switch (effect.kind) {
    case "bash":
      return `bash (${slotLabel})`;
    case "steer":
      return "steer/nudge";
    case "spawnThread":
      return effect.personaId !== undefined ? `spawn thread as persona ${effect.personaId}` : "spawn thread";
    case "assignSameProject":
      return effect.applyToThread === false ? "assign same project → next spawn" : "assign same project";
    case "assignSameWorktree":
      return effect.applyToThread === false ? "assign same worktree → next spawn" : "assign same worktree";
    case "assignSameLrq":
      return effect.applyToThread === false ? "assign same LRQ → next spawn" : "assign same LRQ";
    case "assignSameSpool":
      return effect.applyToThread === false ? "assign same spool → next spawn" : "assign same spool";
    case "failThread":
      return "crash/fail thread";
    case "moveSection":
      return `move to section "${effect.sectionName}"`;
    case "noticeUser":
      return "raise notice to user";
    case "userAcceptReject":
      return "user accept/reject decision";
    case "pluginRpc":
      return `plugin rpc ${effect.pluginId}/${effect.method}`;
  }
}

/** Fire one slot's side effects, in order; each failure is recorded, not thrown. */
export async function fireSideEffects(
  deps: EngineDeps,
  slot: OutcomeSlot | null,
  context: { threadId: string | null; runId: string },
): Promise<SideEffectResult[]> {
  const results: SideEffectResult[] = [];
  if (slot === null) return results;
  // The spawn-continuity helpers compose into ONE thread per slot: the
  // assign* effects accumulate into `continuity` (or move onto the running
  // thread itself when applyToThread is false), and the slot's spawnThread
  // effects consume and clear it — every spawn gets the full set of chosen
  // helpers applied, and no spawn inherits another spawn's assignments.
  let continuity: SpawnContinuity = {};
  let spawnSawContinuity = false;
  for (const rawEffect of slot.sideEffects) {
    const label = describeSideEffect(rawEffect, slot.label);
    // The @thread_id token: every side-effect input carrying it is rewritten
    // with the running thread's ID before firing, and the record's detail
    // notes the swap (or the no-thread pass-through) so the run stays legible.
    const tokens = applyThreadIdTokens(rawEffect, context.threadId);
    const effect = tokens.effect;
    const tokenNote = tokens.tokenUsed
      ? context.threadId !== null
        ? ` (note: ${THREAD_ID_TOKEN} → ${context.threadId})`
        : ` (note: ${THREAD_ID_TOKEN} left as-is — no thread in this run)`
      : "";
    if (
      effect.kind === "assignSameProject" ||
      effect.kind === "assignSameWorktree" ||
      effect.kind === "assignSameLrq" ||
      effect.kind === "assignSameSpool"
    ) {
      try {
        const detail = await fireSpawnHelper(deps, effect, context, continuity);
        results.push({ kind: effect.kind, label, ok: true, detail: detail + tokenNote });
      } catch (cause) {
        const detail = cause instanceof Error ? cause.message : String(cause);
        results.push({ kind: effect.kind, label, ok: false, detail: detail + tokenNote });
        deps.log.warn(`side effect failed (${label}): ${detail}`);
      }
      continue;
    }
    try {
      const detail = await fireSideEffect(deps, effect, context, {
        continuity: effect.kind === "spawnThread" ? continuity : undefined,
      });
      if (effect.kind === "spawnThread") {
        if (hasContinuity(continuity)) spawnSawContinuity = true;
        continuity = {};
      }
      results.push({ kind: effect.kind, label, ok: true, detail: detail + tokenNote });
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      results.push({ kind: effect.kind, label, ok: false, detail: detail + tokenNote });
      deps.log.warn(`side effect failed (${label}): ${detail}`);
    }
  }
  // A helper staged for the next spawn with no spawnThread after it: legible,
  // never silently dropped.
  if (!spawnSawContinuity && hasContinuity(continuity)) {
    const leftovers = continuityNames(continuity);
    results.push({
      kind: "assignSame",
      label: "assign same (spawn continuity)",
      ok: false,
      detail: `${leftovers} staged with no Spawn thread side effect in this slot to apply them to; nothing was assigned`,
    });
  }
  return results;
}

function hasContinuity(continuity: SpawnContinuity): boolean {
  return (
    continuity.projectId !== undefined ||
    continuity.reuseEnvironmentId !== undefined ||
    continuity.lrq !== undefined ||
    continuity.spool !== undefined
  );
}

function continuityNames(continuity: SpawnContinuity): string {
  const names: string[] = [];
  if (continuity.projectId !== undefined) names.push("same project");
  if (continuity.reuseEnvironmentId !== undefined) names.push("same worktree");
  if (continuity.lrq !== undefined) names.push("same LRQ");
  if (continuity.spool !== undefined) names.push("same spool");
  return names.join(", ");
}

/**
 * One spawn-continuity helper (assignSameProject / assignSameWorktree /
 * assignSameLrq). With `applyToThread` true (the default) the helper
 * resolves the running thread's assignment into the slot's `continuity`
 * for the next spawnThread; with false it applies the assignment to the
 * running thread itself (project: no-op note when it already matches;
 * worktree/LQR: refused legibly — an attachment cannot be swapped after the
 * fact the way a spawn's placement can).
 */
async function fireSpawnHelper(
  deps: EngineDeps,
  effect: Extract<SideEffect, { kind: "assignSameProject" | "assignSameWorktree" | "assignSameLrq" | "assignSameSpool" }>,
  context: { threadId: string | null; runId: string },
  continuity: SpawnContinuity,
): Promise<string> {
  if (context.threadId === null) {
    throw new Error(
      `no thread to copy an assignment from: run the Outcome against a thread for ${effect.kind} side effects`,
    );
  }
  if (effect.applyToThread === false) {
    switch (effect.kind) {
      case "assignSameProject":
        return "already in the running thread's project — nothing to change";
      case "assignSameWorktree":
        throw new Error(
          "the running thread's worktree cannot be reassigned after the fact; use the assignSameWorktree default (applies to the slot's spawned thread) instead",
        );
      case "assignSameLrq":
        throw new Error(
          "the running thread cannot park itself onto another LRQ here; use the assignSameLrq default (applies to the slot's spawned thread) instead",
        );
      case "assignSameSpool":
        throw new Error(
          "the running thread's spool membership cannot be re-filed after the fact here; use the assignSameSpool default (applies to the slot's spawned thread) instead",
        );
    }
  }
  switch (effect.kind) {
    case "assignSameProject": {
      const projectId = await deps.threadProject(context.threadId);
      if (projectId === null) {
        // No project to copy (project link unreadable): a continuity no-op,
        // never a run failure — the spawned thread keeps its default placement.
        return "the running thread's project could not be read — nothing to stage (the spawned thread keeps its default placement)";
      }
      continuity.projectId = projectId;
      return `same project (${projectId}) staged for the slot's spawned thread`;
    }
    case "assignSameWorktree": {
      const environmentId = await deps.threadWorktree(context.threadId);
      if (environmentId === null) {
        // The thread sits on the project checkout (or has no environment):
        // the default spawn placement already IS the project's environment,
        // so there is nothing to stage and nothing to fail.
        return "the running thread has no separate worktree/environment — the spawned thread keeps the default (project) environment";
      }
      continuity.reuseEnvironmentId = environmentId;
      return `same worktree (${environmentId}) staged for the slot's spawned thread`;
    }
    case "assignSameLrq": {
      const assignment = await deps.threadLrq(context.threadId);
      if (assignment === null) {
        // The thread is not parked (or the LRQ plugin is unavailable): a
        // continuity no-op, never a run failure.
        return "the running thread is not parked onto a Linear Resource Queue — nothing to stage";
      }
      continuity.lrq = {
        lrqId: assignment.lrqId,
        lrqName: assignment.lrqName,
        // A spawn NEVER jumps the queue: the spawned thread parks at the
        // BACK unless the effect explicitly asks for the top pool. The
        // running thread's own top-pool seat does NOT inherit — the head
        // being judged is exactly the thread whose phase just ended, and
        // its spawn must wait its turn like everyone else.
        top: effect.top === true,
        position: assignment.position,
      };
      return `same LRQ${assignment.lrqName !== null ? ` "${assignment.lrqName}"` : ` ${assignment.lrqId}`} (${effect.top === true ? "top pool" : "back of the queue"}) staged for the slot's spawned thread`;
    }
    case "assignSameSpool": {
      const membership = await deps.threadSpool(context.threadId);
      if (membership === null) {
        // The thread is unspooled (or the Spools plugin is unavailable): a
        // continuity no-op, never a run failure.
        return "the running thread is not in a spool — nothing to stage";
      }
      continuity.spool = { spoolId: membership.spoolId, spoolTitle: membership.spoolTitle };
      return `same spool${membership.spoolTitle !== null ? ` "${membership.spoolTitle}"` : ` ${membership.spoolId}`} staged for the slot's spawned thread`;
    }
  }
}

async function fireSideEffect(
  deps: EngineDeps,
  effect: SideEffect,
  context: { threadId: string | null; runId: string },
  spawnOptions?: { continuity?: SpawnContinuity },
): Promise<string> {
  switch (effect.kind) {
    case "bash": {
      const timeoutMs = effect.timeoutMs ?? deps.settings.bashTimeoutMs;
      const retries = effect.retries ?? deps.settings.bashRetries;
      let last = { ok: false, stdout: "", stderr: "", code: null as number | null };
      for (let attempt = 0; attempt <= retries; attempt++) {
        last = await deps.runBash(effect.command, timeoutMs);
        if (last.ok) break;
      }
      if (!last.ok) {
        throw new Error(
          `command exited ${last.code ?? "?"}: ${last.stderr.trim().slice(0, 500) || last.stdout.trim().slice(0, 500) || "no output"}`,
        );
      }
      return `stdout: ${last.stdout.trim().slice(0, 2000)}${last.stdout.length > 2000 ? " …" : ""}`;
    }
    case "steer": {
      if (context.threadId === null) {
        throw new Error("no thread to steer: run the Outcome against a thread for steer side effects");
      }
      await deps.steer(context.threadId, effect.message);
      return "message sent to the thread";
    }
    case "spawnThread": {
      const persona =
        effect.personaId !== undefined ? await resolvePersona(deps, effect.personaId) : null;
      if (effect.personaId !== undefined && persona === null) {
        throw new Error(`persona ${effect.personaId} not found (is the Personas plugin installed?)`);
      }
      const continuity = spawnOptions?.continuity;
      const threadId = await deps.spawn(effect.prompt, persona, continuity, context.threadId);
      if (threadId === null) throw new Error("the thread spawn failed");
      // The assignSameLrq helper: park the freshly spawned thread onto the
      // running thread's LRQ. A park failure is recorded, not swallowed.
      const notes: string[] = [];
      if (continuity !== undefined && continuity.lrq !== undefined) {
        try {
          await deps.parkOnLrq(
            continuity.lrq.lrqId,
            threadId,
            continuity.lrq.top === true,
          );
          notes.push(
            `parked onto LRQ${continuity.lrq.lrqName !== null ? ` "${continuity.lrq.lrqName}"` : ` ${continuity.lrq.lrqId}`}`,
          );
        } catch (cause) {
          notes.push(
            `LRQ park failed: ${cause instanceof Error ? cause.message : String(cause)}`,
          );
        }
      } else if (effect.kind === "spawnThread" && effect.lrqId !== undefined) {
        // The direct LRQ target, covering the dequeue race: no LRQ
        // assignment was staged (the running thread was already dequeued by
        // a sibling effect in the same turn-end, or was never parked), so
        // without this the spawned thread lands unparked on the default
        // provider, outside the queue's resource discipline. Parked at the
        // BACK: the source thread's work item already had its turn.
        try {
          await deps.parkOnLrq(effect.lrqId, threadId, false);
          notes.push(`parked onto the effect's LRQ ${effect.lrqId} (no LRQ assignment was staged by the helpers)`);
        } catch (cause) {
          notes.push(
            `LRQ park (effect target) failed: ${cause instanceof Error ? cause.message : String(cause)}`,
          );
        }
      }
      // The assignSameSpool helper: file the freshly spawned thread into the
      // running thread's spool (the Spools plugin's per-thread metadata). A
      // join failure is recorded, not swallowed.
      if (continuity !== undefined && continuity.spool !== undefined) {
        try {
          await deps.joinSpool(threadId, context.threadId ?? "");
          notes.push(
            `filed into spool${continuity.spool.spoolTitle !== null ? ` "${continuity.spool.spoolTitle}"` : ` ${continuity.spool.spoolId}`}`,
          );
        } catch (cause) {
          notes.push(
            `spool join failed: ${cause instanceof Error ? cause.message : String(cause)}`,
          );
        }
      }
      const continuityNotes: string[] = [];
      if (continuity?.projectId !== undefined) continuityNotes.push("same project");
      if (continuity?.reuseEnvironmentId !== undefined) continuityNotes.push("same worktree");
      return (
        `spawned thread ${threadId}` +
        (persona !== null ? ` as persona ${persona.name}` : "") +
        (continuityNotes.length > 0 ? ` (${continuityNotes.join(", ")})` : "") +
        (notes.length > 0 ? `; ${notes.join("; ")}` : "")
      );
    }
    case "failThread": {
      if (context.threadId === null) {
        throw new Error("no thread to fail: run the Outcome against a thread for failThread side effects");
      }
      await deps.failThread(context.threadId, effect.message);
      return "thread stopped with the custom message raised";
    }
    case "moveSection": {
      if (context.threadId === null) {
        throw new Error("no thread to move: run the Outcome against a thread for moveSection side effects");
      }
      const sections = await deps.sections();
      const section = sections.find(
        (s) => s.name === effect.sectionName,
      );
      if (section === undefined) {
        throw new Error(
          `no sidenav section named "${effect.sectionName}" (sections: ${sections.map((s) => s.name).join(", ") || "none"})`,
        );
      }
      await deps.moveThread(context.threadId, section.id);
      return `moved to section "${section.name}"`;
    }
    case "noticeUser": {
      const steps: string[] = [];
      const failures: string[] = [];
      if (context.threadId !== null) {
        if (effect.markUnread ?? true) {
          try {
            steps.push(await deps.raiseNoticeFlag(context.threadId, effect.message, context.runId));
          } catch (cause) {
            failures.push(`attention flag: ${cause instanceof Error ? cause.message : String(cause)}`);
          }
        }
        if (effect.postToTimeline ?? true) {
          try {
            await deps.steer(
              context.threadId,
              `[Outcomes] Needs your attention — ${effect.message}`,
            );
            steps.push("notice message posted to the thread's timeline");
          } catch (cause) {
            failures.push(`timeline message: ${cause instanceof Error ? cause.message : String(cause)}`);
          }
        }
        if (effect.stopThread ?? true) {
          try {
            await deps.stopThread(context.threadId);
            steps.push("thread stopped");
          } catch (cause) {
            failures.push(`stop: ${cause instanceof Error ? cause.message : String(cause)}`);
          }
        }
      }
      if (effect.notify ?? true) {
        try {
          steps.push(await deps.notify("Outcomes needs your attention", effect.message, context.threadId));
        } catch (cause) {
          failures.push(`notification: ${cause instanceof Error ? cause.message : String(cause)}`);
        }
      }
      if (steps.length === 0 && failures.length > 0) {
        throw new Error(failures.join("; "));
      }
      const note = failures.length > 0 ? ` (with failures: ${failures.join("; ")})` : "";
      return steps.join("; ") + note;
    }
    case "userAcceptReject": {
      // The plan: the step stops the thread and AWAITS the user. The wait
      // never blocks the run record — the box opens, the record closes with
      // "awaiting", and the chosen branch's effects append to the record as
      // continuation results. The box renders in a thread's composer, so a
      // thread is required.
      if (context.threadId === null) {
        throw new Error(
          "no thread to raise the decision box in: run the Outcome against a thread for userAcceptReject side effects",
        );
      }
      if (context.threadId !== null && (effect.stopThread ?? true)) {
        try {
          await deps.stopThread(context.threadId);
        } catch (cause) {
          deps.log.warn(
            `userAcceptReject stop failed: ${cause instanceof Error ? cause.message : String(cause)}`,
          );
        }
      }
      const timeoutMs = (effect.timeoutMinutes ?? 60) * 60_000;
      void (async () => {
        try {
          const answer = await deps.requestUserDecision(context.threadId ?? "", effect.message, timeoutMs);
          if (answer === null) {
            await deps.recordRunEffect(context.runId, {
              kind: effect.kind,
              label: "user accept/reject decision",
              ok: false,
              detail: "the decision box was dismissed or expired without an answer; no branch fired",
            });
            return;
          }
          const branch = answer === "accept" ? effect.acceptEffects : effect.rejectEffects;
          const results = await fireSideEffects(
            deps,
            { id: `decision-${answer}`, label: `user chose ${answer}`, sideEffects: branch },
            context,
          );          for (const result of results) {
            await deps.recordRunEffect(context.runId, result);
          }
          await deps.recordRunEffect(context.runId, {
            kind: effect.kind,
            label: "user accept/reject decision",
            ok: true,
            detail: `the user chose ${answer}; ${results.length} branch side effect(s) fired`,
          });
        } catch (cause) {
          await deps
            .recordRunEffect(context.runId, {
              kind: effect.kind,
              label: "user accept/reject decision",
              ok: false,
              detail: `decision continuation failed: ${cause instanceof Error ? cause.message : String(cause)}`,
            })
            .catch(() => undefined);
        }
      })();
      return `decision box raised${context.threadId !== null ? " (thread stopped)" : ""}; awaiting the user's accept/reject — the chosen branch's side effects will append to this run`;
    }
    case "pluginRpc": {
      const result = await deps.pluginRpc(effect.pluginId, effect.method, effect.input);
      return `rpc answered: ${JSON.stringify(result ?? null).slice(0, 500)}`;
    }
    // The assign* helpers fire through fireSpawnHelper, never here.
    case "assignSameProject":
    case "assignSameWorktree":
    case "assignSameLrq":
    case "assignSameSpool":
      throw new Error(`${effect.kind} side effects fire through the spawn-continuity path`);
  }
}

async function resolvePersona(
  deps: EngineDeps,
  personaId: string,
): Promise<{ id: string; name: string } | null> {
  try {
    const read = await deps.pluginRpc("personas", "getPersona", { personaId });
    if (isJsonObject(read) && isJsonObject(read["persona"])) {
      const persona = read["persona"] as JsonObject;
      const name = typeof persona["name"] === "string" ? persona["name"] : personaId;
      return { id: personaId, name };
    }
    return null;
  } catch {
    return null;
  }
}

// ---- Input collection ------------------------------------------------------

export interface CollectedInput {
  id: string;
  label: string;
  content: string;
  source: string;
  error?: string;
}

const TOOL_ARG_CAP = 2_000;
const TOOL_OUTPUT_CAP = 6_000;

/**
 * Collect every pre-action's corpus. Thread-backed actions read the thread
 * live; failures are collected per-action as errors, never as silent
 * empties riding into the question.
 */
export async function collectInputs(
  deps: EngineDeps,
  outcome: Outcome,
  threadId: string | null,
): Promise<CollectedInput[]> {
  const collected: CollectedInput[] = [];
  const corpus = threadId !== null ? await safeTimeline(deps, threadId) : null;
  for (const action of outcome.preActions) {
    const label = action.label ?? defaultPreActionLabel(action.kind);
    const source = defaultPreActionSource(action.kind, action);
    try {
      switch (action.kind) {
        case "compactThread": {
          if (threadId === null) throw new Error("no thread to compact");
          await deps.compact(threadId);
          const after = await safeTimeline(deps, threadId);
          collected.push({
            id: action.id,
            label,
            content: after.wholePrompt || "(thread is empty after compaction)",
            source,
          });
          break;
        }
        case "wholeThreadPrompt": {
          if (corpus === null) throw new Error("no thread to read");
          collected.push({
            id: action.id,
            label,
            content: corpus.wholePrompt || "(the thread carries no conversation text yet)",
            source,
          });
          break;
        }
        case "recentToolCalls": {
          if (corpus === null) throw new Error("no thread to read");
          const recent = corpus.toolCalls.slice(-action.count);
          const text =
            recent.length === 0
              ? "(no tool calls in the thread yet)"
              : recent
                  .map(
                    (call, i) =>
                      `${i + 1}. ${call.toolName}(${call.args})\n   → ${call.output}`,
                  )
                  .join("\n");
          collected.push({ id: action.id, label, content: text, source });
          break;
        }
        case "lastAnswer": {
          if (corpus === null) throw new Error("no thread to read");
          collected.push({
            id: action.id,
            label,
            content: corpus.lastAnswer || "(the model has not answered yet)",
            source,
          });
          break;
        }
        case "poolEntry": {
          collected.push({ id: action.id, label, content: action.content, source });
          break;
        }
        case "docsDocument": {
          const content = await deps.docsRead(action.vaultId, action.path);
          collected.push({
            id: action.id,
            label,
            content: content || "(the document is empty)",
            source: `${source} (${action.vaultId}/${action.path})`,
          });
          break;
        }
        case "sourceChanges": {
          if (threadId === null) throw new Error("no thread to diff");
          const environmentId = await deps.threadEnvironment(threadId);
          if (environmentId === null) throw new Error("the thread has no environment to diff");
          collected.push({
            id: action.id,
            label,
            content: await deps.gitDiff(environmentId, action.mergeBaseBranch),
            source,
          });
          break;
        }
        case "github": {
          if (threadId === null) throw new Error("no thread to inspect");
          const environmentId = await deps.threadEnvironment(threadId);
          if (environmentId === null) throw new Error("the thread has no environment to inspect");
          collected.push({ id: action.id, label, content: await deps.githubContext(environmentId), source });
          break;
        }
      }
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      collected.push({ id: action.id, label, content: "", source, error: detail });
    }
  }
  return collected;
}

function defaultPreActionLabel(kind: string): string {
  switch (kind) {
    case "compactThread":
      return "Compacted thread";
    case "wholeThreadPrompt":
      return "Whole-thread prompt";
    case "recentToolCalls":
      return "Recent tool calls";
    case "lastAnswer":
      return "Last answer from the model";
    case "poolEntry":
      return "Prompt pool entry";
    case "docsDocument":
      return "Docs vault document";
    case "sourceChanges":
      return "Source code changes";
    case "github":
      return "GitHub issue / branch / PR";
    default:
      return kind;
  }
}

function defaultPreActionSource(
  kind: string,
  action: { count?: number; content?: string } & Record<string, unknown>,
): string {
  switch (kind) {
    case "compactThread":
      return "thread (compacted)";
    case "wholeThreadPrompt":
      return "thread conversation";
    case "recentToolCalls":
      return `last ${action.count ?? "?"} tool calls`;
    case "lastAnswer":
      return "latest assistant answer";
    case "poolEntry":
      return `pool entry, ${action.content?.length ?? 0} chars`;
    case "docsDocument":
      return "docs vault";
    case "sourceChanges":
      return "git diff";
    case "github":
      return "github metadata";
    default:
      return kind;
  }
}

async function safeTimeline(deps: EngineDeps, threadId: string) {
  try {
    return await deps.timelineCorpus(threadId);
  } catch (cause) {
    deps.log.warn(`timeline read failed for ${threadId}: ${cause instanceof Error ? cause.message : String(cause)}`);
    return { wholePrompt: "", lastAnswer: "", toolCalls: [], allText: "" };
  }
}

// ---- Execution -------------------------------------------------------------

export interface ExecuteOptions {
  outcome: Outcome;
  threadId: string | null;
  cause: string;
  /** Manual fills for the DMQL entry's gaps (the run modal's fill-ins). */
  fills?: Record<string, string>;
  /** Extra state the trigger or the modal captured, appended to STATE. */
  runtimeStateExtra?: string;
}

/** Execute one Outcome end-to-end and record the run. */
export async function executeOutcome(
  deps: EngineDeps,
  options: ExecuteOptions,
): Promise<RunRecord> {
  const { outcome } = options;
  const startedAt = deps.now();
  const runId = deps.newId("run");
  const record: RunRecord = {
    id: runId,
    outcomeId: outcome.id,
    outcomeName: outcome.name,
    dmqlEntry: outcome.dmqlEntry,
    threadId: options.threadId,
    cause: options.cause,
    startedAt,
    finishedAt: startedAt,
    status: "success",
    inputs: [],
    fills: {},
    answer: null,
    answerSummary: "",
    routingNote: "",
    slotLabel: null,
    sideEffectResults: [],
    error: null,
  };
  try {
    const entry = await deps.dmqlGet(outcome.dmqlEntry);
    if (entry.entry === null) {
      throw new Error(
        `no DMQL entry named "${outcome.dmqlEntry}" in the Basic SystemOne library — re-pick the question in the Outcome editor`,
      );
    }
    if (entry.entry.kind !== outcome.constraints.kind) {
      throw new Error(
        `the DMQL entry "${outcome.dmqlEntry}" is a ${entry.entry.kind} question but this Outcome's constraints are ${outcome.constraints.kind} — re-pick the question or fix the constraints`,
      );
    }
    const collected = await collectInputs(deps, outcome, options.threadId);
    const errored = collected.filter((item) => item.error !== undefined);
    if (errored.length === collected.length && collected.length > 0 && outcome.preActions.length > 0) {
      // Every pre-action failed: the corpus would be empty — refuse rather
      // than ask the model to judge nothing.
      throw new Error(
        `every pre-action failed to collect (${errored.map((e) => `${e.label}: ${e.error}`).join("; ")})`,
      );
    }
    const routing = routePreActions(
      outcome,
      collected.filter((item) => item.error === undefined),
      entry.gaps,
    );
    // Manual fills win over pre-action fills; both must not leave gaps.
    const fills = { ...routing.fills, ...(options.fills ?? {}) };
    record.inputs = routing.blocks;
    record.fills = fills;
    const unfilled = entry.gaps.filter((gap) => fills[gap] === undefined || fills[gap] === "");
    if (unfilled.length > 0) {
      throw new Error(
        `unfilled template gaps in "${outcome.dmqlEntry}": ${unfilled.join(", ")} — provide them in the run modal`,
      );
    }
    const runtimeState = buildRuntimeState(routing.stateParts, options.runtimeStateExtra);
    const run = await deps.dmqlRun({
      uniqueName: outcome.dmqlEntry,
      fills,
      runtimeState: runtimeState === "" ? undefined : runtimeState,
    });
    const answer = parseAnswer(outcome.constraints.kind, run.response, 0, outcome.dmqlEntry);
    const routingAnswer = routeAnswer(outcome.constraints, answer);
    record.answer = answer;
    record.answerSummary = answer.summary;
    record.routingNote = `${routingAnswer.note}${routing.unassigned.length > 0 ? `; unassigned: ${routing.unassigned.join("; ")}` : ""}`;
    record.slotLabel = routingAnswer.slot?.label ?? null;
    record.sideEffectResults = await fireSideEffects(deps, routingAnswer.slot, {
      threadId: options.threadId,
      runId,
    });
    record.status = "success";
  } catch (cause) {
    record.status = "error";
    record.error = cause instanceof Error ? cause.message : String(cause);
    deps.log.warn(`outcome "${outcome.name}" run failed: ${record.error}`);
  }
  record.finishedAt = deps.now();
  await persistRun(deps, record);
  return record;
}

async function persistRun(deps: EngineDeps, record: RunRecord): Promise<void> {
  try {
    await deps.pluginDb.set(`${RUN_KEY}${record.id}`, record);
    const runs = await deps.pluginDb.list(RUN_KEY);
    if (runs.length > RUN_KEEP) {
      const sorted = runs
        .map((row) => row.value as RunRecord)
        .sort((a, b) => b.startedAt - a.startedAt)
        .slice(RUN_KEEP);
      for (const stale of sorted) {
        await deps.pluginDb.delete(`${RUN_KEY}${stale.id}`);
      }
    }
  } catch (cause) {
    deps.log.warn(`run record persistence failed: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
}

// ---- Real side-effect helpers (server wiring) ------------------------------

/** Run a bash command on the server host; `bb`'s availability is checked. */
export async function runBashCommand(
  command: string,
  timeoutMs: number,
): Promise<{ ok: boolean; stdout: string; stderr: string; code: number | null }> {
  const cli = process.env.BB_CLI ?? "bb";
  // The plan makes the running instance's bb CLI availability crucial; probe
  // it once per command batch so the result is legible in the record.
  try {
    await execFileAsync("bash", ["-lc", `command -v ${JSON.stringify(cli)} >/dev/null`], { timeout: 5_000 });
  } catch {
    return {
      ok: false,
      stdout: "",
      stderr: `the bb CLI (${cli}) is not on PATH for the Outcomes plugin's bash side effects`,
      code: null,
    };
  }
  try {
    const result = await execFileAsync("bash", ["-lc", command], { timeout: timeoutMs });
    return { ok: true, stdout: result.stdout, stderr: result.stderr, code: 0 };
  } catch (cause) {
    const err = cause as { code?: number | null; stdout?: string; stderr?: string; killed?: boolean };
    return {
      ok: false,
      stdout: err.stdout ?? "",
      stderr: err.killed ? `timed out after ${timeoutMs}ms` : (err.stderr ?? String(cause)),
      code: err.code ?? null,
    };
  }
}
