// use-autosave.ts — the editor's debounced autosave, mirroring the Personas
// plugin's pattern (PersonaEditor.tsx): field changes debounce into one save
// call, in-flight saves serialize, and the pending tail flushes on unmount
// and window blur so a keystroke right before navigating away is never lost.
// The caller owns the baseline: `persist` sends whatever changed since the
// last confirmed save and resolves on success (advancing the caller's own
// baseline) or rejects to show the error status.

import { useEffect, useRef, useState } from "react";

/** How long a run of edits sits idle before autosave sends it. */
const AUTOSAVE_DELAY_MS = 600;

export type SaveStatus = "idle" | "saving" | "saved" | "error";

export interface AutosaveApi {
  /** Show the saving/saved/error indicator in the header. */
  status: SaveStatus;
  /** Send the draft now (skips the debounce); no-op while disabled. */
  flush: () => void;
  /** Send whatever changed since the last confirmed save (the debounce body). */
  run: () => void;
  /** Discard pending edits and stop saving (the record is going away). */
  cancel: () => void;
}

export function useAutosave(persist: () => Promise<void>, disabled: boolean): AutosaveApi {
  const persistRef = useRef(persist);
  persistRef.current = persist;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlightRef = useRef<Promise<void> | null>(null);
  const mountedRef = useRef(true);
  const [status, setStatus] = useState<SaveStatus>("idle");

  async function run(): Promise<void> {
    if (disabledRef.current) return;
    // Serialize against any save already in flight, then let the caller send
    // whatever changed since the last confirmed save.
    while (inFlightRef.current !== null) {
      await inFlightRef.current.catch(() => {});
    }
    if (disabledRef.current) return;
    if (mountedRef.current) setStatus("saving");
    const attempt = persistRef
      .current()
      .then(() => {
        if (mountedRef.current) setStatus("saved");
      })
      .catch(() => {
        if (mountedRef.current) setStatus("error");
      })
      .finally(() => {
        inFlightRef.current = null;
      });
    inFlightRef.current = attempt;
    await attempt;
  }

  function clearDebounce(): void {
    if (debounceRef.current !== null) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
  }

  function flush(): void {
    clearDebounce();
    void run();
  }

  function cancel(): void {
    clearDebounce();
    disabledRef.current = true;
  }

  // Flush on both unmount and window blur: navigating to another Outcome
  // unmounts the editor, and a debounced keystroke that hasn't fired yet
  // must flush ON the way out, or the tail of the user's typing is lost.
  // The save itself continues past the unmounted tree; only the status
  // display goes quiet with it.
  useEffect(() => {
    window.addEventListener("blur", flush);
    return () => {
      window.removeEventListener("blur", flush);
      clearDebounce();
      void run();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { status, flush, run, cancel };
}

/** Debounce a set of dependencies into one `run()` call; skipped while disabled. */
export function useAutosaveDebounce(api: AutosaveApi, deps: readonly unknown[], disabled: boolean): void {
  const apiRef = useRef(api);
  apiRef.current = api;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (disabledRef.current) return;
    debounceRef.current = setTimeout(() => {
      debounceRef.current = null;
      apiRef.current.run();
    }, AUTOSAVE_DELAY_MS);
    return () => {
      if (debounceRef.current !== null) {
        clearTimeout(debounceRef.current);
        debounceRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}