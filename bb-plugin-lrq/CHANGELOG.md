# Changelog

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