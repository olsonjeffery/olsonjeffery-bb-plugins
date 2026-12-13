// @vitest-environment jsdom
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import type {
  ComposerMention,
  PluginSidebarThread,
  PluginThreadActionRegistration,
  PluginThreadActionTarget,
} from "@get-bb/plugin-sdk/app";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import type { RenderSlotOptions } from "@get-bb/plugin-sdk/testing/app";
import {
  EMOJIS,
  instructionBodyBudgetFor,
  joinedPromptText,
} from "./personas";

const PERSONA_WITH_CHATS = {
  id: "persona_1",
  name: "Pirate",
  emoji: "🏴‍☠️",
  color: null,
  outcomeIds: [],
  prompts: [
    {
      id: "prompt_1",
      personaId: "persona_1",
      type: "text" as const,
      text: "Always answer in pirate speak.",
      position: 0,
      createdAt: 0,
      updatedAt: 0,
    },
  ],
  providerId: "codex",
  model: "gpt-5.5",
  reasoningLevel: "medium" as const,
  projectId: null,
  defaultUserMessage: "",
  status: "published" as const,
  createdAt: 0,
  updatedAt: 100,
};

const PERSONA_NO_CHATS = {
  id: "persona_2",
  name: "Builder",
  emoji: "🤖",
  color: "rose",
  outcomeIds: [],
  prompts: [
    {
      id: "prompt_2",
      personaId: "persona_2",
      type: "text" as const,
      text: "Fix the persona builder UX. ".repeat(20),
      position: 0,
      createdAt: 0,
      updatedAt: 0,
    },
  ],
  providerId: "codex",
  model: "gpt-5.5",
  reasoningLevel: "medium" as const,
  projectId: null,
  defaultUserMessage: "",
  status: "published" as const,
  createdAt: 0,
  updatedAt: 50,
};

const PERSONA_DRAFT = {
  id: "persona_3",
  name: "",
  emoji: "🧪",
  color: null,
  outcomeIds: [],
  prompts: [],
  providerId: "",
  model: "",
  reasoningLevel: null,
  projectId: null,
  defaultUserMessage: "",
  status: "draft" as const,
  createdAt: 0,
  updatedAt: 10,
};

const PERSONA_NAMED_DRAFT = {
  id: "persona_4",
  name: "Switcher",
  emoji: "🧪",
  color: null,
  outcomeIds: [],
  prompts: [],
  providerId: "codex",
  model: "gpt-5.5",
  reasoningLevel: "medium" as const,
  projectId: null,
  defaultUserMessage: "",
  status: "draft" as const,
  createdAt: 0,
  updatedAt: 10,
};

// One published persona whose pool holds a live note prompt: the wire text is
// the note's resolved body (the server resolves it), and noteId is the link.
const PERSONA_WITH_NOTE = {
  id: "persona_5",
  name: "Zookeeper",
  emoji: "🐙",
  color: "violet",
  outcomeIds: [],
  prompts: [
    {
      id: "prompt_note",
      personaId: "persona_5",
      type: "note" as const,
      text: "Feed crackers twice a day.",
      noteId: "note_2",
      position: 0,
      createdAt: 0,
      updatedAt: 0,
    },
  ],
  providerId: "codex",
  model: "gpt-5.5",
  reasoningLevel: "medium" as const,
  projectId: null,
  defaultUserMessage: "",
  status: "published" as const,
  createdAt: 0,
  updatedAt: 5,
};

// One published persona whose pool holds a live Docs prompt: the wire text is
// the file's resolved content (the server resolves it), and docVaultId +
// docPath are the link.
const PERSONA_WITH_DOC = {
  id: "persona_8",
  name: "Boatswain",
  emoji: "⚓",
  color: "cyan" as const,
  prompts: [
    {
      id: "prompt_doc",
      personaId: "persona_8",
      type: "doc" as const,
      text: "Swab the deck daily.",
      docVaultId: "personal",
      docPath: "playbooks/pirate.md",
      position: 0,
      createdAt: 0,
      updatedAt: 0,
    },
  ],
  providerId: "codex",
  model: "gpt-5.5",
  reasoningLevel: "medium" as const,
  projectId: null,
  defaultUserMessage: "",
  // One Outcome already attached: the editor seeds the multi-select from it.
  outcomeIds: ["outcome_1"],
  status: "published" as const,
  createdAt: 0,
  updatedAt: 3,
};

// One published persona whose composer page injects a Default User Message.
const PERSONA_WITH_MESSAGE = {
  id: "persona_6",
  name: "Standup",
  emoji: "🧭",
  color: "blue" as const,
  prompts: [],
  providerId: "codex",
  model: "gpt-5.5",
  reasoningLevel: "medium" as const,
  projectId: null,
  defaultUserMessage: "Summarize yesterday's commits, then list today's plan.",
  status: "published" as const,
  createdAt: 0,
  updatedAt: 1,
};

// Whitespace-only is none-provided: the composer must stay empty.
const PERSONA_WITH_BLANK_MESSAGE = {
  ...PERSONA_WITH_MESSAGE,
  id: "persona_7",
  name: "Blank",
  defaultUserMessage: "   \n\t  ",
  updatedAt: 0,
};

// One published persona whose pool overflows the injection budget: two text
// prompts whose joined text passes the wrapper's leftover budget, so the
// server would tail-clamp what chats receive. The editor must warn.
const PERSONA_OVERFLOWING_POOL = {
  id: "persona_9",
  name: "Reviewer",
  emoji: "🔍",
  color: null,
  prompts: [
    {
      id: "prompt_big",
      personaId: "persona_9",
      type: "text" as const,
      text: "x".repeat(3500),
      position: 0,
      createdAt: 0,
      updatedAt: 0,
    },
    {
      id: "prompt_second",
      personaId: "persona_9",
      type: "text" as const,
      text: "y".repeat(302),
      position: 1,
      createdAt: 0,
      updatedAt: 0,
    },
  ],
  providerId: "codex",
  model: "gpt-5.5",
  reasoningLevel: "medium" as const,
  projectId: null,
  defaultUserMessage: "",
  status: "published" as const,
  createdAt: 0,
  updatedAt: 2,
};

const RAIL_PERSONAS = [
  {
    ...PERSONA_WITH_CHATS,
    chats: [
      {             threadId: "thr_new",
            projectId: "proj_work",
            title: "Ahoy there", status: "active", updatedAt: 200 },
    ],
    lastActivityAt: 200,
  },
  { ...PERSONA_NO_CHATS, chats: [], lastActivityAt: PERSONA_NO_CHATS.updatedAt },
  { ...PERSONA_DRAFT, chats: [], lastActivityAt: PERSONA_DRAFT.updatedAt },
];

const PERSONAS_BY_ID: Record<
  string,
  | typeof PERSONA_WITH_CHATS
  | typeof PERSONA_NO_CHATS
  | typeof PERSONA_DRAFT
  | typeof PERSONA_WITH_NOTE
  | typeof PERSONA_WITH_MESSAGE
  | typeof PERSONA_WITH_BLANK_MESSAGE
  | typeof PERSONA_WITH_DOC
  | typeof PERSONA_OVERFLOWING_POOL
> = {
  persona_1: PERSONA_WITH_CHATS,
  persona_2: PERSONA_NO_CHATS,
  persona_3: PERSONA_DRAFT,
  persona_5: PERSONA_WITH_NOTE,
  persona_6: PERSONA_WITH_MESSAGE,
  persona_7: PERSONA_WITH_BLANK_MESSAGE,
  persona_8: PERSONA_WITH_DOC,
  persona_9: PERSONA_OVERFLOWING_POOL,
};

// The getPluginHealth RPC's self field: where this Personas install came
// from. A git source reads as the managed/official install.
const SELF_MANAGED = {
  version: "1.9.0",
  source: "git:https://github.com/olsonjeffery/bb-plugin-personas.git@semver:^1.9.0",
  managed: true,
  sourceLabel:
    "git:https://github.com/olsonjeffery/bb-plugin-personas.git@semver:^1.9.0",
};

// The local, in-progress path checkout.
const SELF_PATH = {
  version: "1.9.0",
  source: "path:/home/me/src/bb-plugin-personas",
  managed: false,
  sourceLabel: "Local path install — /home/me/src/bb-plugin-personas",
};

const FLOATING_NOTES_ROW = {
  id: "floating-notes",
  label: "Floating Notes",
  installed: true,
  enabled: true,
  status: "running",
  version: "1.2.1",
  installUrl: null,
  available: true,
};

const FLOATING_NOTES_ROW_MISSING = {
  id: "floating-notes",
  label: "Floating Notes",
  installed: false,
  enabled: false,
  status: null,
  version: null,
  installUrl: "https://github.com/vburojevic/bb-plugin-floating-notes",
  available: false,
};

const FLOATING_NOTES_ROW_DISABLED = {
  id: "floating-notes",
  label: "Floating Notes",
  installed: true,
  enabled: false,
  status: "disabled",
  version: "1.2.1",
  installUrl: null,
  available: false,
};

// Thread Tags missing: the row always shows, with the one-click install
// button standing where an outbound link would be.
const THREAD_TAGS_ROW_MISSING = {
  id: "thread-tags",
  label: "Thread Tags",
  installed: false,
  enabled: false,
  status: null,
  version: null,
  installUrl: "https://github.com/VladPolet/bb-plugin-thread-tags",
  available: false,
};

const THREAD_TAGS_ROW = {
  id: "thread-tags",
  label: "Thread Tags",
  installed: true,
  enabled: true,
  status: "running",
  version: "0.1.0",
  installUrl: null,
  available: true,
};

const DOCS_ROW = {
  id: "simple-notes",
  label: "Docs",
  installed: true,
  enabled: true,
  status: "running",
  version: "0.2.3",
  installUrl: null,
  available: true,
};

// The Outcomes health row: absent from the default host fixture, with no
// install link (a full plugin with its own prerequisites).
const OUTCOMES_ROW_MISSING = {
  id: "outcomes",
  label: "Outcomes",
  installed: false,
  enabled: false,
  status: null,
  version: null,
  installUrl: null,
  available: false,
};

// The same row with the Outcomes plugin installed and running.
const OUTCOMES_ROW = {
  id: "outcomes",
  label: "Outcomes",
  installed: true,
  enabled: true,
  status: "running",
  version: "0.5.0",
  installUrl: null,
  available: true,
};

const DOCS_ROW_MISSING = {
  id: "simple-notes",
  label: "Docs",
  installed: false,
  enabled: false,
  status: null,
  version: null,
  installUrl: null,
  available: false,
};

const HEALTH_AVAILABLE = {
  floatingNotesAvailable: true,
  docsAvailable: true,
  tools: [FLOATING_NOTES_ROW, THREAD_TAGS_ROW, DOCS_ROW, OUTCOMES_ROW_MISSING],
  self: SELF_MANAGED,
};

// Floating Notes missing: "Not installed", the one Install link — and no
// Add-note affordance anywhere in the persona config screen. Docs still
// present, so its own picker stays reachable.
const HEALTH_MISSING = {
  floatingNotesAvailable: false,
  docsAvailable: true,
  tools: [FLOATING_NOTES_ROW_MISSING, THREAD_TAGS_ROW, DOCS_ROW, OUTCOMES_ROW_MISSING],
  self: SELF_MANAGED,
};

const HEALTH_DISABLED = {
  floatingNotesAvailable: false,
  docsAvailable: true,
  tools: [FLOATING_NOTES_ROW_DISABLED, THREAD_TAGS_ROW, DOCS_ROW, OUTCOMES_ROW_MISSING],
  self: SELF_MANAGED,
};

// Docs missing (or disabled): the dropdown survives for Floating Notes, but
// no Add-Docs-document affordance appears anywhere.
const HEALTH_DOCS_MISSING = {
  floatingNotesAvailable: true,
  docsAvailable: false,
  tools: [FLOATING_NOTES_ROW, THREAD_TAGS_ROW, DOCS_ROW_MISSING, OUTCOMES_ROW_MISSING],
  self: SELF_MANAGED,
};

const HEALTH_THREAD_TAGS_MISSING = {
  floatingNotesAvailable: true,
  threadTagsAvailable: false,
  docsAvailable: true,
  tools: [FLOATING_NOTES_ROW, THREAD_TAGS_ROW_MISSING, DOCS_ROW, OUTCOMES_ROW_MISSING],
  self: SELF_MANAGED,
};

const HEALTH_THREAD_TAGS_INSTALLED = {
  floatingNotesAvailable: true,
  threadTagsAvailable: true,
  docsAvailable: true,
  tools: [FLOATING_NOTES_ROW, THREAD_TAGS_ROW, DOCS_ROW, OUTCOMES_ROW_MISSING],
  self: SELF_MANAGED,
};

// A path install: the settings page must show the in-progress marker.
const HEALTH_PATH_INSTALL = {
  floatingNotesAvailable: true,
  docsAvailable: true,
  tools: [FLOATING_NOTES_ROW, THREAD_TAGS_ROW, DOCS_ROW, OUTCOMES_ROW_MISSING],
  self: SELF_PATH,
};

const FLOATING_NOTES = {
  notes: [
    {
      // persona_1's existing prompt, verbatim: built to collide on attach.
      id: "note_1",
      title: "Pirate sayings",
      body: "Always answer in pirate speak.",
      updatedAt: 20,
    },
    {
      id: "note_2",
      title: "Parrot care",
      body: "Feed crackers twice a day.",
      updatedAt: 10,
    },
  ],
};

// The Outcomes library the editor's Outcome dropdown offers: two enabled
// Outcomes (tests may swap this RPC for their own list).
const OUTCOME_OPTIONS = {
  outcomes: [
    { id: "outcome_1", name: "🎯 Quality gate", icon: "🎯" },
    { id: "outcome_2", name: "🚨 Stuck detector", icon: "🚨" },
  ],
};

const DOCS_SOURCES = {
  vaults: [
    {
      id: "personal",
      name: "Personal",
      notes: [
        {
          path: "playbooks/pirate.md",
          title: "Pirate playbook",
          preview: "Swab the deck daily.",
          modifiedAtMs: 5,
        },
        {
          path: "plans/standup.md",
          title: "Standup notes",
          preview: "Three blockers.",
          modifiedAtMs: 4,
        },
      ],
    },
    {
      id: "work",
      name: "Work",
      notes: [
        {
          path: "handbook/intro.md",
          title: "Handbook",
          preview: "Welcome aboard.",
          modifiedAtMs: 2,
        },
      ],
    },
  ],
};

const RPC = {
  listRail: () => ({ personas: RAIL_PERSONAS }),  getPersona: (input: unknown) => {
    const { personaId } = input as { personaId: string };
    return { persona: PERSONAS_BY_ID[personaId] ?? null };
  },
  listChats: (input: unknown) => {
    const { personaId } = input as { personaId: string };
    if (personaId === "persona_1") {
      return {
        chats: [
          {
            threadId: "thr_new",
            title: "Ahoy there",
            status: "active",
            updatedAt: 200,
            pinnedAt: null,
            archivedAt: null,
          },
        ],
        archivedChats: [],
      };
    }
    return { chats: [], archivedChats: [] };
  },
  unarchiveChat: () => ({ ok: true }),
  listOptions: () => ({
    providers: [{ id: "codex", displayName: "Codex", available: true }],
    projects: [{ id: "proj_work", name: "Work" }],
    personalProjectId: "proj_personal",
  }),
  listModels: () => ({
    models: [
      {
        id: "gpt-5.5",
        displayName: "GPT-5.5",
        description: "",
        isDefault: true,
        defaultReasoningEffort: "medium" as const,
        reasoningEfforts: ["medium" as const],
      },
    ],
  }),
  startChat: () => ({ threadId: "thr_from_home" }),
  createPersona: () => ({ personaId: "persona_new" }),
  savePersona: () => ({ ok: true }),
  addPersonaPrompt: () => ({
    prompt: {
      id: "prompt_added",
      personaId: "persona_1",
      type: "text",
      text: "Never break character.",
      position: 1,
      createdAt: 1,
      updatedAt: 1,
    },
  }),
  updatePersonaPrompt: () => ({ prompt: PERSONA_WITH_CHATS.prompts[0] }),
  removePersonaPrompt: () => ({ ok: true }),
  publishPersona: () => ({ ok: true }),
  deletePersona: () => ({ ok: true }),
  getPluginHealth: () => HEALTH_AVAILABLE,
  listFloatingNotes: () => FLOATING_NOTES,
  listDocsSources: () => DOCS_SOURCES,
  listOutcomeOptions: () => OUTCOME_OPTIONS,
};

async function loadPanel() {
  const app = await loadPluginApp(() => import("./app"));
  const [panel] = app.navPanels;
  expect(panel).toBeDefined();
  return panel!;
}

// Every renderSlot leaves its tree mounted on the shared document body
// (the harness's unmount only fires for composer-owning slots), so without
// this each test would see the previous tests' rendered panels too —
// duplicate labels, duplicate text, and realtime reloads fanning out to
// stale listeners. Testing Library's own auto-cleanup is registered FIRST
// (this file imports it before any test runs), so its afterEach already
// unmounts every rendered slot; this explicit pass only guarantees React's
// passive unmount effects — including the editor's unmount-flush save —
// settle inside act() before the next test starts.
afterEach(() => {
  act(() => {
    cleanup();
  });
});

/** A full PluginSidebarThread with idle defaults, for sidebarThreads fixtures. */
function sidebarThread(
  overrides: Partial<PluginSidebarThread> & Pick<PluginSidebarThread, "id">,
): PluginSidebarThread {
  return {
    projectId: "proj_work",
    title: null,
    titleFallback: "New chat",
    displayTitle: "New chat",
    parentThreadId: null,
    parentNotifications: "auto",
    lifecycleOwnerThreadId: null,
    sourceThreadId: null,
    sectionId: null,
    originKind: null,
    originPluginId: "personas",
    providerId: "codex",
    status: "idle",
    runtimeStatus: "idle",
    queuedWork: "none",
    hasPendingInteraction: false,
    activity: {
      workflows: 0,
      backgroundAgents: 0,
      backgroundCommands: 0,
      planMode: 0,
    },
    indicator: "none",
    indicatorLabel: null,
    isUnread: false,
    isPinned: false,
    pinnedAt: null,
    pinSortKey: null,
    isArchived: false,
    archivedAt: null,
    href: "/projects/proj_work/threads/thr_fixture",
    isHidden: false,
    environment: null,
    host: null,
    experimental_workEnvironmentIds: [],
    createdAt: 0,
    updatedAt: 0,
    lastReadAt: null,
    latestAttentionAt: 0,
    experimental_statusChangedAt: 0,
    ...overrides,
  };
}

describe("personas nav panel", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("registers one panel at the personas path", async () => {
    const panel = await loadPanel();
    expect(panel.id).toBe("personas");
    expect(panel.path).toBe("personas");
    expect(panel.title).toBe("Personas");
  });

  it("renders the rail with personas, marking drafts with a DRAFT badge", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "" }, { rpc: RPC });
    await slot.findByText("Pirate");
    await slot.findByText("Builder");
    await slot.findByText("DRAFT");
    slot.lifecycle.unmount();
  });

  it("navigates to a persona's settings when its rail row is clicked — no composer page in between", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "" }, { rpc: RPC });
    (await slot.findByText("Builder")).click();
    expect(slot.inspection.navigateCalls).toContainEqual({
      method: "toPluginPanel",
      path: "personas",
      options: { subPath: "persona_2/edit" },
    });
    slot.lifecycle.unmount();
  });

  it("marks a persona's rail row with a spinner while one of its chats is running", async () => {
    const panel = await loadPanel();

    const running = renderSlot(
      panel,
      { subPath: "" },
      {
        rpc: RPC,
        sidebarThreads: {
          status: "ready",
          threads: [sidebarThread({ id: "thr_new", status: "active" })],
        },
      },
    );
    await running.findByText("Pirate");
    await running.findByLabelText("Running");
    running.lifecycle.unmount();

    const idle = renderSlot(
      panel,
      { subPath: "" },
      {
        rpc: RPC,
        sidebarThreads: {
          status: "ready",
          threads: [sidebarThread({ id: "thr_new", status: "idle" })],
        },
      },
    );
    await idle.findByText("Pirate");
    expect(idle.queryByLabelText("Running")).toBeNull();
    idle.lifecycle.unmount();
  });

  it("creates a persona from the rail's new-persona button and routes to its editor", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "" }, { rpc: RPC });
    (await slot.findByLabelText("New persona")).click();

    await waitFor(() =>
      expect(slot.inspection.navigateCalls).toContainEqual({
        method: "toPluginPanel",
        path: "personas",
        options: { subPath: "persona_new/edit" },
      }),
    );
    const createCall = slot.inspection.rpcCalls.find(
      (call) => call.method === "createPersona",
    );
    expect(createCall?.input).toBeNull();
    slot.lifecycle.unmount();
  });

  it("lands a rail click directly in the editor — the persona page has no composer", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_1" }, { rpc: RPC });

    await slot.findByText("Settings for Pirate");
    await slot.findByText("Chats (1)");
    expect(slot.queryByTestId("bb-new-thread-composer")).toBeNull();
    expect(slot.inspection.navigateCalls).toEqual([]);
    slot.lifecycle.unmount();
  });

  it("routes old composer-page links (<personaId>/new) into the editor too, with no Done to click", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_2/new" }, { rpc: RPC });

    await slot.findByText("Settings for Builder");
    expect(slot.queryByTestId("bb-new-thread-composer")).toBeNull();
    expect(slot.queryByText("Done")).toBeNull();
    slot.lifecycle.unmount();
  });

  it("shows no gear or delete button on a persona chat view", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(
      panel,
      { subPath: "persona_1/thr_new" },
      { rpc: RPC },
    );

    await slot.findByText("Ahoy there");
    expect(slot.queryByLabelText("Edit persona settings")).toBeNull();
    expect(slot.queryByLabelText("Delete persona")).toBeNull();
    slot.lifecycle.unmount();
  });

  it("lists the persona's chats on the settings screen", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_1/edit" }, { rpc: RPC });

    await slot.findByText("Chats (1)");
    // "Ahoy there" also appears as the rail row's newest-chat preview, so
    // pick out the one that lives inside the persona page's chat list.
    const chatRowLabel = (await slot.findAllByText("Ahoy there")).find(
      (node) => node.closest("ul.divide-y") !== null,
    );
    expect(chatRowLabel).toBeDefined();
    chatRowLabel!.closest("button")!.click();

    // Opening a chat goes to BB's real thread route, where the host's right
    // side panel connects — not to the embedded in-panel chat view.
    expect(slot.inspection.navigateCalls).toContainEqual({
      method: "toThread",
      threadId: "thr_new",
    });
    slot.lifecycle.unmount();
  });

  it("keeps the rail flat — no expand toggle and no duplicated nested chat row", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "" }, { rpc: RPC });

    await slot.findByText("Pirate");
    expect(slot.queryByLabelText("Expand chats")).toBeNull();
    expect(slot.queryByLabelText("Collapse chats")).toBeNull();
    // "Ahoy there" is the newest-chat preview on the persona's own row; a nested
    // chat row used to duplicate it directly underneath.
    expect(slot.getAllByText("Ahoy there")).toHaveLength(1);
    slot.lifecycle.unmount();
  });

  it("deletes a published persona from the editor through the confirmation dialog", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_2/edit" }, { rpc: RPC });

    (await slot.findByText("Delete persona")).click();

    await slot.findByText("Delete Builder?");
    // The published delete explains what happens to the chats.
    await slot.findByText(
      "Chats stay in BB as normal threads — they just stop getting this persona's prompts.",
    );
    (await slot.findByRole("button", { name: "Delete" })).click();

    await waitFor(() => {
      const deleteCall = slot.inspection.rpcCalls.find(
        (call) => call.method === "deletePersona",
      );
      expect(deleteCall?.input).toEqual({ personaId: "persona_2" });
    });
    await waitFor(() =>
      expect(slot.inspection.navigateCalls).toContainEqual({
        method: "toPluginPanel",
        path: "personas",
        options: { subPath: "", replace: true },
      }),
    );
    slot.lifecycle.unmount();
  });

  it("renders the header subtitle on a deep-link chat view only when the persona has provider, model, or reasoning to show", async () => {
    const panel = await loadPanel();
    const configured = renderSlot(
      panel,
      { subPath: "persona_2/thr_chats" },
      { rpc: RPC },
    );
    // The subtitle (built with the " · " separator) exists only in the chat
    // view's header bar, never in the rail beside it.
    expect(
      (await configured.findByText("codex · gpt-5.5 · medium")).isConnected,
    ).toBe(true);
    configured.lifecycle.unmount();

    // persona_3 is a draft with an empty providerId, an empty model, and a null
    // reasoningLevel, so the joined subtitle must collapse away entirely
    // rather than rendering the separators around missing parts. Matching on
    // name texts would hit both the rail's row and the chat header, so the
    // pending render and the absence of the separator (only the header ever
    // prints "·") are what this asserts.
    const draft = renderSlot(
      panel,
      { subPath: "persona_3/thr_chats" },
      { rpc: RPC },
    );
    await draft.findByTestId("bb-thread-chat");
    expect(draft.queryByText(/·/)).toBeNull();
    draft.lifecycle.unmount();
  });

  it("re-seeds the settings form when the rail selection moves to another persona — no stale mounted editor", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(
      panel,
      { subPath: "persona_6/edit" },
      { rpc: RPC },
    );

    // Standup's form: name and Default User Message come from its own row.
    expect(((await slot.findByLabelText("Name")) as HTMLInputElement).value).toBe(
      "Standup",
    );
    expect(
      ((await slot.findByLabelText("Default user message")) as HTMLTextAreaElement)
        .value,
    ).toBe(PERSONA_WITH_MESSAGE.defaultUserMessage);

    // The SAME mounted panel now points at Pirate (a rail navigation): the
    // keyed editor remounts and re-seeds from Pirate's row. Regression pin
    // for the stale-mount bug the fixed key removed — the old seeded state
    // put Review-Changes-style labels over the next persona's data panes.
    slot.rerender(createElement(panel.component, { subPath: "persona_1/edit" }));
    await waitFor(() =>
      expect(
        (slot.getByLabelText("Name") as HTMLInputElement).value,
      ).toBe("Pirate"),
    );
    expect(
      (slot.getByLabelText("Default user message") as HTMLTextAreaElement).value,
    ).toBe("");
    await slot.findByText("Settings for Pirate");
    slot.lifecycle.unmount();
  });

  it("confirms before deleting a draft from the editor", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_3/edit" }, { rpc: RPC });

    (await slot.findByText("Delete draft")).click();
    expect(
      slot.inspection.rpcCalls.some((call) => call.method === "deletePersona"),
    ).toBe(false);

    await slot.findByText("Delete Untitled persona?");
    (await slot.findByRole("button", { name: "Cancel" })).click();
    await waitFor(() =>
      expect(slot.queryByText("Delete Untitled persona?")).toBeNull(),
    );
    expect(
      slot.inspection.rpcCalls.some((call) => call.method === "deletePersona"),
    ).toBe(false);

    (await slot.findByText("Delete draft")).click();
    await slot.findByText("Delete Untitled persona?");
    (await slot.findByRole("button", { name: "Delete" })).click();

    await waitFor(() => {
      const deleteCall = slot.inspection.rpcCalls.find(
        (call) => call.method === "deletePersona",
      );
      expect(deleteCall?.input).toEqual({ personaId: "persona_3" });
    });
    slot.lifecycle.unmount();
  });

  // -- Prompt pool editor ------------------------------------------------------

  it("renders each pool entry as a 50-character preview with an overflow ellipsis", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_2/edit" }, { rpc: RPC });

    // persona_2's prompt is 840 characters, so the entry shows exactly its
    // first 50 plus an ellipsis — never the whole text.
    await slot.findByLabelText("Text prompt");
    expect(slot.queryByText("No prompts yet — add one below.")).toBeNull();
    await slot.findByText(`${PERSONA_NO_CHATS.prompts[0]!.text.slice(0, 50)}…`);
    expect(slot.queryByText(PERSONA_NO_CHATS.prompts[0]!.text)).toBeNull();

    slot.lifecycle.unmount();
  });

  it("shows the empty-pool hint and a disabled + Add for a persona with no prompts", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_3/edit" }, { rpc: RPC });

    await slot.findByText("No prompts yet — add one below.");
    expect(
      (slot.getByRole("button", { name: "+ Add" }) as HTMLButtonElement).disabled,
    ).toBe(true);

    slot.lifecycle.unmount();
  });

  it("adds a text prompt from the textarea and + Add button", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_3/edit" }, { rpc: RPC });

    const textarea = await slot.findByLabelText("Text prompt");
    fireEvent.change(textarea, { target: { value: "Never break character." } });
    (await slot.findByRole("button", { name: "+ Add" })).click();

    await waitFor(() => {
      const addCall = slot.inspection.rpcCalls.find(
        (call) => call.method === "addPersonaPrompt",
      );
      expect(addCall?.input).toEqual({
        personaId: "persona_3",
        type: "text",
        text: "Never break character.",
      });
    });
    // The form resets after a successful add.
    await waitFor(() =>
      expect(
        (slot.getByLabelText("Text prompt") as HTMLTextAreaElement).value,
      ).toBe(""),
    );

    slot.lifecycle.unmount();
  });

  it("allows a prompt whose first characters match an existing entry — the user curates the pool", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_1/edit" }, { rpc: RPC });

    // persona_1 already holds "Always answer in pirate speak."; duplicates
    // are the user's call now, so the add goes straight through.
    const textarea = await slot.findByLabelText("Text prompt");
    fireEvent.change(textarea, {
      target: { value: "Always answer in pirate XX" },
    });
    (await slot.findByRole("button", { name: "+ Add" })).click();

    await waitFor(() => {
      const addCall = slot.inspection.rpcCalls.find(
        (call) => call.method === "addPersonaPrompt",
      );
      expect(addCall?.input).toEqual({
        personaId: "persona_1",
        type: "text",
        text: "Always answer in pirate XX",
      });
    });
    // The form resets after a successful add.
    await waitFor(() =>
      expect(
        (slot.getByLabelText("Text prompt") as HTMLTextAreaElement).value,
      ).toBe(""),
    );

    slot.lifecycle.unmount();
  });

  it("edits an existing prompt in place and cancels out of the edit", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_1/edit" }, { rpc: RPC });

    (await slot.findByRole("button", { name: "Edit prompt: Always answer in pirate speak." })).click();

    // The textarea loads the prompt's full text for editing.
    const textarea = (await slot.findByLabelText(
      "Text prompt",
    )) as HTMLTextAreaElement;
    expect(textarea.value).toBe("Always answer in pirate speak.");
    fireEvent.change(textarea, { target: { value: "Answer as a parrot instead." } });

    (await slot.findByRole("button", { name: "Save prompt" })).click();
    await waitFor(() => {
      const updateCall = slot.inspection.rpcCalls.find(
        (call) => call.method === "updatePersonaPrompt",
      );
      expect(updateCall?.input).toEqual({
        personaId: "persona_1",
        promptId: "prompt_1",
        text: "Answer as a parrot instead.",
      });
    });

    slot.lifecycle.unmount();
  });

  it("removes a prompt from the pool", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_1/edit" }, { rpc: RPC });

    (await slot.findByRole("button", { name: "Remove prompt: Always answer in pirate speak." })).click();

    await waitFor(() => {
      const removeCall = slot.inspection.rpcCalls.find(
        (call) => call.method === "removePersonaPrompt",
      );
      expect(removeCall?.input).toEqual({
        personaId: "persona_1",
        promptId: "prompt_1",
      });
    });

    slot.lifecycle.unmount();
  });

  it("offers each source picker only while its plugin is available", async () => {
    const panel = await loadPanel();

    // Both plugins healthy: the dropdown offers both pickers.
    const both = renderSlot(panel, { subPath: "persona_3/edit" }, { rpc: RPC });
    fireEvent.click(
      await both.findByRole("button", { name: "More add options" }),
    );
    await both.findByRole("menuitem", { name: "Add Floating Note" });
    await both.findByRole("menuitem", { name: "Add Docs document" });
    both.lifecycle.unmount();

    // Floating Notes missing: the dropdown survives for Docs, but no
    // Add-note affordance appears anywhere.
    const noNotes = renderSlot(
      panel,
      { subPath: "persona_3/edit" },
      { rpc: { ...RPC, getPluginHealth: () => HEALTH_MISSING } },
    );
    fireEvent.click(
      await noNotes.findByRole("button", { name: "More add options" }),
    );
    await noNotes.findByRole("menuitem", { name: "Add Docs document" });
    expect(noNotes.queryByRole("menuitem", { name: "Add Floating Note" })).toBeNull();
    noNotes.lifecycle.unmount();

    // Docs missing: the mirror image — notes pickable, no Docs affordance.
    const noDocs = renderSlot(
      panel,
      { subPath: "persona_3/edit" },
      { rpc: { ...RPC, getPluginHealth: () => HEALTH_DOCS_MISSING } },
    );
    fireEvent.click(
      await noDocs.findByRole("button", { name: "More add options" }),
    );
    await noDocs.findByRole("menuitem", { name: "Add Floating Note" });
    expect(noDocs.queryByRole("menuitem", { name: "Add Docs document" })).toBeNull();
    noDocs.lifecycle.unmount();

    // Both missing: no dropdown at all — the config screen offers just the
    // plain typed-text + Add button.
    const none = renderSlot(
      panel,
      { subPath: "persona_3/edit" },
      {
        rpc: {
          ...RPC,
          getPluginHealth: () => ({
            ...HEALTH_MISSING,
            floatingNotesAvailable: false,
            docsAvailable: false,
            tools: [FLOATING_NOTES_ROW_MISSING, THREAD_TAGS_ROW, DOCS_ROW_MISSING, OUTCOMES_ROW_MISSING],
          }),
        },
      },
    );
    await none.findByText("No prompts yet — add one below.");
    expect(none.queryByRole("button", { name: "More add options" })).toBeNull();
    expect(none.queryByRole("button", { name: "+ Add" })).not.toBeNull();
    none.lifecycle.unmount();
  });

  it("attaches a Floating Note from the picker as a live note reference, with inline search filtering", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_3/edit" }, { rpc: RPC });

    fireEvent.click(
      await slot.findByRole("button", { name: "More add options" }),
    );
    fireEvent.click(
      await slot.findByRole("menuitem", { name: "Add Floating Note" }),
    );

    // The picker lists every note; typing filters the list inline.
    await slot.findByText("Pirate sayings");
    await slot.findByText("Parrot care");
    fireEvent.change(slot.getByLabelText("Search notes"), {
      target: { value: "parrot" },
    });
    expect(slot.queryByText("Pirate sayings")).toBeNull();
    fireEvent.click(await slot.findByRole("button", { name: /Parrot care/ }));

    // Selecting the note dismissed the modal and attached the note BY ID —
    // a live reference, not a copy of the note's current text.
    await waitFor(() => {
      const addCall = slot.inspection.rpcCalls.find(
        (call) => call.method === "addPersonaPrompt",
      );
      expect(addCall?.input).toEqual({
        personaId: "persona_3",
        type: "note",
        noteId: "note_2",
      });
    });
    expect(
      slot.queryByText("Pick one note to add to this persona's prompt pool."),
    ).toBeNull();

    slot.lifecycle.unmount();
  });

  it("attaches a note whose body matches an existing prompt — duplicates are the user's call now", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_1/edit" }, { rpc: RPC });

    fireEvent.click(
      await slot.findByRole("button", { name: "More add options" }),
    );
    fireEvent.click(
      await slot.findByRole("menuitem", { name: "Add Floating Note" }),
    );

    // note_1's body is persona_1's existing prompt, verbatim — allowed.
    fireEvent.click(await slot.findByRole("button", { name: /Pirate sayings/ }));

    await waitFor(() => {
      const addCall = slot.inspection.rpcCalls.find(
        (call) => call.method === "addPersonaPrompt",
      );
      expect(addCall?.input).toEqual({
        personaId: "persona_1",
        type: "note",
        noteId: "note_1",
      });
    });
    expect(
      slot.queryByText("Pick one note to add to this persona's prompt pool."),
    ).toBeNull();

    slot.lifecycle.unmount();
  });

  it("attaches a Docs document from the picker as a live vault reference, with inline search filtering", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_3/edit" }, { rpc: RPC });

    fireEvent.click(
      await slot.findByRole("button", { name: "More add options" }),
    );
    fireEvent.click(
      await slot.findByRole("menuitem", { name: "Add Docs document" }),
    );

    // The picker lists the first vault's documents; typing filters the list
    // inline.
    await slot.findByText("Pirate playbook");
    await slot.findByText("Standup notes");
    fireEvent.change(slot.getByLabelText("Search documents"), {
      target: { value: "standup" },
    });
    expect(slot.queryByText("Pirate playbook")).toBeNull();

    // Multi-select: the row toggles its checkbox; the confirm bar commits.
    const row = await slot.findByRole("option", { name: /Standup notes/ });
    expect(row.getAttribute("aria-selected")).toBe("false");
    fireEvent.click(row);
    expect(
      slot.getByRole("option", { name: /Standup notes/ }).getAttribute(
        "aria-selected",
      ),
    ).toBe("true");
    await slot.findByText("1 selected");
    fireEvent.click(slot.getByRole("button", { name: "Add 1 document" }));

    // Committing the selection dismissed the modal and attached the document
    // BY vault id and path — a live reference, not a copy of the content.
    await waitFor(() => {
      const addCall = slot.inspection.rpcCalls.find(
        (call) => call.method === "addPersonaPrompt",
      );
      expect(addCall?.input).toEqual({
        personaId: "persona_3",
        type: "doc",
        vaultId: "personal",
        path: "plans/standup.md",
      });
    });
    expect(
      slot.queryByText(
        "Pick one or more vault documents to add to this persona's prompt pool.",
      ),
    ).toBeNull();

    slot.lifecycle.unmount();
  });

  it("switches vaults in the Docs picker and attaches from the other vault", async () => {
    // Radix's Select needs these; jsdom ships neither.
    Element.prototype.scrollIntoView = () => {};
    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.releasePointerCapture = () => {};

    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_3/edit" }, { rpc: RPC });

    fireEvent.click(
      await slot.findByRole("button", { name: "More add options" }),
    );
    fireEvent.click(
      await slot.findByRole("menuitem", { name: "Add Docs document" }),
    );

    // The default vault is the first one; the other vault's documents are
    // nowhere in the list.
    await slot.findByText("Pirate playbook");
    expect(slot.queryByText("Handbook")).toBeNull();

    // Two vaults exist, so the vault selector shows; switching lists the
    // other vault's documents in place, no dialog reload.
    fireEvent.click(slot.getByLabelText("Vault"));
    fireEvent.click(await slot.findByText("Work"));
    await slot.findByText("Handbook");
    expect(slot.queryByText("Pirate playbook")).toBeNull();

    fireEvent.click(await slot.findByRole("option", { name: /Handbook/ }));
    fireEvent.click(slot.getByRole("button", { name: "Add 1 document" }));
    await waitFor(() => {
      const addCall = slot.inspection.rpcCalls.find(
        (call) => call.method === "addPersonaPrompt",
      );
      expect(addCall?.input).toEqual({
        personaId: "persona_3",
        type: "doc",
        vaultId: "work",
        path: "handbook/intro.md",
      });
    });

    slot.lifecycle.unmount();
  });

  it("attaches several Docs documents in one confirm, including across vaults", async () => {
    // Radix's Select needs these; jsdom ships neither.
    Element.prototype.scrollIntoView = () => {};
    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.releasePointerCapture = () => {};

    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_3/edit" }, { rpc: RPC });

    fireEvent.click(
      await slot.findByRole("button", { name: "More add options" }),
    );
    fireEvent.click(
      await slot.findByRole("menuitem", { name: "Add Docs document" }),
    );

    // Nothing checked yet: the confirm bar shows the count and stays off.
    await slot.findByText("0 selected");
    expect(
      (slot.getByRole("button", { name: "Add 0 documents" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    // Two documents from the default vault, in a deliberate order.
    fireEvent.click(await slot.findByRole("option", { name: /Pirate playbook/ }));
    fireEvent.click(slot.getByRole("option", { name: /Standup notes/ }));
    // A third from the other vault.
    fireEvent.click(slot.getByLabelText("Vault"));
    fireEvent.click(await slot.findByText("Work"));
    fireEvent.click(await slot.findByRole("option", { name: /Handbook/ }));

    // The selection survived the vault switch — all three commit together.
    await slot.findByText("3 selected");
    fireEvent.click(slot.getByRole("button", { name: "Add 3 documents" }));

    await waitFor(() => {
      const addCalls = slot.inspection.rpcCalls.filter(
        (call) => call.method === "addPersonaPrompt",
      );
      expect(addCalls.map((call) => call.input)).toEqual([
        {
          personaId: "persona_3",
          type: "doc",
          vaultId: "personal",
          path: "playbooks/pirate.md",
        },
        {
          personaId: "persona_3",
          type: "doc",
          vaultId: "personal",
          path: "plans/standup.md",
        },
        {
          personaId: "persona_3",
          type: "doc",
          vaultId: "work",
          path: "handbook/intro.md",
        },
      ]);
    });

    slot.lifecycle.unmount();
  });

  it("lets a Docs selection be toggled back off before the confirm", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_3/edit" }, { rpc: RPC });

    fireEvent.click(
      await slot.findByRole("button", { name: "More add options" }),
    );
    fireEvent.click(
      await slot.findByRole("menuitem", { name: "Add Docs document" }),
    );

    const row = await slot.findByRole("option", { name: /Pirate playbook/ });
    fireEvent.click(row);
    fireEvent.click(slot.getByRole("option", { name: /Pirate playbook/ }));

    // Unchecking returns the confirm bar to its empty, disabled state.
    await slot.findByText("0 selected");
    expect(
      (slot.getByRole("button", { name: "Add 0 documents" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      slot.inspection.rpcCalls.filter(
        (call) => call.method === "addPersonaPrompt",
      ),
    ).toHaveLength(0);

    slot.lifecycle.unmount();
  });

  it("renders a note entry as a live Floating Note: badged, never editable, only removable", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_5/edit" }, { rpc: RPC });

    // The wire already resolved the note's live body for the entry display.
    await slot.findByText("Floating Note");
    await slot.findByText("Feed crackers twice a day.");
    // Not editable: no Edit affordance exists for the note entry.
    expect(slot.queryByRole("button", { name: /^Edit/ })).toBeNull();

    (await slot.findByRole("button", { name: "Remove prompt: Feed crackers twice a day." })).click();
    await waitFor(() => {
      const removeCall = slot.inspection.rpcCalls.find(
        (call) => call.method === "removePersonaPrompt",
      );
      expect(removeCall?.input).toEqual({
        personaId: "persona_5",
        promptId: "prompt_note",
      });
    });

    slot.lifecycle.unmount();
  });

  it("warns when the pool's live text overflows the injection budget, and stays quiet under it", async () => {
    const panel = await loadPanel();

    // persona_9's two prompts join past "Reviewer"'s budget: the overflow is
    // delivered to chats post-start, and the editor must say so — with the
    // same split numbers the server computes.
    const overflowing = renderSlot(panel, { subPath: "persona_9/edit" }, { rpc: RPC });
    const budget = instructionBodyBudgetFor("Reviewer");
    const joined = joinedPromptText(PERSONA_OVERFLOWING_POOL.prompts).length;
    expect(joined).toBeGreaterThan(budget);
    await overflowing.findByText(
      new RegExp(
        `This pool's live text is ${joined} characters, over the ${budget}-character per-turn budget`,
      ),
    );
    await overflowing.findByText(/arrive as a follow-up message right after each chat starts/);
    overflowing.lifecycle.unmount();

    // An ordinary pool (persona_1: one 30-character prompt) never warns.
    const fits = renderSlot(panel, { subPath: "persona_1/edit" }, { rpc: RPC });
    await fits.findByText("Prompt pool");
    expect(
      fits.queryByText(/over the \d+-character per-turn budget/),
    ).toBeNull();
    fits.lifecycle.unmount();
  });

  it("renders a doc entry as a live Docs reference: badged, never editable, only removable", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_8/edit" }, { rpc: RPC });

    // The wire already resolved the file's live content for the entry display.
    await slot.findByText("Docs");
    await slot.findByText("Swab the deck daily.");
    // Not editable: no Edit affordance exists for the doc entry.
    expect(slot.queryByRole("button", { name: /^Edit/ })).toBeNull();

    (await slot.findByRole("button", { name: "Remove prompt: Swab the deck daily." })).click();
    await waitFor(() => {
      const removeCall = slot.inspection.rpcCalls.find(
        (call) => call.method === "removePersonaPrompt",
      );
      expect(removeCall?.input).toEqual({
        personaId: "persona_8",
        promptId: "prompt_doc",
      });
    });

    slot.lifecycle.unmount();
  });

  it("clears the model and keeps Publish disabled when the picked provider has no models", async () => {
    // Radix's Select needs these; jsdom ships neither.
    Element.prototype.scrollIntoView = () => {};
    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.releasePointerCapture = () => {};

    const panel = await loadPanel();
    const slot = renderSlot(
      panel,
      { subPath: "persona_4/edit" },
      {
        rpc: {
          ...RPC,
          getPersona: () => ({ persona: PERSONA_NAMED_DRAFT }),
          listOptions: () => ({
            providers: [
              { id: "codex", displayName: "Codex", available: true },
              { id: "vacant", displayName: "Vacant", available: true },
            ],
            projects: [],
            personalProjectId: null,
          }),
          // Settled-and-empty, not pending: the editor must tell "this
          // provider offers nothing" apart from "still loading".
          listModels: (input: unknown) => {
            const { providerId } = input as { providerId: string };
            if (providerId === "vacant") return { models: [] };
            return RPC.listModels();
          },
        },
      },
    );

    const providerTrigger = await slot.findByLabelText("Provider");
    providerTrigger.focus();
    fireEvent.keyDown(providerTrigger, { key: "ArrowDown" });
    fireEvent.click(await slot.findByText("Vacant"));

    await waitFor(() =>
      expect(slot.getByLabelText("Model").textContent).toBe("Select a model"),
    );
    expect(
      slot.getByText("Publish persona").closest("button")!.disabled,
    ).toBe(true);

    slot.lifecycle.unmount();
  });

  it("opens the emoji picker from the avatar and swaps the icon", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_1/edit" }, { rpc: RPC });

    // persona_1's seeded emoji is "🏴‍☠️"; pick a different curated emoji from the
    // grid. "🦉" isn't used by any persona in RAIL_PERSONAS, so it can't collide with
    // an avatar rendered in the rail alongside the editor.
    const trigger = await slot.findByLabelText("Change icon");
    expect(slot.queryByText("Choose an icon")).toBeNull();

    fireEvent.click(trigger);
    await slot.findByText("Choose an icon");

    const target = slot.getByRole("button", { name: "🦉" });
    fireEvent.click(target);

    // Picking closes the dialog...
    expect(slot.queryByText("Choose an icon")).toBeNull();
    // ...and the avatar now shows the picked emoji.
    expect(slot.getByText("🦉").isConnected).toBe(true);

    slot.lifecycle.unmount();
  });

  it("autosaves a picked emoji as an emoji patch after the debounce", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_1/edit" }, { rpc: RPC });

    const trigger = await slot.findByLabelText("Change icon");
    fireEvent.click(trigger);
    await slot.findByText("Choose an icon");

    // Install fake timers right before the state change that arms the
    // debounce, so the effect's setTimeout(..., AUTOSAVE_DELAY_MS) call is
    // captured by the fake clock instead of a real one.
    vi.useFakeTimers();
    try {
      const target = slot.getByRole("button", { name: "🦉" });
      fireEvent.click(target);

      await vi.advanceTimersByTimeAsync(600);

      const saveCall = slot.inspection.rpcCalls.find(
        (call) => call.method === "savePersona",
      );
      expect(saveCall?.input).toMatchObject({
        personaId: "persona_1",
        patch: { emoji: "🦉" },
      });
    } finally {
      vi.useRealTimers();
    }

    slot.lifecycle.unmount();
  });

  it("auto-applies a single emoji typed into the custom field without clicking Use, and autosaves it as an emoji patch", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_1/edit" }, { rpc: RPC });

    const trigger = await slot.findByLabelText("Change icon");
    fireEvent.click(trigger);
    await slot.findByText("Choose an icon");

    vi.useFakeTimers();
    try {
      const customInput = slot.getByLabelText("Any other emoji");
      fireEvent.change(customInput, { target: { value: "🦉" } });

      // Auto-applied immediately — no "Use" click — and the dialog closes.
      expect(slot.queryByText("Choose an icon")).toBeNull();
      expect(slot.getByText("🦉").isConnected).toBe(true);

      await vi.advanceTimersByTimeAsync(600);

      const saveCall = slot.inspection.rpcCalls.find(
        (call) => call.method === "savePersona",
      );
      expect(saveCall?.input).toMatchObject({
        personaId: "persona_1",
        patch: { emoji: "🦉" },
      });
    } finally {
      vi.useRealTimers();
    }

    slot.lifecycle.unmount();
  });

  it("still has a working Shuffle icon button that lands on a curated emoji", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_1/edit" }, { rpc: RPC });

    await slot.findByLabelText("Change icon");
    const shuffle = await slot.findByText("Shuffle icon");
    fireEvent.click(shuffle);

    const avatar = slot.getByLabelText("Change icon").querySelector("span[aria-hidden]");
    expect(avatar).not.toBeNull();
    expect(EMOJIS).toContain(avatar!.textContent);

    slot.lifecycle.unmount();
  });

  it("picks a color from the chooser's palette: the avatar wears it, and it autosaves as a color patch", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_1/edit" }, { rpc: RPC });

    // persona_1 has no chosen color, so its avatar wears the id-hash tint.
    const trigger = await slot.findByLabelText("Change icon");
    const avatarBefore = trigger.querySelector("span[aria-hidden]")!;
    expect(avatarBefore.className).not.toContain("bg-rose-500/15");

    fireEvent.click(trigger);
    await slot.findByText("Choose an icon");

    // The palette rides in the chooser: Auto plus the curated colors.
    expect((slot.getByRole("button", { name: "Color: Auto" }) as HTMLButtonElement).getAttribute("aria-pressed")).toBe("true");

    // Install fake timers before the state change that arms the debounce,
    // the same seam the emoji autosave test uses.
    vi.useFakeTimers();
    try {
      fireEvent.click(slot.getByRole("button", { name: "Color: Rose" }));

      // Picking a color keeps the chooser open; the avatar already wears it.
      expect(slot.getByText("Choose an icon")).not.toBeNull();
      expect(avatarBefore.className).toContain("bg-rose-500/15");

      await vi.advanceTimersByTimeAsync(600);
      const saveCall = slot.inspection.rpcCalls.find(
        (call) => call.method === "savePersona",
      );
      expect(saveCall?.input).toMatchObject({
        personaId: "persona_1",
        patch: { color: "rose" },
      });
    } finally {
      vi.useRealTimers();
    }

    slot.lifecycle.unmount();
  });

  it("Color: Auto returns the avatar to the hash tint and saves color null", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_2/edit" }, { rpc: RPC });

    // persona_2 ships with rose chosen.
    const trigger = await slot.findByLabelText("Change icon");
    const avatar = trigger.querySelector("span[aria-hidden]")!;
    expect(avatar.className).toContain("bg-rose-500/15");

    fireEvent.click(trigger);
    await slot.findByText("Choose an icon");
    expect(
      (slot.getByRole("button", { name: "Color: Rose" }) as HTMLButtonElement).getAttribute("aria-pressed"),
    ).toBe("true");

    vi.useFakeTimers();
    try {
      fireEvent.click(slot.getByRole("button", { name: "Color: Auto" }));
      expect(avatar.className).not.toContain("bg-rose-500/15");

      await vi.advanceTimersByTimeAsync(600);
      const saveCall = slot.inspection.rpcCalls.find(
        (call) => call.method === "savePersona",
      );
      expect(saveCall?.input).toMatchObject({
        personaId: "persona_2",
        patch: { color: null },
      });
    } finally {
      vi.useRealTimers();
    }

    slot.lifecycle.unmount();
  });

  it("shows a spinner while a change is persisting, then the saved marker", async () => {
    const panel = await loadPanel();
    let resolveSave: (() => void) | undefined;
    const slot = renderSlot(
      panel,
      { subPath: "persona_1/edit" },
      {
        rpc: {
          ...RPC,
          savePersona: () =>
            new Promise<{ ok: boolean }>((resolve) => {
              resolveSave = () => resolve({ ok: true });
            }),
        },
      },
    );

    const nameInput = await slot.findByLabelText("Name");
    fireEvent.change(nameInput, { target: { value: "Renamed" } });

    // The save is in flight: the spinner plus "Saving…" shows, and the
    // saved marker hasn't landed yet.
    await slot.findByText("Saving…", undefined, { timeout: 3000 });
    expect(slot.queryByText("Saved ✓")).toBeNull();
    resolveSave!();

    await slot.findByText("Saved ✓");

    slot.lifecycle.unmount();
  });

  it("the rail's avatars wear each persona's chosen color (and the hash tint when auto)", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "" }, { rpc: RPC });

    await slot.findByText("Pirate");
    await slot.findByText("Builder");

    // Builder chose rose; Pirate is auto — no rose tint on Pirate's avatar.
    // Scope to the rail's list so other panes (editor headings, chat headers)
    // can't contribute duplicate persona-name texts to the query.
    const railList = slot.container.querySelector("ul")!;
    const builderAvatar = Array.from(railList.querySelectorAll("li"))
      .find((row) => row.textContent?.includes("Builder"))!
      .querySelector("span[aria-hidden]");
    expect(builderAvatar).not.toBeNull();
    expect(builderAvatar!.className).toContain("bg-rose-500/15");
    const pirateAvatar = Array.from(railList.querySelectorAll("li"))
      .find((row) => row.textContent?.includes("Pirate"))!
      .querySelector("span[aria-hidden]");
    expect(pirateAvatar!.className).not.toContain("bg-rose-500/15");

    slot.lifecycle.unmount();
  });

  // -- Chat row menu (pin/rename/archive/delete) and the Archived section --
  //
  // Pin/archive/delete run through the host's experimental_useThreadActions()
  // entries and a rename commits through useSdk().threads.update, so both
  // seams need a stub: renderSlot's `threadActions` resolver supplies the
  // hook's core entries (the test fake does not emulate bb's own actions)
  // and an `sdk` fake backs threads.update. Both record their calls — no
  // vi.mock needed, this is the same seam renderSlot always provides.

  const CHAT_ROW_RPC = {
    ...RPC,
    listChats: (input: unknown) => {
      const { personaId } = input as { personaId: string };
      if (personaId !== "persona_1") return { chats: [], archivedChats: [] };
      return {
        chats: [
          {
            threadId: "thr_new",
            title: "Ahoy there",
            status: "active",
            updatedAt: 200,
            pinnedAt: null,
            archivedAt: null,
          },
        ],
        archivedChats: [
          {
            threadId: "thr_old",
            projectId: "proj_work",
            title: "Buried treasure",
            status: "archived",
            updatedAt: 50,
            pinnedAt: null,
            archivedAt: 60,
          },
        ],
      };
    },
  };

  // Same chat list but with a just-updated row, so the idle timestamp reads
  // "now" and the difference from the running state is observable.
  const RECENT_CHAT_RPC = {
    ...RPC,
    listChats: (input: unknown) => {
      const { personaId } = input as { personaId: string };
      if (personaId !== "persona_1") return { chats: [], archivedChats: [] };
      return {
        chats: [
          {
            threadId: "thr_new",
            title: "Ahoy there",
            status: "active",
            updatedAt: Date.now(),
            pinnedAt: null,
            archivedAt: null,
          },
        ],
        archivedChats: [],
      };
    },
  };

  // A chat row's pin/archive/delete actions are bound entries supplied by
  // the test fake's resolver (bb's own core actions aren't emulated), and a
  // rename commits through useSdk().threads.update. renderChatRowMenuSlot
  // stubs both: every core entry records the core id it ran for, and the
  // threads.update fake records the rename after validation trimming.
  type ChatRowActionCall = { method: string; threadId: string };

  async function renderChatRowMenuSlot(
    actionCalls: ChatRowActionCall[],
    renameCalls: { threadId: string; title: string }[],
  ) {
    const panel = await loadPanel();
    return renderSlot(
      panel,
      { subPath: "persona_1/new" },
      {
        rpc: CHAT_ROW_RPC,
        sdk: {
          threads: {
            // The host's update returns the full thread record; ChatRow only
            // needs the commit side effect and reloads via its own RPC.
            update: (async (input: { threadId: string; title: string }) => {
              renameCalls.push({ threadId: input.threadId, title: input.title });
              return {} as never;
            }) as never,
          },
        },
        threadActions: (thread, { requestRename }) => {
          const record = (method: string, label: string, icon: string) => ({
            key: `bb--core/${method}`,
            pluginId: "bb--core",
            group: "bb",
            action: {
              label,
              icon,
              run: async () => {
                actionCalls.push({ method, threadId: thread.id });
              },
            },
          });
          return [
            record("pin", "Pin", "Pin"),
            {
              key: "bb--core/rename",
              pluginId: "bb--core",
              group: "bb",
              action: {
                label: "Rename",
                icon: "Edit",
                run: async () => requestRename(thread.id),
              },
            },
            record("archive", "Archive", "Archive"),
            record("delete", "Delete", "Trash2"),
          ];
        },
      },
    );
  }

  // -- Running-chat spinner ------------------------------------------------
  //
  // ChatRow asks the host's live sidebar view whether work is running on
  // the thread; the harness feeds that view through renderSlot's
  // sidebarThreads behavior.

  it("shows a spinner instead of the timestamp while the chat is running", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(
      panel,
      { subPath: "persona_1/new" },
      {
        rpc: RECENT_CHAT_RPC,
        sidebarThreads: {
          status: "ready",
          threads: [
            sidebarThread({ id: "thr_new", status: "active" }),
          ],
        },
      },
    );

    await slot.findByText("Chats (1)");
    // Both the rail row and the chat list row spin; the chat list's one is
    // what this test pins.
    const spinners = await slot.findAllByLabelText("Running");
    expect(
      spinners.filter((spinner) => spinner.closest("ul.divide-y") !== null),
    ).toHaveLength(1);
    expect(slot.queryByText("now")).toBeNull();
    slot.lifecycle.unmount();
  });

  it("treats the busy execution statuses — starting, active, stopping — as running, and idle as not", async () => {
    const panel = await loadPanel();
    for (const status of ["starting", "active", "stopping"] as const) {
      const slot = renderSlot(
        panel,
        { subPath: "persona_1/new" },
        {
          rpc: RECENT_CHAT_RPC,
          sidebarThreads: {
            status: "ready",
            threads: [sidebarThread({ id: "thr_new", status })],
          },
        },
      );
      await slot.findByText("Chats (1)");
      expect((await slot.findAllByLabelText("Running")).length).toBeGreaterThan(0);
      expect(slot.queryByText("now")).toBeNull();
      slot.lifecycle.unmount();
    }

    const idle = renderSlot(
      panel,
      { subPath: "persona_1/new" },
      {
        rpc: RECENT_CHAT_RPC,
        sidebarThreads: {
          status: "ready",
          threads: [sidebarThread({ id: "thr_new", status: "idle" })],
        },
      },
    );
    await idle.findByText("Chats (1)");
    await idle.findByText("now");
    expect(idle.queryByLabelText("Running")).toBeNull();
    idle.lifecycle.unmount();
  });

  it("shows the relative timestamp when the chat is not running", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(
      panel,
      { subPath: "persona_1/new" },
      {
        rpc: RECENT_CHAT_RPC,
        sidebarThreads: {
          status: "ready",
          threads: [sidebarThread({ id: "thr_new" })],
        },
      },
    );

    await slot.findByText("Chats (1)");
    await slot.findByText("now");
    expect(slot.queryByLabelText("Running")).toBeNull();
    slot.lifecycle.unmount();
  });

  it("never shows a running spinner on an archived chat row", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(
      panel,
      { subPath: "persona_1/new" },
      {
        rpc: CHAT_ROW_RPC,
        sidebarThreads: {
          status: "ready",
          threads: [
            sidebarThread({
              id: "thr_old",
              status: "active",
              isArchived: true,
              archivedAt: 60,
            }),
          ],
        },
      },
    );

    await slot.findByText("Archived (1)");
    fireEvent.click(slot.getByText("Archived (1)"));
    await slot.findByText("Buried treasure");
    expect(slot.queryByLabelText("Running")).toBeNull();
    slot.lifecycle.unmount();
  });

  it("fires Pin from a chat row's ⋯ menu despite the trigger losing focus to the item", async () => {
    const actionCalls: ChatRowActionCall[] = [];
    const slot = await renderChatRowMenuSlot(actionCalls, []);

    await slot.findByText("Chats (1)");
    // Scope to the ACTIVE chat list: the archived rows below (inside the
    // collapsed details) carry the same aria-label but a different menu.
    const chatsSection = slot.getByText("Chats (1)").closest("div")!;
    const menuButton = (
      await within(chatsSection).findAllByLabelText("More actions")
    )[0]!;
    menuButton.focus();
    menuButton.click();
    const pinItem = await slot.findByText("Pin");

    // Same regression as the persona-header menu: the click must survive the
    // trigger's blur firing first.
    fireEvent.focusOut(menuButton, { relatedTarget: pinItem });
    expect(pinItem.isConnected).toBe(true);
    pinItem.click();

    await waitFor(() => {
      expect(actionCalls).toContainEqual({ method: "pin", threadId: "thr_new" });
    });
    slot.lifecycle.unmount();
  });

  it("renames a chat inline: Enter commits the trimmed title, Escape cancels, and an unchanged/empty value fires nothing", async () => {
    const actionCalls: ChatRowActionCall[] = [];
    const renameCalls: { threadId: string; title: string }[] = [];
    const slot = await renderChatRowMenuSlot(actionCalls, renameCalls);

    await slot.findByText("Chats (1)");
    // The archived rows (inside the collapsed details) carry the same
    // aria-label but render a different menu — pick the ACTIVE row's ⋯.
    const chatsSection = slot.getByText("Chats (1)").closest("div")!;
    const menuButton = (
      await within(chatsSection).findAllByLabelText("More actions")
    )[0]!;
    menuButton.focus();
    menuButton.click();
    const renameItem = await slot.findByText("Rename");
    fireEvent.focusOut(menuButton, { relatedTarget: renameItem });
    renameItem.click();

    const input = await slot.findByLabelText("Chat title");

    // Escape cancels — no RPC.
    fireEvent.change(input, { target: { value: "New name" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(renameCalls).toEqual([]);
    await slot.findByText("Chats (1)");

    // Reopen, clear the title, Enter — empty is a no-op cancel, not a rename.
    const reopened = (
      await within(chatsSection).findAllByLabelText("More actions")
    )[0]!;
    reopened.focus();
    reopened.click();
    const renameAgain = await slot.findByText("Rename");
    fireEvent.focusOut(reopened, { relatedTarget: renameAgain });
    renameAgain.click();
    const input2 = await slot.findByLabelText("Chat title");
    fireEvent.change(input2, { target: { value: "   " } });
    fireEvent.keyDown(input2, { key: "Enter" });
    expect(renameCalls).toEqual([]);

    // Reopen, type an actual new title, Enter commits it, trimmed.
    const reopened2 = (
      await within(chatsSection).findAllByLabelText("More actions")
    )[0]!;
    reopened2.focus();
    reopened2.click();
    const renameThird = await slot.findByText("Rename");
    fireEvent.focusOut(reopened2, { relatedTarget: renameThird });
    renameThird.click();
    const input3 = await slot.findByLabelText("Chat title");
    fireEvent.change(input3, { target: { value: "  Treasure map  " } });
    fireEvent.keyDown(input3, { key: "Enter" });

    await waitFor(() => {
      expect(renameCalls).toEqual([
        { threadId: "thr_new", title: "Treasure map" },
      ]);
    });
    slot.lifecycle.unmount();
  });

  it("never nests the rename input inside a <button> and hides the navigate button entirely while editing", async () => {
    // Regression test for the disabled-ancestor-makes-descendants-inert bug:
    // an earlier ChatRow put the rename <input> inside a
    // disabled={isEditing} navigate <button>. jsdom doesn't enforce either
    // the invalid-HTML nesting or the real-browser inertness that causes,
    // so this is the assertion that would actually have caught it.
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_1/new" }, { rpc: CHAT_ROW_RPC });

    await slot.findByText("Chats (1)");
    // The archived rows (inside the collapsed details) carry the same
    // aria-label but render a different menu — pick the ACTIVE row's ⋯.
    const chatsSection = slot.getByText("Chats (1)").closest("div")!;
    const menuButton = (
      await within(chatsSection).findAllByLabelText("More actions")
    )[0]!;
    menuButton.focus();
    menuButton.click();
    const renameItem = await slot.findByText("Rename");
    fireEvent.focusOut(menuButton, { relatedTarget: renameItem });
    renameItem.click();

    const input = await slot.findByLabelText("Chat title");
    expect(input.closest("button")).toBeNull();

    // The navigate button itself is absent from the editing row — not
    // merely disabled. Its sibling group's row container is the input's
    // parent, and it has no <button> wrapping the title text anymore.
    expect(input.parentElement?.querySelector("button")).toBeNull();

    fireEvent.keyDown(input, { key: "Escape" });
    slot.lifecycle.unmount();
  });

  it("calls archive with the chat's threadId from the ⋯ menu", async () => {
    const actionCalls: ChatRowActionCall[] = [];
    const slot = await renderChatRowMenuSlot(actionCalls, []);

    await slot.findByText("Chats (1)");
    // The archived rows (inside the collapsed details) carry the same
    // aria-label but render a different menu — pick the ACTIVE row's ⋯.
    const chatsSection = slot.getByText("Chats (1)").closest("div")!;
    const menuButton = (
      await within(chatsSection).findAllByLabelText("More actions")
    )[0]!;
    menuButton.focus();
    menuButton.click();
    const archiveItem = await slot.findByText("Archive");
    fireEvent.focusOut(menuButton, { relatedTarget: archiveItem });
    expect(archiveItem.isConnected).toBe(true);
    archiveItem.click();

    await waitFor(() => {
      expect(actionCalls).toContainEqual({ method: "archive", threadId: "thr_new" });
    });
    slot.lifecycle.unmount();
  });

  it("calls requestDelete (BB's own confirmation) rather than opening a local dialog", async () => {
    const actionCalls: ChatRowActionCall[] = [];
    const slot = await renderChatRowMenuSlot(actionCalls, []);

    await slot.findByText("Chats (1)");
    // The archived rows (inside the collapsed details) carry the same
    // aria-label but render a different menu — pick the ACTIVE row's ⋯.
    const chatsSection = slot.getByText("Chats (1)").closest("div")!;
    const menuButton = (
      await within(chatsSection).findAllByLabelText("More actions")
    )[0]!;
    menuButton.focus();
    menuButton.click();
    const deleteItem = await slot.findByText("Delete");
    fireEvent.focusOut(menuButton, { relatedTarget: deleteItem });
    expect(deleteItem.isConnected).toBe(true);
    deleteItem.click();

    await waitFor(() => {
      expect(actionCalls).toContainEqual({ method: "delete", threadId: "thr_new" });
    });
    // No local confirmation dialog ever appears for a chat-row delete.
    expect(slot.queryByText("Delete Ahoy there?")).toBeNull();
    slot.lifecycle.unmount();
  });

  it("hides the Archived section when there are no archived chats", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_1/new" }, { rpc: RPC });

    await slot.findByText("Chats (1)");
    expect(slot.queryByText(/^Archived/)).toBeNull();
    slot.lifecycle.unmount();
  });

  it("renders the Archived section collapsed by default and shows its rows (with Unarchive/Delete only) once expanded", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_1/new" }, { rpc: CHAT_ROW_RPC });

    await slot.findByText("Archived (1)");
    expect(slot.queryByText("Buried treasure")).toBeNull();

    fireEvent.click(slot.getByText("Archived (1)"));
    await slot.findByText("Buried treasure");

    const menuButtons = await slot.findAllByLabelText("More actions");
    const archivedMenuButton = menuButtons[menuButtons.length - 1]!;
    archivedMenuButton.focus();
    archivedMenuButton.click();

    expect(slot.queryByText("Pin")).toBeNull();
    expect(slot.queryByText("Rename")).toBeNull();
    await slot.findByText("Unarchive");
    await slot.findByText("Delete");

    slot.lifecycle.unmount();
  });

  it("calls the unarchiveChat RPC from an archived row's menu", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_1/new" }, { rpc: CHAT_ROW_RPC });

    await slot.findByText("Archived (1)");
    fireEvent.click(slot.getByText("Archived (1)"));
    await slot.findByText("Buried treasure");

    const menuButton = (await slot.findAllByLabelText("More actions")).at(-1)!;
    menuButton.focus();
    menuButton.click();
    const unarchiveItem = await slot.findByText("Unarchive");
    fireEvent.focusOut(menuButton, { relatedTarget: unarchiveItem });
    expect(unarchiveItem.isConnected).toBe(true);
    unarchiveItem.click();

    await waitFor(() => {
      const call = slot.inspection.rpcCalls.find(
        (call) => call.method === "unarchiveChat",
      );
      expect(call?.input).toEqual({ threadId: "thr_old" });
    });
    slot.lifecycle.unmount();
  });
});


describe("plugin health settings section", () => {
  async function loadSection() {
    const app = await loadPluginApp(() => import("./app"));
    const [section] = app.settingsSections;
    expect(section).toBeDefined();
    return section!;
  }

  it("registers one plugin-health settings section", async () => {
    const section = await loadSection();
    expect(section.id).toBe("plugin-health");
    expect(section.title).toBe("Plugin health");
  });

  it("shows a green check, status, and version for the Floating Notes row when it is installed and enabled", async () => {
    const section = await loadSection();
    const slot = renderSlot(section, {}, { rpc: RPC });

    const row = (await slot.findByText("Floating Notes")).closest("li");
    expect(row).not.toBeNull();
    const icon = row!.querySelector('[aria-label="Installed and enabled"]');
    expect(icon?.getAttribute("class")).toContain("text-emerald-600");
    expect(row!.textContent).toContain("Running · v1.2.1");
    expect(slot.queryByText("Install")).toBeNull();
    slot.lifecycle.unmount();
  });

  it("shows where this install came from, flagging a local in-progress build", async () => {
    const section = await loadSection();

    // A managed git install: no in-progress marker, raw source on display.
    const managed = renderSlot(section, {}, { rpc: RPC });
    await managed.findByText("Personas · v1.9.0");
    expect(managed.queryByText("Personas · v1.9.0 — in-progress build")).toBeNull();
    managed.lifecycle.unmount();

    // A path install: the in-progress marker and the local label show.
    const local = renderSlot(section, {}, {
      rpc: { ...RPC, getPluginHealth: () => HEALTH_PATH_INSTALL },
    });
    await local.findByText("Personas · v1.9.0 — in-progress build");
    await local.findByText("Local path install — /home/me/src/bb-plugin-personas");
    local.lifecycle.unmount();
  });

  it("shows a red X, 'Not installed', and an install link to the bb plugin page when Floating Notes is missing", async () => {
    const section = await loadSection();
    const slot = renderSlot(section, {}, {
      rpc: { ...RPC, getPluginHealth: () => HEALTH_MISSING },
    });

    const icon = (await slot.findAllByLabelText("Not available"))[0]!;
    expect(icon.getAttribute("class")).toContain("text-destructive");
    expect(slot.getAllByText("Not installed").length).toBeGreaterThan(0);

    const installLink = slot.getByRole("link", { name: "Install" });
    expect(installLink.getAttribute("href")).toBe(
      "https://github.com/vburojevic/bb-plugin-floating-notes",
    );
    expect(installLink.getAttribute("target")).toBe("_blank");
    slot.lifecycle.unmount();
  });

  it("shows a red X with an enable hint, and no install link, when Floating Notes is installed but disabled", async () => {
    const section = await loadSection();
    const slot = renderSlot(section, {}, {
      rpc: { ...RPC, getPluginHealth: () => HEALTH_DISABLED },
    });

    const icon = (await slot.findAllByLabelText("Not available"))[0]!;
    expect(icon.getAttribute("class")).toContain("text-destructive");
    expect(slot.getByText("Installed — disabled")).toBeTruthy();
    expect(slot.queryByRole("link", { name: "Install" })).toBeNull();
    slot.lifecycle.unmount();
  });

  it("shows the missing Thread Tags row with a one-click Install This Plugin button", async () => {
    const section = await loadSection();
    const slot = renderSlot(section, {}, {
      rpc: { ...RPC, getPluginHealth: () => HEALTH_THREAD_TAGS_MISSING },
    });

    await slot.findByText("Thread Tags");
    expect(slot.getAllByText("Not installed").length).toBeGreaterThan(0);
    // One-click install, not an outbound link: the button carries the row.
    const button = slot.getByRole("button", {
      name: "Install This Plugin",
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    expect(slot.queryByRole("link", { name: "Install" })).toBeNull();

    fireEvent.click(button);
    await waitFor(() =>
      expect(
        slot.inspection.rpcCalls.filter(
          (call) => call.method === "installThreadTags",
        ),
      ).toHaveLength(1),
    );
    // Successful installs re-check the friend list on the spot.
    await waitFor(() =>
      expect(
        slot.inspection.rpcCalls.filter((call) => call.method === "getPluginHealth"),
      ).toHaveLength(2),
    );
    slot.lifecycle.unmount();
  });

  it("shows the Thread Tags row's running status once the plugin is present", async () => {
    const section = await loadSection();
    const slot = renderSlot(section, {}, {
      rpc: { ...RPC, getPluginHealth: () => HEALTH_THREAD_TAGS_INSTALLED },
    });

    const row = (await slot.findByText("Thread Tags")).closest("li");
    expect(row!.querySelector('[aria-label="Installed and enabled"]')).not.toBeNull();
    expect(row!.textContent).toContain("Running · v0.1.0");
    expect(slot.queryByRole("button", { name: "Install This Plugin" })).toBeNull();
    slot.lifecycle.unmount();
  });

  it("shows the RPC error inline instead of an empty box when the health read fails", async () => {
    const section = await loadSection();
    const slot = renderSlot(section, {}, {
      rpc: {
        ...RPC,
        getPluginHealth: () => {
          throw new Error("plugins.list unavailable");
        },
      },
    });

    await slot.findByText("plugins.list unavailable");
    expect(slot.queryByText("Floating Notes")).toBeNull();
    slot.lifecycle.unmount();
  });
});

describe("Thread tag picker", () => {
  const THREAD_TAG_STATE = {
    threadTagsAvailable: true,
    // The persona's pointer names ONE configured tag: exactly what a real
    // provisioner leaves behind (getThreadTagState provisions before
    // returning, so a stale pointer never reaches this RPC's output).
    threadTagId: "persona",
    tags: [
      { id: "urgent", label: "🔥", color: "#ef4444" },
      { id: "persona", label: "🏴\u200D☠️", color: "#06b6d4" },
      { id: "done", label: "✅", color: "#22c55e" },
    ],
  };

  const RPC_WITH_TAGS = {
    ...RPC,
    getPluginHealth: () => ({ ...HEALTH_AVAILABLE, threadTagsAvailable: true }),
    getThreadTagState: () => THREAD_TAG_STATE,
    setPersonaThreadTag: () => ({ threadTagId: "done" }),
  };

  // Zero-install environment: the base HEALTH fixture has no
  // threadTagsAvailable key and the editor reads that as absent, so the
  // picker disappears without provisioning anything.

  it("stays off the settings page entirely while Thread Tags is missing", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_1/edit" }, { rpc: RPC });

    await slot.findByText("Prompt pool");
    expect(slot.queryByLabelText("Thread tag")).toBeNull();
    // And nothing was provisioned behind the user's back.
    expect(
      slot.inspection.rpcCalls.filter(
        (call) => call.method === "getThreadTagState",
      ),
    ).toHaveLength(0);
    slot.lifecycle.unmount();
  });

  it("shows the persona's current tag choice when Thread Tags is present", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_1/edit" }, { rpc: RPC_WITH_TAGS });

    // The trigger shows the selected tag's label, badged with its color
    // like the sidebar wears it. The rail's avatar carries the same emoji,
    // so this queries the trigger itself rather than the document.
    const trigger = await slot.findByLabelText("Thread tag");
    await waitFor(() => expect(trigger.textContent).toContain("🏴\u200D☠️"));
    slot.lifecycle.unmount();
  });

  it("picking a tag writes it straight through setPersonaThreadTag, no autosave debounce", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_1/edit" }, { rpc: RPC_WITH_TAGS });

    const trigger = await slot.findByLabelText("Thread tag");
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    fireEvent.click(await slot.findByText("✅"));

    await waitFor(() =>
      expect(slot.inspection.rpcCalls).toContainEqual({
        method: "setPersonaThreadTag",
        input: { personaId: "persona_1", threadTagId: "done" },
      }),
    );
    slot.lifecycle.unmount();
  });
});

describe("Default User Message editor field", () => {
  it("renders with its 500-character budget in the label, a hard maxLength, and a counter", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_1/edit" }, { rpc: RPC });

    await slot.findByText(`Default user message (max 500 characters)`);
    const textarea = (await slot.findByLabelText(
      "Default user message",
    )) as HTMLTextAreaElement;
    expect(textarea.maxLength).toBe(500);
    expect(textarea.value).toBe("");
    await slot.findByText("0 / 500");

    slot.lifecycle.unmount();
  });

  it("seeds from the stored message and autosaves the trimmed edit after the debounce", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_6/edit" }, { rpc: RPC });

    const textarea = (await slot.findByLabelText(
      "Default user message",
    )) as HTMLTextAreaElement;
    expect(textarea.value).toBe(PERSONA_WITH_MESSAGE.defaultUserMessage);
    await slot.findByText(
      `${PERSONA_WITH_MESSAGE.defaultUserMessage.length} / 500`,
    );

    vi.useFakeTimers();
    try {
      fireEvent.change(textarea, { target: { value: "  Stand up.  " } });
      await vi.advanceTimersByTimeAsync(600);

      const saveCall = slot.inspection.rpcCalls.find(
        (call) => call.method === "savePersona",
      );
      expect(saveCall?.input).toMatchObject({
        personaId: "persona_6",
        patch: { defaultUserMessage: "Stand up." },
      });
    } finally {
      vi.useRealTimers();
    }

    slot.lifecycle.unmount();
  });

  it("autosaves whitespace-only as none-provided", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_6/edit" }, { rpc: RPC });

    const textarea = (await slot.findByLabelText(
      "Default user message",
    )) as HTMLTextAreaElement;

    vi.useFakeTimers();
    try {
      fireEvent.change(textarea, { target: { value: "   \n\t  " } });
      await vi.advanceTimersByTimeAsync(600);

      const saveCall = slot.inspection.rpcCalls.find(
        (call) => call.method === "savePersona",
      );
      expect(saveCall?.input).toMatchObject({
        personaId: "persona_6",
        patch: { defaultUserMessage: "" },
      });
    } finally {
      vi.useRealTimers();
    }

    slot.lifecycle.unmount();
  });
});





describe("Outcome multi-select editor field", () => {
  it("seeds from the stored list, toggles choices into the save patch, and removes entries", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_8/edit" }, { rpc: RPC });

    // The stored choice seeds the control, and the attached row renders.
    await slot.findByText("1 outcome attached");
    await slot.findByText("🎯 Quality gate");

    // Open the dropdown and check the second Outcome.
    fireEvent.click(
      slot.getByRole("button", { name: "Attach Outcomes" }),
    );
    const stuck = await slot.findByRole("menuitemcheckbox", {
      name: /Stuck detector/,
    });
    fireEvent.click(stuck);
    await slot.findByText("2 outcomes attached");

    // The toggle autosaves as the whole list, in pick order. The debounce
    // timer was armed with real timers when the toggle landed, so the flush
    // is driven through the slot's own realtime channel: the editor's
    // useQuery subscribes to "personas", and one emit reloads its query —
    // a fresh render with the same key re-runs the debounce effect
    // (clear + arm), and the debounce then fires on its real timer. The
    // emit runs inside act() internally, so React settles before the wait.
    await slot.findByText("2 outcomes attached");
    await slot.behavior.emitRealtime("personas", { changedAt: 1 });
    const saveCall = await waitFor(
      () => {
        const call = slot.inspection.rpcCalls.find(
          (entry) => entry.method === "savePersona",
        );
        expect(call?.input).toMatchObject({
          personaId: "persona_8",
          patch: { outcomeIds: ["outcome_1", "outcome_2"] },
        });
        return call;
      },
      { timeout: 3000 },
    );
    expect(saveCall).toBeDefined();

    // Remove one attached Outcome through its row's button; the row's
    // state update is a plain setState, so a second realtime flush drives
    // its own debounce and the row count drops.
    fireEvent.click(
      slot.getByRole("button", {
        name: "Detach outcome: 🚨 Stuck detector",
      }),
    );
    await slot.behavior.emitRealtime("personas", { changedAt: 2 });
    await waitFor(() => {
      expect(slot.queryByText("2 outcomes attached")).toBeNull();
    });
    expect(slot.getByText("1 outcome attached")).toBeDefined();

    slot.lifecycle.unmount();
  });

  it("offers no choice and disables the control when the library is empty", async () => {
    const panel = await loadPanel();
    const slot = renderSlot(panel, { subPath: "persona_1/edit" }, {
      rpc: { ...RPC, listOutcomeOptions: () => ({ outcomes: [] }) },
    });

    await slot.findByText("No outcomes available");
    const control = slot.getByRole("button", {
      name: "Attach Outcomes",
    }) as HTMLButtonElement;
    expect(control.disabled).toBe(true);

    slot.lifecycle.unmount();
  });
});

describe("persona inline action & picker", () => {
  // The wire the picker inserts: a plugin mention pill from the "personas"
  // provider, serialized into the draft text like bb serializes mentions.
  function ourPillMention(personaId: string, label: string) {
    return { from: 0, to: label.length + 1, label, kind: "plugin" as const, pluginId: "personas", provider: "personas", id: personaId, icon: null };
  }

  function composerOptions(overrides: {
    text?: string;
    mentions?: ComposerMention[];
  } = {}) {
    return {
      scope: { kind: "new-thread" as const, projectId: null },
      text: overrides.text ?? "",
      mentions: overrides.mentions ?? [],
    };
  }

  // The picker's list: the rail's personas PLUS persona_6, which the
  // Default-User-Message tests arm.
  function listPersonasFactory() {
    return () => ({
      personas: [
        ...RAIL_PERSONAS,
        { ...PERSONA_WITH_MESSAGE, chats: [], lastActivityAt: PERSONA_WITH_MESSAGE.updatedAt },
      ],
    });
  }

  async function loadCustomization() {
    const app = await loadPluginApp(() => import("./app"));
    const [customization] = app.composerCustomizations;
    expect(customization).toBeDefined();
    return customization!;
  }

  it("registers one composer customization scoped to new-thread composers, with the action and the popup", async () => {
    const customization = await loadCustomization();
    expect(customization.id).toBe("persona-inline-action");
    expect(customization.scopes).toEqual(["new-thread"]);
    expect(customization.actions).toHaveLength(1);
    expect(customization.actions![0]!.id).toBe("persona");
    expect(customization.experimental_popups).toHaveLength(1);
    expect(customization.experimental_popups![0]!.id).toBe("personas-picker");
    expect(customization.experimental_popups![0]!.label).toBe(
      "Select persona for this session",
    );
  });

  it("registers the robot icon so the button renders this plugin's glyph", async () => {
    const app = await loadPluginApp(() => import("./app"));
    expect(app.icons.map((icon) => icon.name)).toContain("personas/robot");
  });

  it("renders the robot action, aria-pressed while a chip is in the draft", async () => {
    const customization = await loadCustomization();
    const action = customization.actions![0]!.component;

    const bare = renderSlot(
      { component: action },
      {},
      { composer: composerOptions(), pluginId: "personas" },
    );
    const trigger = await bare.findByTitle("Select persona for this session");
    expect(trigger.getAttribute("aria-pressed")).toBe("false");
    bare.lifecycle.unmount();

    const pill = ourPillMention("persona_1", "🏴‍☠️ Pirate");
    const armed = renderSlot(
      { component: action },
      {},
      {
        composer: composerOptions({
          text: "@🏴‍☠️ Pirate and some text",
          mentions: [{ ...pill, to: "@🏴‍☠️ Pirate".length }],
        }),
        pluginId: "personas",
      },
    );
    const armedTrigger = await armed.findByTitle("Select persona for this session");
    expect(armedTrigger.getAttribute("aria-pressed")).toBe("true");
    armed.lifecycle.unmount();
  });

  it("lists only published personas in the popup — drafts never ship", async () => {
    const customization = await loadCustomization();
    const popup = customization.experimental_popups![0]!.component;
    const slot = renderSlot(
      { component: popup },
      {},
      {
        rpc: { listPersonas: listPersonasFactory() },
        composer: composerOptions(),
        pluginId: "personas",
      },
    );

    await slot.findByText("Pirate");
    await slot.findByText("Builder");
    expect(slot.queryByText("Untitled persona")).toBeNull();
    expect(slot.queryByText("No persona — remove the chip")).toBeNull();
    slot.lifecycle.unmount();
  });

  it("arms a persona by inserting ONE pill at the end of the draft", async () => {
    const customization = await loadCustomization();
    const popup = customization.experimental_popups![0]!.component;
    const slot = renderSlot(
      { component: popup },
      {},
      {
        rpc: { listPersonas: listPersonasFactory() },
        composer: composerOptions({ text: "Fix the login bug" }),
        pluginId: "personas",
      },
    );
    await slot.findByText("Pirate");
    (await slot.findByText("Pirate")).click();

    const draft = slot.composer.draft;
    const pills = draft.mentions.filter(
      (mention: { kind: string; provider?: string }) =>
        mention.kind === "plugin" && mention.provider === "personas",
    );
    expect(pills).toHaveLength(1);
    // The label carries the emoji so the pill reads at a glance in the draft
    // and in the sent message.
    expect((pills[0] as unknown as { label: string }).label).toBe("🏴‍☠️ Pirate");
    expect(draft.text.startsWith("Fix the login bug")).toBe(true);
    // The insert trails the user's text with the pill's mention text.
    expect(
      (pills[0] as unknown as { from: number }).from,
    ).toBe(draft.text.indexOf("@🏴‍☠️ Pirate"));
    slot.lifecycle.unmount();
  });

  it("enforces one persona at a time — a second pick replaces the first pill", async () => {
    const customization = await loadCustomization();
    const popup = customization.experimental_popups![0]!.component;
    const pill = ourPillMention("persona_1", "🏴‍☠️ Pirate");
    const slot = renderSlot(
      { component: popup },
      {},
      {
        rpc: { listPersonas: listPersonasFactory() },
        composer: composerOptions({
          text: "Fix the login bug @🏴‍☠️ Pirate",
          mentions: [{ ...pill, from: "Fix the login bug ".length, to: "Fix the login bug @🏴‍☠️ Pirate".length }],
        }),
        pluginId: "personas",
      },
    );
    (await slot.findByText("Standup")).click();

    const draft = slot.composer.draft;
    const pills = draft.mentions.filter(
      (mention: { kind: string; provider?: string }) =>
        mention.kind === "plugin" && mention.provider === "personas",
    );
    expect(pills).toHaveLength(1);
    expect((pills[0] as unknown as { id: string }).id).toBe("persona_6");
    expect(draft.text).not.toContain("@🏴‍☠️ Pirate");
    expect(draft.text).toContain("@🧭 Standup");
    slot.lifecycle.unmount();
  });

  it("removing the pill leaves the user's own text — and seeds the Default User Message on an otherwise empty draft", async () => {
    const customization = await loadCustomization();
    const popup = customization.experimental_popups![0]!.component;

    // The pill's own draft: text "Hello " then the pill span.
    const pill = ourPillMention("persona_1", "🏴‍☠️ Pirate");
    const slot = renderSlot(
      { component: popup },
      {},
      {
        rpc: { listPersonas: listPersonasFactory() },
        composer: composerOptions({
          text: "Hello @🏴‍☠️ Pirate",
          mentions: [{ ...pill, from: "Hello ".length, to: "Hello @🏴‍☠️ Pirate".length }],
        }),
        pluginId: "personas",
      },
    );
    (await slot.findByText("No persona — remove the chip")).click();

    const draft = slot.composer.draft;
    expect(draft.mentions).toHaveLength(0);
    expect(draft.text).toBe("Hello ");
    slot.lifecycle.unmount();

    // Arming an otherwise-empty draft seeds the persona's Default User
    // Message after the chip, like the old persona composer page did.
    const fresh = renderSlot(
      { component: popup },
      {},
      {
        rpc: { listPersonas: listPersonasFactory() },
        composer: composerOptions(),
        pluginId: "personas",
      },
    );
    (await fresh.findByText("Standup")).click();
    const freshDraft = fresh.composer.draft;
    expect(freshDraft.text).toContain("@🧭 Standup");
    expect(freshDraft.text).toContain(
      "Summarize yesterday's commits, then list today's plan.",
    );
    fresh.lifecycle.unmount();
  });

  it("does not seed the Default User Message once the draft already carries words", async () => {
    const customization = await loadCustomization();
    const popup = customization.experimental_popups![0]!.component;
    const slot = renderSlot(
      { component: popup },
      {},
      {
        rpc: { listPersonas: listPersonasFactory() },
        composer: composerOptions({ text: "Fix the login bug" }),
        pluginId: "personas",
      },
    );
    (await slot.findByText("Standup")).click();
    expect(slot.composer.draft.text).not.toContain(
      "Summarize yesterday's commits",
    );
    slot.lifecycle.unmount();
  });

  it("links out to the plugin page for managing the list", async () => {
    const customization = await loadCustomization();
    const popup = customization.experimental_popups![0]!.component;
    const slot = renderSlot(
      { component: popup },
      {},
      {
        rpc: { listPersonas: listPersonasFactory() },
        composer: composerOptions(),
        pluginId: "personas",
      },
    );
    (await slot.findByText("Manage personas…")).click();
    expect(slot.navigateCalls).toContainEqual({
      method: "toPluginPanel",
      path: "personas",
      options: { subPath: "" },
    });
    slot.lifecycle.unmount();
  });
});

describe("persona thread header action", () => {
  /** The action target the host evaluates a header action for. */
  const targetFor = (threadId: string): PluginThreadActionTarget => ({
    id: threadId,
    projectId: "proj_work",
    parentThreadId: null,
    parentNotifications: "auto",
    archivedAt: null,
    pinnedAt: null,
    sectionId: null,
    isUnread: false,
    isHidden: false,
    status: "idle",
    environment: null,
  });

  /** The registration's data type, spelled out once for the probes. */
  type PersonaSummaries = Record<
    string,
    { id: string; name: string; emoji: string } | null
  >;

  /**
   * Evaluates the header action for one thread inside the harness: a probe
   * component runs the registration's useData hook, then renders the item's
   * label on a button whose click runs the action. Returns the slot plus the
   * navigate calls the action's run recorded.
   */
  function renderHeaderAction(
    registration: PluginThreadActionRegistration<PersonaSummaries>,
    threadId: string,
    rpcHandlers: NonNullable<RenderSlotOptions>["rpc"],
  ) {
    const navigateCalls: Array<{ path: string; options?: unknown }> = [];
    const navigate = {
      toPluginPanel: (path: string, options?: unknown) => {
        navigateCalls.push({ path, options });
      },
    };
    function Probe() {
      const target = targetFor(threadId);
      const data = registration.useData!({
        threadIds: [threadId],
        experimental_threads: [target],
      });
      const action = registration.item!({
        thread: target,
        data,
        sdk: null as never,
        navigate: navigate as never,
        panel: null as never,
        composer: null,
        threadRequests: null as never,
      });
      if (action === null) return null;
      return createElement(
        "button",
        {
          onClick: () => {
            void action.run({ requestRename: () => {} });
          },
        },
        action.label,
      );
    }
    const slot = renderSlot({ component: Probe }, {}, { rpc: rpcHandlers });
    return { slot, navigateCalls };
  }

  it("registers one header thread action", async () => {
    const app = await loadPluginApp(() => import("./app"));
    expect(app.threadActions).toHaveLength(1);
    expect(app.threadActions[0]).toMatchObject({
      id: "persona-chip",
      title: "Persona",
      icon: "personas/robot",
      placement: "header",
    });
  });

  it("labels the mapped persona; running it opens its settings", async () => {
    const app = await loadPluginApp(() => import("./app"));
    const registration = app.threadActions[0]! as PluginThreadActionRegistration<PersonaSummaries>;
    const { slot, navigateCalls } = renderHeaderAction(
      registration,
      "thr_1",
      {
        getPersonaForThread: () => ({
          persona: {
            id: "persona_1",
            name: "Pirate",
            emoji: "🏴‍☠️",
            color: "blue",
          },
        }),
      },
    );
    await slot.findByText(/Pirate/);
    slot.container.querySelector("button")!.click();
    expect(navigateCalls).toContainEqual({
      path: "personas",
      options: { subPath: "persona_1/edit" },
    });
    slot.lifecycle.unmount();
  });

  it("evaluates to nothing for an unmapped thread", async () => {
    const app = await loadPluginApp(() => import("./app"));
    const registration = app.threadActions[0]! as PluginThreadActionRegistration<PersonaSummaries>;
    const { slot } = renderHeaderAction(registration, "thr_other", {
      getPersonaForThread: () => ({ persona: null }),
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(slot.container.textContent).toBe("");
    slot.lifecycle.unmount();
  });
});

describe("export & import settings section", () => {
  async function loadSection() {
    const app = await loadPluginApp(() => import("./app"));
    const section = app.settingsSections.find((s) => s.id === "personas-data");
    expect(section).toBeDefined();
    return section!;
  }

  it("registers the export & import settings section", async () => {
    const section = await loadSection();
    expect(section!.title).toBe("Export & import");
  });

  it("exports by calling exportPersonas and downloading the array as personas.json", async () => {
    const section = await loadSection();
    const exportPersonas = vi.fn(() => ({
      personas: [
        { format: "bb-plugin-personas/v1", name: "Pirate", emoji: "🦜", color: null },
      ],
    }));
    let clicked = 0;
    const clicks: string[] = [];
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL: () => "blob:fake",
      revokeObjectURL: () => {},
    });
    const originalCreateElement = document.createElement.bind(document);
    const anchor = originalCreateElement("a");
    Object.defineProperty(anchor, "click", {
      value: () => {
        clicked += 1;
        clicks.push(anchor.download);
      },
    });
    document.createElement = ((tag: string) =>
      tag === "a" ? anchor : originalCreateElement(tag)) as typeof document.createElement;

    const slot = renderSlot(section!, {}, { rpc: { ...RPC, exportPersonas } });
    fireEvent.click(await slot.findByText("Export"));

    await waitFor(() => expect(clicked).toBe(1));
    expect(exportPersonas).toHaveBeenCalledTimes(1);
    expect(clicks).toEqual(["personas.json"]);

    document.createElement = originalCreateElement;
    vi.unstubAllGlobals();
    slot.lifecycle.unmount();
  });

  it("imports a picked file through importPersonas and reports the batch outcome", async () => {
    const section = await loadSection();
    const importPersonas = vi.fn(() => ({
      imported: 2,
      skipped: 1,
      errors: [{ index: 1, error: "persona: Invalid input" }],
    }));
    const slot = renderSlot(section!, {}, { rpc: { ...RPC, importPersonas } });

    const file = new File(
      [JSON.stringify([{ name: "Pirate", emoji: "🦜" }])],
      "personas.json",
      { type: "application/json" },
    );
    const input = slot.container.querySelector(
      "input[type=file]",
    ) as HTMLInputElement;
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() =>
      expect(slot.getByText(/Imported 2 · skipped 1/)).toBeTruthy(),
    );
    await slot.findByText("#2: persona: Invalid input");
    // The input resets, so re-picking the same file fires again.
    expect(input.value).toBe("");
    slot.lifecycle.unmount();
  });

  it("rejects a non-array file with an error and no import call", async () => {
    const section = await loadSection();
    const importPersonas = vi.fn(() => ({ imported: 0, skipped: 0, errors: [] }));
    const slot = renderSlot(section!, {}, { rpc: { ...RPC, importPersonas } });

    const input = slot.container.querySelector(
      "input[type=file]",
    ) as HTMLInputElement;
    fireEvent.change(input, {
      target: { files: [new File(["{}"], "personas.json", { type: "application/json" })] },
    });

    await waitFor(() =>
      expect(slot.getByText(/Couldn't import: Expected a JSON array/)).toBeTruthy(),
    );
    expect(importPersonas).not.toHaveBeenCalled();
    slot.lifecycle.unmount();
  });
});
