---
name: lrq
description: Throttle threads through the Linear Resource Queue (LRQ) plugin — park threads onto an LRQ, move them into its top pool, shift them out, resolve them done/failed with `bb lrq`, and how the queue, top pool, and Outcome polling compose. Use when the user mentions LRQ, linear resource queue, throttling thread activity, parking threads, or queueing work for later.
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

- The **Outcomes** plugin provides the Outcome library an LRQ polls (and its
  `pluginRpc`/`bash` side effects call `bb lrq` to resolve threads). Without
  it, queues still throttle — only the Outcome polling is unavailable.
- The **Personas** plugin is optional: an LRQ may bind a persona its parked
  threads run as.
- The queue order lives as thread plugin metadata (`lrq` under the `lrq`
  namespace); deleting the plugin's data orphans nothing — unparked threads
  are ordinary threads.

## Configuration (the settings page is the UI)

There is no sidebar. Settings → Installed plugins → **Linear Resource Queue**
carries the CRUD-able LRQ list. Each LRQ has:

- a name and a **color** (palette or hash; the color shows wherever the LRQ
  badges a thread — the sidebar row chip);
- the **resource**: one provider + model picked from bb's provider catalog;
- the **top-pool size**: how many threads run on this LRQ at once (1 = only
  the head of the queue);
- an optional **persona** and an **Outcome** (from the Outcomes library) with
  a **poll interval in minutes**.

## The queue

- **Pushing a thread in** (the composer's LRQ dropdown, `bb lrq push`, or the
  settings card) halts the thread's in-progress activity, narrows it to the
  LRQ's model, and appends it to the FIFO queue. `--top` parks at the head.
- **In-LRQ behavior**: while below the top pool the thread cannot run; every
  message sent to it queues (visible as a held row above its composer) and
  dispatches the moment the thread becomes shiftable into the top pool.
  Parked threads stay editable — queue up prompts and attachments until the
  thread's turn.
- **Top-pool promotion** is real time: when a running top-pool thread ends,
  the next queued thread starts within the sweep (about a minute) or the idle
  event, with a "[LRQ] … continue the queued work" steer. The queue does not
  spam that steer: while its Outcome is running for the LRQ (the poll or a
  turn-end run — its side effects may be stopping, shifting, or resolving
  threads) the nudge holds, a nudge whose turn has not gone active yet is not
  repeated, and done/failed-resolved threads are never nudged. A nudge whose
  outcome never lands (a failed turn) recovers once a three-minute
  suppression window passes.
- **Shift out** (the dropdown, `bb lrq shift`) unparks
  the thread, halts it, and restores ordinary dispatch. bb cannot rewrite a
  thread's provider from a plugin; the server log names the provider to
  restore when the LRQ's resource differs from the thread's arrival provider.

## Outcome polling

When the LRQ carries an Outcome, every `outcomeIntervalMinutes` the plugin
runs that Outcome (through the Outcomes plugin's `execute` RPC, cause
`"lrq top-pool poll"`) against each **top-pool** thread, serially. If the
decision model is already running FOR THIS LRQ, the poll waits — the timer
resets and the next sweep picks it up.

The Outcome also runs **at turn end**: when a parked top-pool thread's turn
ends (`thread.idle`), the plugin runs it against that thread immediately
(cause `"lrq turn-end"`), on top of the interval — the timer is not reset.
This is what stops the queue from looping start nudges against a thread with
no work left: the thread is resolved done/failed before the next sweep would
nudge it again. Already-resolved threads are skipped; the run stays serial
with the interval poll. While a run is in flight the scheduler holds its
start nudges for that LRQ, and it re-asks right after the run ends: a
`keep` verdict whose thread went idle gets its nudge back, while
done/failed/shifted threads stay quiet.

### Thread Outcomes take precedence

A thread may carry its own Outcomes — attached directly, or through the
persona it runs as. The plugin examines every outcome a thread carries
against the LRQ's assigned Outcome: when ANY of the LRQ Outcome's trigger
rules shares a trigger kind with ANY of the thread's attached Outcomes, the
LRQ's Outcome is **disabled for that thread** — the queue skips it in the
interval poll and at turn end, and the thread's own armed triggers (the
Outcomes plugin's trigger system) judge it instead. Threads whose attached
Outcomes share no trigger keep the LRQ's Outcome as before. Read the current
overrides with `bb lrq overrides <lrqId>` or the settings card.

The Outcome's own configuration decides
the resolution per thread; wire it with side effects that call:

```sh
bb lrq mark <threadId> --resolution keep            # stay in the queue
bb lrq mark <threadId> --resolution done            # leave, marked complete
bb lrq mark <threadId> --resolution failed --message "why"
```

`failed` raises an event for the user: the thread is marked unread, wears the
needs-attention notice, and carries the failure message in its timeline. The
admission hook holds done/failed threads' messages until the resolution is
cleared.

## CLI: `bb lrq`

```sh
bb lrq list [--json]                                  # every LRQ + its queue
bb lrq push <threadId> --lrq <lrqId> [--top] [--json]
bb lrq move <threadId>                               # into the top pool (head)
bb lrq shift <threadId>                              # out of the LRQ
bb lrq mark <threadId> --resolution keep|done|failed [--message …]
bb lrq status <threadId> [--json]                    # live queue position
bb lrq next <lrqId>                                  # the next candidate
bb lrq overrides <lrqId> [--json]                   # threads whose own attached Outcomes disable the LRQ's Outcome
```

## Surfaces

- **Settings page**: the LRQ cards (edit/delete) with each queue's live list —
  position, top-pool marker, resolution badges, "↑ Top" and "Shift out" per
  row, and the Outcome's poll state.
- **Composer LRQ dropdown**: always present, always opt-in; every composer
  with a thread (chat + queued-message editor) shows the current LRQ or
  "LRQ"; picking moves the thread between LRQs or parks/unparks it. The New
  Thread orchestrator shows it dimmed (threads are parked once they exist).
- **Sidebar row badge**: every parked thread wears its LRQ's color chip plus
  its live queue state — "top pool — running" while in the top pool,
  "queued #N" with its queue position below it, or "marked done/failed"
  once resolved (the tooltip carries the full position). This is the single
  thread-facing LRQ badge; the old context-segment banner above the composer
  was retired in its favor.
- **Live-reload contract**: every server-side state change publishes the
  `lrq-changed` realtime channel (park, shift, move, delete, roster save,
  every sweep pass, every thread going idle), and Spools' Group By LRQ view
  re-reads on that channel, on reconnect, on any thread-list change, and on
  a 15-second floor while the view shows. Any new write path that changes
  queue or roster state MUST call `announce()` or readers go stale until the
  next poll.

## Operating constraints

- The sweep runs every minute; missed ticks get one catch-up run, so a
  parked thread's start survives restarts.
- Resolved (done/failed) threads keep their `lrq` metadata until shifted out;
  clearing the resolution is a metadata edit (`bb lrq`-adjacent tooling or
  the CLI's `mark keep` path clears nothing — shift out and re-push).
- Deleting an LRQ unparks every thread parked into it.