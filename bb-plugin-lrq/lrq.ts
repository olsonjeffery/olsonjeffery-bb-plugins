// lrq.ts — the Linear Resource Queue data model and its pure policy.
//
// An LRQ ("Linear Resource Queue" — the doc calls it a bucket you pour work
// items into) is ONE JSON blob in the plugin's storage: a name, a color, a
// FIFO order, a top-pool size, a designated resource (provider + model), a
// persona it may run as, and the Outcomes plugin Outcome it runs against
// every top-pool thread on a poll.
//
// The queue itself lives as thread plugin metadata (the `lrq` key under this
// plugin's namespace), so the assignment travels with the thread and the
// order is readable from anywhere. This module holds only the shapes and the
// pure policy the server wires into its scheduler; no SDK.

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

/** A failure the plugin raises, carrying a CLI-ready code. */
export class LrqError extends Error {
  readonly code: string;
  readonly hint: string | undefined;

  constructor(message: string, options?: { code?: string; hint?: string }) {
    super(message);
    this.name = "LrqError";
    this.code = options?.code ?? "invalid_value";
    this.hint = options?.hint;
  }
}

// ---- The LRQ definition ----------------------------------------------------

export const LRQ_COLORS = [
  "#3b82f6", // blue
  "#10b981", // emerald
  "#f59e0b", // amber
  "#8b5cf6", // violet
  "#f43f5e", // rose
  "#06b6d4", // cyan
  "#84cc16", // lime
  "#ec4899", // pink
] as const;

export interface LrqResource {
  providerId: string;
  model: string;
}

export interface Lrq {
  id: string;
  name: string;
  color: string;
  /** How many threads run at once: 1 = only the head of the queue runs. */
  topPoolSize: number;
  /** The resource every top-pool thread is narrowed to. */
  resource: LrqResource;
  /** Optional persona id: parked turns steer in as this persona. */
  personaId: string | null;
  /** The Outcomes plugin Outcome run against each top-pool thread. */
  outcomeId: string | null;
  /** How often the Outcome runs against the top pool, in minutes. */
  outcomeIntervalMinutes: number;
  createdAt: number;
  updatedAt: number;
}

export interface LrqInput {
  id?: string;
  name: string;
  color?: string;
  topPoolSize?: number;
  resource: LrqResource;
  personaId?: string | null;
  outcomeId?: string | null;
  outcomeIntervalMinutes?: number;
}

/**
 * Validate + normalize one LRQ input. Throws LrqError with the first failure
 * so the settings UI and CLI report it verbatim.
 */
export function normalizeLrq(input: LrqInput, now: number, existing?: Lrq): Lrq {
  const name = input.name.trim();
  if (name === "") throw new LrqError("The LRQ needs a name.");
  if (name.length > 80) throw new LrqError("The LRQ name must be at most 80 characters.");
  const providerId = input.resource.providerId.trim();
  if (providerId === "") throw new LrqError("Pick the provider the LRQ runs on.");
  const model = input.resource.model.trim();
  if (model === "") throw new LrqError("Pick the model the LRQ runs on.");
  const topPoolSize = input.topPoolSize ?? existing?.topPoolSize ?? 1;
  if (!Number.isInteger(topPoolSize) || topPoolSize < 1 || topPoolSize > 20) {
    throw new LrqError("The top-pool size must be a whole number from 1 to 20.");
  }
  const color = input.color ?? existing?.color ?? randomColor();
  if (!/^#[0-9a-fA-F]{6}$/.test(color)) throw new LrqError("The LRQ color must be a #rrggbb hex value.");
  const interval = input.outcomeIntervalMinutes ?? existing?.outcomeIntervalMinutes ?? 15;
  if (!Number.isInteger(interval) || interval < 1 || interval > 24 * 60) {
    throw new LrqError("The Outcome interval must be a whole number of minutes from 1 to 1440.");
  }
  return {
    id: input.id ?? existing?.id ?? newId("lrq"),
    name,
    color,
    topPoolSize,
    resource: { providerId, model },
    personaId: input.personaId === undefined ? (existing?.personaId ?? null) : input.personaId,
    outcomeId: input.outcomeId === undefined ? (existing?.outcomeId ?? null) : input.outcomeId,
    outcomeIntervalMinutes: interval,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
}

/** A stable-but-arbitrary palette pick; the settings UI also offers a picker. */
export function randomColor(): string {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  return LRQ_COLORS[bytes[0] % LRQ_COLORS.length] as string;
}

export function newId(prefix: string): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${prefix}_${Date.now().toString(36)}${hex}`;
}

// ---- The queue state (thread plugin metadata) ------------------------------

/** A thread parked in an LRQ. */
export interface LrqEntry {
  lrqId: string;
  /** FIFO position: lower runs first. */
  position: number;
  /** When the thread was placed into the queue. */
  queuedAt: number;
  /**
   * The thread's provider when it was pushed in — shift-out restores it.
   * Kept on the entry so park/shift need no second metadata read.
   */
  providerId?: string | null;
  /**
   * The resource (provider + model) the thread was narrowed to when it
   * entered the top pool. The start nudge's turn carries the thread's
   * current model, and a parked thread outside the pool may still carry an
   * old one — so the nudge must carry the LRQ's resource, read from here.
   */
  resource?: { providerId: string; model: string } | null;
}

export const LRQ_METADATA_KEY = "lrq";

/** Read the thread's parked assignment out of its `lrq` plugin metadata. */
export function entryFromMetadata(metadata: Record<string, unknown> | null | undefined): LrqEntry | null {
  if (metadata === null || metadata === undefined) return null;
  const raw = metadata[LRQ_METADATA_KEY];
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  if (typeof row["lrqId"] !== "string" || row["lrqId"] === "") return null;
  return {
    lrqId: row["lrqId"],
    position: typeof row["position"] === "number" ? row["position"] : Number.MAX_SAFE_INTEGER,
    queuedAt: typeof row["queuedAt"] === "number" ? row["queuedAt"] : 0,
  };
}

// ---- The pure policy -------------------------------------------------------

/** Where a parked thread sits relative to this LRQ's top pool. */
export type QueuePosition = "top-pool" | "queued" | "done" | "failed" | "none";

export interface QueueStatusInput {
  threadId: string;
  /** The thread's own `lrq` plugin metadata, or null when unparked. */
  metadata: Record<string, unknown> | null;
  /** The LRQ definition the thread is parked in, if it is parked. */
  lrq: Lrq | null;
  /** The thread's own index among its LRQ's parked threads (0 = head). */
  index: number;
}

/**
 * The thread's queue position: unqueued ("none"), resolved by its Outcome
 * (done/failed), parked below the top pool, or in the top pool.
 */
export function queuePositionOf(input: QueueStatusInput): QueuePosition {
  const entry = entryFromMetadata(input.metadata);
  if (entry === null || input.lrq === null) return "none";
  const raw = (input.metadata as Record<string, unknown>)[LRQ_METADATA_KEY] as Record<string, unknown>;
  if (raw["resolution"] === "done" || raw["resolution"] === "failed") return raw["resolution"];
  // The index is the thread's position among its LRQ's parked threads; the
  // stored position is a convenience, the index is authoritative.
  if (input.index < input.lrq.topPoolSize) return "top-pool";
  return "queued";
}

/**
 * The next thread to start, given the LRQ and its parked threads in FIFO
 * order with their live activity. Returns the thread to start and the reason
 * when nothing needs starting. Pure: the scheduler reads running state and
 * asks this.
 *
 * `activity` counts the threads each parked thread would have running right
 * now — its own turn plus anything it has queued, the same way the dispatch
 * hook delivers one row after another. A parked thread already running,
 * already queued, or carrying queued messages never takes the start nudge:
 * two threads running in one queue is an error, and queued rows make their
 * thread run without a nudge.
 */
export function nextToStart(
  lrq: Lrq,
  ordered: readonly (
    | { threadId: string; running: boolean; queued: number }
    | { threadId: string; running: boolean; queued: number; resolved: boolean }
  )[],
): { threadId: string | null; reason: string } {
  const top = ordered.slice(0, lrq.topPoolSize);
  if (top.length === 0) return { threadId: null, reason: "the queue is empty" };
  for (const entry of top) {
    if ("resolved" in entry && entry.resolved) continue;
    if (!entry.running && entry.queued === 0) return { threadId: entry.threadId, reason: "ready to start" };
  }
  return { threadId: null, reason: "every top-pool thread is already working or queued" };
}

/**
 * How long a start nudge stays suppressed for a thread the LRQ just nudged.
 * The suppression covers the gap between the nudge's send and the thread
 * actually going active; once active, the scheduler's running check (and the
 * dispatch hook's hold) take over — so a nudge that never starts (a failed
 * turn, a provider error) recovers after this window instead of being muted
 * for good.
 */
export const NUDGE_SUPPRESS_MS = 3 * 60_000;

/**
 * Whether the LRQ must hold off its start nudge against a top-pool thread:
 * either the thread itself is being judged by an in-flight Outcome run (the
 * decision model may be steering it, holding its messages, or resolving it
 * any second), or the queue just nudged it and the outcome of that nudge
 * (active turn, queued row, or resolution) has not landed yet. Nudging over
 * a run the LRQ itself started is the churn that restarts threads the
 * queue's own Outcome is trying to stop, shift, or resolve.
 */
export function shouldSuppressStart(
  input: {
    /** The LRQ has an Outcome attached whose runs resolve/steer threads. */
    hasOutcome: boolean;
    /** An Outcome run for this LRQ is in flight (interval poll or turn end). */
    outcomeRunInFlight: boolean;
    /** When the LRQ last sent a start nudge to this thread, if ever. */
    lastNudgedAt: number | null;
    /** Now, epoch ms. */
    now: number;
  },
): { suppress: boolean; reason: string } {
  if (input.hasOutcome && input.outcomeRunInFlight) {
    return { suppress: true, reason: "the LRQ's Outcome is running against this queue" };
  }
  const nudgedAt = input.lastNudgedAt;
  if (nudgedAt !== null && input.now - nudgedAt < NUDGE_SUPPRESS_MS) {
    return { suppress: true, reason: "the queue already nudged this thread" };
  }
  return { suppress: false, reason: "" };
}

/** A color that contrasts on both light and dark backgrounds. */
export function readableTextOn(hex: string): string {
  const value = hex.replace("#", "");
  const r = parseInt(value.slice(0, 2), 16);
  const g = parseInt(value.slice(2, 4), 16);
  const b = parseInt(value.slice(4, 6), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.55 ? "#111827" : "#f9fafb";
}

// ---- The per-thread Outcome override ---------------------------------------
//
// A thread may carry its own Outcomes — attached directly, or through the
// persona it runs as — and those attachments are the thread-specific judgment
// the user armed. When an LRQ's assigned Outcome overlaps with any of them
// (a trigger rule shared with one of the thread's Outcomes), the LRQ's Outcome
// yields on that thread: the queue stops polling it there, and the thread's
// own Outcomes (already armed through the Outcomes plugin's trigger system)
// judge it instead.

/** One trigger rule as carried across plugins (kind plus loose extras). */
export interface TriggerRuleLike {
  kind?: unknown;
  [key: string]: unknown;
}

/** A rule-identity signature: every field but the trigger kind, sorted. */
export function triggerRuleSignature(rule: TriggerRuleLike): string | null {
  if (typeof rule.kind !== "string" || rule.kind === "") return null;
  const fields = Object.keys(rule)
    .filter((key) => key !== "kind")
    .sort()
    .map((key) => `${key}=${JSON.stringify(rule[key]) ?? "null"}`);
  return `${rule.kind}(${fields.join(",")})`;
}

/**
 * Whether the LRQ's assigned Outcome must yield on a thread whose attached
 * Outcomes (direct or persona-carried) are given: when ANY of the LRQ
 * Outcome's trigger rules matches — by rule kind — ANY trigger rule of any of
 * the thread's Outcomes, the LRQ Outcome is disabled for that thread in favor
 * of the thread's own Outcomes.
 */
export function lrqOutcomeYieldsToThreadOutcomes(input: {
  /** The LRQ's assigned Outcome's trigger rules, or null when it has none. */
  lrqOutcomeTriggers: readonly TriggerRuleLike[] | null;
  /** The trigger rules of every Outcome attached to the thread (deduped). */
  threadOutcomeTriggers: readonly TriggerRuleLike[];
}): boolean {
  if (input.lrqOutcomeTriggers === null || input.lrqOutcomeTriggers.length === 0) return false;
  if (input.threadOutcomeTriggers.length === 0) return false;
  const threadKinds = new Set(
    input.threadOutcomeTriggers
      .map((rule) => (typeof rule.kind === "string" ? rule.kind : null))
      .filter((kind): kind is string => kind !== null),
  );
  return input.lrqOutcomeTriggers.some(
    (rule) => typeof rule.kind === "string" && threadKinds.has(rule.kind),
  );
}