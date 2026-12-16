---
name: lrq
description: Throttle threads through the Linear Resource Queue (LRQ) plugin — park threads onto an LRQ, move them into its top pool, shift them out, block/unblock inactive threads, resolve them done/failed with `bb lrq`, and how the queue, the Outcome attachment, and the top pool compose. Use when the user mentions LRQ, linear resource queue, throttling thread activity, parking threads, blocked/inactive threads, or queueing work for later.
---

# Linear Resource Queue (LRQ)

An LRQ is a bucket you pour work items (threads) into: park threads FIFO onto
a queue, and only the **top pool** — the LRQ's `topPoolSize` leading threads —
runs at a time, narrowed to the LRQ's designated **provider + model** resource
(and optionally a persona). Everything else throttles: parked threads stay
editable, but their new messages wait in their dispatch queue until the thread
reaches the top pool. The point is to stack up a bunch of threads that
complete on their own, on a limited set of resources, in a non-parallel
fashion.

## Requirements

- The **Outcomes** plugin provides the Outcome library an LRQ attaches to its
  parked threads (and its `pluginRpc`/`bash` side effects call `bb lrq` to
  resolve threads). Without it, queues still throttle — only the Outcome
  judgment is unavailable.
- The **Personas** plugin is optional: an LRQ may bind a persona its parked
  threads run as.
- The queue order lives as thread plugin metadata (`lrq` under the `lrq`
  namespace); deleting the plugin's data orphans nothing — unparked threads
  are ordinary threads.

**The head is judged when it finishes a turn**: a top-pool thread going idle
WITH an answer gets one run of the LRQ's Outcome requested through the
Outcomes plugin's `requestRun` RPC — keep / done / failed — regardless of
whether the Outcome's own trigger rules cover answered turn-ends. An
Outcome whose triggers never fire on a completed turn (a
`modelStopped`-only setup, a stringMatch whose needle can no longer appear
in agent output) judges through this path, so a finished thread resolves
instead of sitting in its pool being re-nudged. The request rides the
trigger system's full auto-run discipline (cooldown, flight guard, circuit
breaker), so it never stacks or loops beyond what that system allows.

## Configuration (the settings page is the UI)

There is no sidebar. Settings → Installed plugins → **Linear Resource Queue**
carries the CRUD-able LRQ list. Each LRQ has:

- a name and a **color** (palette or hash; the color shows wherever the LRQ
  badges a thread — the sidebar row chip);
- the **resource**: one provider + model picked from bb's provider catalog;
- the **top-pool size**: how many threads run on this LRQ at once (1 = only
  the head of the queue);
- an optional **persona** and an **Outcome** (from the Outcomes library).

## The Outcome rides the top pool's own triggers

The LRQ never runs its Outcome on a schedule of its own, and the top-pool
size rule is strict: the LRQ's assigned Outcome is **attached only to the
threads currently in the effective top pool** (the queue's non-blocked
heads). A queued thread below the pool carries no LRQ Outcome at all —
nothing evaluates it — and the attachment follows pool membership:
promotion attaches it as a thread enters the pool, demotion detaches it.
Pool members' Outcome trigger rules — turn end, agent questions, hangs,
string matches — judge them exactly as they do for every other use of
Outcomes, and its side effects resolve the thread through:

```sh
bb lrq mark <threadId> --resolution keep            # stay in the queue
bb lrq mark <threadId> --resolution done            # leave, marked complete
bb lrq mark <threadId> --resolution failed --message "why"
```

`failed` raises an event for the user: the thread is marked unread, wears the
needs-attention notice, and carries the failure message in its timeline. The
admission hook holds done/failed threads' messages until the resolution is
cleared. Saving an LRQ with a different Outcome re-attaches it on every parked
thread; shifting a thread out (or deleting the LRQ) detaches it. A thread's
own separately attached Outcomes are never touched by any of this.

Outcomes side effects resolve threads through the **`markThread` RPC** (the
`pluginRpc` side effect: plugin `lrq`, method `markThread`, input
`{ "threadId": "@thread_id", "resolution": "…", "message": "…" }`) — no
bb-CLI-on-PATH dependency; the `bb lrq mark` CLI wraps the same shared
resolution path and `keep` clears a resolution to re-arm the thread.

## The queue

- **Pushing a thread in** (the composer's LRQ dropdown, `bb lrq push`, or the
  settings card) halts the thread's in-progress activity, narrows it to the
  LRQ's model, and appends it to the FIFO queue. `--top` parks at the head.
  The DEFERRED parks (the new-thread orchestrator's pending park, the
  Outcomes spawn-continuity's assignSameLrq) do NOT halt: the thread was
  created that instant, and its in-flight spawn turn IS its queued work —
  halting it would kill the spawn and fire every Outcome attached to it on
  the resulting idle.
- **In-LRQ behavior**: while below the top pool the thread cannot run; every
  message sent to it queues (visible as a held row above its composer) and
  dispatches the moment the thread becomes shiftable into the top pool.
  Parked threads stay editable — queue up prompts and attachments until the
  thread's turn. The pool rule is ENFORCED: a thread seen running below the
  pool (a deferred-parked fresh spawn whose turn went active, any turn that
  starts below the pool) is halted at the first sighting — park, active
  event, or sweep. The halt lands after the turn's input was accepted, so
  the turn is left retryable and nothing is lost.
- **Top-pool promotion** is real time: when a running top-pool thread ends,
  the next queued thread starts within the sweep (about a minute) or the idle
  event. A promoted thread carrying an interrupted turn has it re-submitted
  verbatim (`threads.retry`) — that IS starting the queued work, on the
  LRQ's model; anything else takes a "[LRQ] … continue the queued work"
  steer. The queue does not spam that steer: a nudge whose turn has not gone
  active yet is not repeated (three-minute suppression window per thread), a
  nudge never fires within two minutes of the thread's Outcome run against
  it (the verdict may still be landing) or while an Outcome run is IN FLIGHT
  against it (the Outcomes plugin's `activeRuns` read), and
  done/failed-resolved threads are never nudged.
- **The progress backstop**: a start nudge that lands with no answer
  produced since the previous one is a progressless cycle. After 5
  consecutive progressless nudges the thread is auto-blocked with the
  reason raised as attention instead of being nudged again — a queue
  cannot cycle a thread it cannot finish forever; the user sees the stall
  and decides (unblock, or shift out and re-park). The count restarts on
  any real answer, a resolution, an unblock, a shift-out, or a re-park.
- **Shift out** (the dropdown, `bb lrq shift`) unparks
  the thread, halts it, and restores ordinary dispatch. bb cannot rewrite a
  thread's provider from a plugin; the server log names the provider to
  restore when the LRQ's resource differs from the thread's arrival provider.

## Blocked / inactive threads

A parked thread can be **blocked** (inactive): set aside pending user
activity. It stays parked in its LRQ — it still shows in the queue and in
Spools' Group By LRQ (as an italic "Blocked/Inactive" row) — but:

- the scheduler skips it: it holds **no top-pool slot**, and the queue flows
  around it. An LRQ whose every thread is blocked idles until one is
  unblocked;
- the admission hook holds its rows;
- it is **inert until the user intervenes**: the LRQ's attached Outcome
  detaches with it, so no Outcome evaluates an inactive thread (blocked and
  Outcome judgment are orthogonal); unblocking re-arms the LRQ's CURRENT
  assignment;
- **blocking demotes it to the BACK of its queue immediately**, and the
  user's next message to it (or `bb lrq unblock`) keeps it there — inactive
  threads live at the FIFO tail, from where they re-earn a top-pool slot
  through the ordinary FIFO and continue.

Manual paths first, then auto-block (the thread also raises the
needs-attention notice):

- a parked top-pool thread asks the user a question (`interaction.pending`)
  — blocked as "waiting for your input";
- the queue tried to start the same thread more than 5 times within one
  minute (thrashing) — blocked with that reason;
- the queue nudged it 5 times in a row without the thread completing work
  (no answer in between) — the progress backstop above.

Manual paths: `bb lrq block <threadId> [--reason …]`, the `blockThread` RPC,
or the settings card. A done/failed resolution supersedes (and clears) the
blocked state.

## CLI: `bb lrq`

```sh
bb lrq list [--json]                                  # every LRQ + its queue
bb lrq push <threadId> --lrq <lrqId> [--top] [--json]
bb lrq move <threadId>                               # into the top pool (head)
bb lrq shift <threadId>                              # out of the LRQ
bb lrq block <threadId> [--reason …]                 # block: inactive until user activity
bb lrq unblock <threadId>                            # unblock: back of the queue
bb lrq mark <threadId> --resolution keep|done|failed [--message …]
bb lrq status <threadId> [--json]                    # live queue position
bb lrq next <lrqId>                                  # the next candidate
```

## Surfaces

- **Settings page**: the LRQ cards (edit/delete) with each queue's live list —
  position, top-pool marker, resolution and blocked badges, "↑ Top" and
  "Shift out" per row.
- **Composer LRQ dropdown**: always present, always opt-in; every composer
  with a thread (chat + queued-message editor) shows the current LRQ or
  "LRQ"; picking moves the thread between LRQs or parks/unparks it. The New
  Thread orchestrator shows it dimmed (threads are parked once they exist).
- **Chat badge**: a parked thread's chat wears its live queue-position badge
  as the picker's trigger — `#N` (its FIFO position), colored green while
  the thread holds a top-pool slot; blocked and resolved threads carry
  their state word instead. Clicking it opens the same picker (shift out,
  move between LRQs). An unparked thread — and the New Thread orchestrator
  (nothing is parked yet) — keeps the plain "LRQ" button; refreshes on the
  `lrq-changed` channel.
- **Sidebar row badge**: every parked thread wears its LRQ's color chip plus
  its live queue state — "top pool — running" while in the top pool,
  "queued #N" with its queue position below it, or "marked done/failed" once
  resolved (the tooltip carries the full position).
- **Spools' Group By LRQ**: reads the parked positions from the same
  per-thread metadata; blocked threads render as a read-only italic row whose
  sub-head is replaced with the static text "Blocked/Inactive".
- **Live-reload contract**: every server-side state change publishes the
  `lrq-changed` realtime channel (park, shift, block, unblock, move, delete,
  roster save, every sweep pass, every thread going idle), and Spools' Group
  By LRQ view re-reads on that channel, on reconnect, on any thread-list
  change, and on a 15-second floor while the view shows. Any new write path
  that changes queue or roster state MUST call `announce()` or readers go
  stale until the next poll.

## Operating constraints

- The sweep runs every minute; missed ticks get one catch-up run, so a
  parked thread's start survives restarts.
- An ARCHIVED (or deleted) parked thread is a dead entry: the sweep unparks
  it (detaching the LRQ's Outcome, like a shift-out) within a minute, and
  until then the scheduler never nudges it and it holds no top-pool slot —
  the queue flows around it. Parking an archived thread fails legibly; a
  failed start nudge logs at WARN.
- Resolved (done/failed) threads keep their `lrq` metadata until shifted out;
  they hold **no top-pool slot**, and the `mark` path demotes them to the
  BACK of the queue at the moment of the resolution, so the vacated pool
  seat promotes the next queued thread immediately (a resolved head can
  never starve the queue behind it). Clearing the resolution is a metadata
  edit (`bb lrq`-adjacent tooling or the CLI's `mark keep` path clears
  nothing — shift out and re-push).
- Deleting an LRQ unparks every thread parked into it and detaches its
  Outcome from them.
