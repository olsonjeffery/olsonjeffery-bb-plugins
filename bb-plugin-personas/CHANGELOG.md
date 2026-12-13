# Changelog

## 1.19.0 — 2026-12-13

- **Outcomes attached to every chat**: the persona settings' provider/model
  grid gains an **Outcomes** multi-select — check as many enabled Outcomes as
  the persona should carry (up to 10). Every chat started through the
  persona's pill gets each chosen Outcome attached (the Outcomes plugin's
  attach RPC), arming its triggers — nothing runs until each Outcome's own
  trigger definition says it should. A deleted/disabled Outcome skips only
  its own attach; a missing Outcomes plugin disables the control and new
  threads bind without attachment. The list is stored as JSON on the persona
  row, autosaves like every other field, and does not ride the export file
  (two BBs' Outcome libraries don't share a namespace). New `listOutcomeOptions`
  RPC (enabled library, icon-prefixed); typecheck/tests/build green, 9 new
  tests.
## 1.18.2 — 2026-12-13

- **SDK update**: `@get-bb/plugin-sdk` 0.6.132 → 0.6.255 (the version this
  bb ships). Action targets gained `isHidden`; the thread-action probe
  context renamed `experimental_panel` to `panel` and grew `composer` and
  `threadRequests`; `useData` receives `experimental_threads`; mention
  searches carry an `experimental_signal` abort signal; sidebar fixtures
  spell out the host's machine icon. The mention provider ignores the
  signal — its search is a synchronous map read. Tests pass.