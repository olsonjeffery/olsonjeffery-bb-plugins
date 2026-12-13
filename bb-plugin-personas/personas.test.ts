import { describe, expect, it } from "vitest";
import {
  avatarTint,
  clampDefaultUserMessage,
  clampLiveBody,
  clampPromptText,
  chunkBySentences,
  decodeDocPromptRef,
  decodeNotePromptRef,
  displayName,
  docPromptRefKey,
  DOC_UNAVAILABLE_TEXT,
  draftBlockers,
  emojiPickerHint,
  encodeDocPromptRef,
  encodeNotePromptRef,
  EMOJI_GROUPS,
  EMOJIS,
  docsPromptBody,
  INSTRUCTION_LIMIT,
  instructionBodyBudgetFor,
  instructionSplitFor,
  isPersonaColor,
  isSingleEmoji,
  joinedPromptText,
  MAX_DEFAULT_USER_MESSAGE,
  MAX_INSTRUCTIONS,
  MAX_NAME,
  MAX_PROMPT_TEXT,
  newPromptId,
  NOTE_UNAVAILABLE_TEXT,
  lastSentenceEnd,
  normalizeEmoji,
  parseRoute,
  personaColorTint,
  personaToExport,
  PERSONA_COLORS,
  personaIdFromDispatchItemId,
  pickEmoji,
  PROMPT_PREVIEW_LIMIT,
  PROMPT_TYPES,
  promptPreview,
  previewInstructions,
  REASONING_LEVELS,
  renderPersonaInstructions,
  resolvePromptTexts,
  resolvedPromptText,
  routeToSubPath,
  rowToPersona,
  rowToPrompt,
  sortChats,
  tintFor,
  uniqueImportName,
  type Persona,
  type PersonaPrompt,
  type PersonaPromptRow,
  type PersonaRow,
} from "./personas.js";

const persona: Persona = {
  id: "persona_1",
  name: "Pirate",
  emoji: "🏴‍☠️",
  color: null,
  threadTagId: null,
  outcomeIds: [],
  prompts: [
    {
      id: "prompt_1",
      personaId: "persona_1",
      type: "text",
      text: "Always answer in pirate speak.",
      position: 0,
      createdAt: 0,
      updatedAt: 0,
    },
  ],
  providerId: "codex",
  model: "gpt-5.5",
  reasoningLevel: "medium",
  projectId: null,
  defaultUserMessage: "",
  status: "published",
  createdAt: 0,
  updatedAt: 0,
};

describe("parseRoute", () => {
  it("maps every subPath shape", () => {
    expect(parseRoute("")).toEqual({ view: "list" });
    expect(parseRoute("new")).toEqual({ view: "new" });
    expect(parseRoute("persona_1")).toEqual({ view: "persona", personaId: "persona_1" });
    expect(parseRoute("persona_1/edit")).toEqual({ view: "edit", personaId: "persona_1" });
    expect(parseRoute("persona_1/new")).toEqual({
      view: "newChat",
      personaId: "persona_1",
    });
    expect(parseRoute("persona_1/thr_9")).toEqual({
      view: "chat",
      personaId: "persona_1",
      threadId: "thr_9",
    });
  });

  it("tolerates stray slashes", () => {
    expect(parseRoute("/")).toEqual({ view: "list" });
    expect(parseRoute("/persona_1/")).toEqual({ view: "persona", personaId: "persona_1" });
  });

  it("round-trips through routeToSubPath", () => {
    for (const subPath of [
      "",
      "new",
      "persona_1",
      "persona_1/edit",
      "persona_1/new",
      "persona_1/thr_9",
    ]) {
      expect(routeToSubPath(parseRoute(subPath))).toBe(subPath);
    }
  });
});

describe("draftBlockers", () => {
  it("returns [] when name, provider, and model are all present", () => {
    expect(draftBlockers(persona)).toEqual([]);
  });

  it("reports a missing name", () => {
    expect(draftBlockers({ ...persona, name: "  " })).toEqual(["a name"]);
  });

  it("reports a missing provider", () => {
    expect(draftBlockers({ ...persona, providerId: "" })).toEqual(["a provider"]);
  });

  it("reports a missing model", () => {
    expect(draftBlockers({ ...persona, model: "" })).toEqual(["a model"]);
  });

  it("reports every missing field, in name/provider/model order", () => {
    expect(
      draftBlockers({ ...persona, name: "", providerId: "", model: "" }),
    ).toEqual(["a name", "a provider", "a model"]);
  });
});

describe("displayName", () => {
  it("returns the trimmed name when set", () => {
    expect(displayName(persona)).toBe("Pirate");
  });

  it("falls back to a placeholder for a blank name", () => {
    expect(displayName({ ...persona, name: "" })).toBe("Untitled persona");
  });

  it("falls back to a placeholder for a whitespace-only name", () => {
    expect(displayName({ ...persona, name: "   " })).toBe("Untitled persona");
  });
});

describe("renderPersonaInstructions", () => {
  const prompt = (text: string, position: number): PersonaPrompt => ({
    id: `prompt_${position}`,
    personaId: persona.id,
    type: "text",
    text,
    position,
    createdAt: 0,
    updatedAt: 0,
  });

  it("includes the name and every prompt's text", () => {
    const rendered = renderPersonaInstructions({
      ...persona,
      prompts: [prompt("Always answer in pirate speak.", 0), prompt("Never break character.", 1)],
    });
    expect(rendered).toContain("Pirate");
    expect(rendered).toContain("Always answer in pirate speak.");
    expect(rendered).toContain("Never break character.");
  });

  it("stays under BB's instruction limit at maximum single-prompt length", () => {
    const rendered = renderPersonaInstructions({
      ...persona,
      name: "x".repeat(60),
      prompts: [prompt("y".repeat(MAX_PROMPT_TEXT), 0)],
    });
    expect(rendered.length).toBeLessThanOrEqual(INSTRUCTION_LIMIT);
  });

  it("clamps a pool whose joined text exceeds BB's instruction limit", () => {
    const rendered = renderPersonaInstructions({
      ...persona,
      prompts: [
        prompt("y".repeat(MAX_PROMPT_TEXT), 0),
        prompt(`${"z".repeat(MAX_PROMPT_TEXT - 12)}TAIL_MARKER`, 1),
      ],
    });
    expect(rendered.length).toBeLessThanOrEqual(INSTRUCTION_LIMIT);
    // The cut is marked, the wrapper closes cleanly after it, and the
    // second prompt's tail — past the budget — never makes it in.
    expect(rendered).toContain("…");
    expect(rendered.endsWith("</persona-instructions>")).toBe(true);
    expect(rendered).not.toContain("TAIL_MARKER");
  });

  it("cuts an overflowing pool at the nearest sentence, not mid-word", () => {
    const rendered = renderPersonaInstructions({
      ...persona,
      prompts: [
        prompt(`First sentence here. ${"x".repeat(3700)}`, 0),
      ],
    });
    // The injection keeps the sentence, marks the cut, and carries none of
    // the second sentence's body.
    expect(rendered).toContain("First sentence here.…");
    expect(rendered).not.toContain("xxxxxxxxxx");
    expect(rendered.endsWith("</persona-instructions>")).toBe(true);
    expect(rendered.length).toBeLessThanOrEqual(INSTRUCTION_LIMIT);
  });

  it("renders the wrapper with an empty pool rather than nothing at all", () => {
    const rendered = renderPersonaInstructions({ ...persona, prompts: [] });
    expect(rendered).toContain("Pirate");
    expect(rendered).toContain("<persona-instructions>\n\n</persona-instructions>");
  });
});

describe("instructionBodyBudgetFor", () => {
  it("is the exact budget renderPersonaInstructions clamps against, in lockstep", () => {
    const name = "Review Changes";
    const budget = instructionBodyBudgetFor(name);
    // A pool at exactly the budget is NOT cut: no ellipsis, full text in.
    const fits = renderPersonaInstructions({
      ...persona,
      name,
      prompts: [{
        id: "prompt_1",
        personaId: persona.id,
        type: "text",
        text: "w".repeat(budget),
        position: 0,
        createdAt: 0,
        updatedAt: 0,
      }],
    });
    expect(fits).not.toContain("…");
    expect(fits).toContain("w".repeat(budget));
    expect(fits.length).toBeLessThanOrEqual(INSTRUCTION_LIMIT);

    // One character over IS cut, and the wrapper still closes cleanly.
    const cut = renderPersonaInstructions({
      ...persona,
      name,
      prompts: [{
        id: "prompt_1",
        personaId: persona.id,
        type: "text",
        text: `${"w".repeat(budget)}X`,
        position: 0,
        createdAt: 0,
        updatedAt: 0,
      }],
    });
    expect(cut).toContain("…");
    expect(cut.endsWith("</persona-instructions>")).toBe(true);
    expect(cut).not.toContain("wX");
  });

  it("shrinks as the persona's name grows — the wrapper eats the budget", () => {
    expect(instructionBodyBudgetFor("P")).toBeGreaterThan(
      instructionBodyBudgetFor("P".repeat(MAX_NAME)),
    );
    // And it never dips below zero, even at the name cap.
    expect(instructionBodyBudgetFor("P".repeat(MAX_NAME))).toBeGreaterThan(0);
  });
});

describe("lastSentenceEnd", () => {
  it("finds the last sentence terminator followed by whitespace or the end", () => {
    expect(lastSentenceEnd("One. Two. Three.")).toBe(16);
    expect(lastSentenceEnd("One. Two. Three.")).toBe("One. Two. Three.".length);
    // The nearest terminator scanning back: "Three?" ends the last sentence.
    expect(lastSentenceEnd("One. Two! Three? Four")).toBe(16);
    expect(lastSentenceEnd("One.  Two.")).toBe(10);
  });

  it("returns -1 when no sentence terminator exists", () => {
    expect(lastSentenceEnd("no terminators here")).toBe(-1);
    expect(lastSentenceEnd("")).toBe(-1);
  });

  it("skips terminators glued to the next word (abbreviations, decimals)", () => {
    // "e.g." is glued; the sentence end after "sparingly." is the nearest.
    expect(lastSentenceEnd("Use e.g. sparingly. Done")).toBe(19);
    expect(lastSentenceEnd("pi is 3.14 here")).toBe(-1);
  });
});

describe("instructionSplitFor", () => {
  it("returns the whole body with an empty remainder when it fits", () => {
    expect(instructionSplitFor("Short.", 100)).toEqual({
      injected: "Short.",
      remainder: "",
    });
  });

  it("cuts at the nearest sentence and hands the rest to the remainder", () => {
    const body = `${"a".repeat(50)} First. ${"b".repeat(50)} Second. ${"c".repeat(50)} Third.`;
    const { injected, remainder } = instructionSplitFor(body, 60);
    // The injected head ends right after "First." plus the marker.
    expect(injected).toBe(`${"a".repeat(50)} First.…`);
    // The remainder starts at the next sentence, whitespace trimmed.
    expect(remainder).toBe(`${"b".repeat(50)} Second. ${"c".repeat(50)} Third.`);
  });

  it("keeps the cut within the budget: ellipsis included", () => {
    const body = `${"a".repeat(40)}. ${"b".repeat(40)}.`;
    const budget = 30;
    const { injected } = instructionSplitFor(body, budget);
    expect(injected.length).toBeLessThanOrEqual(budget);
    expect(injected.endsWith("…")).toBe(true);
  });

  it("falls back to a hard cut when the budget holds no sentence end", () => {
    const body = "x".repeat(100);
    const { injected, remainder } = instructionSplitFor(body, 40);
    expect(injected).toBe(`${"x".repeat(39)}…`);
    expect(remainder).toBe("x".repeat(61));
  });
});

describe("clampLiveBody", () => {
  it("passes short and exact-fit bodies through trimmed", () => {
    expect(clampLiveBody("  Short body.  ")).toBe("Short body.");
    expect(clampLiveBody("x".repeat(3500))).toBe("x".repeat(3500));
  });

  it("cuts an overflowing body at the nearest sentence with an ellipsis marker", () => {
    const body = `${"a".repeat(3400)}. ${"b".repeat(200)} TAIL_NEVER_INJECTED`;
    const clamped = clampLiveBody(body);
    expect(clamped).toBe(`${"a".repeat(3400)}.…`);
    expect(clamped.length).toBeLessThanOrEqual(3500);
  });

  it("falls back to a hard cut when there is no sentence end, still within budget", () => {
    const clamped = clampLiveBody("x".repeat(4000));
    expect(clamped).toBe(`${"x".repeat(3499)}…`);
  });

  it("honors a custom max", () => {
    expect(clampLiveBody("One. Two. Three.", 8)).toBe("One.…");
    expect(clampLiveBody("x".repeat(20), 10)).toBe("xxxxxxxxx…");
  });
});

describe("chunkBySentences", () => {
  it("returns the text alone when it fits", () => {
    expect(chunkBySentences("One. Two.", 100)).toEqual(["One. Two."]);
  });

  it("splits at sentence boundaries, one sentence over the max becomes its own part", () => {
    const text = `${"a".repeat(30)}. ${"b".repeat(30)}. ${"c".repeat(10)}.`;
    expect(chunkBySentences(text, 40)).toEqual([
      `${"a".repeat(30)}.`,
      `${"b".repeat(30)}.`,
      `${"c".repeat(10)}.`,
    ]);
  });

  it("hard-cuts a single sentence longer than the max", () => {
    expect(chunkBySentences("x".repeat(100), 30)).toHaveLength(4);
  });

  it("never drops content — the parts recombine to the collapsed original", () => {
    const text = `${"a".repeat(30)}. ${"b".repeat(30)}. ${"c".repeat(30)}.`;
    const recombined = chunkBySentences(text, 40)
      .join(" ")
      .replace(/\s+/g, " ");
    expect(recombined).toBe(text.replace(/\s+/g, " "));
  });
});

describe("previewInstructions", () => {
  it("collapses multi-line input to one line", () => {
    expect(previewInstructions("Always\nanswer\nin pirate speak.")).toBe(
      "Always answer in pirate speak.",
    );
  });

  it("trims leading and trailing whitespace", () => {
    expect(previewInstructions("  Always answer in pirate speak.  \n")).toBe(
      "Always answer in pirate speak.",
    );
  });

  it("returns the fallback for an empty string", () => {
    expect(previewInstructions("")).toBe("No prompts yet.");
  });

  it("returns the fallback for a whitespace-only string", () => {
    expect(previewInstructions("   \n\t  ")).toBe("No prompts yet.");
  });

  it("collapses a markdown heading followed by blank lines", () => {
    expect(previewInstructions("# Pirate\n\n\nAlways answer in pirate speak.")).toBe(
      "# Pirate Always answer in pirate speak.",
    );
  });

  it("passes ordinary single-line text through unchanged", () => {
    expect(previewInstructions("Always answer in pirate speak.")).toBe(
      "Always answer in pirate speak.",
    );
  });
});

describe("pickEmoji", () => {
  it("returns a member of the curated set", () => {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      expect(EMOJIS).toContain(pickEmoji());
    }
  });
});

describe("avatar colors", () => {
  it("wears the chosen color's tint; auto stays on the id-hash tint", () => {
    expect(avatarTint("persona_1", "rose")).toBe(personaColorTint("rose"));
    expect(avatarTint("persona_1", null)).toBe(tintFor("persona_1"));
  });

  it("every palette color has its own theme-aware tint classes", () => {
    for (const candidate of PERSONA_COLORS) {
      const tint = personaColorTint(candidate);
      expect(tint).toContain(`bg-${candidate}-500/15`);
      expect(tint).toContain(`text-${candidate}-600`);
      expect(tint).toContain(`dark:text-${candidate}-400`);
    }
  });

  it("tintFor is stable per persona id and stays inside the palette", () => {
    expect(tintFor("persona_1")).toBe(tintFor("persona_1"));
    expect(tintFor("persona_2")).toBe(tintFor("persona_2"));
    const allTints = PERSONA_COLORS.map((candidate) => personaColorTint(candidate));
    expect(allTints).toContain(tintFor("persona_1"));
  });

  it("isPersonaColor accepts the palette and rejects everything else", () => {
    for (const candidate of PERSONA_COLORS) {
      expect(isPersonaColor(candidate)).toBe(true);
    }
    expect(isPersonaColor("scarlet")).toBe(false);
    expect(isPersonaColor(null)).toBe(false);
    expect(isPersonaColor(42)).toBe(false);
  });
});

describe("EMOJI_GROUPS", () => {
  it("flattens to exactly EMOJIS, in the same order (anti-drift guard)", () => {
    expect(EMOJI_GROUPS.flatMap((group) => group.emojis)).toEqual(EMOJIS);
  });

  it("gives every group a non-empty label and at least one emoji", () => {
    for (const group of EMOJI_GROUPS) {
      expect(group.label.length).toBeGreaterThan(0);
      expect(group.emojis.length).toBeGreaterThan(0);
    }
  });
});

describe("normalizeEmoji", () => {
  it("trims surrounding whitespace", () => {
    expect(normalizeEmoji("  🤖  ")).toBe("🤖");
  });

  it("returns null for an empty string", () => {
    expect(normalizeEmoji("")).toBeNull();
  });

  it("returns null for whitespace-only input", () => {
    expect(normalizeEmoji("   \n\t  ")).toBeNull();
  });

  it("returns null for input longer than 16 characters", () => {
    expect(normalizeEmoji("x".repeat(17))).toBeNull();
  });

  it("accepts input exactly at the 16-character bound", () => {
    const input = "x".repeat(16);
    expect(normalizeEmoji(input)).toBe(input);
  });

  it("accepts a multi-codepoint emoji within the length bound", () => {
    const pirateFlag = "🏴‍☠️";
    expect(pirateFlag.length).toBeLessThanOrEqual(16);
    expect(normalizeEmoji(pirateFlag)).toBe(pirateFlag);
  });
});

describe("isSingleEmoji", () => {
  it("is true for a simple single emoji", () => {
    expect(isSingleEmoji("🤖")).toBe(true);
  });

  it("is true for a multi-codepoint flag sequence", () => {
    expect(isSingleEmoji("🏴‍☠️")).toBe(true);
  });

  it("is true for an emoji with a skin-tone modifier", () => {
    expect(isSingleEmoji("👍🏽")).toBe(true);
  });

  it("is true for a ZWJ-joined profession emoji", () => {
    expect(isSingleEmoji("👩‍💻")).toBe(true);
  });

  it("tolerates surrounding whitespace", () => {
    expect(isSingleEmoji("  🤖  ")).toBe(true);
  });

  it("is false for a single non-emoji character, so typing a letter cannot become an icon", () => {
    expect(isSingleEmoji("a")).toBe(false);
    expect(isSingleEmoji("7")).toBe(false);
    expect(isSingleEmoji(".")).toBe(false);
  });

  it("is true for a keycap sequence", () => {
    expect(isSingleEmoji("1️⃣")).toBe(true);
  });

  it("is true for a regional-indicator flag", () => {
    expect(isSingleEmoji("🇺🇸")).toBe(true);
  });

  it("is false for two plain characters", () => {
    expect(isSingleEmoji("ab")).toBe(false);
  });

  it("is false for two separate emoji", () => {
    expect(isSingleEmoji("🤖🤖")).toBe(false);
  });

  it("is false for an empty string", () => {
    expect(isSingleEmoji("")).toBe(false);
  });

  it("is false for whitespace-only input", () => {
    expect(isSingleEmoji("  ")).toBe(false);
  });
});

describe("sortChats", () => {
  it("puts pinned chats ahead of unpinned ones regardless of updatedAt", () => {
    const chats = [
      { threadId: "a", pinnedAt: null, updatedAt: 100 },
      { threadId: "b", pinnedAt: 5, updatedAt: 1 },
    ];
    expect(sortChats(chats).map((chat) => chat.threadId)).toEqual(["b", "a"]);
  });

  it("orders multiple pinned chats by pinnedAt descending (most recently pinned first)", () => {
    const chats = [
      { threadId: "a", pinnedAt: 10, updatedAt: 1 },
      { threadId: "b", pinnedAt: 30, updatedAt: 1 },
      { threadId: "c", pinnedAt: 20, updatedAt: 1 },
    ];
    expect(sortChats(chats).map((chat) => chat.threadId)).toEqual([
      "b",
      "c",
      "a",
    ]);
  });

  it("orders unpinned chats by updatedAt descending", () => {
    const chats = [
      { threadId: "a", pinnedAt: null, updatedAt: 5 },
      { threadId: "b", pinnedAt: null, updatedAt: 15 },
      { threadId: "c", pinnedAt: null, updatedAt: 10 },
    ];
    expect(sortChats(chats).map((chat) => chat.threadId)).toEqual([
      "b",
      "c",
      "a",
    ]);
  });

  it("does not mutate the input array", () => {
    const chats = [
      { threadId: "a", pinnedAt: null, updatedAt: 1 },
      { threadId: "b", pinnedAt: null, updatedAt: 2 },
    ];
    const original = [...chats];
    sortChats(chats);
    expect(chats).toEqual(original);
  });
});

describe("emojiPickerHint", () => {
  it("prefers the touch hint even when the platform looks like a desktop", () => {
    expect(emojiPickerHint({ platform: "MacIntel", isTouch: true })).toBe(
      "Tap the emoji key on your keyboard",
    );
  });

  it("names the macOS shortcut for MacIntel", () => {
    expect(emojiPickerHint({ platform: "MacIntel", isTouch: false })).toBe(
      "Press ⌃⌘Space for your system emoji picker",
    );
  });

  it("names the macOS shortcut for iPhone", () => {
    expect(emojiPickerHint({ platform: "iPhone", isTouch: false })).toBe(
      "Press ⌃⌘Space for your system emoji picker",
    );
  });

  it("names the Windows shortcut for Win32", () => {
    expect(emojiPickerHint({ platform: "Win32", isTouch: false })).toBe(
      "Press Win + . for your system emoji picker",
    );
  });

  it("falls back to a generic hint for Linux", () => {
    expect(emojiPickerHint({ platform: "Linux x86_64", isTouch: false })).toBe(
      "Use your system emoji picker",
    );
  });
});

describe("rowToPersona", () => {
  const row: PersonaRow = {
    id: "persona_1",
    name: "Pirate",
    emoji: "🏴‍☠️",
    color: null,
    thread_tag_id: null,
    outcome_ids: "[]",
    instructions: "Always answer in pirate speak.",
    provider_id: "codex",
    model: "gpt-5.5",
    reasoning_level: "medium",
    project_id: null,
    default_user_message: "",
    status: "published",
    created_at: 0,
    updated_at: 0,
  };

  it("carries the stored default user message", () => {
    expect(rowToPersona({ ...row, default_user_message: "Check the notes." }, []).defaultUserMessage).toBe("Check the notes.");
    expect(rowToPersona({ ...row, default_user_message: "" }, []).defaultUserMessage).toBe("");
  });

  it("keeps a chosen color and reads an unrecognized stored color as auto", () => {
    expect(rowToPersona({ ...row, color: "rose" }, []).color).toBe("rose");
    expect(rowToPersona({ ...row, color: "scarlet" }, []).color).toBeNull();
    expect(rowToPersona({ ...row, color: null }, []).color).toBeNull();
  });

  it("keeps a reasoning level that is in the union", () => {
    expect(REASONING_LEVELS).toContain("medium");
    expect(rowToPersona(row, []).reasoningLevel).toBe("medium");
  });

  it("reads an out-of-union stored reasoning level as unset", () => {
    expect(REASONING_LEVELS).not.toContain("turbo");
    expect(rowToPersona({ ...row, reasoning_level: "turbo" }, []).reasoningLevel).toBeNull();
  });

  it("assigns the given prompt pool by reference so pool writes reach the persona", () => {
    const prompts: PersonaPrompt[] = [];
    expect(rowToPersona(row, prompts).prompts).toBe(prompts);
  });
});

describe("clampDefaultUserMessage", () => {
  it("trims surrounding whitespace", () => {
    expect(clampDefaultUserMessage("  Check the notes.  ")).toBe("Check the notes.");
  });

  it("collapses whitespace-only input to none-provided", () => {
    expect(clampDefaultUserMessage("   \n\t  ")).toBe("");
    expect(clampDefaultUserMessage("")).toBe("");
  });

  it("slices to the 500-character budget", () => {
    expect(MAX_DEFAULT_USER_MESSAGE).toBe(500);
    expect(clampDefaultUserMessage("z".repeat(MAX_DEFAULT_USER_MESSAGE + 10))).toBe(
      "z".repeat(MAX_DEFAULT_USER_MESSAGE),
    );
  });
});

describe("rowToPrompt", () => {
  const row: PersonaPromptRow = {
    id: "prompt_1",
    persona_id: "persona_1",
    type: "text",
    text: "Always answer in pirate speak.",
    position: 3,
    created_at: 5,
    updated_at: 6,
  };

  it("maps the snake_case row onto the prompt shape", () => {
    expect(rowToPrompt(row)).toEqual({
      id: "prompt_1",
      personaId: "persona_1",
      type: "text",
      text: "Always answer in pirate speak.",
      position: 3,
      createdAt: 5,
      updatedAt: 6,
    });
  });

  it("reads any unrecognized stored type as text", () => {
    // A future downgrade must not push an unknown string uncaught into the
    // prompt RPCs' zod schemas.
    expect(rowToPrompt({ ...row, type: "voice" }).type).toBe("text");
  });

  it("reads a note row as a note prompt, keeping the stored reference body", () => {
    const note = rowToPrompt({
      ...row,
      type: "note",
      text: encodeNotePromptRef("note_abc123"),
    });
    expect(note).toMatchObject({ type: "note" });
    expect(decodeNotePromptRef(note.text)).toEqual({
      kind: "floating-note",
      noteId: "note_abc123",
    });
  });

  it("degrades a note row whose body is no longer a decodable reference", () => {
    // Hand-edited or corrupted: reads as an ordinary text prompt so its raw
    // body stays visible and editable instead of crashing the read.
    expect(rowToPrompt({ ...row, type: "note", text: "not a blob" }).type).toBe(
      "text",
    );
  });

  it("reads a doc row as a doc prompt, keeping the stored reference body", () => {
    const doc = rowToPrompt({
      ...row,
      type: "doc",
      text: encodeDocPromptRef("personal", "playbooks/pirate.md"),
    });
    expect(doc).toMatchObject({ type: "doc" });
    expect(decodeDocPromptRef(doc.text)).toEqual({
      kind: "docs-vault",
      vaultId: "personal",
      path: "playbooks/pirate.md",
    });
  });

  it("degrades a doc row whose body is no longer a decodable reference", () => {
    // Hand-edited or corrupted: same degradation a note row gets.
    expect(rowToPrompt({ ...row, type: "doc", text: "not a blob" }).type).toBe(
      "text",
    );
  });
});

describe("newPromptId", () => {
  it("uses the prompt_ prefix with a short hex tail", () => {
    expect(newPromptId()).toMatch(/^prompt_[0-9a-f]{16}$/);
  });
});

describe("clampPromptText", () => {
  it("trims surrounding whitespace", () => {
    expect(clampPromptText("  Always answer in pirate speak.  ")).toBe(
      "Always answer in pirate speak.",
    );
  });

  it("slices to MAX_PROMPT_TEXT", () => {
    expect(MAX_PROMPT_TEXT).toBe(MAX_INSTRUCTIONS);
    expect(clampPromptText("y".repeat(MAX_PROMPT_TEXT + 10))).toBe(
      "y".repeat(MAX_PROMPT_TEXT),
    );
  });
});

describe("promptPreview", () => {
  it("passes text at or under the preview limit through unchanged", () => {
    expect(PROMPT_PREVIEW_LIMIT).toBe(50);
    expect(promptPreview("Be terse.")).toBe("Be terse.");
    expect(promptPreview("x".repeat(PROMPT_PREVIEW_LIMIT))).toBe(
      "x".repeat(PROMPT_PREVIEW_LIMIT),
    );
  });

  it("truncates overflow to the first 50 characters plus an ellipsis", () => {
    expect(promptPreview(`${"x".repeat(PROMPT_PREVIEW_LIMIT)}y`)).toBe(
      `${"x".repeat(PROMPT_PREVIEW_LIMIT)}…`,
    );
  });
});

describe("encodeNotePromptRef / decodeNotePromptRef", () => {
  it("round-trips a durable note id", () => {
    expect(decodeNotePromptRef(encodeNotePromptRef("note_abc123"))).toEqual({
      kind: "floating-note",
      noteId: "note_abc123",
    });
  });

  it("rejects ordinary prose, non-JSON, and malformed blobs", () => {
    expect(decodeNotePromptRef("Always answer in pirate speak.")).toBeNull();
    expect(decodeNotePromptRef("not json")).toBeNull();
    expect(decodeNotePromptRef('{"kind":"doc","noteId":"n"}')).toBeNull();
    expect(decodeNotePromptRef('{"kind":"floating-note"}')).toBeNull();
    expect(decodeNotePromptRef('{"kind":"floating-note","noteId":42}')).toBeNull();
    expect(decodeNotePromptRef('{"kind":"floating-note","noteId":""}')).toBeNull();
    expect(decodeNotePromptRef("null")).toBeNull();
  });
});

describe("encodeDocPromptRef / decodeDocPromptRef", () => {
  it("round-trips a vault id and vault-relative path", () => {
    expect(
      decodeDocPromptRef(encodeDocPromptRef("personal", "playbooks/pirate.md")),
    ).toEqual({
      kind: "docs-vault",
      vaultId: "personal",
      path: "playbooks/pirate.md",
    });
  });

  it("rejects ordinary prose, non-JSON, and malformed blobs", () => {
    expect(decodeDocPromptRef("Always answer in pirate speak.")).toBeNull();
    expect(decodeDocPromptRef("not json")).toBeNull();
    expect(decodeDocPromptRef('{"kind":"floating-note","noteId":"n"}')).toBeNull();
    expect(decodeDocPromptRef('{"kind":"docs-vault","path":"p.md"}')).toBeNull();
    expect(
      decodeDocPromptRef('{"kind":"docs-vault","vaultId":"v","path":""}'),
    ).toBeNull();
    expect(
      decodeDocPromptRef('{"kind":"docs-vault","vaultId":"","path":"p.md"}'),
    ).toBeNull();
    // NUL is the cache-key separator; a ref carrying one is not decodable.
    expect(
      decodeDocPromptRef('{"kind":"docs-vault","vaultId":"v\\u0000x","path":"p.md"}'),
    ).toBeNull();
    expect(decodeDocPromptRef("null")).toBeNull();
  });

  it("keys the body cache per vault and per path", () => {
    expect(docPromptRefKey("personal", "plans/a.md")).toBe(
      "personal\u0000plans/a.md",
    );
    // Same file name in two vaults resolves independently.
    expect(docPromptRefKey("work", "plans/a.md")).not.toBe(
      docPromptRefKey("personal", "plans/a.md"),
    );
  });

  it("keeps 'doc' among the extensible prompt types", () => {
    expect(PROMPT_TYPES).toContain("doc");
  });
});

describe("docsPromptBody", () => {
  it("strips a floating-note-style front matter block, metadata and all", () => {
    const raw = [
      "---",
      "id: b99f0fd724",
      "kind: note",
      "tags: []",
      "color: lavender",
      "pinned: false",
      "dateKey: null",
      "originThreadId: null",
      "createdAt: 2026-09-25T12:23:14.688Z",
      "updatedAt: 2026-10-02T12:22:17.750Z",
      "---",
      "",
      "# PERSONA: Plan",
      "",
      "Ask the user what GitHub Issue URL they would like to work from.",
    ].join("\n");
    const body = docsPromptBody(raw);
    expect(body).toBe(
      "# PERSONA: Plan\n\nAsk the user what GitHub Issue URL they would like to work from.",
    );
  });

  it("strips a docs-style title front matter with a ... terminator", () => {
    expect(docsPromptBody("---\ntitle: Plan\n...\nBody line")).toBe("Body line");
  });

  it("passes content without front matter through untouched", () => {
    expect(docsPromptBody("# Just a heading\n\nBody.")).toBe(
      "# Just a heading\n\nBody.",
    );
  });

  it("keeps a file whose leading --- has no closing delimiter", () => {
    // A thematic break or divider is ordinary text, not front matter.
    expect(docsPromptBody("---\n# Heading after a rule")).toBe(
      "---\n# Heading after a rule",
    );
  });

  it("eats only the FIRST closing delimiter, so --- dividers in the body survive", () => {
    const raw = "---\nid: n1\n---\n\n**Template:**\n\n---\n\n# Issue\n";
    expect(docsPromptBody(raw)).toBe("**Template:**\n\n---\n\n# Issue\n");
  });

  it("drops the blank separator line after the closing delimiter", () => {
    expect(docsPromptBody("---\ntitle: t\n---\n\n\nBody")).toBe("Body");
  });

  it("yields an empty body when the file is front matter only", () => {
    expect(docsPromptBody("---\nid: n1\n---")).toBe("");
    expect(docsPromptBody("---\nid: n1\n---\n")).toBe("");
  });

  it("tolerates CRLF line endings and trailing spaces on the delimiters", () => {
    expect(docsPromptBody("--- \r\ntitle: t\r\n--- \r\nBody\r\n")).toBe(
      "Body\r\n",
    );
  });
});

describe("resolvedPromptText / resolvePromptTexts", () => {
  const bodies = new Map([["note_live", "Feed crackers twice a day."]]);
  const docBodies = new Map([
    [docPromptRefKey("personal", "playbooks/pirate.md"), "Swab the deck daily."],
  ]);
  const textPrompt = (id: string): PersonaPrompt => ({
    id,
    personaId: "persona_1",
    type: "text",
    text: "Always answer in pirate speak.",
    position: 0,
    createdAt: 0,
    updatedAt: 0,
  });
  const notePrompt = (id: string, noteId: string): PersonaPrompt => ({
    id,
    personaId: "persona_1",
    type: "note",
    text: encodeNotePromptRef(noteId),
    position: 1,
    createdAt: 0,
    updatedAt: 0,
  });
  const docPrompt = (id: string, vaultId: string, path: string): PersonaPrompt => ({
    id,
    personaId: "persona_1",
    type: "doc",
    text: encodeDocPromptRef(vaultId, path),
    position: 2,
    createdAt: 0,
    updatedAt: 0,
  });

  it("a text prompt is its own text; a note prompt is its note's live body", () => {
    expect(resolvedPromptText(textPrompt("prompt_1"), bodies)).toBe(
      "Always answer in pirate speak.",
    );
    expect(resolvedPromptText(notePrompt("prompt_2", "note_live"), bodies)).toBe(
      "Feed crackers twice a day.",
    );
  });

  it("a note whose body isn't known resolves to the unavailable marker", () => {
    expect(resolvedPromptText(notePrompt("prompt_2", "note_gone"), bodies)).toBe(
      NOTE_UNAVAILABLE_TEXT,
    );
  });

  it("a doc prompt is its file's current content, keyed by vault and path", () => {
    expect(
      resolvedPromptText(
        docPrompt("prompt_3", "personal", "playbooks/pirate.md"),
        bodies,
        docBodies,
      ),
    ).toBe("Swab the deck daily.");
  });

  it("a doc whose file isn't known resolves to the unavailable marker", () => {
    expect(
      resolvedPromptText(
        docPrompt("prompt_3", "personal", "plans/gone.md"),
        bodies,
        docBodies,
      ),
    ).toBe(DOC_UNAVAILABLE_TEXT);
    expect(
      resolvedPromptText(
        docPrompt("prompt_3", "work", "playbooks/pirate.md"),
        bodies,
        docBodies,
      ),
    ).toBe(DOC_UNAVAILABLE_TEXT);
  });

  it("resolvePromptTexts leaves text prompts untouched and only swaps live bodies", () => {
    const resolved = resolvePromptTexts(
      [
        textPrompt("prompt_1"),
        notePrompt("prompt_2", "note_live"),
        docPrompt("prompt_3", "personal", "playbooks/pirate.md"),
      ],
      bodies,
      docBodies,
    );
    expect(resolved[0]).toEqual(textPrompt("prompt_1"));
    expect(resolved[1]).toEqual({
      ...notePrompt("prompt_2", "note_live"),
      text: "Feed crackers twice a day.",
    });
    expect(resolved[2]).toEqual({
      ...docPrompt("prompt_3", "personal", "playbooks/pirate.md"),
      text: "Swab the deck daily.",
    });
  });

  it("resolves live prompts against empty caches without doc bodies passed", () => {
    // The doc map is optional; a doc prompt then reads as unavailable.
    expect(
      resolvedPromptText(docPrompt("prompt_3", "personal", "plans/x.md"), bodies),
    ).toBe(DOC_UNAVAILABLE_TEXT);
  });
});

describe("joinedPromptText", () => {
  const prompt = (id: string, text: string, position: number): PersonaPrompt => ({
    id,
    personaId: "persona_1",
    type: "text",
    text,
    position,
    createdAt: 0,
    updatedAt: 0,
  });

  it("joins prompt texts in pool order with a blank line between them", () => {
    expect(
      joinedPromptText([
        prompt("prompt_1", "Always answer in pirate speak.", 0),
        prompt("prompt_2", "Never break character.", 1),
      ]),
    ).toBe("Always answer in pirate speak.\n\nNever break character.");
  });

  it("skips prompts with empty text", () => {
    expect(
      joinedPromptText([prompt("prompt_1", "", 0), prompt("prompt_2", "Be terse.", 1)]),
    ).toBe("Be terse.");
  });
});

describe("personaToExport", () => {
  const notes = new Map([["note_1", "The note's live body."]]);

  function makePersona(overrides: Partial<Persona> = {}): Persona {
    return {
      id: "persona_9",
      name: "Pirate",
      emoji: "🏴‍☠️",
      color: "violet",
      threadTagId: null,
      outcomeIds: [],
      prompts: [],
      providerId: "codex",
      model: "gpt-5.5",
      reasoningLevel: "medium",
      projectId: "proj_work",
      defaultUserMessage: "Set sail.",
      status: "published",
      createdAt: 1,
      updatedAt: 2,
      ...overrides,
    };
  }

  it("stamps the format marker and copies every persona field verbatim except ids and project", () => {
    const exported = personaToExport(makePersona(), notes);
    expect(exported.format).toBe("bb-plugin-personas/v1");
    expect(exported.name).toBe("Pirate");
    expect(exported.emoji).toBe("🏴‍☠️");
    expect(exported.color).toBe("violet");
    expect(exported.status).toBe("published");
    expect(exported.providerId).toBe("codex");
    expect(exported.model).toBe("gpt-5.5");
    expect(exported.reasoningLevel).toBe("medium");
    // Source project ids mean nothing on the importing bb.
    expect(exported.projectId).toBeNull();
    expect(exported.defaultUserMessage).toBe("Set sail.");
  });

  it("exports text prompts verbatim and note prompts as their note's current body plus the note id", () => {
    const prompts: PersonaPrompt[] = [
      {
        id: "prompt_1",
        personaId: "persona_9",
        type: "text",
        text: "Always answer in pirate speak.",
        position: 0,
        createdAt: 0,
        updatedAt: 0,
      },
      {
        id: "prompt_2",
        personaId: "persona_9",
        type: "note",
        text: encodeNotePromptRef("note_1"),
        position: 1,
        createdAt: 0,
        updatedAt: 0,
      },
    ];
    const exported = personaToExport(makePersona({ prompts }), notes);
    expect(exported.prompts).toEqual([
      { type: "text", text: "Always answer in pirate speak." },
      { type: "note", text: "The note's live body.", noteId: "note_1" },
    ]);
  });

  it("exports a note prompt whose note is missing as the unavailable marker, keeping the note id", () => {
    const prompts: PersonaPrompt[] = [
      {
        id: "prompt_1",
        personaId: "persona_9",
        type: "note",
        text: encodeNotePromptRef("note_gone"),
        position: 0,
        createdAt: 0,
        updatedAt: 0,
      },
    ];
    const exported = personaToExport(makePersona({ prompts }), notes);
    expect(exported.prompts).toEqual([
      { type: "note", text: NOTE_UNAVAILABLE_TEXT, noteId: "note_gone" },
    ]);
  });

  it("exports doc prompts as their file's current content plus the vault id and path", () => {
    const docs = new Map([
      [docPromptRefKey("personal", "playbooks/pirate.md"), "Swab the deck daily."],
    ]);
    const prompts: PersonaPrompt[] = [
      {
        id: "prompt_1",
        personaId: "persona_9",
        type: "doc",
        text: encodeDocPromptRef("personal", "playbooks/pirate.md"),
        position: 0,
        createdAt: 0,
        updatedAt: 0,
      },
    ];
    const exported = personaToExport(makePersona({ prompts }), notes, docs);
    expect(exported.prompts).toEqual([
      {
        type: "doc",
        text: "Swab the deck daily.",
        vaultId: "personal",
        path: "playbooks/pirate.md",
      },
    ]);
  });

  it("exports a doc prompt whose file can't be read as the unavailable marker, keeping the pointer", () => {
    const prompts: PersonaPrompt[] = [
      {
        id: "prompt_1",
        personaId: "persona_9",
        type: "doc",
        text: encodeDocPromptRef("personal", "plans/gone.md"),
        position: 0,
        createdAt: 0,
        updatedAt: 0,
      },
    ];
    const exported = personaToExport(makePersona({ prompts }), notes);
    expect(exported.prompts).toEqual([
      {
        type: "doc",
        text: DOC_UNAVAILABLE_TEXT,
        vaultId: "personal",
        path: "plans/gone.md",
      },
    ]);
  });
});

describe("uniqueImportName", () => {
  it("keeps the base name when nothing is taken", () => {
    expect(uniqueImportName("Pirate", () => false)).toBe("Pirate");
  });

  it("appends (NEW-IMPORT) on the first collision", () => {
    expect(uniqueImportName("Pirate", (n) => n === "Pirate")).toBe(
      "Pirate (NEW-IMPORT)",
    );
  });

  it("numbers upward when the suffixed name is taken too", () => {
    const taken = new Set(["Pirate", "Pirate (NEW-IMPORT)", "Pirate (NEW-IMPORT-2)"]);
    expect(uniqueImportName("Pirate", (n) => taken.has(n))).toBe(
      "Pirate (NEW-IMPORT-3)",
    );
  });

  it("only counts exact names, so unrelated names containing the suffix are untouched", () => {
    const taken = new Set(["Pirate", "Pirate (NEW-IMPORT) x"]);
    expect(uniqueImportName("Pirate", (n) => taken.has(n))).toBe(
      "Pirate (NEW-IMPORT)",
    );
  });
});

describe("personaIdFromDispatchItemId", () => {
  it("strips the namespaced provider prefix bb wires on plugin mention item ids", () => {
    expect(personaIdFromDispatchItemId("personas:persona_abc")).toBe(
      "persona_abc",
    );
  });

  it("accepts a bare item id from before the namespacing", () => {
    expect(personaIdFromDispatchItemId("persona_abc")).toBe("persona_abc");
  });

  it("refuses a colon-prefixed id under another provider", () => {
    expect(personaIdFromDispatchItemId("other:persona_abc")).toBeUndefined();
  });

  it("refuses an empty bare half", () => {
    expect(personaIdFromDispatchItemId("personas:")).toBeUndefined();
  });
});
