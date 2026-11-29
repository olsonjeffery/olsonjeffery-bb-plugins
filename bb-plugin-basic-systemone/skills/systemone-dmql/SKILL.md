---
name: systemone-dmql
description: Work the SystemOne Decision Model Query Library (DMQL) with `bb systemone dmql` — list, show, set, delete, preview, and run templated decision-model questions. Use when the user names a DMQL entry, asks to run or fill a templated question, or wants to store/update one.
---

# SystemOne DMQL (Decision Model Query Library)

`bb systemone dmql` works the plugin's library of templated questions.
Each entry is one JSON blob under a **unique name** with:

- `kind`: `"noul"` (yes/no — the answer is the probability of yes),
  `"choice"`, or `"score"`.
- `question`: the SystemOne question body WITHOUT `state` and
  `instructions` fields — the entry's own state sources and instruction
  label are templated in at run time. Any `${name}` token inside the
  question is a **template gap** that must be filled before a run.
- `stateSources`: pre-packed state (`{"type":"text","content":…}` or
  `{"type":"docs","vaultId":…,"path":…}`; docs resolve fresh at every run).
- `instruction`: a plain-language label sent as the question's
  `instructions`.

## Commands

| Command | Effect |
| --- | --- |
| `bb systemone dmql list [--kind noul\\|choice\\|score] [--json]` | Summary rows (name, kind, gaps, sources). |
| `bb systemone dmql show <name> [--json]` | The entry blob; round-trips into `set`. |
| `bb systemone dmql set <name> -f <entry.json>` | Create/overwrite from the entry JSON blob (or pass it inline). |
| `bb systemone dmql delete <name> [--json]` | Remove the entry. |
| `bb systemone dmql preview <name> [--fill name=value]… [--state-text s] [--state-file p] [--instruction s] [--json]` | Build and print the exact request WITHOUT executing. |
| `bb systemone dmql run <name> [same fill options] [--timeout <duration>] [--json]` | Fill + execute; echoes the decision response JSON on stdout. |

Library CRUD works while SystemOne is disabled; `run` and `preview` need a
designation (check `bb systemone model show`).

## Procedure

1. List entries and show the one the user means; note its `gaps`.
2. Collect a value for EVERY gap (ask the user when missing — a run refuses
   to start with unfilled gaps, and also refuses fills that name no gap).
3. Optionally preview first: `bb systemone dmql preview <name> --fill …`
   shows the exact request; sanity-check the state concatenation and the
   instructions line.
4. Run it: `bb systemone dmql run <name> --fill …`. Capture stdout — it is
   the response JSON (`{ model, answers, usage }`) and nothing else. Parse
   it; do not reformat it for the user unless asked.

## Rules

- Run through this command only; do not call the decision endpoint directly.
- `dmql run` echoes the response JSON, same capture contract as
  `bb systemone question`. One command run per request.
- `kind` is spelled **noul**; `nuol` is rejected with a hint.
- Nothing about a run is persisted. The Question Library UI (kept runs) is
  the only place runs are saved.
- Failures exit non-zero; `--json` adds the
  `{ok:false, error:{code, message, hint}}` envelope. `dmql_unknown` means
  the name does not exist (see `dmql list`); `gap_unfilled` names the
  missing gaps; `systemone_disabled` means designate first.
