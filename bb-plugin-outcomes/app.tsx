// bb-plugin-outcomes — frontend entry: the Outcomes dashboard and the
// thread-menu integration.
//
// The dashboard is a persistent rail panel (the Outcome library, the
// editor, recent runs). The thread-menu side is the plan's "run Outcome
// against this Thread": one entry in the thread's top-of-page ⋯ actions
// menu whose choice list is every enabled Outcome; picking one opens the
// embeddable run modal (fill-in-the-blanks, Execute Outcome Now) through
// the app-wide overlay.

import { useEffect, useRef, useState, type ReactNode } from "react";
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
  | { view: "edit"; id: string | null; newNonce: number } // id null = new draft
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

  // "New" while already on a draft must still hand the editor a BLANK form:
  // the nonce rides the subPath ("new#2") so every click is a fresh route,
  // the editor remounts, and the previous draft's fields are gone. The ref
  // keeps the counter current — a stale render's closure must not re-issue
  // the same route — and the parsed route's nonce keeps the editor's key
  // current across deep links and remounts.
  const newNonceRef = useRef(0);
  const startNew = () => {
    newNonceRef.current += 1;
    navigate.toPluginPanel(PANEL_PATH, { subPath: `new#${newNonceRef.current}` });
  };

  // A save only carries the route when the editor asks for it — a new
  // draft's first save while still mounted (the create flow's route swap).
  // Every other save (an edit-route save, or a new draft's unmount flush as
  // the user clicks elsewhere) just refreshes the rail: navigating to the
  // saved id here was the "first click snaps back" bug — the editor's
  // unmount flush fires after the user has already chosen another Outcome,
  // and routing to the saved id yanked them back (the second click worked
  // only because the flush had already landed).
  const onSaved = (id: string, opts?: { followRoute: boolean }) => {
    list.reload();
    if (opts?.followRoute === true) goTo(id);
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
        key={view.id ?? `new:${view.newNonce}`}
        id={view.id}
        entries={entries.data ?? []}
        rpc={rpc}
        onSaved={onSaved}
        onDeleted={() => {
          list.reload();
          goTo("");
        }}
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
            onNew={startNew}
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
  onDeleted,
}: {
  id: string | null;
  entries: DmqlEntrySummary[];
  rpc: ReturnType<typeof useOutcomesRpc>;
  onSaved: (id: string) => void;
  onDeleted: () => void;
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
        <p>No Outcome at this route.</p>
      </div>
    );
  }
  return (
    <OutcomeEditor
      stored={(full.data ?? null) as never}
      entries={entries}
      rpc={rpc}
      onSaved={onSaved}
      onDeleted={onDeleted}
    />
  );
}

function parseRoute(subPath: string): View {
  const decoded = subPath === "" ? "" : decodeURIComponent(subPath);
  if (decoded === "runs") return { view: "runs" };
  if (decoded === "" || decoded === "new") return { view: "edit", id: null, newNonce: 1 };
  const newMatch = /^new#(\d+)$/.exec(decoded);
  if (newMatch !== null) return { view: "edit", id: null, newNonce: Number(newMatch[1]) };
  return { view: "edit", id: decoded, newNonce: 0 };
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

  // The thread's ⋯ actions menu entry ("Attach Outcome"): the single place
  // the attach flow lives. The choice list is every enabled Outcome; the
  // pick opens the run modal.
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

  // The New Thread orchestrator's action: a panel tab with the same picker —
  // pick, fill, execute (spawn side effects create the threads). There is no
  // thread to attach to here, so the modal falls through to a standalone run.
  app.slots.experimental_newThreadPanelAction({
    id: "attach-outcome",
    title: "Attach Outcome",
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
