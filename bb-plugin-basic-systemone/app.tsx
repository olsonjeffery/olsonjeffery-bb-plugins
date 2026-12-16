// bb-plugin-basic-systemone — frontend entry: the Question Library.
//
// A persistent rail panel (like Personas'): the DMQL entry list on the left,
// the entry editor (DMQ Builder: question, state & instruction, run
// experiment) on the right. The plugin was headless until this panel; the
// CLI and RPC contract share the same library underneath.

import { type ReactNode } from "react";
import { definePluginApp, useBbNavigate } from "@get-bb/plugin-sdk/app";
import type { PluginNavPanelProps } from "@get-bb/plugin-sdk/app";
import "./app.css";
import { PANEL_PATH, parseRoute } from "@/dmql-ui";
import { EntryList } from "@/components/dmql/EntryList";
import { EntryEditor } from "@/components/dmql/EntryEditor";
import { rpcErrorMessage, useDmqlQuery, useDmqlRpc } from "@/components/dmql/use-dmql";

/** A document-style pane. */
function DocumentPane({ children }: { children: ReactNode }) {
  return <div className="flex h-full min-h-0 flex-col">{children}</div>;
}

function QuestionLibrary({ subPath }: PluginNavPanelProps) {
  const route = parseRoute(subPath);
  const rpc = useDmqlRpc();
  const navigate = useBbNavigate();

  const list = useDmqlQuery(
    async () => (await rpc.call("dmqlList", null)).entries,
    "entries",
  );
  const status = useDmqlQuery(
    async () => rpc.call("status", null),
    "status",
  );
  const systemoneEnabled = status.data?.enabled ?? false;

  const stored =
    route.view === "edit" && list.data !== null
      ? (list.data.find((entry) => entry.uniqueName === route.uniqueName) ?? null)
      : null;
  // The editor needs the full entry, not just the summary; fetch on demand.
  const entryQuery = useDmqlQuery(
    async () =>
      route.view === "edit"
        ? (await rpc.call("dmqlGet", { uniqueName: route.uniqueName })).entry
        : null,
    route.view === "edit" ? `entry:${route.uniqueName}` : "none",
  );

  const goToRoot = () => navigate.toPluginPanel(PANEL_PATH, { subPath: "" });
  const goToList = () => navigate.toPluginPanel(PANEL_PATH, { subPath: "" });
  const openEntry = (uniqueName: string) =>
    navigate.toPluginPanel(PANEL_PATH, { subPath: uniqueName });
  const openNew = () => navigate.toPluginPanel(PANEL_PATH, { subPath: "new" });

  const onSaved = (uniqueName: string) => {
    list.reload();
    if (route.view === "new") navigate.toPluginPanel(PANEL_PATH, { subPath: uniqueName });
    else if (route.view === "edit" && route.uniqueName !== uniqueName) {
      navigate.toPluginPanel(PANEL_PATH, { subPath: uniqueName });
    }
  };

  const onDeleted = () => {
    list.reload();
    goToList();
  };

  let content: ReactNode;
  if (list.error !== null) {
    content = (
      <DocumentPane>
        <p className="p-6 text-sm text-destructive">{rpcErrorMessage(list.error)}</p>
      </DocumentPane>
    );
  } else if (route.view === "new") {
    content = (
      <EntryEditor
        stored={null}
        systemoneEnabled={systemoneEnabled}
        onSaved={onSaved}
        onDeleted={onDeleted}
        onBack={goToList}
      />
    );
  } else if (route.view === "edit") {
    if (entryQuery.isLoading) {
      content = (
        <DocumentPane>
          <p className="p-6 text-center text-sm text-muted-foreground">Loading…</p>
        </DocumentPane>
      );
    } else if (entryQuery.data === null || entryQuery.data === undefined) {
      content = (
        <DocumentPane>
          <p className="p-6 text-center text-sm text-muted-foreground">
            No DMQL entry at this route.{" "}
            <button type="button" className="underline" onClick={goToList}>
              Back to the library.
            </button>
          </p>
        </DocumentPane>
      );
    } else {
      content = (
        <EntryEditor
          key={entryQuery.data.uniqueName}
          stored={entryQuery.data}
          systemoneEnabled={systemoneEnabled}
          onSaved={(name) => {
            onSaved(name);
            entryQuery.reload();
          }}
          onDeleted={onDeleted}
          onBack={goToList}
        />
      );
    }
  } else {
    content = (
      <div className="grid h-full min-h-0 place-items-center p-6 text-center text-sm text-muted-foreground">
        Pick an entry from the library, or start a new templated question.
      </div>
    );
  }

  // The rail always stays, like Personas'; the editor's own back affordance
  // also returns to the list.
  return (
    <div className="flex h-full min-h-0">
      <div className="w-72 shrink-0 border-r border-border">
        <EntryList
          entries={list.data ?? []}
          selectedName={route.view === "edit" ? route.uniqueName : null}
          onSelect={openEntry}
          onNew={openNew}
        />
      </div>
      <div className="min-h-0 flex-1">{content}</div>
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "dmql",
    title: "Question Library",
    icon: "Library",
    path: PANEL_PATH,
    component: QuestionLibrary,
  });
});
