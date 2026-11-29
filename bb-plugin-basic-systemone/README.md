# bb-plugin-basic-systemone

The foundation plugin for the SystemOne Decision Model workflow: designate a
provider + decision model, then ask it typed questions over the
[SystemOne API](https://docs.liquid.ai/api/reference/decision-models/make-decisions)
from the `bb systemone` CLI — and author, fill, and experiment with
**templated questions** in the Question Library UI: the **Decision Model
Query Library (DMQL)**. Other plugins build on it through this one's RPC
contract.

## The gate

Settings hold the designation: a **provider** and a **decision model**.
Until both are set, **every** SystemOne feature is disabled —
`bb systemone question` refuses with `systemone_disabled`, and the plugin's
RPC `ask` fails the same way. Only `model` selection commands stay available,
because they are how you choose the model.

## Settings

| Setting | Meaning |
| --- | --- |
| `providerId` | Provider serving the decision model (`liquid`, `llama-server`, a BB catalog id, or any custom id) |
| `modelId` | Decision model id, exactly as the provider lists it (`d1.2`, `d1-2b`, …) |
| `baseUrl` | Optional SystemOne base URL override, ending before `/v1/systemone` |
| `apiKey` | Optional Bearer key for the decision endpoint (secret; stored server-side) |

The CLI drives all of it (`bb systemone model …`); the Settings → Installed
plugins pane and `bb plugin config basic-systemone set <key> <value>` work
too.

## The CLI

```sh
bb systemone model show                       # designation + gate state
bb systemone model list-providers             # the models-dropdown source
bb systemone model list-models <providerId>   # one provider's decision models
bb systemone model set <providerId> <modelId> [--base-url <url>] [--api-key-stdin]
bb systemone model clear                      # disable everything again
bb systemone question '<full request JSON>'   # ask; echoes the response JSON
bb systemone question -f /tmp/request.json    # same, payload from a file
```

- The `question` payload is the **full** SystemOne request and is forwarded
  exactly as given; the designated model fills in `model` only when the
  payload omits it.
- Success echoes the response JSON on stdout (`--json` for one line) and
  nothing else, so a bb process can capture it.
- Failures exit non-zero with a readable message on stderr; `--json` adds
  the `{ok:false, error:{code,message,hint}}` envelope on stdout.

Decision-model providers out of the box:

| Provider | Endpoint | Auth |
| --- | --- | --- |
| `liquid` | `https://api.liquid.ai/decisions` | Bearer `LIQUID_API_KEY` |
| `llama-server` | `http://127.0.0.1:9931` (llama.cpp `llama serve`) | none |

Anything else works with `--base-url` (and `--api-key-stdin` when the
endpoint needs a key): a self-hosted decision server behind an OpenCode
provider, a gateway, a tunnel — anything speaking the SystemOne API at
`<base>/v1/systemone`.

## The Decision Model Query Library (DMQL)

Templated questions for the designated decision model, stored as one rich
JSON blob per entry under its **unique name** (the key for every get/set/run):

```jsonc
{
  "uniqueName": "sentiment-polarity",
  "kind": "score",                       // "noul" (yes/no) | "choice" | "score"
  "question": {                           // the SystemOne question body WITHOUT
    "type": "score",                      // "state" and "instructions" fields —
    "criteria": ["pleasant", "brusque",   // DMQL templates those from the entry's
                 "rude"]                  // own state sources + instruction label
  },
  "stateSources": [                       // pre-packed state, resolved at run time
    { "type": "text", "content": "Release notes for v2.1 …" },
    { "type": "docs", "vaultId": "personal", "path": "Floating Notes/PLUGINS.md" }
  ],
  "instruction": "classify user sentiment",
  "createdAt": "…", "updatedAt": "…"
}
```

- **`${gap}` templating.** Any `${name}` token inside the question JSON is a
  template gap. `dmql run` refuses to execute until every gap is filled and
  refuses fills that name no gap, so what reaches the endpoint is always
  fully concrete.
- **Execution** merges entry + fills + runtime inputs into one request —
  `{ model, state: <sources + runtime state>, questions: { <uniqueName>:
  { …question, instructions: <label + runtime instruction> } } }` — and posts
  it through the designated model. The `{ model, answers, usage }` response
  is echoed as legible JSON.
- **Runs are ephemeral** unless kept. The UI's Run tab (and nothing else)
  can keep a run; kept runs are listed, exported (full request + response
  JSON), and deleted per entry.

### The Question Library UI

A rail panel in bb (Basic SystemOne → **Question Library**): the entry list
with search and kind filter on the left; the entry editor on the right with
three tabs:

- **Question** — the DMQ Builder: kind picker with per-kind structured
  editors (noul's yes/no descriptions, choice's option map, score's ordered
  spectrum), a raw JSON mode for advanced authoring, and the live list of
  template gaps.
- **State & Instruction** — pre-packed state sources (text blobs or Docs
  vault documents, resolved fresh at every run through the Docs plugin) and
  the plain-language instruction label sent as the question's
  `instructions`.
- **Run** — the standardized fill-in-the-gaps panel (one input per gap),
  runtime state/instruction appends, and the echoed response JSON beside the
  exact request that was sent. "Keep run" persists; kept runs export/delete
  per entry. The tab needs the entry saved first: runs execute the library's
  saved contents, never an unsaved draft.

### The CLI

```sh
bb systemone dmql list                                     # summary rows (--kind filter)
bb systemone dmql show sentiment-polarity                  # the entry blob (round-trips to set)
bb systemone dmql set sentiment-polarity -f entry.json     # create/overwrite; also inline JSON
bb systemone dmql delete sentiment-polarity
bb systemone dmql preview sentiment-polarity --fill subject="the reply"   # the request, dry-run
bb systemone dmql run sentiment-polarity --fill subject="the reply" \
    --state-file ./extra.txt --instruction "be strict"      # execute; echoes response JSON
```

`dmql list/show/set/delete` work while SystemOne is disabled (the library is
data, not questions); `dmql run` and `dmql preview` respect the gate.
`--fill name=value` repeats once per gap.

## The library (RPC)

Other plugins call this one instead of re-implementing the workflow —
`bb.sdk.plugins.callRpc({ pluginId: "basic-systemone", method, input })`
with the matching output schema:

| Method | Input → output |
| --- | --- |
| `status` | `null` → `{ enabled, disabledReason, providerId, modelId, baseUrl, baseUrlSource, requestUrl, apiKeySet }` |
| `ask` | `{ request, timeoutMs? }` → `{ response, modelId, requestUrl }` |
| `listProviders` | `null` → `{ providers: [{ id, displayName, source, decisionEndpoint, available, notes }] }` |
| `listModels` | `{ providerId }` → `{ providerId, models: [{ id, description, releaseDate, inputModalities }] }` |
| `dmqlList` | `null` → `{ entries: [summary rows] }` |
| `dmqlGet` | `{ uniqueName }` → `{ entry, gaps }` (entry null when unknown) |
| `dmqlSet` | `{ entry }` → `{ entry, gaps }` (validate + store) |
| `dmqlDelete` | `{ uniqueName }` → `{ deleted }` |
| `dmqlRun` | `{ uniqueName, fills?, runtimeState?, runtimeInstruction?, timeoutMs? }` → `{ request, response, modelId, requestUrl }` |
| `dmqlRunsList` | `{ uniqueName }` → `{ runs: [kept runs] }` |
| `dmqlRunKeep` | `{ uniqueName, run }` → `{ run }` |
| `dmqlRunDelete` | `{ uniqueName, runId }` → `{ deleted }` |
| `dmqlDocsList` | `{ vaultId? }` → `{ vaults, notes, truncated }` (docs plugin proxy for pickers) |

`ask`/`dmqlRun` throw (error envelope carries the code) on the gate, a
rejected payload, unfilled gaps, an unresolved state source, or an upstream
failure — the same codes the CLI reports. Discover the contract with
`bb plugin rpc`.

## Skills

Two bundled skills cover the whole workflow without teaching the request
schema — the payload structure comes from the user's own instructions or
additional skills they provide:

- **systemone-model** — designate, inspect, switch, or clear the provider +
  model; API keys always via `--api-key-stdin`.
- **systemone-questions** — check the gate, run inline or `-f` payloads,
  capture stdout, and read the failure codes.
- **systemone-dmql** — work the Decision Model Query Library from the CLI:
  list/show/set/delete entries, preview and run them with `--fill` values.

## Roadmap

- A designation UI inside the Question Library (the `list-providers` /
  `list-models` data already backs a models dropdown).
- Exporting the DMQ Builder as a downstream-consumable frontend component.
- Higher-level question tools for agents, on top of `ask`/`question`.
- More provider profiles as decision models appear in provider catalogs
  (OpenRouter, OpenCode Zen, …).

## Development

```sh
npm run typecheck   # tsc --noEmit
npm test            # vitest run (dm.test.ts + dmql.test.ts)
npm run build       # bb plugin build
bb plugin install /path/to/bb-plugin-basic-systemone
```
