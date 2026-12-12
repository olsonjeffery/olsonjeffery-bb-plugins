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
 * The next thread to start, given the LRQ and its parked thread ids in FIFO
 * order. Returns the thread to start and the reason when nothing needs
 * starting. Pure: the scheduler reads running state and asks this.
 */
export function nextToStart(
  lrq: Lrq,
  orderedThreadIds: readonly string[],
  isRunning: (threadId: string) => boolean,
): { threadId: string | null; reason: string } {
  const top = orderedThreadIds.slice(0, lrq.topPoolSize);
  if (top.length === 0) return { threadId: null, reason: "the queue is empty" };
  for (const threadId of top) {
    if (!isRunning(threadId)) return { threadId, reason: "ready to start" };
  }
  return { threadId: null, reason: "every top-pool thread is already running" };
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