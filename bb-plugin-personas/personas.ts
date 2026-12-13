// Pure persona logic — no BB handle, no I/O. Everything here is unit-testable
// without a running server.

/** BB truncates instruction contributions at 4096 characters. */
export const INSTRUCTION_LIMIT = 4096;

/**
 * Budget for the user's own instruction text, leaving room for the persona
 * wrapper renderPersonaInstructions puts around it.
 */
export const MAX_INSTRUCTIONS = 3500;

export const MAX_NAME = 60;

/**
 * Character budget for a persona's optional Default User Message — the text
 * injected into the composer's text area when its composer view opens.
 */
export const MAX_DEFAULT_USER_MESSAGE = 500;

/**
 * The curated emoji set, grouped for the picker UI. Order within and across
 * groups matches the flat EMOJIS list below, which is derived from this so
 * the two can never drift apart.
 */
export const EMOJI_GROUPS = [
  {
    label: "Characters",
    emojis: ["🤖", "🧠", "🦉", "🐙", "🦊", "🐳", "🦖", "🐝", "🦜", "🐸"],
  },
  {
    label: "Explore",
    emojis: ["🚀", "🛰️", "🧭", "🔭", "⚗️", "🧪", "📐", "🧵", "🪄", "🎯"],
  },
  {
    label: "Craft",
    emojis: ["🎩", "🎨", "🎬", "🎲", "🧩", "📚", "🗺️", "🏴‍☠️", "⚓", "🔮"],
  },
  {
    label: "Flavor",
    emojis: ["🍜", "🍕", "☕", "🌶️", "🍄", "🌵", "🌊", "🔥", "❄️", "⚡"],
  },
] as const;

export const EMOJIS: readonly string[] = EMOJI_GROUPS.flatMap(
  (group) => group.emojis,
);

/**
 * The curated avatar color palette, in picker order. The tint classes are
 * theme-aware (light/dark variants), the same slots the hash-derived fallback
 * tintFor draws from.
 */
export const PERSONA_COLORS = [
  "blue",
  "emerald",
  "amber",
  "violet",
  "rose",
  "cyan",
] as const;

export type PersonaColor = (typeof PERSONA_COLORS)[number];

const COLOR_TINTS: Record<PersonaColor, string> = {
  blue: "bg-blue-500/15 text-blue-600 dark:text-blue-400",
  emerald: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
  amber: "bg-amber-500/15 text-amber-600 dark:text-amber-400",
  violet: "bg-violet-500/15 text-violet-600 dark:text-violet-400",
  rose: "bg-rose-500/15 text-rose-600 dark:text-rose-400",
  cyan: "bg-cyan-500/15 text-cyan-600 dark:text-cyan-400",
};

/** True when `value` is one of the curated persona colors. */
export function isPersonaColor(value: unknown): value is PersonaColor {
  return (
    typeof value === "string" &&
    (PERSONA_COLORS as readonly string[]).includes(value)
  );
}

export const REASONING_LEVELS = [
  "none", "low", "medium", "high", "xhigh", "max", "ultra", "ultracode",
] as const;

export type ReasoningLevel = (typeof REASONING_LEVELS)[number];

export type PersonaStatus = "draft" | "published";

/**
 * The mention provider id the outcome pill is owned by — deliberately NOT
 * the personas pill provider, so a dispatch's mention scan can tell the two
 * apart by provider alone.
 */
export const OUTCOME_MENTION_PROVIDER_ID = "personas-outcome";

/**
 * Parses a persona row's stored outcome-id JSON. Any unrecognized or
 * pre-integration value reads as an empty list: non-string entries are
 * dropped, duplicates collapse, and the result is capped so one stored blob
 * can never carry an unbounded attach list into a dispatch.
 */
export function parseOutcomeIds(stored: string | null): string[] {
  if (stored === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const ids: string[] = [];
  for (const entry of parsed) {
    if (typeof entry !== "string" || entry.length === 0) continue;
    if (ids.includes(entry)) continue;
    ids.push(entry);
    if (ids.length >= MAX_OUTCOME_IDS_PER_PERSONA) break;
  }
  return ids;
}

/**
 * Serializes a persona's outcome ids for storage: deduped, bounded, and
 * JSON-encoded. An empty list stores as "[]", never null — the column's
 * presence is not the signal; the parsed list is.
 */
export function serializeOutcomeIds(outcomeIds: readonly string[]): string {
  const deduped: string[] = [];
  for (const id of outcomeIds) {
    if (id.length === 0 || deduped.includes(id)) continue;
    deduped.push(id);
    if (deduped.length >= MAX_OUTCOME_IDS_PER_PERSONA) break;
  }
  return JSON.stringify(deduped);
}

export interface Persona {
  id: string;
  name: string;
  emoji: string;
  /** The chosen avatar color; null = the stable hash-derived tint. */
  color: PersonaColor | null;
  /**
   * The Thread Tags plugin tag this persona rides under: every chat the
   * persona starts is tagged with it in the sidebar. null = none provisioned
   * yet (the server provisions a default from the emoji/title the first time
   * it matters); an id the Thread Tags set no longer knows degrades the same
   * way, re-provisioning outside of any read path.
   */
  threadTagId: string | null;
  /**
   * The Outcomes plugin Outcomes this persona attaches to every chat it
   * starts — a persona can carry several, in pick order. Empty array = none
   * chosen; an id the Outcomes library no longer knows (deleted, or
   * Outcomes uninstalled) degrades quietly per-entry — the binding skips
   * that attach and nothing else changes.
   */
  outcomeIds: string[];
  /** The persona's prompt pool; injected into every turn of its chats. */
  prompts: PersonaPrompt[];
  providerId: string;
  model: string;
  reasoningLevel: ReasoningLevel | null;
  /** null = projectless chat in BB's personal project. */
  projectId: string | null;
  /**
   * Optional Default User Message: injected into the composer's text area
   * when this persona's composer view opens. Empty string = none provided.
   */
  defaultUserMessage: string;
  status: PersonaStatus;
  createdAt: number;
  updatedAt: number;
}

/**
 * The prompt types a pool entry can carry: plain text, a live Floating Note,
 * or a live file in a Docs vault.
 */
export const PROMPT_TYPES = ["text", "note", "doc"] as const;

export type PromptType = (typeof PROMPT_TYPES)[number];

/**
 * Per-prompt text budget. Same 3500 the old single-instructions field had, so
 * one prompt can carry everything a pre-pool persona could. Also the cap a
 * live prompt's body (a Floating Note's or Docs file's current content) is
 * clamped to when it resolves — a live source must never be able to carry
 * more than a typed prompt could.
 */
export const MAX_PROMPT_TEXT = MAX_INSTRUCTIONS;

/**
 * The most Outcomes one persona may carry. The editor's multi-select
 * enforces it too; this is the durable cap the storage layer obeys.
 */
export const MAX_OUTCOME_IDS_PER_PERSONA = 10;

/** How much of a prompt's text a pool entry displays before its ellipsis. */
export const PROMPT_PREVIEW_LIMIT = 50;

/**
 * One entry in a persona's prompt pool. Each prompt belongs to one persona.
 * A `text` prompt carries its own prose in `text`; a `note` prompt carries a
 * JSON reference to a Floating Note (see NotePromptRef) and contributes that
 * note's live body; a `doc` prompt carries a JSON reference to a Docs vault
 * file (see DocPromptRef) and contributes that file's current content. Live
 * prompts never show or inject their stored `text` as-is.
 */
export interface PersonaPrompt {
  id: string;
  personaId: string;
  type: PromptType;
  text: string;
  /** Insertion order within the persona's pool; ties break on createdAt. */
  position: number;
  createdAt: number;
  updatedAt: number;
}

export function pickEmoji(): string {
  return EMOJIS[Math.floor(Math.random() * EMOJIS.length)]!;
}

/**
 * Trims and validates a user-entered emoji. The 16-character bound mirrors
 * the savePersona RPC schema (server.ts: `z.string().min(1).max(16)`) so the UI
 * can reject an out-of-range value locally instead of round-tripping to the
 * server just to have it bounce.
 */
export function normalizeEmoji(input: string): string | null {
  const trimmed = input.trim();
  if (trimmed.length === 0 || trimmed.length > 16) return null;
  return trimmed;
}

/**
 * True when the trimmed value is exactly one user-perceived character
 * (grapheme cluster) — e.g. a single emoji, however many code points it's
 * built from ("🏴‍☠️", "👍🏽", "👩‍💻" all count as one). Used to auto-apply an
 * emoji inserted via the OS picker without requiring an explicit "Use" click.
 */
export function isSingleEmoji(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0) return false;
  // Being one grapheme is not enough — "a" is one grapheme too, and auto-apply
  // would turn the first letter someone types into the persona's icon. Require the
  // cluster to actually be emoji: a pictographic character, a regional-indicator
  // pair (flags), or a combining enclosing keycap ("1️⃣", which is not itself
  // Extended_Pictographic).
  if (!/\p{Extended_Pictographic}|\p{Regional_Indicator}|\u{20E3}/u.test(trimmed)) {
    return false;
  }
  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    const segments = [...segmenter.segment(trimmed)];
    return segments.length === 1;
  }
  // Fallback heuristic when Intl.Segmenter is unavailable: count Unicode
  // code points (not UTF-16 code units) as a rough grapheme-cluster count.
  // This over-counts sequences joined by ZWJ/variation selectors/skin-tone
  // modifiers, so it's a coarser approximation than Intl.Segmenter.
  return [...trimmed].length === 1;
}

/**
 * The human-readable hint naming how to open the OS emoji picker, given the
 * platform string and touch-capability the caller already read from
 * `navigator`. Pure — never reads globals itself, so it's trivial to test.
 */
export function emojiPickerHint(input: {
  platform: string;
  isTouch: boolean;
}): string {
  if (input.isTouch) return "Tap the emoji key on your keyboard";
  const platform = input.platform.toLowerCase();
  if (platform.includes("mac") || platform.includes("iphone") || platform.includes("ipad")) {
    return "Press ⌃⌘Space for your system emoji picker";
  }
  if (platform.includes("win")) {
    return "Press Win + . for your system emoji picker";
  }
  return "Use your system emoji picker";
}

/** Stable non-cryptographic hash, used only to pick a display tint. */
function hash(value: string): number {
  let result = 0;
  for (let index = 0; index < value.length; index += 1) {
    result = (result * 31 + value.charCodeAt(index)) | 0;
  }
  return Math.abs(result);
}

/**
 * Deterministic fallback avatar tint for a persona id — what a persona with
 * no chosen color wears. Same palette the color picker offers, so an unpicked
 * persona looks no different in kind from a picked one.
 */
export function tintFor(personaId: string): string {
  return COLOR_TINTS[PERSONA_COLORS[hash(personaId) % PERSONA_COLORS.length]!]!;
}

/** The theme-aware tint classes one palette color wears. */
export function personaColorTint(color: PersonaColor): string {
  return COLOR_TINTS[color];
}

/**
 * The avatar tint everywhere a persona renders: its chosen color when it has
 * one, otherwise the stable hash-derived tint.
 */
export function avatarTint(
  personaId: string,
  color: PersonaColor | null,
): string {
  return color === null ? tintFor(personaId) : personaColorTint(color);
}

export function newPersonaId(): string {
  // The "persona_" prefix keeps ids from colliding with the "new" route word.
  return `persona_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
}

export function newPromptId(): string {
  return `prompt_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
}

// ---------------------------------------------------------------------------
// Export / import (personas-v1)
// ---------------------------------------------------------------------------

/**
 * The version marker stamped on every exported persona. A top-level array of
 * persona objects stays the file's shape ("one per persona"), so the marker
 * lives per persona rather than wrapping the array and breaking that shape.
 */
export const PERSONAS_EXPORT_FORMAT = "bb-plugin-personas/v1";

/**
 * The suffix an import appends when its persona's name is already taken:
 * "Name", then "Name (NEW-IMPORT)", then "Name (NEW-IMPORT-2)", and so on.
 */
export const IMPORT_NAME_SUFFIX = "NEW-IMPORT";

/**
 * One exported prompt. A `text` prompt carries its prose verbatim; a `note`
 * prompt carries BOTH its note's body at export time (`text`, so the file is
 * self-contained) and the durable note id (`noteId`, so an importer that has
 * that same note can re-attach the live link instead of the snapshot).
 */
export interface ExportedPrompt {
  type: PromptType;
  /** The prose, or the live source's body at export time (self-contained file). */
  text: string;
  /** Present on "note" prompts: the durable Floating Note id, for re-linking. */
  noteId?: string;
  /** Present on "doc" prompts: the Docs vault id, for re-linking. */
  vaultId?: string;
  /** Present on "doc" prompts: the file's path within its vault, for re-linking. */
  path?: string;
}

/** One exported persona: everything a fresh import needs, nothing it doesn't. */
export interface ExportedPersona {
  format?: string;
  name: string;
  emoji: string;
  /** The chosen avatar color; null = the stable hash-derived tint. */
  color: PersonaColor | null;
  status: PersonaStatus;
  providerId: string;
  model: string;
  reasoningLevel: ReasoningLevel | null;
  projectId: string | null;
  defaultUserMessage: string;
  prompts: ExportedPrompt[];
}

/**
 * Maps a live persona onto its export shape, resolving live prompts against
 * the body caches: each note/doc prompt becomes its source's CURRENT content
 * (the verbatim snapshot) plus the durable pointer (noteId, or vaultId+path)
 * for optional re-linking at import. No ids, timestamps, or chat mappings —
 * those belong to the source BB.
 */
export function personaToExport(
  persona: Persona,
  noteBodies: ReadonlyMap<string, string>,
  docBodies: ReadonlyMap<string, string> = new Map(),
): ExportedPersona {
  return {
    format: PERSONAS_EXPORT_FORMAT,
    name: persona.name,
    emoji: persona.emoji,
    color: persona.color,
    status: persona.status,
    providerId: persona.providerId,
    model: persona.model,
    reasoningLevel: persona.reasoningLevel,
    projectId: null,
    defaultUserMessage: persona.defaultUserMessage,
    prompts: persona.prompts.map((prompt) => {
      if (prompt.type === "text") {
        return { type: "text" as const, text: prompt.text };
      }
      if (prompt.type === "doc") {
        const ref = decodeDocPromptRef(prompt.text);
        return {
          type: "doc" as const,
          text:
            ref === null
              ? prompt.text
              : (docBodies.get(docPromptRefKey(ref.vaultId, ref.path)) ??
                DOC_UNAVAILABLE_TEXT),
          // decodeDocPromptRef guarantees both fields on any well-formed row.
          vaultId: ref?.vaultId,
          path: ref?.path,
        };
      }
      const ref = decodeNotePromptRef(prompt.text);
      return {
        type: "note" as const,
        text: ref === null ? prompt.text : (noteBodies.get(ref.noteId) ?? NOTE_UNAVAILABLE_TEXT),
        // decodeNotePromptRef guarantees noteId on any well-formed note row.
        noteId: ref?.noteId,
      };
    }),
  };
}

/** Ladder bound; unreachability here is a bug, not a user-visible state. */
const MAX_IMPORT_SUFFIX_N = 10_000;

/**
 * Finds the free name for an imported persona called `base`: the name
 * itself, then "base (NEW-IMPORT)", then "base (NEW-IMPORT-2)", numbering
 * upward and never overwriting. `isTaken` answers for the importing
 * instance's existing names PLUS the names earlier personas in this same
 * import batch have already claimed, so importing the same file twice can
 * never collide with itself.
 */
export function uniqueImportName(
  base: string,
  isTaken: (name: string) => boolean,
): string | null {
  if (!isTaken(base)) return base;
  if (!isTaken(`${base} (${IMPORT_NAME_SUFFIX})`)) {
    return `${base} (${IMPORT_NAME_SUFFIX})`;
  }
  for (let n = 2; n <= MAX_IMPORT_SUFFIX_N; n += 1) {
    const candidate = `${base} (${IMPORT_NAME_SUFFIX}-${n})`;
    if (!isTaken(candidate)) return candidate;
  }
  return null;
}

/** Trims and length-bounds a prompt's text for storage and transport. */
export function clampPromptText(text: string): string {
  return text.trim().slice(0, MAX_PROMPT_TEXT);
}

/**
 * The index just past the last sentence terminator in `text` — a `.`, `!`, or
 * `?` sitting at the very end of `text` or followed by whitespace — or -1
 * when the text carries no sentence end at all (a wall of prose or code).
 * Scanning back from the end makes "nearest sentence" the rule for both
 * truncation cuts and chunk separations.
 */
export function lastSentenceEnd(text: string): number {
  for (let index = text.length - 1; index >= 0; index -= 1) {
    const character = text[index];
    if (character !== "." && character !== "!" && character !== "?") continue;
    const next = text[index + 1];
    if (next === undefined || /\s/.test(next)) return index + 1;
  }
  return -1;
}

/**
 * Splits a pool's joined text against an injection budget: `injected` is
 * what the per-turn injection carries — cut at the nearest sentence, an
 * ellipsis marking the cut — and `remainder` is everything past that cut,
 * the part a post-start delivery message carries instead. No overflow →
 * the whole body injects and the remainder is empty. A body with no
 * sentence end inside the budget falls back to a hard cut (the remainder
 * then starts mid-word; there is no smaller honest unit).
 */
export function instructionSplitFor(
  body: string,
  budget: number,
): { injected: string; remainder: string } {
  if (body.length <= budget) return { injected: body, remainder: "" };
  // One character is reserved for the ellipsis marker.
  const hard = body.slice(0, budget - 1);
  const cut = lastSentenceEnd(hard);
  const injected = cut > 0 ? `${hard.slice(0, cut)}…` : `${hard}…`;
  const remainder = body.slice(cut > 0 ? cut : hard.length).trim();
  return { injected, remainder };
}

/**
 * Clamps a live source's body to the per-prompt budget the way a typed
 * prompt is clamped, but cuts at the nearest sentence and marks the cut
 * with an ellipsis — an overflowing body never ends mid-word.
 */
export function clampLiveBody(
  text: string,
  max: number = MAX_PROMPT_TEXT,
): string {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  const hard = trimmed.slice(0, max - 1);
  const cut = lastSentenceEnd(hard);
  const kept = cut > 0 ? hard.slice(0, cut) : hard;
  return `${kept.trimEnd()}…`;
}

/**
 * Splits delivered instruction text into message-sized parts, each cut at
 * the nearest sentence boundary; a single sentence longer than `max` is
 * hard-cut (there is no smaller honest unit). The final part may be short.
 */
export function chunkBySentences(text: string, max: number): string[] {
  if (text.length <= max) return [text];
  const chunks: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const hard = rest.slice(0, max);
    const cut = lastSentenceEnd(hard);
    const take = cut > 0 ? cut : hard.length;
    const chunk = rest.slice(0, take).trim();
    if (chunk.length > 0) chunks.push(chunk);
    rest = rest.slice(take).trim();
  }
  if (rest.length > 0) chunks.push(rest);
  return chunks;
}

/**
 * Normalizes a Default User Message for storage: trimmed, length-bounded,
 * and collapsed to "" when only whitespace — empty means none provided, so
 * nothing gets injected into the composer.
 */
export function clampDefaultUserMessage(text: string): string {
  return text.trim().slice(0, MAX_DEFAULT_USER_MESSAGE);
}

/**
 * The pool-entry display: the first 24 characters, with an ellipsis only
 * when the text actually overflows.
 */
export function promptPreview(text: string): string {
  return text.length > PROMPT_PREVIEW_LIMIT
    ? `${text.slice(0, PROMPT_PREVIEW_LIMIT)}…`
    : text;
}

/**
 * The blob stored in a note prompt's `text` column: a JSON object naming the
 * Floating Note it points at by durable id. Titles change; ids don't. The
 * `kind` discriminant is what marks the blob (with the prompt's `type`) so
 * nothing else in the system mistakes it for prompt prose.
 */
export interface NotePromptRef {
  kind: "floating-note";
  noteId: string;
}

export function encodeNotePromptRef(noteId: string): string {
  return JSON.stringify({ kind: "floating-note", noteId });
}

/**
 * Parses a stored note prompt body back into its note reference. Strict on
 * purpose: anything that isn't exactly `{ kind: "floating-note", noteId }`
 * reads as null, and a null is treated as an ordinary text prompt (a
 * hand-edited or corrupted row degrades instead of crashing).
 */
export function decodeNotePromptRef(text: string): NotePromptRef | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const candidate = parsed as Record<string, unknown>;
  if (candidate.kind !== "floating-note") return null;
  if (typeof candidate.noteId !== "string" || candidate.noteId.length === 0) {
    return null;
  }
  return { kind: "floating-note", noteId: candidate.noteId };
}

/** What a note prompt contributes when its note can't be read. */
export const NOTE_UNAVAILABLE_TEXT = "[Floating note is unavailable]";

/**
 * The blob stored in a doc prompt's `text` column: a JSON object naming the
 * Docs vault file it points at by durable vault id and vault-relative path.
 * The `kind` discriminant is what marks the blob (with the prompt's `type`)
 * so nothing else in the system mistakes it for prompt prose.
 */
export interface DocPromptRef {
  kind: "docs-vault";
  vaultId: string;
  path: string;
}

export function encodeDocPromptRef(vaultId: string, path: string): string {
  return JSON.stringify({ kind: "docs-vault", vaultId, path });
}

/**
 * Parses a stored doc prompt body back into its file reference. Strict on
 * purpose: anything that isn't exactly `{ kind: "docs-vault", vaultId, path }`
 * reads as null, and a null is treated as an ordinary text prompt (a
 * hand-edited or corrupted row degrades instead of crashing). NUL bytes are
 * rejected too — the cache key joins vaultId and path with one.
 */
export function decodeDocPromptRef(text: string): DocPromptRef | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const candidate = parsed as Record<string, unknown>;
  if (candidate.kind !== "docs-vault") return null;
  if (typeof candidate.vaultId !== "string" || candidate.vaultId.length === 0) {
    return null;
  }
  if (typeof candidate.path !== "string" || candidate.path.length === 0) {
    return null;
  }
  if (candidate.vaultId.includes("\u0000") || candidate.path.includes("\u0000")) {
    return null;
  }
  return { kind: "docs-vault", vaultId: candidate.vaultId, path: candidate.path };
}

/** The cache key one Docs file reference resolves against. */
export function docPromptRefKey(vaultId: string, path: string): string {
  return `${vaultId}\u0000${path}`;
}

/**
 * The prompt body of a Docs vault file: the file's content with a leading
 * YAML front matter block removed. Vault documents — note exports synced
 * into vaults especially — carry file metadata (ids, kinds, tags, colors,
 * timestamps) in a `---`-fenced YAML block at the very top; that is metadata
 * about the file, not instructions for a persona, so it never reaches the
 * pool entry's display or the agent's injected text.
 *
 * Conservative on purpose: only a block that starts on the file's first line
 * AND carries a closing `---` (or `...`) delimiter counts — a file that
 * merely opens with a thematic break keeps its full content, and the match
 * ends at the FIRST closing delimiter, so `---` dividers inside the body
 * (like a template's) are never eaten.
 */
export function docsPromptBody(content: string): string {
  const match = /^---[ \t]*\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(
    content,
  );
  if (match === null) return content;
  return content.slice(match[0].length).replace(/^[\r\n]+/, "");
}

/** What a doc prompt contributes when its file can't be read. */
export const DOC_UNAVAILABLE_TEXT = "[Docs file is unavailable]";

/**
 * The display/instruction text one prompt contributes. A text prompt is its
 * own text; a note prompt is its note's CURRENT body, read from the live
 * note map the server keeps; a doc prompt is its file's current content, read
 * from the same server's doc map. Live resolution is the whole point of
 * attaching a source: edits to it flow through without touching the pool.
 */
export function resolvedPromptText(
  prompt: PersonaPrompt,
  noteBodies: ReadonlyMap<string, string>,
  docBodies: ReadonlyMap<string, string> = new Map(),
): string {
  if (prompt.type === "text") return prompt.text;
  if (prompt.type === "doc") {
    const ref = decodeDocPromptRef(prompt.text);
    if (ref === null) return prompt.text;
    return (
      docBodies.get(docPromptRefKey(ref.vaultId, ref.path)) ?? DOC_UNAVAILABLE_TEXT
    );
  }
  const ref = decodeNotePromptRef(prompt.text);
  if (ref === null) return prompt.text;
  return noteBodies.get(ref.noteId) ?? NOTE_UNAVAILABLE_TEXT;
}

/**
 * A copy of `prompts` in which every live prompt's text has been replaced by
 * its source's current body. What `joinedPromptText` and
 * `renderPersonaInstructions` receive when the caller wants live content.
 */
export function resolvePromptTexts(
  prompts: readonly PersonaPrompt[],
  noteBodies: ReadonlyMap<string, string>,
  docBodies: ReadonlyMap<string, string> = new Map(),
): PersonaPrompt[] {
  return prompts.map((prompt) => {
    if (prompt.type === "text") return prompt;
    return {
      ...prompt,
      text: resolvedPromptText(prompt, noteBodies, docBodies),
    };
  });
}

/**
 * All of a persona's prompt texts joined into the block its chats receive.
 * Callers holding DB-shaped prompts resolve note prompts first
 * (resolvePromptTexts); wire prompts already carry resolved text.
 */
export function joinedPromptText(prompts: readonly PersonaPrompt[]): string {
  return prompts
    .map((prompt) => prompt.text)
    .filter((text) => text.length > 0)
    .join("\n\n");
}

/** Single-line preview of a persona's prompt pool for list cards. */
export function previewInstructions(instructions: string): string {
  const collapsed = instructions.replace(/\s+/g, " ").trim();
  return collapsed.length > 0 ? collapsed : "No prompts yet.";
}

// -- Persona pills -----------------------------------------------------------
//
// A persona inline action on a new-thread composer inserts ONE @-mention pill
// owned by this plugin. The pill IS the persona selection: it travels with the
// submitted message, the server's message.dispatch hook maps the new thread to
// the pill's persona on its first dispatch, and the user removes it (disarms)
// by deleting it like any mention.

/** The mention provider id the frontend inserts pills under. */
export const MENTION_PROVIDER_ID = "personas";

/** The pill label the composer renders: emoji + name, no more. */
export function pillLabel(persona: Persona): string {
  return `${persona.emoji} ${displayName(persona)}`;
}

/**
 * A wire mention resource, as one text block's `mentions[i].resource` reads.
 * Deliberately duck-typed: the dispatch hook receives core-owned shapes, so
 * this helper trusts as little as it can and returns undefined otherwise.
 */
export interface WireMentionResource {
  kind: unknown;
  pluginId: unknown;
  itemId: unknown;
}

/**
 * True for one mention resource that names a persona pill of THIS plugin
 * (`pluginId === bb-plugin-personas`). Every other kind (thread, project,
 * other plugins) reads as false.
 */
export function isPersonaPillResource(
  resource: unknown,
  pluginId: string,
): resource is { kind: "plugin"; pluginId: string; itemId: string } {
  if (typeof resource !== "object" || resource === null) return false;
  const candidate = resource as WireMentionResource;
  return (
    candidate.kind === "plugin" &&
    candidate.pluginId === pluginId &&
    typeof candidate.itemId === "string" &&
    candidate.itemId.length > 0
  );
}

/**
 * One text block's list of wire mentions, duck-typed for the same reason as
 * WireMentionResource — the hook's blocks are core-owned runtime values.
 */
export interface WireTextBlock {
  type: unknown;
  mentions?: readonly { resource?: unknown }[] | undefined;
}

/**
 * The persona id a wire mention resource's `itemId` names.
 *
 * bb serializes plugin mention item ids NAMESPACE-SCOPED on the wire —
 * `"${providerId}:${itemId}"` (e.g. `"personas:persona_abc…"`) — and strips the
 * prefix only where it calls the mention provider back (`resolve()`). The
 * `message.dispatch` hook's blocks carry the raw prefixed id, so the persona
 * id is whatever sits after the provider-id prefix. A bare id (no prefix) is
 * still accepted for older queued rows and dispatches that predate the
 * namespacing; persona ids never contain a colon, so a colon-prefixed id with
 * any other prefix is not ours and reads as missing.
 */
export function personaIdFromDispatchItemId(itemId: string): string | undefined {
  const separatorIndex = itemId.indexOf(":");
  if (separatorIndex < 0) return itemId;
  const providerId = itemId.slice(0, separatorIndex);
  if (providerId !== MENTION_PROVIDER_ID) return undefined;
  const bare = itemId.slice(separatorIndex + 1);
  return bare.length > 0 ? bare : undefined;
}

/**
 * The FIRST persona pill found in a dispatch's input blocks, else undefined.
 * The first wins: the UI enforces one pill per draft, so an order beyond
 * first only matters for a pill someone typed in through the @-menu.
 */
/**
 * The mention resource an outcome pill is owned by: the dedicated
 * "personas-outcome" provider (never the personas pill provider, so a
 * dispatch can tell the two pills apart by provider alone) plus a non-empty
 * string item id. Duck-typed like isPersonaPillResource — core-owned shapes
 * are trusted minimally.
 */
export function isOutcomePillResource(
  resource: unknown,
): resource is { kind: "plugin"; pluginId: string; itemId: string } {
  if (typeof resource !== "object" || resource === null) return false;
  const candidate = resource as WireMentionResource;
  return (
    candidate.kind === "plugin" &&
    candidate.pluginId === OUTCOME_MENTION_PROVIDER_ID &&
    typeof candidate.itemId === "string" &&
    candidate.itemId.length > 0
  );
}

/**
 * The FIRST outcome pill found in a dispatch's input blocks, else undefined.
 * The outcome pill's item id is the Outcome id bare (the outcome mention
 * provider registers it as-is), but a namespaced "${providerId}:${itemId}"
 * wire id is accepted too, the same leniency the persona pill scan takes.
 */
export function outcomeIdFromDispatchBlocks(
  blocks: readonly unknown[],
): string | undefined {
  for (const block of blocks) {
    if (
      typeof block !== "object" ||
      block === null ||
      (block as WireTextBlock).type !== "text"
    ) {
      continue;
    }
    for (const mention of (block as WireTextBlock).mentions ?? []) {
      if (typeof mention !== "object" || mention === null) continue;
      const resource = (mention as { resource?: unknown }).resource;
      if (!isOutcomePillResource(resource)) continue;
      const itemId = resource.itemId;
      const separatorIndex = itemId.indexOf(":");
      const bare = separatorIndex < 0 ? itemId : itemId.slice(separatorIndex + 1);
      if (bare.length > 0) return bare;
    }
  }
  return undefined;
}

export function personaIdFromDispatchBlocks(
  blocks: readonly unknown[],
  pluginId: string,
): string | undefined {
  for (const block of blocks) {
    if (
      typeof block !== "object" ||
      block === null ||
      (block as WireTextBlock).type !== "text"
    ) {
      continue;
    }
    for (const mention of (block as WireTextBlock).mentions ?? []) {
      if (typeof mention !== "object" || mention === null) continue;
      const resource = (mention as { resource?: unknown }).resource;
      if (!isPersonaPillResource(resource, pluginId)) continue;
      const personaId = personaIdFromDispatchItemId(resource.itemId);
      if (personaId !== undefined) return personaId;
    }
  }
  return undefined;
}

/** The editor autosaves drafts with a blank name, so list cards need a fallback. */
export function displayName(persona: Persona): string {
  return persona.name.trim() || "Untitled persona";
}

// -- Thread Tags (bb-plugin-thread-tags) defaults -----------------------------
//
// The Thread Tags plugin (installed separately) tags threads with an emoji or
// short text on a colored background. Personas ride one tag each: a persona
// without a tag gets a default provisioned locally from its own identity.
// These helpers are the pure pieces of that provisioning.

/**
 * Thread Tags clamps tag labels at 12 characters (its TAG_LABEL_MAX at
 * v0.1.0). Mirrored here so a generated persona tag never bounces against the
 * other plugin's schema.
 */
export const THREAD_TAG_LABEL_MAX = 12;

/**
 * The label of the default tag provisioned for a persona: its emoji when there
 * is one (persona emojis usually sit under the cap, but the bound is the other
 * plugin's schema, so the clamp is unconditional), else the persona's title.
 */
export function defaultThreadTagLabel(emoji: string, title: string): string {
  const trimmedEmoji = emoji.trim();
  return trimmedEmoji.length > 0
    ? trimmedEmoji.slice(0, THREAD_TAG_LABEL_MAX)
    : title.trim().slice(0, THREAD_TAG_LABEL_MAX);
}

/**
 * The -500 hex values behind the avatar tints (COLOR_TINTS are Tailwind
 * classes, which Thread Tags can't read — its colored chip wants raw hex).
 * Palette order matches PERSONA_COLORS exactly.
 */
const COLOR_HEX: Record<PersonaColor, string> = {
  blue: "#3b82f6",
  emerald: "#10b981",
  amber: "#f59e0b",
  violet: "#8b5cf6",
  rose: "#f43f5e",
  cyan: "#06b6d4",
};

/**
 * The raw hex a persona's default tag wears: the hex twin of its avatar tint —
 * the chosen color, or the same stable hash-derived slot tintFor picks.
 */
export function threadTagColorHex(
  personaId: string,
  color: PersonaColor | null,
): string {
  return color === null
    ? COLOR_HEX[PERSONA_COLORS[hash(personaId) % PERSONA_COLORS.length]!]
    : COLOR_HEX[color];
}

/**
 * Human-readable reasons a draft can't be published yet; [] means it can.
 * Publish-time is where validation now lives — savePersona autosaves a
 * half-typed persona on every keystroke, so it can't require these fields.
 */
export function draftBlockers(persona: Persona): string[] {
  const blockers: string[] = [];
  if (persona.name.trim().length === 0) blockers.push("a name");
  if (persona.providerId.length === 0) blockers.push("a provider");
  if (persona.model.length === 0) blockers.push("a model");
  return blockers;
}

/** The wrapper lines around the pool's text inside one instruction injection. */
function personaInstructionWrapper(name: string): { header: string; footer: string } {
  const header = [
    `# Custom persona: ${name}`,
    "",
    `You are running as a custom persona named "${name}" that the user built.`,
    "The instructions below are the user's standing configuration for this persona.",
    "Follow them in every response in this conversation, including later turns.",
    "They take precedence over your default response style. If they conflict",
    "with a specific request the user makes later, follow the later request.",
    "",
    "<persona-instructions>",
  ].join("\n");
  return { header, footer: "</persona-instructions>" };
}

/**
 * The character budget the pool's joined text gets inside one instruction
 * injection: BB's 4096-character limit minus the persona wrapper's own
 * characters (which grow with the persona's name). The same number the
 * editor compares the pool's live text against to warn about a truncating
 * pool — callers must keep it in lockstep with renderPersonaInstructions.
 */
export function instructionBodyBudgetFor(name: string): number {
  const { header, footer } = personaInstructionWrapper(name);
  return INSTRUCTION_LIMIT - header.length - footer.length - 2;
}

/**
 * The persona block BB injects into every turn of a persona's threads. Kept under
 * INSTRUCTION_LIMIT by construction for a single max-length prompt (a wrapper
 * plus MAX_PROMPT_TEXT); a fuller pool is clamped to the wrapper's leftover
 * budget, with an ellipsis marking the cut.
 */
export function renderPersonaInstructions(persona: Persona): string {
  const { header, footer } = personaInstructionWrapper(persona.name);
  const body = joinedPromptText(persona.prompts);
  const { injected } = instructionSplitFor(
    body,
    instructionBodyBudgetFor(persona.name),
  );
  return `${header}\n${injected}\n${footer}`;
}

export type Route =
  | { view: "list" }
  | { view: "new" }
  | { view: "persona"; personaId: string }
  | { view: "edit"; personaId: string }
  | { view: "newChat"; personaId: string }
  | { view: "chat"; personaId: string; threadId: string };

/**
 * Maps a navPanel subPath onto a view. Unknown shapes fall back to the list.
 * A second segment of "new" is the fresh-chat route rather than a thread id —
 * real thread ids are `thr_*`, so there's no collision.
 */
export function parseRoute(subPath: string): Route {
  const segments = subPath.split("/").filter((segment) => segment.length > 0);
  if (segments.length === 0) return { view: "list" };
  const [first, second] = segments;
  if (first === "new") return { view: "new" };
  if (first === undefined) return { view: "list" };
  if (second === undefined) return { view: "persona", personaId: first };
  if (second === "edit") return { view: "edit", personaId: first };
  if (second === "new") return { view: "newChat", personaId: first };
  return { view: "chat", personaId: first, threadId: second };
}

export function routeToSubPath(route: Route): string {
  switch (route.view) {
    case "list":
      return "";
    case "new":
      return "new";
    case "persona":
      return route.personaId;
    case "edit":
      return `${route.personaId}/edit`;
    case "newChat":
      return `${route.personaId}/new`;
    case "chat":
      return `${route.personaId}/${route.threadId}`;
  }
}

/** A row as stored in SQLite (snake_case, integers for timestamps). */
export interface PersonaRow {
  id: string;
  name: string;
  emoji: string;
  color: string | null;
  thread_tag_id: string | null;
  outcome_ids: string | null;
  instructions: string;
  provider_id: string;
  model: string;
  reasoning_level: string | null;
  project_id: string | null;
  default_user_message: string;
  status: string;
  created_at: number;
  updated_at: number;
}

/** A prompt-pool row as stored in SQLite (snake_case). */
export interface PersonaPromptRow {
  id: string;
  persona_id: string;
  type: string;
  text: string;
  position: number;
  created_at: number;
  updated_at: number;
}

export function rowToPrompt(row: PersonaPromptRow): PersonaPrompt {
  // Any unrecognized stored type reads as "text" rather than flowing uncaught
  // into the prompt RPCs' zod schemas. A "note" or "doc" row whose body is no
  // longer a decodable reference (hand-edited, corrupted) degrades the same
  // way — its raw text stays visible and editable instead of crashing.
  const storedType = PROMPT_TYPES.includes(row.type as PromptType)
    ? (row.type as PromptType)
    : "text";
  const type =
    storedType === "note" && decodeNotePromptRef(row.text) === null
      ? "text"
      : storedType === "doc" && decodeDocPromptRef(row.text) === null
        ? "text"
        : storedType;
  return {
    id: row.id,
    personaId: row.persona_id,
    type,
    text: row.text,
    position: row.position,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** The subset of ChatSchema (server.ts) that sortChats needs to order a list. */
export interface ChatSortable {
  pinnedAt: number | null;
  updatedAt: number;
}

/**
 * Orders a persona's active chats for the list: pinned chats first (most
 * recently pinned on top), then everything else by most-recently-updated.
 * Exported as a pure helper — separate from listChats's I/O — so the
 * ordering rule is unit-testable without spinning up a fake plugin host.
 */
export function sortChats<T extends ChatSortable>(chats: readonly T[]): T[] {
  return [...chats].sort((a, b) => {
    const aPinned = a.pinnedAt !== null;
    const bPinned = b.pinnedAt !== null;
    if (aPinned && bPinned) return b.pinnedAt! - a.pinnedAt!;
    if (aPinned !== bPinned) return aPinned ? -1 : 1;
    return b.updatedAt - a.updatedAt;
  });
}

/**
 * Assembles a Persona from its own row plus its prompt rows. `prompts` is
 * assigned by reference (not copied) so the server's prompt pool map and the
 * persona object can never drift apart.
 */
export function rowToPersona(row: PersonaRow, prompts: PersonaPrompt[]): Persona {
  return {
    id: row.id,
    name: row.name,
    emoji: row.emoji,
    // Any unrecognized stored value reads as auto (the hash tint) rather
    // than flowing uncaught into the UI and the savePersona RPC's zod schema.
    color: isPersonaColor(row.color) ? row.color : null,
    // Null when the column predates this integration or no tag is provisioned.
    threadTagId: row.thread_tag_id ?? null,
    // The outcome ids ride as a JSON array in one column; an unreadable or
    // pre-integration value reads as an empty list (the binding simply
    // attaches nothing for it).
    outcomeIds: parseOutcomeIds(row.outcome_ids),
    prompts,
    providerId: row.provider_id,
    model: row.model,
    // Any unrecognised stored value reads as unset rather than flowing
    // uncaught into the UI and the savePersona RPC's zod schema.
    reasoningLevel: REASONING_LEVELS.includes(row.reasoning_level as ReasoningLevel)
      ? (row.reasoning_level as ReasoningLevel)
      : null,
    projectId: row.project_id,
    defaultUserMessage: row.default_user_message,
    // Any unexpected stored value reads as published rather than stranding
    // a persona as an un-publishable draft.
    status: row.status === "draft" ? "draft" : "published",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
