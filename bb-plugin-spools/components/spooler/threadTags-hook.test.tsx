// @vitest-environment jsdom
// threadTags-hook.test.tsx — the useThreadTags hook's refresh triggers: the
// cross-plugin signals it canNOT receive (plugin-scoped channels), the poll
// floor that is the catch-all, and the arrival re-read (a new thread's tag
// assigned a beat after the thread appeared paints within seconds).

import { act, renderHook } from "@testing-library/react";
import * as pluginSdk from "@get-bb/plugin-sdk/app";
import { describe, expect, it, vi } from "vitest";

vi.mock("@get-bb/plugin-sdk/app", async (importOriginal) => ({
  ...await importOriginal<typeof pluginSdk>(),
}));
vi.spyOn(pluginSdk, "useRealtime").mockReturnValue(undefined as never);
vi.spyOn(pluginSdk, "useRealtimeConnectionState").mockReturnValue(
  "connected" as never,
);

const state = {
  tags: [{ id: "urgent", label: "🔥", color: "#ef4444" }],
  assignments: {} as Record<string, string>,
};

function sdk(stateGet: () => Promise<unknown>): any {
  return {
    plugins: {
      list: async () => ({
        plugins: [{ id: "thread-tags", enabled: true, status: "running" }],
      }),
      callRpc: async () => stateGet(),
    },
  };
}

/** Renders the hook under fake timers and flushes the mount read. Returns
 * the hook, the state reads' log, and a rerender helper. The sdk client is
 * created ONCE — a fresh object per render would churn the hook's refresh
 * identity and loop the mount effect forever. */
function render(initialIds: string[] | undefined) {
  const calls: Array<{ assignments: Record<string, string> }> = [];
  const client = sdk(async () => {
    calls.push({ assignments: state.assignments });
    return state;
  });
  const { useThreadTags } = require_threadTags();
  const hook = renderHook<
    ReturnType<typeof useThreadTags>,
    { ids: string[] | undefined }
  >(
    (props) => useThreadTags(client, props.ids),
    { initialProps: { ids: initialIds } },
  );
  const flush = async (ms = 0) => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  };
  return { hook, calls, flush, rerender: (ids: string[]) => hook.rerender({ ids }) };
}

// The hook module loads eagerly so the vi.mock above applies first.
import * as threadTagsModule from "./threadTags";
function require_threadTags(): typeof threadTagsModule {
  return threadTagsModule;
}

describe("useThreadTags refresh triggers", () => {
  it("arrives ready when the plugin is live", async () => {
    vi.useFakeTimers();
    try {
      const { hook, flush } = render(["t1"]);
      await flush();
      expect(hook.result.current.available).toBe(true);
      expect(hook.result.current.status).toBe("ready");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a thread-id composition change re-reads a few seconds later (the arrival re-read)", async () => {
    vi.useFakeTimers();
    try {
      const { hook, calls, flush, rerender } = render(["t_old"]);
      await flush();
      expect(hook.result.current.available).toBe(true);
      const readsAtMount = calls.length;
      // The tag lands (Personas' pill dispatch) AFTER the mount read, and
      // the list gains the thread — the tag is still not showing…
      state.assignments = { t_new: "urgent" };
      expect(hook.result.current.tagFor("t_new")).toBeNull();

      // …until the composition change arms the arrival re-read: after the
      // delay, ONE extra read lands and the new thread's tag resolves.
      rerender(["t_old", "t_new"]);
      await flush(3_100);
      expect(calls.length).toBe(readsAtMount + 1);
      expect(hook.result.current.tagFor("t_new")!.id).toBe("urgent");
    } finally {
      vi.useRealTimers();
    }
  });

  it("status churn on existing threads does not arm the arrival re-read", async () => {
    vi.useFakeTimers();
    try {
      const { calls, flush, rerender } = render(["t_old"]);
      await flush();
      const readsAtMount = calls.length;

      // Re-render with the SAME ids: no arrival, no delayed read within 10s.
      rerender(["t_old"]);
      await flush(10_000);
      expect(calls.length).toBe(readsAtMount);
    } finally {
      vi.useRealTimers();
    }
  });

  it("the poll floor re-reads while the sidebar shows, catching missed signals", async () => {
    vi.useFakeTimers();
    try {
      const { hook, flush } = render(["t_old"]);
      await flush();
      // The tag lands with NO signal Spools could ever receive (a
      // plugin-scoped channel from another plugin).
      state.assignments = { t_old: "urgent" };
      expect(hook.result.current.tagFor("t_old")).toBeNull();

      // One poll period later, the floor's read picks the assignment up.
      await flush(15_100);
      expect(hook.result.current.tagFor("t_old")!.id).toBe("urgent");
    } finally {
      vi.useRealTimers();
    }
  });
});
