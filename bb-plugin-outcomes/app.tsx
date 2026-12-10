// bb-plugin-outcomes — frontend entry: the Outcomes dashboard and the
// thread-menu integration.
//
// The dashboard is a persistent rail panel (the Outcome library, the
// editor, recent runs). The thread-menu side is the plan's "run Outcome
// against this Thread": a thread action whose choice list is every enabled
// Outcome; picking one opens the embeddable run modal (fill-in-the-blanks,
// Execute Outcome Now) through the app-wide overlay.

import { type ReactNode, useEffect, useState } from "react";
import {
  definePluginApp,
  useBbNavigate,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import "./app.css";
import { OutcomeList } from "@/components/OutcomeList.js";
import { OutcomeEditor } from "@/components/OutcomeEditor.js";
import { RunsView } from "@/components/RunsView.js";
import { OutcomeRunnerPanel, OutcomeRunModal, OutcomesRunOverlay } from "@/components/RunModal.js";
import { AcceptRejectBox, useNoticeFlags } from "@/components/DecisionBox.js";
import { requestRun } from "@/components/run-bus.js";
import { rpcErrorMessage, useOutcomesQuery, useOutcomesRpc } from "@/components/use-outcomes.js";
import type { DmqlEntrySummary } from "@/contract.js";

const PANEL_PATH = "outcomes";

type View =
  | { view: "library" }
  | { view: "edit"; id: string | null } // null = new draft
  | { view: "runs" };

function Dashboard({ subPath }: PluginNavPanelProps) {
  const rpc = useOutcomesRpc();
  const navigate = useBbNavigate();

  const status = useOutcomesQuery(async () => rpc.call("status", null), "status");
  const list = useOutcomesQuery(async () => (await rpc.call("listOutcomes", null)).outcomes, "outcomes");
  const entries = useOutcomesQuery(async () => (await rpc.call("dmqlEntries", null)).entries, "dmql");
  const runs = useOutcomesQuery(async () => (await rpc.call("listRuns", {})).runs, "runs");

  // The route lives in the panel's subPath: "" = pick, "new" = new draft,
  // "<id>" = editing, "runs" = the runs ledger.
  const view = parseRoute(subPath);
  const goTo = (path: string) => navigate.toPluginPanel(PANEL_PATH, { subPath: path });

  const onSaved = (id: string) => {
    list.reload();
    goTo(id);
  };

  let content: ReactNode;
  if (list.error !== null || entries.error !== null) {
    content = (
      <div className="p-6 text-sm text-destructive">
        {rpcErrorMessage(list.error ?? entries.error)}
      </div>
    );
  } else if (view.view === "runs") {
    content = <RunsView runs={runs.data ?? []} />;
  } else if (view.view === "edit") {
    content = (
      <OutcomeEditorById
        id={view.id}
        entries={entries.data ?? []}
        rpc={rpc}
        onSaved={onSaved}
        onBack={() => goTo("")}
      />
    );
  } else {
    content = (
      <div className="grid h-full place-items-center p-6 text-center text-sm text-muted-foreground">
        <div>
          <p>Pick an Outcome from the library, or start a new one.</p>
          <p className="mt-2 text-xs">
            {status.data === null
              ? "Checking SystemOne…"
              : status.data.systemoneEnabled
                ? "SystemOne decision model: designated."
                : `Blocked: ${status.data.systemoneDetail}`}
          </p>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="flex h-full min-h-0">
        <div className="w-72 shrink-0 border-r border-border">
          <OutcomeList
            outcomes={list.data ?? []}
            selectedId={view.view === "edit" ? view.id : null}
            onSelect={(id) => goTo(id)}
            onNew={() => goTo("new")}
            onRun={(outcome) =>
              requestRun({ outcomeId: outcome.id, outcomeName: outcome.name, threadId: null })
            }
          />
        </div>
        <div className="min-h-0 flex-1">{content}</div>
      </div>
    </>
  );
}

/** Fetches the full Outcome blob for the editor (null id = a new draft). */
function OutcomeEditorById({
  id,
  entries,
  rpc,
  onSaved,
  onBack,
}: {
  id: string | null;
  entries: DmqlEntrySummary[];
  rpc: ReturnType<typeof useOutcomesRpc>;
  onSaved: (id: string) => void;
  onBack: () => void;
}) {
  const full = useOutcomesQuery(
    async () => (id === null ? null : (await rpc.call("getOutcome", { id })).outcome),
    id === null ? "new" : `outcome:${id}`,
  );
  if (id !== null && full.isLoading) {
    return <div className="grid h-full place-items-center p-6 text-sm text-muted-foreground">Loading…</div>;
  }
  if (id !== null && full.data === null) {
    return (
      <div className="grid h-full place-items-center p-6 text-center text-sm text-muted-foreground">
        No Outcome at this route.{" "}
        <button type="button" className="underline" onClick={onBack}>
          Back to the library.
        </button>
      </div>
    );
  }
  return (
    <OutcomeEditor
      stored={(full.data ?? null) as never}
      entries={entries}
      rpc={rpc}
      onSaved={onSaved}
      onBack={onBack}
    />
  );
}

function parseRoute(subPath: string): View {
  const decoded = subPath === "" ? "" : decodeURIComponent(subPath);
  if (decoded === "runs") return { view: "runs" };
  if (decoded === "" || decoded === "new") return { view: "edit", id: null };
  return { view: "edit", id: decoded };
}

interface RunnableOutcome {
  id: string;
  name: string;
  icon: string;
  description: string;
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "outcomes",
    title: "Outcomes",
    icon: "Target",
    path: PANEL_PATH,
    component: Dashboard,
  });

  // The thread menu's "Run Outcome against this Thread": one action whose
  // choice list is every enabled Outcome; the pick opens the run modal.
  app.slots.experimental_threadAction<{ outcomes: RunnableOutcome[] }>({
    id: "attach-outcome",
    title: "Attach Outcome to this Thread",
    icon: "Target",
    group: "2_organize",
    order: 60,
    useData() {
      const rpc = useOutcomesRpc();
      const [outcomes, setOutcomes] = useState<RunnableOutcome[]>([]);
      useEffect(() => {
        let cancelled = false;
        rpc
          .call("runnableOutcomes", {})
          .then((data) => {
            if (cancelled) return;
            setOutcomes(data.outcomes);
          })
          .catch(() => {
            if (cancelled) return;
            setOutcomes([]);
          });
        return () => {
          cancelled = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
      return { outcomes };
    },
    item({ thread, data }) {
      const choices = data?.outcomes ?? [];
      if (choices.length === 0) return null;
      return {
        label: "Attach Outcome to this Thread",
        icon: "Target",
        choices: {
          heading: "Attach Outcome to this Thread",
          hint: "Attaching arms the Outcome's triggers on this thread; a fill-in modal opens.",
          items: choices.map((outcome) => ({
            id: outcome.id,
            label: outcome.name,
            icon: "Target",
          })),
        },
        run(input) {
          const picked = choices.find((outcome) => outcome.id === input.value);
          if (picked === undefined) return;
          requestRun({
            outcomeId: picked.id,
            outcomeName: picked.name,
            threadId: thread.id,
          });
        },
      };
    },
  });

  // The thread chat's composer "+" menu: the surface that survives every
  // sidebar replacement (Spools draws its own thread list, so ⋯-menu entries
  // never show there) — the composer is core-owned in every thread view and
  // in the New Thread orchestrator. One row covers both: a thread composer
  // runs against that thread; the orchestrator's composer runs standalone.
  app.composer.customize({
    id: "run-outcome",
    plusMenu: [
      {
        id: "attach-outcome",
        label: "Attach Outcome to this Thread",
        icon: "Target",
        description: "Arm the Outcome's triggers on this thread (it runs when they match)",
        disabled: (composer) => composer.scope.kind === "new-thread",
        run({ composer }) {
          const scope = composer.scope;
          const threadId =
            scope.kind === "thread" || scope.kind === "queued-message" ? scope.threadId : null;
          requestRun({ outcomeId: null, outcomeName: "", threadId });
        },
      },
      {
        id: "run-outcome-standalone",
        label: "Run an Outcome (standalone)",
        icon: "Target",
        description: "Run an Outcome once, without a thread (spawn effects create threads)",
        run({ composer }) {
          void composer;
          requestRun({ outcomeId: null, outcomeName: "", threadId: null });
        },
      },
    ],
  });

  // The timeline's per-message action: "Run Outcome against this Thread"
  // from the thread chat itself, on any message, independent of the sidebar.
  app.slots.messageAction({
    id: "attach-outcome",
    title: "Attach Outcome to this Thread",
    icon: "Target",
    run({ threadId }) {
      requestRun({ outcomeId: null, outcomeName: "", threadId });
    },
  });

  // The thread chat's header button: a plain button (header placement can't
  // carry a choice list), so it opens the overlay's picker step with this
  // thread carried — pick the Outcome, get the fill-in modal against it.
  app.slots.experimental_threadAction({
    id: "attach-outcome-header",
    title: "Attach Outcome to this Thread",
    icon: "Target",
    group: "2_organize",
    order: 59,
    placement: "header",
    item({ thread }) {
      return {
        label: "Attach Outcome",
        icon: "Target",
        run() {
          requestRun({ outcomeId: null, outcomeName: "", threadId: thread.id });
        },
      };
    },
  });

  // The New Thread orchestrator's action: a panel tab that runs an Outcome
  // standalone — pick, fill, execute (spawn side effects create the threads).
  // There is no thread to attach to here, so the language stays "run".
  app.slots.experimental_newThreadPanelAction({
    id: "run-outcome",
    title: "Run an Outcome",
    icon: "Target",
    component: () => <OutcomeRunnerPanel />,
  });

  // The app-wide run modal overlay: the run-bus drives it.
  app.slots.experimental_appOverlay({
    id: "run-modal",
    component: () => (
      <OutcomesRunOverlay
        render={(props) => <OutcomeRunModal {...props} />}
      />
    ),
  });

  // The userAcceptReject decision box: rendered where bb shows pending
  // interactions — the thread's composer, and a parent's Active child
  // threads card. The backend raised it with rendererId "accept-reject".
  app.slots.pendingInteraction({
    id: "accept-reject",
    component: ({ interaction, submit, cancel }) => (
      <AcceptRejectBox
        interaction={interaction}
        submit={submit}
        cancel={cancel}
      />
    ),
  });

  // The noticeUser side effect's "needs user attention" flag: the backend
  // marks the thread unread and writes the plugin's `notice` metadata; this
  // draws the badge on the sidebar row until the thread is read.
  app.slots.experimental_threadRowMetadata<Set<string>>({
    id: "needs-attention",
    order: 20,
    useData({ threads }) {
      return useNoticeFlags(threads.map((thread) => thread.id));
    },
    component: ({ thread, data }) => {
      if (data === undefined || !data.has(thread.id)) return null;
      return (
        <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-xs font-medium text-amber-600 dark:text-amber-400">
          ⚠ needs attention
        </span>
      );
    },
  });
});
