---
name: outcomes
description: Run and manage the Outcomes plugin's decision-model micro-orchestration — the Outcome library, `bb outcomes` CLI commands, running an Outcome against a thread, and how triggers, pre-actions, DMQL questions, answer constraints, and side effects compose. Use when the user mentions outcomes, runs an outcome, asks what an Outcome can do, or wants to wire a thread to a decision-model gate.
---

# Outcomes

Outcomes are BB's decision-based micro-orchestration: an Outcome is one free-standing
JSON blob in the plugin's library that (1) collects instruction corpus from a thread
and other sources through **pre-actions**, (2) asks one **DMQL question** through the
Basic SystemOne plugin's designated decision model, (3) routes the answer through
**answer constraints** (confidence threshold + slots), and (4) fires the winning
slot's **side effects**. Runs are recorded legibly: every run lists what was passed
in, what the model answered, which slot won, and what each side effect did.

## Requirements

- The **Basic SystemOne** plugin must be installed with a designated provider and
  decision model (`bb systemone model show`); Outcomes adopts that designation and
  the DMQL question library over RPC. When it is missing or ungated, every run
  refuses with that detail.
- The Personas plugin is optional (persona spawns); the Spools plugin is optional
  (sidenav sections are core thread sections; the Spools sidebar reads them,
  and `assignSameSpool` spawn continuity reads the thread's spool through its
  RPCs).
- The LRQ plugin is optional (`assignSameLrq` spawn continuity reads and parks
  through its RPCs).
- The `bb` CLI of the running bb instance must be on PATH for bash side effects;
  the plugin probes availability per command and records the probe result.

## CLI: `bb outcomes`

```sh
bb outcomes list [--json]                 # the library, as summary rows
bb outcomes show <id> [--json]            # one Outcome's full definition
bb outcomes run <id> [--thread <threadId>] [--fill name=value ...] [--json]
bb outcomes runs [outcomeId] [--json]     # recent run records
bb outcomes status [--json]               # trigger-system state (settings)
```

- `run` executes end-to-end and prints the legible record. Without `--thread`,
  thread-backed pre-actions refuse (each reports its own error; if EVERY
  pre-action fails, the run refuses rather than asking the model to judge nothing).
- `--fill name=value` fills the picked DMQL entry's template gaps; unfilled gaps
  refuse the run with the missing gap names.

## The Outcome shape

- **Pre-actions** (one or more, ordered): `compactThread`, `wholeThreadPrompt`,
  `recentToolCalls` (count), `lastAnswer`, `poolEntry` (text blob),
  `docsDocument` (vaultId + path), `sourceChanges` (git diff vs optional
  `mergeBaseBranch`), `github` (branch/head/PR metadata via the bb--git and
  GitHub PR Status RPCs). The editor routes every pre-action to the question's
  **STATE** block; gap routing survives only through raw-JSON/API authoring for
  entries with template gaps (unknown gap names fall back to STATE with a
  warning in the run record). Run-record labels are the server's kind
  defaults; the editor no longer sets them.
- **Question**: the uniqueName of one DMQL entry (`noul` | `choice` | `score`).
  The constraints' kind must match the entry's kind — the run refuses otherwise.
- **Trigger rules** (zero or more, OR'd, first-to-match wins, throttled per
  (thread, outcome) by the cooldown setting): `modelStopped` (the thread
  went DORMANT at turn end: either the turn ended WITHOUT an answer — a
  halt, a crash, a stall, a user's stop, another plugin's halt such as an
  LRQ park — or the model gave its answer, had no follow-up, and the thread
  is now stopped with nothing pending: no queued messages, no pending
  interaction, no running background tasks. An answered turn whose thread
  still holds queued/held rows or awaits a user's answer does NOT fire it —
  the quiet moment hasn't come. NOT a mid-turn hang detector — a hung turn
  is `hung`'s job. Any dormancy counts, so an Outcome that acts on the
  thread in a way that causes more dormant turn-ends will re-fire: the
  auto-run circuit breaker below is what keeps those cycles bounded),
  `agentQuestion`
  (optional content injection), `hung` (minutes), `repetitiveToolCalls`
  (threshold/window, optional content injection), `contextWindow` (percent,
  evaluated at turn end), `afterEveryAnswer`, `stringMatch` (exact
  case-sensitive needles scanned over fresh thread-event output and, at turn
  end, the last answer).
  A turn-end whose thread this plugin's own side effects stopped within the
  last two minutes is not evaluated at all — the self-stop loop guard
  (judging a thread the plugin just stopped would fire its stop again).
- **The auto-run circuit breaker** (the runaway-loop backstop): at most ONE
  Outcome run per thread at a time (manual runs share the guard; a run in
  flight holds every trigger evaluation for that thread), and a sliding
  cap of `maxAutoRunsPerThread` (setting, default 10) auto-runs per
  (thread, Outcome) per 15 minutes. A pair that hits the cap is suspended
  from auto-runs for 30 minutes, the user is noticed once (unread +
  needs-attention badge carrying the reason), and the suspension clears
  when the user opens the thread or runs the Outcome manually.
  `bb outcomes status` lists runs in flight and suspended pairs.
- **`requestRun` RPC** (the downstream-judgment seam): another plugin (the
  LRQ's head-finished-a-turn judgment) can request one auto run of an
  attached Outcome against a thread. The request rides the same auto-run
  discipline — enabled + attached + auto-triggers on, the flight guard, the
  cooldown, and the circuit breaker (it counts toward the cap and can be
  suspended) — but never re-arms a suspended pair; only a user action does.
- **Answer constraints**: per kind — `noul` has success/failure/below-threshold
  slots; `choice` has one slot per choice plus below-threshold; `score` has one
  ascending point slot per spectrum position plus below-threshold. The answer's
  confidence must meet the threshold or the below-threshold slot fires. For
  `noul`: an explicit confidence field in the response is used as-is; a bare
  probability-only answer's confidence is the DOMINANT verdict's strength —
  max(p, 1−p) — so a confident NO (p = 0.04) reaches the failure slot (old
  derivations buried confident NOs in below-threshold) and a success verdict
  still needs the model to lean yes (p ≥ 0.5) at the stated certainty.
  `stringMatch` needles scan AGENT output only — tool calls and agent message
  deltas, never the user's or a plugin's own messages, so a needle matching a
  queue nudge's text cannot self-fire the Outcome on a stale answer.
- **Side effects** per slot (0..20): every side effect's string inputs
  substitute the **`@thread_id` token** with the running thread's ID at fire
  time (e.g. pass the thread ID to a bash call); with no thread in the run
  the token is left as-is, and the run record's bash result notes the
  substitution either way. `bash` (command, timeoutMs/retries
  settings, stdout captured into the record), `steer` (message into the thread),
  `spawnThread` (prompt, optional personaId — the new thread binds to the
  persona through the Personas mention-pill binding; the editor picks the
  persona from a dropdown of the Personas library), `failThread` (custom
  message raised, then the thread stops), `moveSection` (exact sidenav section
  name), `noticeUser` (a needs-user-attention flag: the thread is marked
  unread + badged, a timeline message is posted, a push notification is sent,
  and the thread stops — each step toggleable), `userAcceptReject` (a
  user-driven decision point: the thread stops and a decision box with the
  provided message and Accept/Reject buttons opens in the thread's composer;
  each branch carries its own nested side effects, fired as continuations
  that append to the run record), `pluginRpc` (pluginId + method + input —
  the extension seam for downstream plugins). `userAcceptReject` branches may
  nest (depth ≤ 3); the box waits up to `timeoutMinutes` (default 60, cap 7
  days) and dismiss/expiry records a no-branch-fired result.
- **Spawn-continuity helpers** (composable side effects for robust thread
  continuity): `assignSameProject`, `assignSameWorktree`, `assignSameLrq`, and
  `assignSameSpool` never spawn on their own — they read the running thread's
  assignment and stage it for the slot's next `spawnThread`, so any chosen
  combination produces ONE thread with those assignments applied. The
  worktree helper reuses the running thread's environment at spawn; the LRQ
  helper parks the spawned thread onto the running thread's Linear Resource
  Queue through the LRQ plugin (`top: true` forces the top pool; otherwise
  the spawned thread parks at the BACK of the queue — a spawn never jumps
  the queue, and the running thread's own top-pool seat does not inherit); the spool helper files the
  spawned thread into the running thread's spool through the Spools plugin
  (the same metadata the sidebar writes). A helper whose source assignment is
  missing — the thread is on the project checkout, not parked onto an LRQ,
  not in a spool — records a legible no-op (ok), never an error; the spawn
  proceeds with its default placement. The spawn effect's **direct LRQ
  target** covers the dequeue race: when the source thread carried no LRQ
  assignment at spawn time (already dequeued by a sibling effect in the
  same turn-end, or never parked), a spawnThread with `lrqId` set parks the
  new thread onto that queue (at the back) instead of landing unparked on
  the default provider; the staged helper wins when it staged. Helpers with
  no following spawn in the slot are recorded as leftovers, not silently
  dropped.
- **Resolving an LRQ thread**: when the running thread is parked in a Linear
  Resource Queue and the Outcome's verdict should resolve it, prefer the
  `pluginRpc` side effect — plugin `lrq`, method `markThread`, input
  `{ "threadId": "@thread_id", "resolution": "done" | "failed" | "keep",
  "message": "…" }` — over a bash `bb lrq mark` call: the RPC never depends
  on the bb CLI being on PATH, which is the failure mode that leaves a
  completed thread sitting in its queue forever. `keep` clears a
  resolution and re-arms the thread; `done`/`failed` demote it to the back
  of its queue and vacate its top-pool seat immediately.

## UI

- **Outcomes dashboard** (sidebar panel): the library rail, the editor
  (definition, pre-actions + routing, triggers, constraints with slot/side-effect
  editors), and the runs ledger. The editor autosaves: field edits debounce
  into `saveOutcome` calls (600ms), flushing on unmount and window blur, with
  a Saving…/Saved ✓ indicator in the header; the Save button stays as an
  explicit flush. The rail's New button always hands the editor a blank
  draft, even while another Outcome is open.
- **"Attach Outcome" surface** — one place only: the **⋯ actions menu** at
  the top of the thread chat (and the same entry in the thread row menus),
  plus the orchestrator's panel action. Attaching arms the
  Outcome's triggers on that thread: the trigger system fires only Outcomes
  attached to the thread (global "Auto-triggers enabled" stays the master
  switch). Each surface opens the run modal — the picker step first when no
  Outcome was pre-picked — with auto-connected inputs listed, remaining gap
  fills, an attach/detach toggle, and Execute Outcome Now (the one-shot run)
  enabled only when everything required is present. The modal
  (`OutcomeRunModal`) and picker (`OutcomePicker`) are exported for other
  plugins that want Outcomes inside their surfaces.
- In the orchestrator (no thread yet) the modal falls through to a standalone
  run, titled "Run an Outcome"; the dashboard rail's ▶ Run is the same
  one-shot.
- `bb outcomes attach <outcomeId> --thread <threadId>`, `bb outcomes detach …`,
  and `bb outcomes attached [threadId]` manage the armed triggers from the CLI.
- **Auto-triggers** are ON by default (outcomes 0.8.0; they are the Outcome
  system — an attached Outcome whose triggers never evaluate is a silent
  no-op). Disable "Auto-triggers enabled" in the plugin settings for
  manual runs only; the cooldown, bash timeout, retry count, and the
  auto-run cap (`maxAutoRunsPerThread`, default 10 per (thread, Outcome)
  per 15 minutes) live there too.

## Reading runs

`bb outcomes runs [outcomeId]` and the dashboard's runs ledger carry the full
record: inputs (label, source, chars, routing, truncation), the answer summary,
the routing note, the winning slot, and each side effect's result. Failures are
recorded, never thrown away silently.
