# Changelog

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
