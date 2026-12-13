# Changelog

## 0.2.6 — 2026-12-13

- **SDK update**: `@get-bb/plugin-sdk` 0.6.132 → 0.6.255 (the version this
  bb ships). `threads.events.list` now types `afterSeq`/`limit` as
  `number | string` and takes a `signal`; the test fake's stub widened to
  match. No behavioral change; typecheck and tests pass.