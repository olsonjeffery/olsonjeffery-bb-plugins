import { useEffect, useRef, useState } from "react";
import { useBbNavigate } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { ChatRow } from "@/components/ChatRow";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Icon } from "@/components/ui/icon";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { PersonaAvatar } from "@/components/PersonaAvatar";
import { ThreadTagBadge } from "@/components/ThreadTagBadge";
import { EmojiPicker } from "@/components/EmojiPicker";
import {
  DocsPickerDialog,
  FloatingNotePickerDialog,
  type AttachableDoc,
  type AttachableNote,
} from "@/components/PromptSourcePicker";
import { usePersonasRpc, useQuery } from "@/components/use-query";
import { PANEL_PATH } from "@/components/panel-path";
import {
  clampPromptText,
  displayName,
  draftBlockers,
  instructionBodyBudgetFor,
  instructionSplitFor,
  joinedPromptText,
  MAX_DEFAULT_USER_MESSAGE,
  MAX_NAME,
  MAX_OUTCOME_IDS_PER_PERSONA,
  MAX_PROMPT_TEXT,
  pickEmoji,
  promptPreview,
  tintFor,
  type Persona,
  type PersonaColor,
  type PersonaPrompt,
  type ReasoningLevel,
} from "@/personas";

const NO_PROJECT = "__none__";

/** How long a run of edits sits idle before autosave sends it. */
const AUTOSAVE_DELAY_MS = 600;

/** The subset of `Persona` this form edits, in the shape autosave diffs against. */
interface DraftFields {
  name: string;
  emoji: string;
  color: PersonaColor | null;
  providerId: string;
  model: string;
  reasoningLevel: ReasoningLevel | null;
  projectId: string; // NO_PROJECT sentinel or a real project id
  defaultUserMessage: string;
  // The Outcomes plugin Outcomes this persona attaches to each chat it
  // starts, in pick order.
  outcomeIds: string[];
}

type PersonaPatch = Partial<{
  name: string;
  emoji: string;
  color: PersonaColor | null;
  providerId: string;
  model: string;
  reasoningLevel: ReasoningLevel | null;
  projectId: string | null;
  defaultUserMessage: string;
  outcomeIds: string[];
}>;

/** Only the fields that changed since `base`, plus the baseline they leave behind. */
function diffDraft(
  base: DraftFields,
  current: DraftFields,
): { patch: PersonaPatch; nextBase: DraftFields } | null {
  const patch: PersonaPatch = {};
  const nextBase = { ...base };
  const trimmedName = current.name.trim();
  if (trimmedName !== base.name) {
    patch.name = trimmedName;
    nextBase.name = trimmedName;
  }
  if (current.emoji !== base.emoji) {
    patch.emoji = current.emoji;
    nextBase.emoji = current.emoji;
  }
  if (current.color !== base.color) {
    patch.color = current.color;
    nextBase.color = current.color;
  }
  if (current.providerId !== base.providerId) {
    patch.providerId = current.providerId;
    nextBase.providerId = current.providerId;
  }
  if (current.model !== base.model) {
    patch.model = current.model;
    nextBase.model = current.model;
  }
  if (current.reasoningLevel !== base.reasoningLevel) {
    patch.reasoningLevel = current.reasoningLevel;
    nextBase.reasoningLevel = current.reasoningLevel;
  }
  if (current.projectId !== base.projectId) {
    patch.projectId = current.projectId === NO_PROJECT ? null : current.projectId;
    nextBase.projectId = current.projectId;
  }
  // Stored trimmed — whitespace-only collapses to "" (none provided) — so the
  // diff compares the normalized value, and a save that lands keeps matching.
  const trimmedDefaultUserMessage = current.defaultUserMessage.trim();
  if (trimmedDefaultUserMessage !== base.defaultUserMessage) {
    patch.defaultUserMessage = trimmedDefaultUserMessage;
    nextBase.defaultUserMessage = trimmedDefaultUserMessage;
  }
  if (current.outcomeIds.join("\u0000") !== base.outcomeIds.join("\u0000")) {
    patch.outcomeIds = [...current.outcomeIds];
    nextBase.outcomeIds = [...current.outcomeIds];
  }
  if (Object.keys(patch).length === 0) return null;
  return { patch, nextBase };
}

export function PersonaEditor({ personaId }: { personaId: string }) {
  const rpc = usePersonasRpc();
  const navigate = useBbNavigate();

  // One round trip for everything the form needs, so the pickers and the
  // existing values arrive together instead of in a waterfall. Plugin health
  // rides along so the + Add split button knows which source pickers exist,
  // and the persona's chat list rides along for the Chats section.
  const {
    data,
    error,
    reload,
  } = useQuery(
    () =>
      Promise.all([
        rpc.call("listOptions", null),
        rpc.call("getPersona", { personaId }),
        rpc.call("getPluginHealth", null),
        rpc.call("listChats", { personaId }),
        // The Outcomes library for the Outcome dropdown; empty when the
        // Outcomes plugin is absent, so the control simply offers no choice.
        rpc.call("listOutcomeOptions", null),
      ]),
    `editor:${personaId}`,
  );

  const [name, setName] = useState("");
  const [emoji, setEmoji] = useState(pickEmoji);
  const [color, setColor] = useState<PersonaColor | null>(null);
  const [providerId, setProviderId] = useState("");
  const [model, setModel] = useState("");
  const [reasoningLevel, setReasoningLevel] = useState<ReasoningLevel | null>(null);
  const [projectId, setProjectId] = useState(NO_PROJECT);
  const [defaultUserMessage, setDefaultUserMessage] = useState("");
  const [outcomeIds, setOutcomeIds] = useState<string[]>([]);
  const [isSeeded, setIsSeeded] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "saved" | "error">(
    "idle",
  );
  // Archived chat rows stay collapsed until expanded; their content mounts
  // only then (a closed <details> keeps its children in the DOM, which tests
  // and screen readers would both see).
  const [archivedExpanded, setArchivedExpanded] = useState(false);
  // Prompt-pool form state. `editingPromptId` is non-null while the textarea
  // holds an existing prompt being edited rather than a fresh one.
  const [promptDraft, setPromptDraft] = useState("");
  const [editingPromptId, setEditingPromptId] = useState<string | null>(null);
  const [promptError, setPromptError] = useState<string | null>(null);
  const [isPoolBusy, setIsPoolBusy] = useState(false);
  // The + Add dropdown: open while its menu shows. Its items are the source
  // pickers the installed plugins allow; the menu (and the dropdown
  // affordance) vanishes entirely when none of them is available.
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [picker, setPicker] = useState<"note" | "doc" | null>(null);
  const addMenuRef = useRef<HTMLDivElement | null>(null);

  const options = data?.[0] ?? null;
  const persona = data?.[1].persona ?? null;
  const health = data?.[2] ?? null;
  const chats = data?.[3]?.chats ?? [];
  const archivedChats = data?.[3]?.archivedChats ?? [];
  const outcomeOptions = data?.[4]?.outcomes ?? [];
  // The Outcome dropdown's open state: a plain positioned menu like the + Add
  // dropdown, owning its own outside-click/Escape dismissal.
  const [outcomeMenuOpen, setOutcomeMenuOpen] = useState(false);
  const outcomeMenuRef = useRef<HTMLDivElement | null>(null);

  // Same one-plugin rule the server-side source RPCs gate on; the menu only
  // offers a picker whose plugin is actually there. Floating Notes missing
  // means the config screen offers no Add-note affordance for notes; Docs
  // missing the same for vault documents.
  const floatingNotesAvailable = health?.floatingNotesAvailable ?? false;
  const docsAvailable = health?.docsAvailable ?? false;

  // Thread Tags present on this BB, from the same fresh health snapshot the
  // Add gate reads — an install, enable, or remove lands on the next visit.
  const threadTagsAvailable = health?.threadTagsAvailable ?? false;

  // The Thread tag picker's state. Asking for it is the server's provision
  // point — a persona without a tag acquires its default here — so the query
  // only runs while the plugin is actually present (null otherwise).
  const threadTags = useQuery(
    () =>
      threadTagsAvailable
        ? rpc.call("getThreadTagState", { personaId })
        : Promise.resolve(null),
    `thread-tag:${personaId}:${threadTagsAvailable ? "on" : "off"}`,
  );
  const threadTagState = threadTags.data ?? null;
  const [isTagBusy, setIsTagBusy] = useState(false);
  const activeThreadTag =
    threadTagState === null
      ? null
      : threadTagState.tags.find(
          (tag) => tag.id === threadTagState.threadTagId,
        ) ?? null;

  // The baseline autosave diffs new edits against — the fields the server
  // actually has. Deliberately separate from form state: seeding a fresh
  // draft's provider/model below leaves this at the pre-seed (empty) value,
  // so the seed itself still reads as a real change and gets autosaved.
  const savedRef = useRef<DraftFields | null>(null);
  const draftRef = useRef<DraftFields>({
    name,
    emoji,
    color,
    providerId,
    model,
    reasoningLevel,
    projectId,
    defaultUserMessage,
    outcomeIds,
  });
  draftRef.current = {
    name,
    emoji,
    color,
    providerId,
    model,
    reasoningLevel,
    projectId,
    defaultUserMessage,
    outcomeIds,
  };

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savingRef = useRef<Promise<void> | null>(null);
  const mountedRef = useRef(true);
  // Navigating away (usually to another persona) unmounts this editor, and
  // every field autosaves — so a debounced keystroke that hasn't fired yet
  // must flush ON the way out, or the tail of the user's typing is lost.
  // The save itself continues past the unmounted tree; only the status
  // display goes quiet with it.
  useEffect(
    () => () => {
      flushPendingSave();
      mountedRef.current = false;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // Serializes against any save already in flight, then sends whatever has
  // changed since the last confirmed save. A no-op if nothing has changed —
  // this is what both the debounce timer and every flush path call.
  async function runSave(): Promise<void> {
    while (savingRef.current !== null) {
      await savingRef.current.catch(() => {});
    }
    const base = savedRef.current;
    if (base === null) return;
    const diff = diffDraft(base, draftRef.current);
    if (diff === null) return;
    if (mountedRef.current) setSaveStatus("saving");
    const attempt = rpc
      .call("savePersona", { personaId, patch: diff.patch })
      .then(() => {
        savedRef.current = diff.nextBase;
        if (mountedRef.current) setSaveStatus("saved");
      })
      .catch((cause) => {
        if (mountedRef.current) setSaveStatus("error");
        toast.error(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => {
        savingRef.current = null;
      });
    savingRef.current = attempt;
    await attempt;
  }

  function flushPendingSave(): void {
    if (debounceRef.current !== null) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    void runSave();
  }

  // Seed once from the loaded record, then leave the form uncontrolled. The
  // row always exists by the time this mounts, so there is no "new persona"
  // branch here anymore — only a draft row with possibly-empty fields.
  useEffect(() => {
    if (options === null || persona === null || isSeeded) return;
    const seededProviderId =
      persona.providerId !== ""
        ? persona.providerId
        : (options.providers.find((provider) => provider.available) ??
            options.providers[0])?.id ?? "";
    setName(persona.name);
    setEmoji(persona.emoji);
    setColor(persona.color);
    setProviderId(seededProviderId);
    setModel(persona.model);
    setReasoningLevel(persona.reasoningLevel);
    setProjectId(persona.projectId ?? NO_PROJECT);
    setDefaultUserMessage(persona.defaultUserMessage);
    // Tolerant of an older wire row that predates the outcome list.
    setOutcomeIds(persona.outcomeIds ?? []);
    // The real baseline: what the server has, not the provider fallback
    // above. That fallback still needs to autosave once seeding lands.
    savedRef.current = {
      name: persona.name,
      emoji: persona.emoji,
      color: persona.color,
      providerId: persona.providerId,
      model: persona.model,
      reasoningLevel: persona.reasoningLevel,
      projectId: persona.projectId ?? NO_PROJECT,
      defaultUserMessage: persona.defaultUserMessage,
      outcomeIds: persona.outcomeIds ?? [],
    };
    setIsSeeded(true);
  }, [options, persona, isSeeded]);

  const models = useQuery(
    () =>
      providerId === ""
        ? Promise.resolve({ models: [] })
        : rpc.call("listModels", { providerId }),
    `models:${providerId}`,
  );

  // Keep the model selection valid for the chosen provider. `models.data`
  // still holds the previous provider's list (or null, after a failed load)
  // until the new one resolves, so only a settled, non-null response is
  // treated as the truth about what this provider offers.
  const available = models.data?.models ?? [];
  useEffect(() => {
    if (models.isLoading || models.data === null) return;
    if (available.length === 0) {
      setModel("");
      setReasoningLevel(null);
      return;
    }
    if (available.some((candidate) => candidate.id === model)) return;
    const preferred =
      available.find((candidate) => candidate.isDefault) ?? available[0]!;
    setModel(preferred.id);
    setReasoningLevel(preferred.defaultReasoningEffort);
    // `model` is intentionally omitted: this only runs when the list changes.
  }, [available, models.isLoading]); // eslint-disable-line react-hooks/exhaustive-deps

  // Debounce every field change into one autosave call. Skipped during the
  // initial seed pass above, or the loaded record would get overwritten with
  // the form's momentarily-empty starting state.
  useEffect(() => {
    if (!isSeeded) return;
    debounceRef.current = setTimeout(() => {
      debounceRef.current = null;
      void runSave();
    }, AUTOSAVE_DELAY_MS);
    return () => {
      if (debounceRef.current !== null) {
        clearTimeout(debounceRef.current);
        debounceRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSeeded, name, emoji, color, providerId, model, reasoningLevel, projectId, defaultUserMessage, outcomeIds]);

  // A user hitting Cmd-W (or Alt-Tab, etc.) moments after typing must not
  // lose that keystroke, so flush on both unmount and window blur — blur
  // fires well before any unload event a plugin panel could hook into.
  useEffect(() => {
    window.addEventListener("blur", flushPendingSave);
    return () => {
      window.removeEventListener("blur", flushPendingSave);
      flushPendingSave();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The Outcome dropdown is a plain positioned menu too (outside-click and
  // Escape dismiss it, like the + Add menu), so its dismissal rides the same
  // effect.
  useEffect(() => {
    if (!addMenuOpen && !outcomeMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (addMenuRef.current?.contains(target)) return;
      if (outcomeMenuRef.current?.contains(target)) return;
      setAddMenuOpen(false);
      setOutcomeMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setAddMenuOpen(false);
      setOutcomeMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [addMenuOpen, outcomeMenuOpen]);

  if (error !== null) {
    return <p className="text-sm text-destructive">{error}</p>;
  }
  if (options === null) {
    return <p className="text-sm text-muted-foreground">Loading…</p>;
  }
  if (persona === null) {
    return <p className="text-sm text-muted-foreground">This persona was deleted.</p>;
  }

  const selectedModel = available.find((candidate) => candidate.id === model);
  const isDraft = persona.status === "draft";
  const prompts = persona.prompts;
  // Whether the + Add dropdown exists at all: it does while any prompt-source
  // plugin (Floating Notes, Docs) is available; a BB with none of them means
  // no Add-source affordance at all.
  const hasPromptSources = floatingNotesAvailable || docsAvailable;

  // Blockers reflect what's on screen right now, not the last save that
  // landed — otherwise Publish would only enable after a round trip.
  const currentPersona: Persona = {
    ...persona,
    name: name.trim(),
    emoji,
    color,
    providerId,
    model,
    reasoningLevel,
    projectId: projectId === NO_PROJECT ? null : projectId,
  };
  const blockers = isDraft ? draftBlockers(currentPersona) : [];
  const nameBlocked = isDraft && blockers.includes("a name");
  const modelBlocked = isDraft && blockers.includes("a model");

  // The injection-budget warning: BB caps a persona's per-turn instruction
  // contribution at 4096 characters. A pool over its budget still gets the
  // whole persona into the chat — the head injects per turn and the
  // remainder is delivered as a follow-up message right after the chat
  // starts — but the warning keeps the split visible so the user can curate
  // the pool to fit. The wire prompts carry live-resolved text (note and doc
  // bodies included), so this is exactly what the server would join —
  // computed with the same split helper the server clamps and delivers
  // against, so a healthy pool never shows the warning.
  const joinedLiveText = joinedPromptText(persona.prompts);
  const injectionBudget = instructionBodyBudgetFor(currentPersona.name);
  const { remainder } = instructionSplitFor(joinedLiveText, injectionBudget);
  const poolOverflows = remainder.length > 0;

  async function publish() {
    setIsBusy(true);
    try {
      flushPendingSave();
      await runSave();
      await rpc.call("publishPersona", { personaId });
      toast.success("Persona published");
      navigate.toPluginPanel(PANEL_PATH, { subPath: personaId, replace: true });
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setIsBusy(false);
    }
  }

  async function remove() {
    // Deleting discards any pending edits: clearing the debounce and the
    // save baseline so the unmount flush (installed above) arrives at a
    // null baseline and no-ops instead of saving into a deleted persona.
    if (debounceRef.current !== null) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    savedRef.current = null;
    setIsBusy(true);
    try {
      await rpc.call("deletePersona", { personaId });
      navigate.toPluginPanel(PANEL_PATH, { subPath: "", replace: true });
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : String(cause));
      setIsBusy(false);
    }
  }

  // Everything here autosaves on change (debounced field patches plus
  // immediate prompt-pool writes); there is no Done button to flush on the
  // way out. The only state transition left is Publish, a draft row's one
  // deliberate step that ISN'T a field edit.

  // -- Prompt pool -----------------------------------------------------------

  function startEditPrompt(prompt: PersonaPrompt): void {
    setEditingPromptId(prompt.id);
    setPromptDraft(prompt.text);
    setPromptError(null);
  }

  function resetPromptForm(): void {
    setEditingPromptId(null);
    setPromptDraft("");
    setPromptError(null);
  }

  async function submitPrompt(): Promise<void> {
    const text = clampPromptText(promptDraft);
    if (text.length === 0) return;
    setIsPoolBusy(true);
    try {
      if (editingPromptId === null) {
        await rpc.call("addPersonaPrompt", { personaId, type: "text", text });
      } else {
        await rpc.call("updatePersonaPrompt", {
          personaId,
          promptId: editingPromptId,
          text,
        });
      }
      resetPromptForm();
      reload();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setIsPoolBusy(false);
    }
  }

  // The Thread tag picker's write path: instantaneous (not an autosave
  // field), validated against the live tag set server-side, and reflected by
  // reading the state again — which reports the pointer the row now holds.
  async function chooseThreadTag(tagId: string): Promise<void> {
    setIsTagBusy(true);
    try {
      await rpc.call("setPersonaThreadTag", { personaId, threadTagId: tagId });
      threadTags.reload();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setIsTagBusy(false);
    }
  }

  async function removePrompt(promptId: string): Promise<void> {
    setIsPoolBusy(true);
    try {
      await rpc.call("removePersonaPrompt", { personaId, promptId });
      if (editingPromptId === promptId) resetPromptForm();
      reload();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setIsPoolBusy(false);
    }
  }

  // -- Prompt-pool sources ----------------------------------------------------

  /**
   * Attaches a Floating Note as a live reference, not a copy: the pool entry
   * keeps the note's durable id, and its displayed/injected text always
   * reads the note's current body. Selecting the note is what dismisses the
   * picker.
   */
  function attachNote(note: AttachableNote): void {
    setPicker(null);
    setIsPoolBusy(true);
    rpc
      .call("addPersonaPrompt", {
        personaId,
        type: "note",
        noteId: note.id,
      })
      .then(() => reload())
      .catch((cause) => {
        toast.error(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => setIsPoolBusy(false));
  }

  /**
   * Attaches Docs vault documents as live references, not copies: each pool
   * entry keeps its vault id + vault-relative path, and its displayed and
   * injected text always reads the file's current content. The whole
   * selection (one or many — the picker's confirm commits them together)
   * dismisses the picker and lands in the pool in the order it was checked;
   * one reload follows the batch.
   */
  function attachDocs(docs: AttachableDoc[]): void {
    setPicker(null);
    setIsPoolBusy(true);
    Promise.all(
      docs.map((doc) =>
        rpc.call("addPersonaPrompt", {
          personaId,
          type: "doc",
          vaultId: doc.vaultId,
          path: doc.path,
        }),
      ),
    )
      .then(() => reload())
      .catch((cause) => {
        toast.error(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => setIsPoolBusy(false));
  }

  return (
    <div className="space-y-5">
      <div className="flex items-baseline justify-between">
        <h2 className="text-sm font-medium">
          {isDraft
            ? "Set up persona"
            : `Settings for ${displayName(currentPersona)}`}
        </h2>
        <span
          aria-live="polite"
          className="flex items-center gap-1.5 text-xs text-muted-foreground"
        >
          {saveStatus === "saving" ? (
            <>
              <Icon
                name="Spinner"
                aria-hidden
                className="size-3.5 animate-spin"
              />
              Saving…
            </>
          ) : saveStatus === "saved" ? (
            "Saved ✓"
          ) : saveStatus === "error" ? (
            "Save failed — retrying on next edit"
          ) : null}
        </span>
      </div>

      <div className="space-y-2">
        <div className="flex items-baseline justify-between">
          <Label htmlFor="persona-name">Name</Label>
          {nameBlocked ? <span className="text-xs text-destructive">Required</span> : null}
        </div>
        <div className="flex items-center gap-2">
          <EmojiPicker
            value={emoji}
            onChange={setEmoji}
            color={color}
            onColorChange={setColor}
            autoTint={tintFor(persona.id)}
          >
            <button
              type="button"
              aria-label="Change icon"
              className="cursor-pointer rounded-lg hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <PersonaAvatar personaId={persona.id} emoji={emoji} color={color} />
            </button>
          </EmojiPicker>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setEmoji(pickEmoji())}
          >
            Shuffle icon
          </Button>
          <Input
            id="persona-name"
            value={name}
            maxLength={MAX_NAME}
            placeholder="Pirate"
            onChange={(event) => setName(event.target.value)}
          />
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex items-baseline justify-between">
          <span className="text-sm font-medium">Prompt pool</span>
          <span className="text-xs text-muted-foreground">
            {prompts.length === 0
              ? "Empty"
              : `${prompts.length} prompt${prompts.length === 1 ? "" : "s"}`}
          </span>
        </div>
        {prompts.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No prompts yet — add one below.
          </p>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {prompts.map((prompt) => (
              <li key={prompt.id} className="flex items-center gap-2 px-3 py-2">
                {prompt.type !== "text" ? (
                  // A live entry is a pointer, not prose: it renders its
                  // source's current content (resolved server-side) and can
                  // only be removed — never edited, or it would drift from
                  // the Floating Note or Docs file it points at.
                  <span className="flex min-w-0 flex-1 items-center gap-2">
                    <span className="shrink-0 rounded bg-secondary px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-secondary-foreground">
                      {prompt.type === "note" ? "Floating Note" : "Docs"}
                    </span>
                    <span
                      className="min-w-0 flex-1 truncate text-sm"
                      title={prompt.text}
                    >
                      {promptPreview(prompt.text)}
                    </span>
                  </span>
                ) : (
                  <span className="min-w-0 flex-1 truncate text-sm" title={prompt.text}>
                    {promptPreview(prompt.text)}
                  </span>
                )}
                {prompt.type === "text" ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={isPoolBusy}
                    aria-label={`Edit prompt: ${promptPreview(prompt.text)}`}
                    onClick={() => startEditPrompt(prompt)}
                  >
                    Edit
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="text-destructive"
                  disabled={isPoolBusy}
                  aria-label={`Remove prompt: ${promptPreview(prompt.text)}`}
                  onClick={() => void removePrompt(prompt.id)}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        )}
        <Textarea
          id="persona-prompt-text"
          aria-label="Text prompt"
          value={promptDraft}
          rows={4}
          maxLength={MAX_PROMPT_TEXT}
          placeholder="A standing prompt, e.g. Always answer in exaggerated pirate speak."
          onChange={(event) => {
            setPromptDraft(event.target.value);
            setPromptError(null);
          }}
        />
        <div className="flex items-center justify-between">
          <span className="text-xs text-muted-foreground">
            {promptDraft.length} / {MAX_PROMPT_TEXT}
          </span>
          <div className="flex items-center gap-2">
            {editingPromptId !== null ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={isPoolBusy}
                onClick={resetPromptForm}
              >
                Cancel
              </Button>
            ) : null}
            {editingPromptId !== null || !hasPromptSources ? (
              <Button
                type="button"
                size="sm"
                disabled={isPoolBusy || promptDraft.trim().length === 0}
                onClick={() => void submitPrompt()}
              >
                {editingPromptId !== null ? "Save prompt" : "+ Add"}
              </Button>
            ) : (
              // The + Add split button: the main half still adds the typed
              // text prompt; the dropdown half offers the source pickers.
              <div ref={addMenuRef} className="relative inline-flex">
                <Button
                  type="button"
                  size="sm"
                  className="rounded-r-none"
                  disabled={isPoolBusy || promptDraft.trim().length === 0}
                  onClick={() => void submitPrompt()}
                >
                  + Add
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="rounded-l-none border-l-0 px-2"
                  aria-label="More add options"
                  aria-haspopup="menu"
                  aria-expanded={addMenuOpen}
                  disabled={isPoolBusy}
                  onClick={() => setAddMenuOpen((open) => !open)}
                >
                  <Icon name="ChevronDown" aria-hidden />
                </Button>
                {addMenuOpen ? (
                  <div
                    role="menu"
                    aria-label="Add prompt from"
                    className="absolute right-0 top-full z-50 mt-1 w-44 rounded-md border border-border bg-background py-1 shadow-sm"
                  >
                    {floatingNotesAvailable ? (
                      <button
                        type="button"
                        role="menuitem"
                        className="block w-full cursor-pointer px-3 py-1.5 text-left text-sm hover:bg-state-hover"
                        onClick={() => {
                          setAddMenuOpen(false);
                          setPicker("note");
                        }}
                      >
                        Add Floating Note
                      </button>
                    ) : null}
                    {docsAvailable ? (
                      <button
                        type="button"
                        role="menuitem"
                        className="block w-full cursor-pointer px-3 py-1.5 text-left text-sm hover:bg-state-hover"
                        onClick={() => {
                          setAddMenuOpen(false);
                          setPicker("doc");
                        }}
                      >
                        Add Docs document
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            )}
          </div>
        </div>
        {poolOverflows ? (
          <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400">
            This pool&apos;s live text is {joinedLiveText.length} characters,
            over the {injectionBudget}-character per-turn budget. Chats
            inject the head; the remaining {remainder.length} characters
            arrive as a follow-up message right after each chat starts.
            Shorten the documents or remove entries to fit everything in the
            per-turn injection.
          </p>
        ) : null}
        {promptError !== null ? (
          <p className="text-xs text-destructive">{promptError}</p>
        ) : (
          <p className="text-xs text-muted-foreground">
            Every prompt in the pool is injected into each turn of this
            persona&apos;s chats. Floating Note entries inject the note&apos;s
            current content — edit the note and this persona follows. Docs
            entries do the same for their vault file.
          </p>
        )}
      </div>

      <div className="space-y-2">
        <div className="flex items-baseline justify-between">
          <Label htmlFor="persona-default-user-message">
            Default user message (max {MAX_DEFAULT_USER_MESSAGE} characters)
          </Label>
          <span className="text-xs text-muted-foreground">
            {defaultUserMessage.length} / {MAX_DEFAULT_USER_MESSAGE}
          </span>
        </div>
        <Textarea
          id="persona-default-user-message"
          aria-label="Default user message"
          value={defaultUserMessage}
          rows={3}
          maxLength={MAX_DEFAULT_USER_MESSAGE}
          placeholder="Optional — pre-fills the chat composer when this persona's page opens, e.g. Work on the current ticket."
          onChange={(event) => setDefaultUserMessage(event.target.value)}
        />
        <p className="text-xs text-muted-foreground">
          Injected into the composer&apos;s text area when this persona&apos;s
          composer page opens. Only typed when the composer is empty — your own
          work-in-progress text always wins. Empty or whitespace-only means
          none provided, so nothing is injected.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="persona-provider">Provider</Label>
          <Select value={providerId} onValueChange={setProviderId}>
            <SelectTrigger id="persona-provider">
              <SelectValue placeholder="Select a provider" />
            </SelectTrigger>
            <SelectContent>
              {options.providers.map((provider) => (
                <SelectItem
                  key={provider.id}
                  value={provider.id}
                  disabled={!provider.available}
                >
                  {provider.displayName}
                  {provider.available ? "" : " (unavailable)"}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-2">
          <div className="flex items-baseline justify-between">
            <Label htmlFor="persona-model">Model</Label>
            {modelBlocked ? (
              <span className="text-xs text-destructive">Required</span>
            ) : null}
          </div>
          <Select value={model} onValueChange={setModel}>
            <SelectTrigger id="persona-model">
              <SelectValue placeholder="Select a model" />
            </SelectTrigger>
            <SelectContent>
              {available.map((candidate) => (
                <SelectItem key={candidate.id} value={candidate.id}>
                  {candidate.displayName}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-2">
          <Label htmlFor="persona-reasoning">Reasoning</Label>
          <Select
            value={reasoningLevel ?? ""}
            onValueChange={(next) => setReasoningLevel(next as ReasoningLevel)}
          >
            <SelectTrigger id="persona-reasoning">
              <SelectValue placeholder="Default" />
            </SelectTrigger>
            <SelectContent>
              {(selectedModel?.reasoningEfforts ?? []).map((effort) => (
                <SelectItem key={effort} value={effort}>
                  {effort}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-2">
          <Label htmlFor="persona-project">Project</Label>
          <Select value={projectId} onValueChange={setProjectId}>
            <SelectTrigger id="persona-project">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_PROJECT}>No project — just chat</SelectItem>
              {options.projects.map((project) => (
                <SelectItem key={project.id} value={project.id}>
                  {project.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {threadTagState?.threadTagsAvailable ? (
          <div className="space-y-2">
            <Label htmlFor="persona-thread-tag">Thread tag</Label>
            <div className="flex items-center gap-2">
              <Select
                value={threadTagState.threadTagId ?? ""}
                onValueChange={(next) => void chooseThreadTag(next)}
                disabled={isTagBusy}
              >
                <SelectTrigger id="persona-thread-tag">
                  <SelectValue
                    placeholder={threadTags.isLoading ? "Checking tags…" : "Not tagged"}
                  />
                </SelectTrigger>
                <SelectContent>
                  {threadTagState.tags.map((tag) => (
                    <SelectItem key={tag.id} value={tag.id}>
                      {tag.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {activeThreadTag ? (
                <ThreadTagBadge tag={activeThreadTag} small />
              ) : null}
            </div>
            <p className="text-xs text-muted-foreground">
              Marks each chat this persona starts with a colored badge in the
              sidebar. The badge&apos;s label and color live in the Thread
              Tags plugin&apos;s settings.
            </p>
          </div>
        ) : null}

        <div className="space-y-2">
          <span className="text-sm font-medium">Outcomes</span>
          <div ref={outcomeMenuRef} className="relative">
            <button
              type="button"
              id="persona-outcome"
              aria-label="Attach Outcomes"
              aria-haspopup="menu"
              aria-expanded={outcomeMenuOpen}
              disabled={outcomeOptions.length === 0}
              className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md border border-border bg-transparent px-3 py-2 text-sm hover:bg-state-hover disabled:cursor-not-allowed disabled:opacity-60"
              onClick={() => setOutcomeMenuOpen((open) => !open)}
            >
              <span className="min-w-0 truncate">
                {outcomeOptions.length === 0
                  ? "No outcomes available"
                  : outcomeIds.length === 0
                    ? "No Outcomes"
                    : `${outcomeIds.length} outcome${outcomeIds.length === 1 ? "" : "s"} attached`}
              </span>
              <Icon name="ChevronDown" aria-hidden className="size-4 shrink-0" />
            </button>
            {outcomeMenuOpen ? (
              <div
                role="menu"
                aria-label="Attached Outcomes"
                className="absolute left-0 right-0 top-full z-50 mt-1 max-h-64 overflow-y-auto rounded-md border border-border bg-background py-1 shadow-sm"
              >
                {outcomeOptions.map((outcome) => {
                  const checked = outcomeIds.includes(outcome.id);
                  return (
                    <button
                      key={outcome.id}
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={checked}
                      className="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-state-hover"
                      onClick={() =>
                        setOutcomeIds((ids) =>
                          checked
                            ? ids.filter((id) => id !== outcome.id)
                            : ids.length >= MAX_OUTCOME_IDS_PER_PERSONA
                              ? ids
                              : [...ids, outcome.id],
                        )
                      }
                    >
                      <span
                        aria-hidden
                        className={
                          checked
                            ? "flex size-4 shrink-0 items-center justify-center rounded border border-primary bg-primary text-background"
                            : "size-4 shrink-0 rounded border border-border"
                        }
                      >
                        {checked ? <Icon name="Check" aria-hidden className="size-3" /> : null}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{outcome.name}</span>
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
          {outcomeIds.length > 0 ? (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {outcomeIds.map((id) => {
                const outcome = outcomeOptions.find((entry) => entry.id === id);
                return (
                  <li key={id} className="flex items-center gap-2 px-3 py-2">
                    <span className="min-w-0 flex-1 truncate text-sm">
                      {outcome?.name ?? `Outcome ${id}`}
                    </span>
                    {outcome === undefined ? (
                      <span className="shrink-0 text-xs text-amber-600 dark:text-amber-400">
                        unavailable
                      </span>
                    ) : null}
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="text-destructive"
                      aria-label={`Detach outcome: ${outcome?.name ?? id}`}
                      onClick={() =>
                        setOutcomeIds((ids) => ids.filter((entry) => entry !== id))
                      }
                    >
                      Remove
                    </Button>
                  </li>
                );
              })}
            </ul>
          ) : null}
          <p className="text-xs text-muted-foreground">
            Attaches these Outcomes to every chat this persona starts.
            Attaching only arms their triggers — an Outcome never runs
            immediately; each trigger fires only when its own definition says
            it should. Needs the Outcomes plugin; a chat bound while Outcomes
            is missing simply has nothing attached.
          </p>
        </div>
      </div>

      <div className="flex items-center gap-2">
        {isDraft ? (
          <>
            <span
              title={blockers.length > 0 ? `Missing: ${blockers.join(", ")}` : undefined}
            >
              <Button disabled={blockers.length > 0 || isBusy} onClick={() => void publish()}>
                Publish persona
              </Button>
            </span>
            <Button
              variant="ghost"
              className="text-destructive"
              disabled={isBusy}
              onClick={() => setDeleteDialogOpen(true)}
            >
              Delete draft
            </Button>
          </>
        ) : (
          <>
            <Button
              variant="ghost"
              className="text-destructive"
              disabled={isBusy}
              onClick={() => setDeleteDialogOpen(true)}
            >
              Delete persona
            </Button>
          </>
        )}
      </div>

      {/* The persona's chats live here now: with no per-persona composer page,
          the settings screen is the persona's home — fields above, history
          below, and every row opens on BB's real thread route. */}
      <div className="space-y-2">
        <h3 className="text-sm font-medium">Chats ({chats.length})</h3>
        {chats.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No chats yet — start one from BB's New Thread screen using the
            persona button.
          </p>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {chats.map((chat) => (
              <li key={chat.threadId}>
                <ChatRow
                  chat={chat}
                  archived={false}
                  onOpen={() => navigate.toThread(chat.threadId)}
                  reload={reload}
                />
              </li>
            ))}
          </ul>
        )}
      </div>

      {archivedChats.length === 0 ? null : (
        <div className="space-y-2">
          <button
            type="button"
            onClick={() => setArchivedExpanded((expanded) => !expanded)}
            aria-expanded={archivedExpanded}
            className="flex items-center gap-1 text-sm font-medium text-foreground/70 hover:text-foreground"
          >
            Archived ({archivedChats.length})
          </button>
          {archivedExpanded ? (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {archivedChats.map((chat) => (
                <li key={chat.threadId}>
                  <ChatRow
                    chat={chat}
                    archived
                    onOpen={() => navigate.toThread(chat.threadId)}
                    reload={reload}
                  />
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      )}

      {/* Deleting is irreversible, so it always goes through this
          confirmation rather than firing straight off the click. */}
      <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete {displayName(currentPersona)}?</DialogTitle>
            <DialogDescription>
              {isDraft
                ? "This draft was never published, so nothing else changes."
                : "Chats stay in BB as normal threads — they just stop getting this persona's prompts."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                setDeleteDialogOpen(false);
                void remove();
              }}
            >
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {picker === "note" ? (
        <FloatingNotePickerDialog
          onSelectNote={attachNote}
          onClose={() => setPicker(null)}
        />
      ) : null}
      {picker === "doc" ? (
        <DocsPickerDialog
          onSelectDocs={attachDocs}
          onClose={() => setPicker(null)}
        />
      ) : null}
    </div>
  );
}
