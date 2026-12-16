# Changelog

## 0.9.11 — 2026-12-16

- **Spawned thread titles name the work item.** The generic "Outcome
  spawn: …" prefix is gone. When the thread the run fired against has an
  associated pull request (its environment's PR through the GitHub PR
  Status plugin), the title becomes "PR #N: …"; with no PR evident — no
  PR, no environment, plugin absent, lookup failed — the prompt stands
  alone. The engine passes the running thread's id to the spawn
  implementation for the lookup; a failed read never fails the spawn.

## 0.9.10 — 2026-12-16

- **A spawned thread never jumps the LRQ queue.** The assignSameLrq helper
  inherited the running thread's top-pool seat: the head being judged was
  by definition in the top pool, so every phase-end spawn (a review thread)
  parked onto the TOP of the queue and started immediately — exactly what
  the user did not want. The spawn now parks at the BACK unless the
  assignSameLrq effect explicitly says `top: true`; the source's own pool
  seat and its position 0 no longer inherit, and the direct lrqId fallback
  (already back-of-queue) is unchanged. The editor's assignSameLrq "top
  pool" checkbox stays as the one way to jump. 1 test extended (92 total).

## 0.9.9 — 2026-12-16

- **`modelStopped` now means "the thread went dormant".** The rule gained a
  second match arm, reliably detectable at the turn-end moment: the model
  gave its answer, had no follow-up, and the thread is now STOPPED with
  nothing pending — no queued messages (a user's next prompt or another
  plugin's held dispatch rows), no pending interaction (the agent isn't
  mid-question to the user), no running background tasks. This was the
  missing judgment moment for phase-end orchestrators: "Implementation:
  Complete?"-style Outcomes with a `modelStopped` trigger never fired on a
  genuine, answered completion. The original arm (an answerless turn-end —
  halt/crash/stop) is unchanged; a thread still holding queued/held rows or
  awaiting a user's answer is not dormant and does not fire. The cause
  string in run records is now "trigger: model stopped (thread dormant)".
  1 test updated (92 total).

## 0.9.8 — 2026-12-16

- **The spawnThread side effect takes a direct LRQ target** (`lrqId`),
  closing the dequeue race that bit the review pipeline: the persona
  outcome's phase-end spawn copies the running thread's LRQ assignment —
  but the LRQ's own completion judgment can dequeue that thread in the
  SAME turn-end, and when it wins the race the spawn found nothing to
  copy and the review landed UNPARKED on the default provider, outside
  the queue's resource discipline. Now: when the assignSameLrq helper
  staged nothing, a spawn effect carrying `lrqId` parks the new thread
  onto that queue (at the back — the source thread's work item already
  had its turn); the staged helper wins when it staged (no double park);
  standalone runs (no thread) park too. The editor's spawn row gains an
  LRQ picker ("park on … if this thread isn't parked"). 4 new tests (92
  total).

## 0.9.7 — 2026-12-16

- **Side effects are re-orderable.** Every side-effect row in the editor
  (slot lists and userAcceptReject branches alike) carries ↑/↓ buttons that
  move it one position per click; the autosave persists the new order like
  any other field edit. Fire order is semantics — the assign* helpers must
  precede their spawn, a dequeue before the notice — and until now the only
  way to change it was deleting and re-adding effects in the right order.

## 0.9.6 — 2026-12-16

- **The first click on another Outcome no longer snaps back.** Clicking a
  different Outcome in the rail while the current one had pending edits
  routed to it, the editor's unmount flush saved the pending edits, and the
  app's `onSaved` handler unconditionally navigated to the SAVED id —
  yanking the user back to the Outcome they had just left (the second
  click worked only because the flush had already landed and there was
  nothing left to save). Saves now carry an explicit `followRoute` flag:
  only a new draft's first save while its editor is still mounted moves the
  route (the create flow's swap from `new` to the stored row); an unmount
  flush — the user heading elsewhere — refreshes the rail and navigates
  nowhere.

## 0.9.5 — 2026-12-16

- **Every pre-action mints a placeholder label** (`item_0`, `item_1`, …)
  when none is set. The 0.9.4 label-field removal exposed a latent server
  bug: `normalizePreAction` built its blob with an explicitly-undefined
  `label` key when the field was absent, and the RPC host refuses result
  payloads carrying undefined values — saving an Outcome whose pre-action
  had no label failed with "rpc result at
  $result.outcome.preActions[0].label is not a JSON value". The placeholder
  keeps the stored blob JSON-clean and the run records legible; explicit
  labels (existing stored outcomes) pass through untouched.

## 0.9.4 — 2026-12-16

- **The pre-action editor's Routing dropdown and Label field are gone.**
  Every pre-action now routes to the question's STATE block — the dropdown's
  gap options only ever mattered for entries with template gaps, and the
  run modal's manual fills cover those; the run record's labels are the
  server's kind defaults. Raw-JSON/API authoring can still route to gaps
  (the engine's routing is unchanged); the editor just no longer mints it,
  and a stored outcome's gap routing normalizes to STATE on its next save.

## 0.9.3 — 2026-12-16

- **Noul confidence is the dominant verdict's strength** (answer routing
  fix — the reason an LRQ could never retire completed threads). For a
  probability-only noul answer the old derivation used the raw yes-chance
  as the confidence, so a CONFIDENT NO (p = 0.04) failed the threshold and
  landed in the below-threshold slot instead of the failure slot, and a
  success verdict required the model to say p ≥ threshold outright. A
  local model's mushy probabilities (0.04–0.44 observed) then meant every
  judgment of "is this thread complete?" routed to below-threshold → the
  keep-steer → forever, and no thread ever reached `markThread done`.
  Now: explicit confidence fields are used as-is; a bare probability's
  confidence is max(p, 1−p) — p = 0.04 reads as confidence 0.96 → failure
  slot, p = 0.9 → success slot, an uncertain 0.53 stays below-threshold.
  The run record names the derivation ("dominant-verdict strength").
- **The events-stream stringMatch scans agent output only.** The scan read
  every fresh event row, so an Outcome whose needle matched a QUEUE NUDGE's
  text ("[LRQ] This thread entered the top pool…") self-fired on the
  nudge's own user-message row and judged the thread's STALE last answer
  before the nudged turn had even run — the observed every-3-minutes run
  cadence. The scan now covers item/* rows only, excludes userMessage
  items, and skips all lifecycle rows; plugin and user messages can no
  longer trigger stringMatch Outcomes.
- **`requestRun` RPC** — the downstream-judgment seam: request one auto run
  of an attached Outcome against a thread, sharing the trigger system's
  full auto-run discipline (enabled + attached + flight guard + cooldown +
  circuit breaker) but never re-arming a suspended pair. The LRQ's
  head-judgment rides it.

## 0.9.2 — 2026-12-15

- **The pluginRpc side effect's JSON input is editable.** The editor
  rendered only the plugin id and method — the `input` body (e.g. the LRQ
  resolution `{"threadId": "@thread_id", "resolution": "done"}`) had no
  field at all, so the side effect could never be completed in the UI. A
  monospace JSON box now sits under the id/method fields: only a parse
  that yields a JSON object propagates into the draft, a half-typed body
  shows a local "not valid JSON" hint and keeps the last valid input until
  it parses again, and clearing the box removes the input entirely.
- **The "rpc input … is not a JSON value" refusal fixed at the source.**
  Minting a pluginRpc side effect wrote an explicit `input: undefined`
  property into the draft — and the RPC host refuses payloads carrying
  explicitly-undefined values before the transport ever drops them, so
  selecting pluginRpc instantly failed every autosave with the cryptic red
  error. The draft factory no longer mints the key; the persona dropdown's
  "no persona" path had the same latent bug (`personaId: undefined`) and
  is fixed the same way; and `wireOutcome` now runs every autosave payload
  through a deep undefined-stripping backstop so a future editor bug can
  never make the payload non-JSON again. The test fixture mimics the
  host's JSON-value walk, so a regression fails the test instead of the
  user's screen. 1 new test (88 total).
- **The Save Outcome button removed.** The autosave (debounced save,
  unmount + window-blur flush) is the only writer; a manual flush was a
  second source of truth for the same row. The Saving…/Saved ✓ status
  indicator stays.

## 0.9.1 — 2026-12-15

- **The auto-run circuit breaker.** The runaway-loop backstop the trigger
  system lacked: an Outcome whose side effects cause the very trigger
  moments it fires on (a steer that starts a turn whose turn-end fires the
  Outcome again, a resolution the queue then re-nudges past) spun
  forever — each cycle burning a decision-model call and injecting a
  message into the thread, the "context spam" users saw. Three bounds now:
  (1) ONE Outcome run per thread at a time (auto AND manual runs share the
  flight guard — a run in flight holds every trigger evaluation for that
  thread); (2) a sliding-window cap of `maxAutoRunsPerThread` (new setting,
  default 10) auto-runs per (thread, Outcome) per 15 minutes; (3) a pair
  that hits the cap is suspended from auto-runs for 30 minutes, the user
  is noticed ONCE with the reason (unread + needs-attention badge), and
  the suspension clears when the user opens the thread or runs the
  Outcome manually — an explicit human decision re-arms the triggers.
  `bb outcomes status` reports runs in flight and suspended pairs. 5 new
  tests (87 total).
- **The trigger cooldown default rose 30s → 60s** — 30s invited the churn
  the breaker now bounds; 60s covers the common Outcome run length.
- **`activeRuns` RPC.** Other plugins can read which threadIds have an
  Outcome run in flight; the LRQ's start gate consumes it so a queue never
  nudges a thread the decision model is judging.
- **`modelStopped` semantics documented where they were guessed at.** The
  rule fires at EVERY turn-end that produced no final answer — a halt, a
  crash, a stall, a user's stop, another plugin's park halt. It is NOT a
  mid-turn hang detector (that is `hung`); use it knowing any stopped turn
  counts, and rely on the cooldown + breaker to keep the unavoidable
  feedback cycles bounded.

## 0.9.0 — 2026-12-14

- **`modelStopped` means what it says.** The trigger rule matched EVERY
  turn-end unconditionally, so any attached Outcome fired on every turn a
  thread finished — including the idle a park's halt or a user's stop
  produced seconds into a thread's life, judging (and through its side
  effects stopping or restarting) threads that had never worked. It now
  matches a turn-end that ended WITHOUT an answer (a halt, a crash, a
  stall) — the complement of `afterEveryAnswer`, which is what the name
  always promised. 1 updated + 1 new test (82 total).
- **The self-stop loop guard.** When one of this plugin's own side effects
  stops a thread (failThread, noticeUser's or userAcceptReject's
  stopThread), the stop's `thread.idle` was another turn-end moment: the
  Outcome judged the thread again (cooldown permitting), fired its stop
  again, steered it back to life — a stop/judge/stop loop. Turn-end
  evaluations for a thread this plugin stopped within the last 2 minutes
  are held (logged at debug).
- **The spawn-continuity LRQ park no longer halts the fresh spawn** (the
  LRQ's `pushOnto halt: false`): the spawned thread's in-flight turn is
  its queued work.

## 0.8.1 — 2026-12-14

- **Hand-authored side effects save again.** A `noticeUser` side effect
  whose optional flags (stopThread, postToTimeline, notify, markUnread) are
  omitted — the API, a CLI save, or a plugin RPC writes them that way —
  stored explicit `undefined` values, which are not JSON values; the RPC
  result serializer refused the whole save with a 500. Absent flags now
  stay absent (the engine's `?? true` reads the same defaults either way).
  1 new test (82 total).

## 0.8.0 — 2026-12-14

- **Auto-triggers default ON.** The trigger system (turn-end, hang,
  string-match, agent-question) IS the Outcome system: an attached Outcome
  whose rules never evaluate is a silent no-op, and manual-only-by-default
  stranded every attachment — most notably the LRQ's, whose top-pool
  threads are judged entirely by their attached Outcome's triggers. The
  default is now enabled; turn it off explicitly in the plugin settings if
  you want manual runs only.

## 0.7.0 — 2026-12-13

- **`assignSameSpool` spawn continuity.** A fourth composable side effect:
  the spawned thread joins the running thread's spool. It stages the running
  thread's spool membership for the slot's next `spawnThread`, and after the
  spawn the Spools plugin's new `spool_join_same_as` RPC files the fresh
  thread into the same spool — the plugin's own metadata shapes (spool id,
  join stamp per its add-position setting, non-lead, no frozen title) and
  `spools-changed` publish, so open sidebars repaint. A join failure is
  recorded on the spawn's result, never silent.
- **Missing assignments are no-ops, not errors.** The spawn-continuity
  helpers used to fail the side effect (ok: false) when the running thread
  had nothing to copy — no worktree (a project-checkout thread), no LRQ
  parking, an unreadable project link, or (new) no spool. All of those now
  record a legible ok no-op and the slot's `spawnThread` proceeds with its
  default placement. `applyToThread: false` still refuses legibly where the
  running thread itself cannot take the assignment after the fact.

## 0.6.0 — 2026-12-13

- **The New button actually starts a new Outcome.** It used to navigate to
  the "new" route, which the router already occupied when another Outcome
  (or a half-typed draft) was open — the editor stayed mounted with the old
  fields, so nothing looked like it happened and the user had to navigate
  away and back. Every New click now walks to a fresh route (`new#N`), which
  remounts the editor onto a blank draft; re-clicking New while already on
  a draft clears the draft the same way.
- **The editor autosaves, like the Personas plugin's.** Every field change
  debounces (600ms) into a `saveOutcome` call, with in-flight saves
  serialized, the pending tail flushed on unmount and window blur so the
  last keystroke before navigating away is never lost, and a Saving…/Saved
  ✓/failed indicator in the editor header. A save that lands adopts the
  server's stored (trimmed, normalized) blob as its baseline — `saveOutcome`
  now returns the stored Outcome alongside the id — so a landed save never
  re-fires. A blank untouched draft never spawns a round trip; a shape the
  server would refuse surfaces the error verbatim and retries on the next
  edit. Delete cancels pending autosaves first, so the unmount flush cannot
  save into the deleted row. The Save button stays as an explicit flush.
  New frontend test suite (`app.test.tsx`, SDK app test harness) covers the
  New button, the autosave debounce, the blank-draft gate, and the
  unmount flush; typecheck, all 79 tests, and the build pass.

## 0.5.0 — 2026-12-13

- **Composable spawn-continuity side effects.** `Spawn Thread` is no longer
  the only way a spawned thread can carry its parent's context: three new
  side-effect kinds compose into it — `assignSameProject`,
  `assignSameWorktree`, and `assignSameLrq` (assign same Linear Resource
  Queue). They never spawn on their own; each reads the running thread's
  assignment and stages it for the slot's next `spawnThread`, so any chosen
  combination produces ONE thread with those assignments applied — the goal
  being robust thread continuity. Project placement and worktree reuse ride
  the spawn itself (`environment: reuse`); the LRQ park runs through the LRQ
  plugin's `pushOnto` right after the spawn (`top: true` forces the top
  pool, otherwise the running thread's queue position is matched), and a
  park failure is recorded on the spawn's result, never silent. Helpers
  staged with no following spawn are recorded as leftovers; helpers with no
  running thread refuse legibly. New tests cover normalization, the
  composition, the no-leak-between-spawns rule, and every failure path.
- **The Spawn Thread persona is now a dropdown.** The editor's persona id
  text box is replaced by a picker fed by the new `personaOptions` RPC
  (the Personas library, empty when Personas is absent), matching the LRQ
  picker's new `lrqOptions` RPC. Typecheck and tests pass.

## 0.4.5 — 2026-12-13

- **Fix: the editor's Delete button did nothing.** Its confirmation went
  through `window.confirm`, which bb's app never runs, so the dialog never
  appeared and the delete never fired. The confirmation is now an in-app
  Radix dialog (vendored `components/ui/dialog.tsx`, matching the other
  plugins' shadcn-derived pattern): the Delete button opens it, and its
  destructive Delete performs the `deleteOutcome` RPC. Typecheck and tests
  pass; `@radix-ui/react-dialog` joins the dependencies.

## 0.4.4 — 2026-12-13

- **SDK update**: `@get-bb/plugin-sdk` 0.6.216 → 0.6.255 (the version this
  bb ships). No behavioral change; typecheck and tests pass against the new
  declarations.

## 0.4.3

- **Delete an Outcome**: the editor's header carries a **Delete** button
  (existing Outcomes only) with a confirmation prompt — the library was
  otherwise append-only from the UI, even though the `deleteOutcome` RPC
  existed. `bb outcomes delete <id>` exposes the same removal from the CLI.
- The editor's **Back** button was removed (the library rail is always
  visible; the button was dead weight).

## 0.4.2

- **`@thread_id` token in side-effect inputs**: every side effect's string
  inputs (the bash command, steer/notice/decision messages, the spawned
  thread's prompt, and pluginRpc input — deeply) substitute the `@thread_id`
  token with the running thread's ID at fire time, so an Outcome can pass
  the current thread ID into a side effect (e.g. `bb thread show
  @thread_id` in a bash call). With no thread in the run the token is left
  as-is, and the run record's bash result notes the substitution (or the
  pass-through) either way.

## 0.4.1

- The composer "+" menu carries **one** entry now — **"Attach Outcome"** —
  replacing both "Attach Outcome to this Thread" and "Run an Outcome
  (standalone)" (the duplicate showed in every chatbox and the orchestrator's
  composer). In a thread composer it attaches to that thread; in the
  orchestrator's composer there is no thread yet, so the modal falls through
  to a standalone run. The orchestrator's panel action is likewise named
  "Attach Outcome".

## 0.4.0

- **"Attach Outcome to this Thread"** replaces the thread-facing "Run Outcome"
  language everywhere (composer "+" menu, per-message timeline action, thread
  header button, ⋯-menu dropdown) to make clear that attaching arms the
  Outcome's triggers on that thread — not just a one-shot.
- **Attachment model**: the plugin now stores Outcome↔thread attachments
  (`attachOutcome` / `detachOutcome` / `listAttachments` RPC, `bb outcomes
  attach|detach|attached` CLI), and the trigger system fires only Outcomes
  attached to the thread (previously any enabled Outcome could fire on any
  thread). The global "Auto-triggers enabled" setting stays as the master
  switch.
- The run modal is **attachment-aware**: with a thread it is titled "Attach
  Outcome", carries a "Watch this thread with the Outcome's triggers" toggle
  (attach/detach immediately), and Execute Now remains the one-shot run. The
  picker shows the same language and badges already-attached Outcomes.
- Standalone surfaces keep the "run" language (the orchestrator panel action,
  the orchestrator composer row, the dashboard rail's ▶ Run) — there is no
  thread to attach to.

## 0.3.0

- **"Run Outcome" surfaced on the thread chat and the New Thread orchestrator**,
  independent of the sidebar's thread list (Spools replaces that list, so
  ⋯-menu entries never showed there):
  - a **"+"-menu row in every thread composer** (core-owned, so it renders in
    Spools and every other thread view) — runs against that thread; in the
    orchestrator's composer it runs standalone;
  - a **per-message action in the timeline** ("Run Outcome against this
    Thread") on any message;
  - a **header button in the open thread chat** — opens the picker step with
    the thread carried (header placement can't carry a choice list, so it
    opens the run modal's picker first);
  - a **New Thread orchestrator panel action** ("Run an Outcome") — a tab
    with the picker + fill-in modal running standalone (spawn side effects
    create the threads);
  - a **▶ Run button on every dashboard rail row** (standalone), replacing
    the previously dead in-panel modal state.
- The overlay now has a **picker step**: requests without a pre-picked
  Outcome list the enabled ones first, then open the fill-in modal with the
  carried thread.

## 0.2.0

- **Raise Notice to User** (`noticeUser`) side effect: stops the thread (toggle),
  puts a "needs user attention" flag on it (mark-unread + a ⚠ needs-attention
  badge on the sidebar row, drawn from the plugin's thread metadata and cleared
  when the thread is read), posts the provided message to the timeline
  (toggle), and sends a push notification through the push-notifications plugin
  (toggle). Each step's failure is named in the run record.
- **User Accept/Reject** (`userAcceptReject`) side effect: a user-driven
  decision point — the thread stops while a decision box (the provided message
  with Accept/Reject buttons, plus Dismiss) opens in the thread's composer via
  `bb.ui.requestInput` (renderer "accept-reject"); each choice carries its own
  nested side effects (editor expands them downward; nesting capped at 3), and
  the chosen branch fires as a continuation that appends its results to the
  stored run record. Dismissal or expiry records a no-branch-fired result; the
  wait defaults to 60 minutes and is capped at seven days.
- Editor: reusable nested side-effect lists; the accept/reject branches render
  as two expanded columns under the decision box's fields.
- 11 new tests (normalization with recursion + depth cap, notice steps and
  failure naming, the decision box's continuation and dismissal paths).

## 0.1.0

First release.

- The Outcome library: one free-standing persistable JSON blob per Outcome
  (plugin SQLite store) — name/description/icon/enabled, pre-actions with
  gap/STATE routing, one picked DMQL entry, trigger rules, answer constraints
  (confidence threshold + slots), and side effects (bash, steer, spawnThread
  with optional persona binding, failThread, moveSection, pluginRpc as the
  downstream-extension seam).
- Execution engine: pre-action corpus collection, gap/STATE routing with
  undeclared-gap fallback notes, execution through the Basic SystemOne
  plugin's designated decision model (adopted over RPC), a defensive answer
  parser for the live SystemOne response shape (answers keyed by the
  question's uniqueName, kind-named value fields), constraint routing, and
  side-effect firing — every run recorded legibly (inputs, answer, routing,
  slot, per-side-effect results), kept runs pruned to 200.
- Trigger system: thread.idle (model stopped / after every answer /
  repetitive tool calls / context-window % / string match over the last
  answer), interaction.pending (agent question tool), the thread events
  stream (string match over fresh agent output), and a one-minute hung
  watch — OR'd, first-to-match wins, throttled per (thread, outcome) by the
  cooldown setting, off until the user enables auto-triggers.
- Outcomes dashboard: the library rail, the editor (definition, pre-actions,
  triggers, constraints with slot/side-effect editors), and the runs ledger.
- Thread menu → "Run Outcome against this Thread": a dropdown of enabled
  Outcomes; the pick opens the fill-in-the-blanks run modal (auto-connected
  inputs listed, remaining gap fills, Execute Outcome Now) through an
  app-wide overlay; the modal is exported for other plugins to embed.
- `bb outcomes` CLI: list, show, run (--thread, --fill, --json), runs,
  status.
- Bash side effects probe the running instance's bb CLI availability and
  capture stdout into the run record; timeout and retries are settings.
- 42 tests over the data model, answer parser/router, trigger matching and
  cooldown, and the engine's routing/side-effect contract.
