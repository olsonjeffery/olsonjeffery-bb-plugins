// dmql.ts — the Decision Model Query Library behind the Basic SystemOne
// plugin.
//
// One module owns every DMQL concern so the CLI, the RPC contract, and the
// frontend share one implementation: entry validation, the `${gap}` template
// syntax, request assembly from an entry + fills + runtime inputs, and the
// storage layer (kept runs included).
//
// An entry is stored as ONE rich JSON blob under its unique name — the
// library deliberately avoids normalized tables. The blob is the entry.
//
// Gaps: any `${name}` token inside the entry's question JSON is a template
// gap. `run` refuses to execute until every gap is filled, and refuses
// fills that name no gap, so a run always executes a fully concrete
// request — what the decision endpoint sees is legible, and the caller's
// own typos surface as errors, not as literal `${…}` strings riding to the
// endpoint.

import type { JsonObject, JsonValue } from "./dm.js";
import { DmError, isJsonObject } from "./dm.js";

/** The result of executing one entry through the designated model. */
export interface DmqlRunResult {
  /** The exact request sent, gaps filled: { model, state, questions }. */
  request: Record<string, unknown>;
  /** The SystemOne response body, echoed as received. */
  response: Record<string, unknown>;
  modelId: string;
  requestUrl: string;
}

// ---- The entry shape -------------------------------------------------------

export const DMQL_KINDS = ["noul", "choice", "score"] as const;
export type DmqlKind = (typeof DMQL_KINDS)[number];

/** One pre-packed state source resolved at run time. */
export type DmqlStateSource =
  | { type: "text"; content: string }
  | { type: "docs"; vaultId: string; path: string };

/** One DMQL entry, exactly as stored: one rich JSON blob. */
export interface DmqlEntry {
  uniqueName: string;
  kind: DmqlKind;
  /** The SystemOne question body WITHOUT `state` and `instructions` fields. */
  question: JsonObject;
  /** State content pre-packed with the template; appended at run time. */
  stateSources: DmqlStateSource[];
  /** Plain-language instruction label, sent as the question's `instructions`. */
  instruction: string;
  createdAt: string;
  updatedAt: string;
}

/** The list row `dmqlList` returns: the entry without its bulky question. */
export interface DmqlEntrySummary {
  uniqueName: string;
  kind: DmqlKind;
  instruction: string;
  stateSourceCount: number;
  gapNames: string[];
  createdAt: string;
  updatedAt: string;
}

/** One kept (opt-in persisted) run of an entry. */
export interface DmqlKeptRun {
  runId: string;
  uniqueName: string;
  keptAt: string;
  /** The exact request executed: fills, runtime inputs, and all. */
  request: Record<string, unknown>;
  /** The SystemOne response body, echoed as received. */
  response: Record<string, unknown>;
  modelId: string;
}

/** Validate a unique name: the CLI-facing key for every get/set/run. */
export function validateUniqueName(uniqueName: string): string {
  const name = uniqueName.trim();
  if (name === "") {
    throw new DmError("The DMQL unique name must not be empty.", {
      code: "invalid_value",
      hint: "Choose a name like `sentiment-polarity`; it is the key for get/set/run.",
    });
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) {
    throw new DmError(
      `The DMQL unique name must use letters, digits, ".", "_", or "-" (no spaces or "/"): ${JSON.stringify(name.slice(0, 60))}.`,
      { code: "invalid_value" },
    );
  }
  return name;
}

/** The parts of an entry settable by callers; timestamps come from the store. */
export interface DmqlEntryInput {
  uniqueName: string;
  kind: string;
  question: unknown;
  stateSources: unknown;
  instruction: string;
}

function isDmqlKind(value: string): value is DmqlKind {
  return (DMQL_KINDS as readonly string[]).includes(value);
}

const RESERVED_QUESTION_KEYS = ["state", "instructions"] as const;

/**
 * Validate one caller-supplied entry and normalize it into a storable
 * `DmqlEntry`. `createdAt` passes through when provided (the store keeps the
 * original on updates); `updatedAt` is stamped here.
 */
export function normalizeDmqlEntry(
  input: DmqlEntryInput,
  now: string,
  createdAt?: string,
): DmqlEntry {
  const uniqueName = validateUniqueName(input.uniqueName);
  if (input.kind === "nuol") {
    throw new DmError(
      'Unknown question kind "nuol": the SystemOne yes/no type is spelled "noul".',
      { code: "invalid_value", hint: "Noul answers the probability of yes; use kind 'noul'." },
    );
  }
  if (!isDmqlKind(input.kind)) {
    throw new DmError(
      `Unknown question kind "${input.kind}": the DMQL kinds are ${DMQL_KINDS.join(", ")}.`,
      { code: "invalid_value" },
    );
  }
  if (!isJsonObject(input.question)) {
    throw new DmError("The entry's `question` must be a JSON object.", {
      code: "invalid_value",
      hint: `The question is the SystemOne question body, e.g. {"type":"${input.kind}",…}, WITHOUT state and instructions fields.`,
    });
  }
  for (const key of RESERVED_QUESTION_KEYS) {
    if (key in input.question) {
      throw new DmError(
        `The entry's \`question\` must not carry a "${key}" field: DMQL templates the entry's own ` +
          `${key === "instructions" ? "instruction" : "state sources"} (and any runtime additions) into it at run time.`,
        { code: "invalid_value", hint: "Remove the field and store it at its DMQL level instead." },
      );
    }
  }
  if (typeof input.question["type"] === "string" && input.question["type"] !== input.kind) {
    throw new DmError(
      `The question's "type" (${JSON.stringify(input.question["type"])}) must match the entry's kind ("${input.kind}").`,
      { code: "invalid_value" },
    );
  }
  if (typeof input.instruction !== "string" || input.instruction.trim() === "") {
    throw new DmError("The entry's `instruction` must be a non-empty plain-language label.", {
      code: "invalid_value",
      hint: "The label is sent to the decision model as the question's instructions.",
    });
  }
  const sources = input.stateSources;
  if (!Array.isArray(sources)) {
    throw new DmError("The entry's `stateSources` must be an array.", { code: "invalid_value" });
  }
  const normalizedSources: DmqlStateSource[] = sources.map((source, index) => {
    if (!isJsonObject(source) || typeof source["type"] !== "string") {
      throw new DmError(`State source ${index} is not a JSON object with a "type".`, {
        code: "invalid_value",
        hint: 'Sources look like {"type":"text","content":"…"} or {"type":"docs","vaultId":"…","path":"…"}.',
      });
    }
    if (source["type"] === "text") {
      if (typeof source["content"] !== "string" || source["content"].trim() === "") {
        throw new DmError(`Text state source ${index} needs non-empty "content".`, {
          code: "invalid_value",
        });
      }
      return { type: "text", content: source["content"] };
    }
    if (source["type"] === "docs") {
      if (typeof source["vaultId"] !== "string" || typeof source["path"] !== "string") {
        throw new DmError(`Docs state source ${index} needs a "vaultId" and a "path".`, {
          code: "invalid_value",
          hint: "Pick the document again in the library UI, or set vaultId/path explicitly.",
        });
      }
      return { type: "docs", vaultId: source["vaultId"], path: source["path"] };
    }
    throw new DmError(
      `State source ${index} has unknown type "${source["type"]}": supported types are "text" and "docs".`,
      { code: "invalid_value" },
    );
  });
  return {
    uniqueName,
    kind: input.kind,
    question: input.question,
    stateSources: normalizedSources,
    instruction: input.instruction.trim(),
    createdAt: createdAt ?? now,
    updatedAt: now,
  };
}

export function summarizeDmqlEntry(entry: DmqlEntry): DmqlEntrySummary {
  return {
    uniqueName: entry.uniqueName,
    kind: entry.kind,
    instruction: entry.instruction,
    stateSourceCount: entry.stateSources.length,
    gapNames: findDmqlGaps(entry.question),
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  };
}

// ---- Gap templating --------------------------------------------------------

/** `${name}`: the DMQL template gap syntax. */
export const DMQL_GAP_PATTERN = /\$\{([A-Za-z_][A-Za-z0-9_.-]*)\}/g;

/**
 * Every gap name appearing anywhere inside the question's JSON (string
 * leaves included). Sorted and de-duplicated. Non-object questions have no
 * gaps.
 */
export function findDmqlGaps(question: unknown): string[] {
  const names = new Set<string>();
  const walk = (value: unknown): void => {
    if (typeof value === "string") {
      for (const match of value.matchAll(DMQL_GAP_PATTERN)) {
        names.add(match[1]!);
      }
    } else if (Array.isArray(value)) {
      for (const item of value) walk(item);
    } else if (isJsonObject(value)) {
      for (const item of Object.values(value)) walk(item);
    }
  };
  walk(question);
  return [...names].sort();
}

/**
 * Replace every `${name}` gap in the question with its fill value. Fills
 * must be strings (they ride inside JSON strings); a missing gap or an
 * unused fill is a hard error naming the offending fields, so a run never
 * silently executes half-filled or over-filled.
 */
export function fillDmqlGaps(question: JsonObject, fills: Record<string, string>): JsonObject {
  const fillNames = Object.keys(fills);
  const missing = findDmqlGaps(question).filter((name) => !(name in fills));
  if (missing.length > 0) {
    throw new DmError(
      `This DMQL entry has unfilled template gaps: ${missing.map((name) => `\${${name}}`).join(", ")}.`,
      {
        code: "gap_unfilled",
        hint: "Provide every gap's value (UI fill-in panel, or `dmql run --fill name=value`, repeatable).",
      },
    );
  }
  const unused = fillNames.filter((name) => !findDmqlGaps(question).includes(name));
  if (unused.length > 0) {
    throw new DmError(
      `Fill value(s) named no template gap in this entry: ${unused.join(", ")}.`,
      { code: "gap_unknown_fill" },
    );
  }
  const fill = (value: unknown): JsonValue => {
    if (typeof value === "string") {
      return value.replace(DMQL_GAP_PATTERN, (whole, name: string) =>
        name in fills ? fills[name]! : whole,
      );
    }
    if (Array.isArray(value)) return value.map(fill);
    if (isJsonObject(value)) {
      const out: JsonObject = {};
      for (const [key, item] of Object.entries(value)) out[key] = fill(item);
      return out;
    }
    return value as JsonValue;
  };
  return fill(question) as JsonObject;
}

// ---- Request assembly ------------------------------------------------------

export interface DmqlRunInput {
  /** Template gap values, keyed by gap name. */
  fills?: Record<string, string>;
  /** Extra state content appended after the pre-packed sources at run time. */
  runtimeState?: string;
  /** Extra instruction text appended after the entry's instruction label. */
  runtimeInstruction?: string;
  /**
   * Docs-vault content resolved out-of-band by the caller (the vault lives
   * outside this module), keyed by the source's index in `stateSources`.
   * A docs source with no resolved content here is a hard error.
   */
  resolvedDocs?: Record<number, string>;
}

export interface DmqlRunParts {
  /** The filled-in question body for the request's `questions` slot. */
  question: JsonObject;
  /** The concatenated state content ("" when the entry packs none). */
  state: string;
  /** The instructions string for the request's question. */
  instructions: string;
}

/**
 * Turn an entry + runtime inputs into the SystemOne request parts:
 * the filled question, the concatenated state, and the instructions. The
 * caller wraps them into the full request (adding `model`), so this stays
 * testable without a designation.
 */
export function buildDmqlRunParts(entry: DmqlEntry, input: DmqlRunInput): DmqlRunParts {
  const question = fillDmqlGaps(entry.question, input.fills ?? {});
  const sourceParts: string[] = [];
  const resolvedDocs = input.resolvedDocs ?? {};
  entry.stateSources.forEach((source, index) => {
    if (source.type === "text") {
      sourceParts.push(source.content.trim());
      return;
    }
    const content = resolvedDocs[index];
    if (typeof content !== "string") {
      throw new DmError(
        `The docs state source "${source.path}" (${source.vaultId}) was not resolved before the run.`,
        { code: "state_source_unresolved", hint: "Re-open the entry in the library UI; the vault may have changed." },
      );
    }
    sourceParts.push(`# docs: ${source.vaultId}/${source.path}\n\n${content.trim()}`);
  });
  const state = [...sourceParts, ...(input.runtimeState === undefined ? [] : [input.runtimeState.trim()])]
    .filter((part) => part !== "")
    .join("\n\n");
  const instructions = [entry.instruction, ...(input.runtimeInstruction === undefined ? [] : [input.runtimeInstruction])]
    .filter((part) => part.trim() !== "")
    .join("\n\n");
  const filled: JsonObject = { ...question, instructions };
  return { question: filled, state, instructions };
}

// ---- Storage ---------------------------------------------------------------

/** The KV slice the store needs; `bb.storage.kv` satisfies it. */
export interface DmqlKv {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  list(prefix?: string): Promise<string[]>;
}

const ENTRY_PREFIX = "dmql:entry:";
const RUN_PREFIX = "dmql:run:";

/** Monotonic run-id counter: same-millisecond keeps still sort creation order. */
let runSequence = 0;

function nowIso(): string {
  return new Date().toISOString();
}

export class DmqlStore {
  readonly kv: DmqlKv;

  constructor(kv: DmqlKv) {
    this.kv = kv;
  }

  async list(): Promise<DmqlEntrySummary[]> {
    const keys = await this.kv.list(ENTRY_PREFIX);
    const entries = await Promise.all(
      keys.map(async (key) => {
        const entry = await this.kv.get<DmqlEntry>(key);
        return entry ?? null;
      }),
    );
    const summaries: DmqlEntrySummary[] = [];
    for (const entry of entries) {
      if (entry !== null && isJsonObject(entry) && typeof entry["uniqueName"] === "string") {
        summaries.push(summarizeDmqlEntry(entry as unknown as DmqlEntry));
      }
    }
    return summaries.sort((a, b) => a.uniqueName.localeCompare(b.uniqueName));
  }

  async get(uniqueName: string): Promise<DmqlEntry | null> {
    const value = await this.kv.get<DmqlEntry>(ENTRY_PREFIX + validateUniqueName(uniqueName));
    return value ?? null;
  }

  /** Validate + store one entry; the original `createdAt` survives updates. */
  async set(input: DmqlEntryInput): Promise<DmqlEntry> {
    const uniqueName = validateUniqueName(input.uniqueName);
    const existing = await this.get(uniqueName);
    const entry = normalizeDmqlEntry(
      input,
      nowIso(),
      existing === null ? undefined : existing.createdAt,
    );
    await this.kv.set(ENTRY_PREFIX + uniqueName, entry);
    return entry;
  }

  async delete(uniqueName: string): Promise<boolean> {
    const name = validateUniqueName(uniqueName);
    const existing = await this.get(name);
    if (existing === null) return false;
    await this.kv.delete(ENTRY_PREFIX + name);
    return true;
  }

  // ---- Kept runs (opt-in persistence; nothing is kept unless asked) ------

  async keepRun(run: Omit<DmqlKeptRun, "runId" | "keptAt">): Promise<DmqlKeptRun> {
    const kept: DmqlKeptRun = {
      ...run,
      runId: `run_${Date.now().toString(36)}_${(runSequence++).toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      keptAt: nowIso(),
    };
    await this.kv.set(
      `${RUN_PREFIX}${kept.uniqueName}:${kept.runId}`,
      kept,
    );
    return kept;
  }

  async listRuns(uniqueName: string): Promise<DmqlKeptRun[]> {
    const name = validateUniqueName(uniqueName);
    const keys = await this.kv.list(`${RUN_PREFIX}${name}:`);
    const runs = (
      await Promise.all(
        keys.map(async (key) => (await this.kv.get<DmqlKeptRun>(key)) ?? null),
      )
    ).filter(
      (run): run is DmqlKeptRun =>
        run !== null && isJsonObject(run) && typeof run["runId"] === "string",
    );
    return runs.sort(
      (a, b) => b.keptAt.localeCompare(a.keptAt) || b.runId.localeCompare(a.runId),
    );
  }

  async deleteRun(uniqueName: string, runId: string): Promise<boolean> {
    const name = validateUniqueName(uniqueName);
    const key = `${RUN_PREFIX}${name}:${runId}`;
    const existing = await this.kv.get(key);
    if (existing === undefined) return false;
    await this.kv.delete(key);
    return true;
  }
}

/** An in-memory KV for tests and fake hosts; `bb.storage.kv`'s shape. */
export function memoryKv(): DmqlKv & { dump(): Map<string, unknown> } {
  const map = new Map<string, unknown>();
  return {
    async get<T>(key: string) {
      return map.get(key) as T | undefined;
    },
    async set(key: string, value: unknown) {
      map.set(key, value);
    },
    async delete(key: string) {
      map.delete(key);
    },
    async list(prefix?: string) {
      return [...map.keys()].filter(
        (key) => prefix === undefined || key.startsWith(prefix),
      );
    },
    dump() {
      return map;
    },
  };
}
