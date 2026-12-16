# Changelog

## 0.9.3 — 2026-12-16

- **The head is judged when it finishes a turn.** A top-pool thread going
  idle WITH an answer now requests one run of the LRQ's Outcome through
  the Outcomes plugin's `requestRun` RPC. Until now the judgment depended
  entirely on the Outcome's own trigger rules — and a `modelStopped`-only
  setup (or a stringMatch needle that can no longer appear in agent
  output, after Outcomes 0.9.3's agent-only scan) NEVER fires on a
  completed, answered turn, so finished threads sat in their pool being
  re-nudged forever while the queue starved behind them. The request
  rides the trigger system's full auto-run discipline (cooldown, flight
  guard, circuit breaker), so it cannot stack or loop beyond what that
  system allows; an Outcomes build without the method degrades to the old
  behavior with a debug log.

## 0.9.2 — 2026-12-15

- The `activeRuns` gate call passed `{}` where the Outcomes contract
  declares `input: null` — every start-gate read failed with "rpc input
  validation failed (Invalid input: expected null, received object)"
  (debug-logged, gate open, so the backstops still bounded churn, but the
  in-flight suppression was dead on arrival). It now passes null.

## 0.9.1 — 2026-12-15

- **The progress backstop: a queue cannot nudge forever.** The final
  backstop against a queue cycling a thread it cannot finish: a start
  nudge that lands with no answer produced since the previous one counts
  as a progressless cycle (nudges are already spaced minutes apart, so
  this counts restart cycles, not seconds). After
  MAX_NUDGES_WITHOUT_PROGRESS (5) consecutive progressless nudges the
  thread is auto-blocked with the reason raised as attention — "the queue
  nudged it N times without the thread completing work" — instead of
  nudging again. Whatever the cause (an Outcome whose verdict never
  resolves, a turn that keeps dying, a model that never finishes), the
  user now sees the stall and decides; unblocking or shifting out and
  re-parking re-arms the thread fresh. The count restarts on any real
  answer (a completed turn), a resolution, an unblock, a shift-out, and a
  re-park.
- **The start gate holds off while an Outcome run is IN FLIGHT.** The
  Outcomes plugin's new `activeRuns` RPC answers which threads have a run
  in flight (its own one-run-per-thread flight guard); the LRQ's start
  gate consults it (5s memo) and suppresses the nudge with the reason —
  previously an in-flight run was invisible (the recent-run gate only
  sees COMPLETED runs), so a queue could nudge a thread the decision
  model was judging mid-run. When Outcomes is unavailable the gate stays
  open; the progress backstop bounds the churn.
- **`markThread` RPC: resolutions no longer depend on the bb CLI.** The
  CLI's `mark` and the new RPC share ONE resolution path (`resolveThread`);
  Outcomes side effects should resolve threads through the `pluginRpc`
  side effect (plugin `lrq`, method `markThread`, input
  `{ threadId: "@thread_id", resolution, message }`) instead of a bash
  `bb lrq mark` call, which silently failed whenever the bb CLI was not on
  the server process's PATH — a common reason a queue could not remove a
  thread that had obviously completed. `bb lrq mark` keeps its exact
  behavior (including `keep` clearing a resolution).

## 0.9.0 — 2026-12-14

- **Queue discipline: a below-pool thread does not run.** The deferred
  parks (the pending park, the spawn-continuity park) leave a fresh
  thread's spawn turn alive on purpose — halting it during provisioning
  loses the prompt outright — but that let a fresh thread parked behind a
  full top pool run its whole first turn. Now the pool rule bites at the
  FIRST moment the thread is seen running below the pool: the park itself
  (an in-flight model turn), the thread going active (the fresh spawn's
  turn, by then with its input accepted), and every sweep pass. The stop
  lands after the input was accepted, so the turn is left in error WITH
  its input — and the promotion path re-submits it verbatim through
  `threads.retry` (instead of nudging over it), so no work is lost and the
  turn runs on the LRQ's model. A stopped turn settles as thread.failed,
  not idle, so no Outcome judges it on the way down. 6 new tests (92
  total); typecheck + build green.
- **The badge's phantom "#1" fixed.** The `threadAssignments` batch
  filtered each LRQ's queue to the requested thread ids BEFORE computing
  the position and the top pool — so the chat badge's single-thread read
  saw a one-thread queue and rendered every below-pool thread as head #1
  in the top pool (green). Positions and pool membership are queue-wide
  facts; the full queue drives them now.

## 0.8.1 — 2026-12-14

- **The chat badge and the picker merged.** A parked thread's composer
  trigger IS its queue-position badge (green while it holds a top-pool
  slot) — clicking it opens the LRQ picker (shift out, move between LRQs)
  instead of the badge and button sitting side by side. Unparked threads
  and the New Thread orchestrator keep the plain "LRQ" button.

## 0.8.0 — 2026-12-14

- **Inactive threads live at the BACK of the queue.** Blocking a thread
  demotes it to the back of its LRQ immediately (it held no top-pool slot
  anyway — now its old order cannot come back either; unblocking re-stamps
  to the back as before), and a RESOLVED (done/failed) thread holds no
  top-pool slot and demotes to the back when its Outcome's side effect
  marks it: the `bb lrq mark` CLI path now demotes + reconciles + promotes
  in one step, so a resolved head can never starve the queue behind it
  until someone shifts it out. 5 new tests (87 total); typecheck + build
  green.
- **Parking a fresh thread no longer kills its spawn turn.** The pending
  park (a new-thread composer's LRQ choice) and the spawn-continuity park
  (an Outcome's assignSameLrq) parked a thread created this instant and
  then HALTED it — killing the very spawn turn that was the thread's
  queued work, and the resulting idle fired every Outcome attached to it
  (a persona's failThread stopped it again, a steer restarted it: a
  stop/judge/stop loop over a thread that never got to run). `pushOnto`
  takes an optional `halt: false`; the deferred parks use it. An explicit
  push (composer, CLI) still halts in-flight work as documented.

## 0.7.0 — 2026-12-14

- **Archived threads no longer jam the queue.** A parked thread that gets
  archived (or deleted) still resolves, so the vanished-thread prune never
  saw it — but its sends refuse with `thread_not_writable`, so an archived
  head churned a start nudge every suppression window forever while the
  queue behind it starved (new entries never started on their own; the user
  had to intervene). Now: the sweep unparks archived/deleted parked threads
  (detaching the LRQ's Outcome, like a shift-out) and the scheduler never
  nudges one between sweeps; an archived thread holds no top-pool slot, so
  the queue flows around it immediately; parking an archived thread fails
  legibly; and a failed start nudge logs at WARN (it was debug-silent).
  3 new tests (84 total); typecheck + build green.
- **The chat badge.** A parked thread's chat (the composer action row, next
  to the LRQ picker) carries a live queue-position badge: `#N` for its FIFO
  position, colored green while the thread holds a top-pool slot; blocked
  and resolved threads carry their state word instead. Never rendered for
  the New Thread orchestrator (nothing is parked yet). Refreshes on the
  `lrq-changed` channel like the sidebar row badge.

## 0.6.0 — 2026-12-13

- **The top-pool rule is strict for Outcome attachments too.** The LRQ's
  assigned Outcome is now attached ONLY to the threads currently in the
  effective top pool (the queue's non-blocked heads). A queued thread below
  the pool carries no LRQ Outcome — nothing evaluates it — and the
  attachment follows pool membership: promotion (a head opening through a
  shift-out, a block, or a roster top-pool change) attaches the Outcome as
  the thread enters the pool; demotion (a head park, a move-to-top, a
  growing queue) detaches it. Reconciliation is signature-guarded (idle
  sweeps issue no RPCs), runs on every mutation path, and cleans up
  restart-stale attachments on its first pass. 5 new tests (76 total);
  typecheck + build green.

## 0.5.1 — 2026-12-13

- **A blocked thread is inert until the user intervenes.** Blocking now
  DETACHES the LRQ's assigned Outcome from the thread, so no Outcome
  evaluates an inactive thread (blocked and Outcome judgment are
  orthogonal). Unblocking — the user's next message, `bb lrq unblock`, or
  the RPC — re-arms the LRQ's CURRENT assignment, including one the user
  picked while the thread was blocked (a roster Outcome change never arms
  onto a blocked thread). 4 new tests; typecheck + build green.

## 0.5.0 — 2026-12-13

- **Blocked / inactive threads.** A parked thread can now be blocked: it
  stays parked in its LRQ but holds **no top-pool slot** (the queue flows
  around it; a queue whose every thread is blocked idles), the admission
  hook holds its rows, and its sub-head reads as inactive. Unblocking — the
  user's next message to the thread, `bb lrq unblock`, or the `unblockThread`
  RPC — returns it to the **back** of the queue, from where it re-earns a
  top-pool slot and continues. Auto-block paths: a parked top-pool thread
  asking the user a question (`interaction.pending`), and a thread the queue
  tried to start more than 5 times within one minute (thrashing). Blocked
  threads raise the needs-attention notice so users investigate them.
  New `bb lrq block <threadId> [--reason …]` and `bb lrq unblock
  <threadId>` commands.
- **The LRQ no longer runs its Outcome on a schedule of its own.** Parking a
  thread now ATTACHES the LRQ's assigned Outcome to it (the Outcomes plugin's
  attachment store), so the Outcome's own trigger rules — turn end, agent
  questions, hangs, string matches — judge the thread exactly as they do for
  every other use of Outcomes. The interval poll, the turn-end run, the run
  state, the per-thread override system (and `bb lrq overrides`, the poll
  interval setting, and their settings-card sections) are all gone: the
  triggers on the Outcomes themselves are the only condition. Saving an LRQ
  with a different Outcome re-attaches it on every parked thread; shift-out
  and LRQ deletion detach it. The start-nudge churn guard now reads the
  Outcomes library's recent runs: a nudge never fires within two minutes of
  the thread's Outcome run against it.
- 24 new tests (attachment reconcile, blocked scheduling, auto-block paths,
  the recent-run gate); typecheck + build green.

## 0.4.0 — 2026-12-13

- **Thread Outcomes take precedence over the LRQ's Outcome.** A parked thread
  may carry its own Outcomes — attached directly, or through the persona it
  runs as. The LRQ now examines every outcome a thread carries: when ANY of
  the LRQ's assigned Outcome's trigger rules shares a trigger kind with any of
  the thread's attached Outcomes, the LRQ's Outcome is disabled **for that
  thread** — the queue skips it in the interval poll and at turn end, and the
  thread's own armed triggers judge it instead. Threads with no overlapping
  attachments keep the LRQ's Outcome exactly as before. The settings card and
  a new `bb lrq overrides <lrqId>` report which threads yield and on which
  shared triggers.

## 0.3.1 — 2026-12-13

- **The churn guard**: the queue no longer restarts threads over its own
  Outcome runs. The start-nudge gate holds the "[LRQ] … continue the queued
  work" steer while an Outcome run is in flight for the LRQ (interval poll
  or turn-end — its side effects may be stopping, shifting, or resolving
  threads), never repeats a nudge whose turn or resolution has not landed
  yet (a three-minute suppression window per thread), and never nudges a
  done/failed-resolved thread. The scheduler re-asks the moment a run ends,
  so a `keep` verdict whose thread went idle gets its nudge back, and a
  nudge that silently failed recovers once the window passes.

## 0.3.0 — 2026-12-13

- **One thread-facing LRQ badge**: retired the context-segment banner above a
  parked thread's composer (the "In LRQ: …" segment); the sidebar row badge
  is now the single thread-facing badge, on in-progress threads and the
  New Thread orchestrator alike (a thread parked after send wears it the
  moment it exists).
- **The row badge carries live queue state**: `threadAssignments` now answers
  each parked thread with its live 0-based queue position (null when its LRQ
  vanished), top-pool state, the LRQ's name/color, and its resolution, so the
  badge shows "top pool — running", "queued #N", or "marked done/failed"
  inline (full position in the tooltip), refreshed on the `lrq-changed`
  realtime channel.

## 0.2.4 — 2026-12-13

- **SDK update**: `@get-bb/plugin-sdk` 0.6.216 → 0.6.255 (the version this
  bb ships). No behavioral change; typecheck and tests pass against the new
  declarations.

## 0.2.3 — 2026-12-13

- **Turn-end outcome runs**: the LRQ runs its Outcome against a parked
  top-pool thread whenever its turn ends (cause `lrq turn-end`), in addition
  to the interval poll, so the queue resolves a thread with no work left
  instead of looping start nudges against it. Serial with the interval poll
  via the same running guard, resolved threads skipped, timer not reset.