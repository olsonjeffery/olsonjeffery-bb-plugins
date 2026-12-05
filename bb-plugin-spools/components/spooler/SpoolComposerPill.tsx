// Spool pills in the composer.
//
// Three pieces:
//
// - SpoolSegmentSummary / SpoolSegmentAction — the thread context row's spool
//   segment: a quiet chip naming the thread's spool, and the "New thread in
//   this Env./Spool" button beside bb's own new-thread affordance.
// - SpoolPillSeeder — the app-wide overlay that consumes the seed the button
//   publishes: it waits for the new-thread composer to mount and inserts the
//   spool pill into its draft, so the thread the user kicks off files into
//   the source thread's spool the moment its first message dispatches.
//
// The pill itself is the mention provider's (`lib/spools-server.ts`): the @
// menu offers every live spool plus a "create" pick, and the message.dispatch
// hook consumes whatever pill the sent message carries. Everything here reads
// through that same server rpc, so the chip, the button and the pill agree.
import { useEffect, useSyncExternalStore } from "react";
import {
  useBbNavigate,
  useComposers,
  useRealtime,
  useSdk,
  type ComposerDraftReplacement,
  type ComposerDraftSnapshot,
  type ComposerMention,
  type ExperimentalThreadContextSegmentProps,
  type PluginComposerApi,
} from "@get-bb/plugin-sdk/app";
import { z } from "zod";
import { SPOOLS_CHANNEL, SPOOLS_PLUGIN_ID } from "./spoolStore";
import {
  SPOOL_CREATE_ROW_TITLE,
  SPOOL_MENTION_PROVIDER_ID,
  SPOOL_NEW_PREFIX,
  spoolNameFromItemId,
} from "@/lib/spool-pill-ids";
import {
  clearSpoolSeed,
  getSpoolSeed,
  requestSpoolSeed,
  subscribeSpoolSeed,
} from "./spoolSeedBus";
import { Icon } from "@/components/ui/icon";

/** The server rpc's output, minimally read (null: the thread has no spool). */
export const spoolForThreadOutputSchema = z
  .object({ spoolId: z.string(), title: z.string() })
  .nullable();

export interface SpoolRef {
  spoolId: string;
  title: string;
}

/* — The shared per-thread spool ref, one fetch per thread ————————————— */

const refsByThread = new Map<string, SpoolRef | null>();
const inflightRefs = new Map<string, Promise<void>>();
let refsVersion = 0;
const refListeners = new Set<() => void>();

function bumpRefs(): void {
  refsVersion += 1;
  for (const listener of [...refListeners]) listener();
}

function subscribeRefs(listener: () => void): () => void {
  refListeners.add(listener);
  return () => {
    refListeners.delete(listener);
  };
}

/** The thread's spool (id + resolved title), or null while unknown or
 *  unspooled. One rpc read per thread; the spools channel invalidates. */
export function useSpoolRef(threadId: string): SpoolRef | null {
  const sdk = useSdk();
  const version = useSyncExternalStore(subscribeRefs, () => refsVersion);
  useRealtime(SPOOLS_CHANNEL, () => {
    refsByThread.clear();
    inflightRefs.clear();
    bumpRefs();
  });
  useEffect(() => {
    if (refsByThread.has(threadId) || inflightRefs.has(threadId)) return;
    const promise = (async () => {
      try {
        const result = await sdk.plugins.callRpc({
          pluginId: SPOOLS_PLUGIN_ID,
          method: "spool_for_thread",
          input: { threadId },
          outputSchema: spoolForThreadOutputSchema,
        });
        refsByThread.set(
          threadId,
          result ? { spoolId: result.spoolId, title: result.title } : null,
        );
      } catch {
        // Probe failed: degrade to "no spool" so the row stays quiet.
        refsByThread.set(threadId, null);
      } finally {
        inflightRefs.delete(threadId);
        bumpRefs();
      }
    })();
    inflightRefs.set(threadId, promise);
  }, [threadId, sdk, version]);
  return refsByThread.get(threadId) ?? null;
}

/* — The thread context row's spool segment ————————————————————————— */

/** Quiet chip naming the thread's spool; the row's filing context. */
export function SpoolSegmentSummary(
  props: ExperimentalThreadContextSegmentProps,
) {
  const spoolRef = useSpoolRef(props.threadId);
  if (!spoolRef) return null;
  return (
    <span className="spooler-context-spool-chip" title={`Spool: ${spoolRef.title}`}>
      {spoolRef.title}
    </span>
  );
}

/** "New thread in this Env./Spool": opens the new-thread composer on the
 *  thread's project and seeds its draft with this thread's spool pill, so the
 *  thread kicked off there files into the same spool on first dispatch. */
export function SpoolSegmentAction(
  props: ExperimentalThreadContextSegmentProps,
) {
  const spoolRef = useSpoolRef(props.threadId);
  const navigate = useBbNavigate();
  if (!spoolRef) return null;
  const start = () => {
    requestSpoolSeed({
      spoolId: spoolRef.spoolId,
      label: spoolRef.title,
      projectId: props.projectId,
    });
    navigate.toCompose({ projectId: props.projectId, focusPrompt: true });
  };
  return (
    <button
      type="button"
      aria-label="New thread in this Env./Spool"
      title="New thread in this Env./Spool — seeds the composer with this thread's spool pill"
      onClick={start}
      className="spooler-context-spool-new"
    >
      <Icon name="MessageSquarePlus" className="size-4" aria-hidden="true" />
    </button>
  );
}

/* — The app-wide seeder ———————————————————————————————————————————— */

function composerProjectId(composer: PluginComposerApi): string | null {
  return composer.scope.kind === "new-thread" ? composer.scope.projectId : null;
}

/* — The create pill's label fixup ———————————————————————————————— */

function isOurCreatePill(mention: ComposerMention): boolean {
  return (
    mention.kind === "plugin" &&
    mention.pluginId === SPOOLS_PLUGIN_ID &&
    mention.provider === SPOOL_MENTION_PROVIDER_ID &&
    typeof mention.id === "string" &&
    mention.id.startsWith(SPOOL_NEW_PREFIX)
  );
}

/**
 * The @-menu's create pick carries a query-free row title (it must rank last
 * in the menu), but the pill it inserts should read the promised spool NAME.
 * This builds the replacement that re-labels every create pill from the name
 * encoded in its item id: the pill's text span is rewritten and every
 * mention's range shifts by however much the surrounding pills moved (ranges
 * never overlap, so one pill's delta never cuts through another).
 */
export function fixupCreatePillLabels(
  draft: ComposerDraftSnapshot,
): ComposerDraftReplacement | null {
  const changes = draft.mentions.flatMap((mention) => {
    if (!isOurCreatePill(mention)) return [];
    const name = spoolNameFromItemId(
      (mention as Extract<ComposerMention, { kind: "plugin" }>).id,
    )?.trim();
    if (!name || mention.label === name) return [];
    return [{ from: mention.from, to: mention.to, label: name }];
  });
  if (changes.length === 0) return null;

  let text = draft.text;
  for (const change of [...changes].sort((a, b) => b.from - a.from)) {
    text = text.slice(0, change.from) + change.label + text.slice(change.to);
  }
  const shiftBefore = (offset: number): number =>
    changes
      .filter((change) => change.to <= offset)
      .reduce((sum, change) => sum + (change.label.length - (change.to - change.from)), 0);
  const mentions = draft.mentions.map((mention) => {
    const change = changes.find(
      (candidate) =>
        candidate.from === mention.from && candidate.to === mention.to,
    );
    if (change) {
      return {
        ...mention,
        label: change.label,
        to: mention.to + (change.label.length - (change.to - change.from)),
      };
    }
    const shift = shiftBefore(mention.from);
    return { ...mention, from: mention.from + shift, to: mention.to + shift };
  });
  return { text, mentions };
}

function draftSignature(composers: readonly PluginComposerApi[]): string {
  return composers
    .map((composer) =>
      [
        composer.key,
        composer.draft.text,
        composer.draft.mentions
          .map((mention) => `${mention.from}:${mention.label}`)
          .join("\u0000"),
      ].join("\u0001"),
    )
    .join("\u0002");
}

/**
 * Re-label create pills whenever a composer draft changes. Reading the
 * drafts during render subscribes this component to them; the replacement
 * fires once per stale label (a fixed label makes the next pass a no-op).
 */
function useCreatePillLabelFixup(composers: readonly PluginComposerApi[]): void {
  const signature = draftSignature(composers);
  useEffect(() => {
    for (const composer of composers) {
      const next = fixupCreatePillLabels(composer.draft);
      if (next) composer.replace(next);
    }
  }, [composers, signature]);
}

/**
 * Consume one seed: wait (up to ~3s) for the new-thread composer to mount,
 * then insert the spool pill at its draft's end — only into an EMPTY draft,
 * so a draft the user already had is never stomped. Gives up quietly when no
 * empty new-thread composer appears.
 */
export function SpoolPillSeeder() {
  const seed = useSyncExternalStore(subscribeSpoolSeed, getSpoolSeed);
  const composers = useComposers();
  useCreatePillLabelFixup(composers);
  useEffect(() => {
    if (!seed) return;
    let cancelled = false;
    const deadline = Date.now() + 3000;
    const attempt = () => {
      if (cancelled) return;
      const onScreen = composers.filter(
        (composer) => composer.scope.kind === "new-thread",
      );
      const empty = onScreen.filter(
        (composer) =>
          composer.isEmpty &&
          composer.draft.mentions.length === 0 &&
          composer.draft.text.trim() === "",
      );
      const target =
        seed.projectId !== null
          ? empty.find((c) => composerProjectId(c) === seed.projectId) ??
            empty[0]
          : empty[0];
      if (target) {
        try {
          target.insert(
            [{ provider: "spool", id: `s:${seed.spoolId}`, label: seed.label }, " "],
            { at: "end" },
          );
        } catch {
          // The handle went away mid-write: leave the seed for a retry.
        }
        clearSpoolSeed(seed.token);
        return;
      }
      // A composer that is already holding a draft is a hard stop: never
      // stomp what the user had, and do not linger waiting for another.
      if (onScreen.length > 0) {
        clearSpoolSeed(seed.token);
        return;
      }
      if (Date.now() < deadline) {
        window.setTimeout(attempt, 150);
      } else {
        clearSpoolSeed(seed.token);
      }
    };
    attempt();
    return () => {
      cancelled = true;
    };
  }, [seed, composers]);
  return null;
}
