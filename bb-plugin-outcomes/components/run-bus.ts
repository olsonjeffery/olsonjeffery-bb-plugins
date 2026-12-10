// run-bus.ts — the in-window handoff between the thread menu's "Run Outcome
// against this Thread" action, the thread chat header's Run Outcome button,
// the dashboard rail's Run buttons, and the app-wide run-modal overlay.
//
// All of them live in this plugin's frontend bundle, so a module-level store
// is all the wiring the plan's dropdown needs: the actions publish a
// request, the overlay (one per app window) subscribes and opens the modal.
// A request with `outcomeId: null` opens the picker step first (the
// thread-chat header button and the dashboard rail carry no pre-picked
// outcome); a request with an id opens the run modal directly (the ⋯ menu's
// choice list already picked one).

export interface RunRequest {
  /** null opens the picker step first; an id opens the run modal directly. */
  outcomeId: string | null;
  outcomeName: string;
  threadId: string | null;
}

let current: RunRequest | null = null;
const listeners = new Set<() => void>();

export function requestRun(request: RunRequest): void {
  current = request;
  for (const listener of listeners) listener();
}

export function clearRun(): void {
  current = null;
  for (const listener of listeners) listener();
}

/** Subscribe to run requests; the listener receives null when the modal closes. */
export function subscribeToRunRequests(
  listener: (request: RunRequest | null) => void,
): () => void {
  const wrapped = () => listener(current);
  listeners.add(wrapped);
  wrapped();
  return () => {
    listeners.delete(wrapped);
  };
}

export function currentRun(): RunRequest | null {
  return current;
}
