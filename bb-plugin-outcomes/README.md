# bb-plugin-outcomes

Decision-based micro-orchestration for BB threads. An **Outcome** is a
free-standing, persistable data structure that drives a semi-automated process:
collect an INPUT CORPUS from a thread (and other sources), ask one typed
question of the designated SystemOne decision model, route the answer through
confidence-thresholded slots, and fire the winning slot's side effects — a
composable mesh of mechanistic, decision-based routing.

Depends on the **Basic SystemOne** plugin (decision-model designation + the DMQL
question library, adopted over RPC). The **Personas** plugin is optional
(persona spawns); the **Spools** plugin is optional (sidenav sections are core
thread sections; the Spools sidebar reads them). Side effects are extendable by
downstream plugins through the `pluginRpc` seam.

## What an Outcome contains

1. **Pre-Actions** — ran before the question, each collecting a slice of the
   corpus and routing into a DMQL template gap or the question's STATE block:
   compact thread · whole-thread prompt · N most-recent tool calls (+responses) ·
   last answer · a prompt pool entry (custom text) · a Docs vault document ·
   source changes (git diff vs an optional merge-base branch) · GitHub
   issue/branch/PR metadata for the thread's environment.
2. **One DMQL question** — picked from the Basic SystemOne library
   (`noul` yes/no · `choice` discrete options · `score` an ascending spectrum).
3. **Trigger rules** — OR'd, first-to-match wins, throttled: model stopped ·
   agent question tool · hung for n minutes · repetitive tool calls · context
   window at n% · after every answer · exact case-sensitive string match over
   fresh agent output.
4. **Answer Constraints** — a confidence threshold plus slots per question kind;
   each slot carries 0..20 side effects.
5. **Side Effects** — bash/tool call (with timeout + retries, bb-CLI availability
   probe, stdout captured) · steer/nudge the thread · every side effect's
   string inputs substitute the **`@thread_id` token** with the running
   thread's ID at fire time (with no thread the token is left as-is; the run
   record notes the substitution) · spawn a new thread
   (optionally as a Persona) · crash/fail the thread with a custom message ·
   move the thread to a sidenav section · **raise a notice to the user** (the
   thread stops, gets a "needs attention" unread flag + sidebar badge, a
   timeline message is posted, and a push notification is sent — each step
   toggleable) · **user accept/reject** (a user-driven decision point: the
   thread stops, a decision box with the provided message and Accept/Reject
   buttons opens in the thread's composer, and each choice carries its own
   nested side effects — expandable downward, nesting ≤ 3 — fired as
   continuations appended to the run record) · call a downstream plugin's RPC.

## Surfaces

- **Outcomes dashboard** (sidebar panel): the library rail, the editor, and the
  runs ledger — every run records its inputs, the answer, the routing, the
  winning slot, and each side effect's result.
- **"Attach Outcome to this Thread"** — surfaced independently of the
  sidebar's thread list (Spools replaces that list): the thread composer's
  **"+" menu** row, a **per-message timeline action** on any message, a
  **header button** in the open thread chat, and the **⋯ menu dropdown** on
  the surfaces that draw bb's thread actions menu. Attaching arms the
  Outcome's trigger rules on that thread (the trigger system fires only
  attached Outcomes); the fill-in modal carries an attach/detach toggle and
  its "Execute Outcome Now" button remains the one-shot run. The modal
  (`OutcomeRunModal`) and the picker (`OutcomePicker`) are exported for other
  plugins to embed.
- The composer "+" menu carries one entry — **"Attach Outcome"** — in every
  chatbox and the orchestrator's composer (in the orchestrator there is no
  thread yet, so the modal falls through to a standalone run). The
  orchestrator's panel action is likewise "Attach Outcome". The dashboard
  rail's ▶ Run stays a standalone one-shot.
- **`bb outcomes`** CLI: `list`, `show`, `run [--thread] [--fill]`, `runs`,
  `status`.

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| Auto-triggers enabled | off | When on, trigger rules fire Outcomes automatically. Manual runs always work. |
| Trigger cooldown (ms) | 30000 | One evaluation per (thread, outcome) per window. |
| Bash side-effect timeout (ms) | 60000 | Per-command cap for `bash` side effects. |
| Bash side-effect retries | 1 | Retry count for failed `bash` side effects. |

## Notes & v1 boundaries

- Auto-triggers are off by default — the user turns the automation on.
- `contextWindow` is evaluated at turn end (head-state); `stringMatch` scans the
  thread's event stream (rate-limited ~1/s per thread) and the last answer at
  turn end.
- `hung` is a one-minute background scan of running threads' newest event age.
- `spawnThread` binds a persona through the Personas plugin's mention-pill
  binding; a missing Personas plugin fails that side effect legibly in the run
  record.
- `moveSection` uses core thread sections (what Spools' section grouping reads);
  Spool membership moves are a later Spools-RPC integration.

## License

MIT
