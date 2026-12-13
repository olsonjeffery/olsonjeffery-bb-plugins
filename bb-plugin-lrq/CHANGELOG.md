# Changelog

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