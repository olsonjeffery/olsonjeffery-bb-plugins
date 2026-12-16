# Changelog

## 0.2.7 — 2026-12-16

- **F4 is now the context-pressure COMPACT.** Crossing the threshold no
  longer asks the model to summarize and compact — Thread Cop ISSUES the
  compaction itself (`threads.compact`, the same operation the composer's
  /compact command runs), then steers the thread to resume its work (the
  resume steer continues a turn still in flight; the stop+start fallback
  covers a thread the compaction left idle). The one-shot crossing rule
  and the 15-point re-arm are unchanged. A compaction core refuses (a
  mid-turn state it cannot compact) falls back to the old summarize/
  compact steer so the pressure still surfaces; a failed resume
  re-arms the alert. The `contextPressurePrompt` setting is replaced by
  `contextResumePrompt` (the message sent after the compact completes);
  the fallback steer's text is hardcoded. Fake host gained a
  `threads.compact` recorder + injectable refusal; F4 tests rewritten
  around the new behavior (57 total).

## 0.2.6 — 2026-12-13

- **SDK update**: `@get-bb/plugin-sdk` 0.6.132 → 0.6.255 (the version this
  bb ships). `threads.events.list` now types `afterSeq`/`limit` as
  `number | string` and takes a `signal`; the test fake's stub widened to
  match. No behavioral change; typecheck and tests pass.