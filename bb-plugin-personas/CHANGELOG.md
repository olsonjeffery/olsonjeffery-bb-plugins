# Changelog

## 1.18.2 — 2026-12-13

- **SDK update**: `@get-bb/plugin-sdk` 0.6.132 → 0.6.255 (the version this
  bb ships). Action targets gained `isHidden`; the thread-action probe
  context renamed `experimental_panel` to `panel` and grew `composer` and
  `threadRequests`; `useData` receives `experimental_threads`; mention
  searches carry an `experimental_signal` abort signal; sidebar fixtures
  spell out the host's machine icon. The mention provider ignores the
  signal — its search is a synchronous map read. Tests pass.