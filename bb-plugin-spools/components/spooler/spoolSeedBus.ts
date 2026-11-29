// The spool-pill seed bus.
//
// The "New thread in this Env./Spool" button lives in a thread's context row;
// the composer it opens is the app's new-thread screen — a different tree that
// mounts only after the navigation. The button publishes its seed here, and
// the app-wide overlay (SpoolPillSeeder) consumes it: it waits for the
// new-thread composer to appear and inserts the spool pill into its draft.
//
// One seed at a time; a seed expires when the seeder gives up, so a click
// never lingers into an unrelated later compose.

export interface SpoolSeedRequest {
  spoolId: string;
  /** Pill text: the spool's resolved title. */
  label: string;
  /** The project the new-thread composer should open on, when known. */
  projectId: string | null;
  token: number;
}

let pending: SpoolSeedRequest | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of [...listeners]) listener();
}

/** The current seed, or null. External-store snapshot. */
export function getSpoolSeed(): SpoolSeedRequest | null {
  return pending;
}

export function subscribeSpoolSeed(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Publish a seed. Replaces any unconsumed earlier seed. */
export function requestSpoolSeed(
  seed: Omit<SpoolSeedRequest, "token">,
): SpoolSeedRequest {
  pending = { ...seed, token: Date.now() + Math.floor(Math.random() * 1e6) };
  emit();
  return pending;
}

/** Consume the seed (the seeder inserted the pill, or gave up). */
export function clearSpoolSeed(token: number): void {
  if (pending?.token !== token) return;
  pending = null;
  emit();
}
