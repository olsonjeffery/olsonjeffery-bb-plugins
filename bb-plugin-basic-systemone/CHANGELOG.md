# Changelog

## 0.2.3 — 2026-12-16

- **The DMQL entry editor is one page.** The old three-tab layout clashed
  with the autosave: the first save of a new entry swaps its route (and
  remounts the editor), which reset the active tab to the first one
  mid-edit. Question, State & Instruction, and the Run panel now stack on
  one scrollable page with section headings (the Run panel appears once
  the entry is stored, with a decision-model-unavailable warning in its
  heading when the designation is missing) — the same single-surface
  shape as the Outcomes editor.

## 0.2.2 — 2026-12-16

- **The choice builder's "＋ Option" button works.** The rendered rows came
  from the criteria map, whose keys must be non-empty — so the freshly
  appended `{name: ""}` row was filtered out of the criteria before it ever
  painted and the button did nothing. Rows now live in local state and
  encode into criteria on every edit (empty names skipped until named);
  outside changes (JSON apply, kind switch, stored reload) re-seed the
  rows. The score builder was unaffected and stays as it was.
- **The DMQL entry editor autosaves** (the Outcomes editor's pattern):
  field changes debounce (600ms) into a `dmqlSet` call, in-flight saves
  serialize, and the pending tail flushes on unmount and window blur, with
  a Saving…/Saved ✓ indicator. A new entry persists the moment it carries a
  valid name and a non-empty instruction — the same gate the Save button
  enforced.
- **The Save button is gone** — the autosave is the only writer, so a
  manual flush was a second source of truth for the same row. A **Delete**
  button replaces it (two-step confirm; the pending autosave is cancelled
  first so the flush never saves into the deleted row), and the library
  list re-reads on the way out.

## 0.2.1 — 2026-12-13

- **SDK update**: `@get-bb/plugin-sdk` 0.6.157 → 0.6.255 (the version this
  bb ships). No behavioral change; typecheck and tests pass against the new
  declarations.

## 0.2.0 — 2026-11-29

The Decision Model Query Library (DMQL): templated questions you author,
fill, and run — in a UI, from the CLI, and over RPC.

- **Question Library UI** (the plugin's first frontend): a rail panel with
  the entry list (search + kind filter) and a three-tab entry editor —
  the DMQ Builder (kind-aware structured editors + raw JSON mode + live gap
  list), State & Instruction (text blobs + Docs vault documents resolved
  fresh at every run), and the Run experiment (standardized
  fill-in-the-gaps panel, runtime state/instruction appends, echoed request
  + response JSON).
- **`${gap}` templating**: any `${name}` token in a question is a template
  gap; runs refuse unfilled gaps and unknown fills, so executed requests are
  always fully concrete.
- **Ephemeral runs, opt-in keeping**: nothing is persisted unless "Keep
  run" is clicked in the UI; kept runs are listed, exported, and deleted per
  entry.
- **`bb systemone dmql`**: `list`, `show`, `set` (-f), `delete`, `preview`
  (dry-run request), and `run` (`--fill name=value`, `--state-text/--state-file`,
  `--instruction`, `--timeout`); CRUD works while SystemOne is disabled.
- **RPC**: `dmqlList/Get/Set/Delete`, `dmqlRun`, `dmqlRunsList/RunKeep/
  RunDelete`, and `dmqlDocsList` (a Docs plugin proxy for state-source
  pickers) join the contract for downstream plugins.
- Entries are stored as one rich JSON blob per unique name in plugin KV.

## 0.1.0 — 2026-11-17

Initial release: the SystemOne Decision Model foundation, headless.

- Settings designate one provider + decision model; until both are set every
  SystemOne feature is disabled.
- `bb systemone model` — show, set (with `--base-url`, `--api-key-stdin`),
  clear, `list-providers` (built-in profiles + BB's provider catalog), and
  `list-models`.
- `bb systemone question` — post the full SystemOne request (inline or
  `-f <file>`), echo the structured response JSON to stdout.
- Built-in profiles: `liquid` (api.liquid.ai, Bearer key) and
  `llama-server` (local llama.cpp `llama serve`); any other SystemOne
  endpoint works with `--base-url`.
- Discoverable RPC contract (`status`, `ask`, `listProviders`, `listModels`)
  for plugins built on top of this one.
- Skills: systemone-model, systemone-questions.
