# Changelog

All notable changes to Spools are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## 0.18.3 — 2026-12-16

### Fixed — the selected/open thread highlights in the Group By LRQ view

- **The active thread's highlight no longer loses the cascade to the LRQ
  tints.** The `.spooler-row-lrq` (muted) and `.spooler-row-lrq-top`
  (green, the running thread) backgrounds sat ~550 lines after the base
  `.spooler-row-active` rule at the same specificity — so clicking a
  parked thread navigated to it with NO visible emphasis, and the running
  thread's green swallowed its own open state. Two rules now sit AFTER the
  tints (same specificity, later order): a plain parked row opened in the
  main pane paints the active surface, and the top-pool row keeps its
  green identity UNDER the emphasis — opening the running thread deepens
  the tint (25% success over the active surface) and adds the active ring
  instead of replacing the green. Checkbox selection (`.spooler-row-selected`)
  keeps its `!important` and outranks every state here, as before. A
  cascade-order guard in css.test.ts pins the rules after the tints they
  must beat; a selection regression test covers ctrl-click in the LRQ view
  (486 total).

## 0.18.2 — 2026-12-16

### Fixed — thread tags now appear on newly created threads

- **The tag state refreshes live again — via a poll floor, because bb's
  realtime channels are plugin-scoped.** `useRealtime` delivers only the
  LISTENING plugin's own publishes, so the `tags-changed` subscription in
  the Spools sidebar could never hear thread-tags' signals (including
  Personas' auto-assignment through `thread_set_tag`, which does publish)
  — new threads showed untagged until the sidebar remounted. While the
  list is open, the tag state now re-reads on a 15-second floor (the same
  pattern as the Group By LRQ view's live poll), so any missed signal
  settles within one tick.
- **New-thread arrivals get a fast path**: when the list's thread
  COMPOSITION changes (a thread created, archived, deleted), the tag state
  re-reads ~3 seconds later — debounced to one read per burst, keyed on
  the ids' signature so status churn on existing threads never triggers it.
  A tag the Personas pill dispatch assigned a beat after the thread
  appeared now paints within seconds instead of waiting a full poll.
  Hook tests cover both triggers (484 total).

## 0.18.1 — 2026-12-14

### Fixed

- **Details context bar actually fills.** The plain (uncategorised) fill
  segment wore tone classes (`spooler-token-normal` / `-warning` /
  `-critical`) that no CSS ever defined — the segment painted transparent
  and the bar stayed an empty track even with a valid token count. The
  three tones now exist in `app.css`, matching the stacked fills' hues
  (used = primary, reserved = warning pulled toward the foreground,
  critical = destructive).
- **Context matches the chat-box readout, live.** The Details panel's
  Context row read `threads.context` once on first open and cached it
  forever, so it drifted from the context readout under the thread's
  composer. It now re-reads on every open and, while the panel is open,
  follows the same `thread:changed` events bb's own display reacts to —
  only the context-window event kinds (`contextWindowUsage/updated`,
  compaction, cleared context) trigger a re-read, so turn deltas cost
  nothing.

## 0.18.0 — 2026-12-13

### Added

- **Group By LRQ: blocked/inactive rows.** A parked thread the LRQ plugin has
  blocked (set aside pending user activity) now renders as a read-only coded
  row in its LRQ bucket: the title goes italic, the row dims, and the
  sub-head's whole metadata line is replaced with the static text
  **Blocked/Inactive** — no status glyph, provider, model, or activity time.
  Unblocking (the user's next message to the thread, or `bb lrq unblock`)
  returns the thread to the back of its queue and the row resumes its
  ordinary rendering. The blocked fields ride the same per-thread `lrq`
  metadata read the grouping already performs — no new reads; the
  `topPool` tint never paints on a blocked row.

## 0.17.8 — 2026-12-13

### Added
- **`spool_join_same_as` RPC.** Files one thread into the spool another
  thread belongs to (the Outcomes plugin's `assignSameSpool` spawn-continuity
  helper reads it): resolves the source thread's membership, writes the join
  with this plugin's own shapes (add-position setting picks the roster end,
  non-lead, no frozen title), publishes `spools-changed`, and returns the
  spool — or null when the source thread is unspooled. An already-member
  target is an idempotent no-op.

## 0.17.7 — 2026-12-13

### Changed
- **SDK update**: `@get-bb/plugin-sdk` 0.6.132 → 0.6.255 (the version this
  bb ships). The sidebar-list host props dropped `searchQuery` and require
  `experimental_scrollElement`, sidebar rows carry the host's machine icon,
  `threads.list` pages with a required `limit`, and action targets gained
  `isHidden` plus the environment's setup state; fixtures, the CLI's thread
  walk, and the tests follow. No behavioral change; tests pass.

## 0.17.6 — 2026-12-13

### Fixed
- **The Group By LRQ mode button wore the Spool glyph.** 0.17.5 swapped the
  bucket headers to the queue-bucket glyph but missed the grouping widget's
  own toggle, whose `Spool` icon made the LRQ mode read as a Spool in the
  toolbar. The button now wears the same queue-bucket glyph as the buckets
  it opens; the guard test also asserts the button itself.

## 0.17.5 — 2026-12-13

### Changed
- **Group By LRQ's buckets no longer read as Spools.** The LRQ bucket
  derivation handed its groups the `Spool` glyph, so a queue's header drew
  the thread-stack spool icon — the wrong metaphor for a Linear Resource
  Queue. Every LRQ bucket (and the fallback bucket for an LRQ whose roster
  entry went missing) now carries a **queue-bucket glyph**, with the LRQ's
  own color riding beneath it in the caption rail; colorless LRQs show the
  glyph alone. A test guards the swap: no spool glyph in an LRQ bucket
  header, ever.

## 0.17.3 — 2026-12-13

### Fixed
- **Group By LRQ no live reload — fixed.** The parked-positions read keyed on
  the thread list's ID SET only, so a park or unpark written without touching
  the list (the LRQ CLI, an agent's tool call, a sweep resequence, a pending
  park landing on a freshly created thread) never re-read: threads stayed in
  the wrong bucket until the user navigated away and back. The read now keys
  on the FULL thread state signature (id + updatedAt + indicator + unread),
  so any host list change re-validates the metadata — and a deep-equality
  guard keeps the bucket derivation from churning while nothing parked.
- **A missed `lrq-changed` publish no longer strands the view.** While Group
  By LRQ is showing, both reads (parked positions and roster) re-run on a
  15-second floor, settling anything whose channel signal was missed (an
  offline moment, a writer that skipped the announce) within one poll instead
  of waiting for a navigation. The poll stops with the view: another grouping
  pays nothing.

## 0.17.2 — 2026-12-13

### Fixed
- **Group By LRQ stayed broken — the groups memo ignored the LRQ read.** The
  `groups` derivation in `useThreadGroups` keyed on everything except the `lrq`
  queue state, so the first pass (run before the read resolved, or while it sat
  disabled in another grouping) placed every parked thread in the Non-LRQ
  bucket and the buckets never appeared when the read landed. The read is now a
  dependency of the derivation, and the LRQ hook returns one stable identity so
  the re-derivation costs nothing while the data is unchanged. This is the root
  cause 0.17.1's read-route swap could not reach.

### Changed
- **The Group By LRQ read no longer rides a cross-plugin rpc query.** Parked
  positions come from the LRQ plugin's per-thread metadata (the `lrq` key it
  writes on every park/shift) through the same core bulk metadata read the
  spool membership uses; the roster (names, colors, top pools) is one
  `listLrqs` `plugins.callRpc` read — the Thread Tags integration's route.
  A failed metadata fetch keeps the previous rows (buckets stay through a
  transient failure, reconciled by the next `lrq-changed` signal or
  reconnect); a failed roster read keeps the buckets under fallback names.

## 0.17.1 — 2026-12-13

### Fixed
- **Group By LRQ showed every parked thread as Non-LRQ.** The queue read ran
  through the plugin-scoped `plugins.callRpc` route, which proved unreliable
  from the app; its failure degraded silently to zero buckets, so parked
  threads fell into the Non-LRQ bucket even while the LRQ plugin's own badge
  showed the assignment. The read now runs through the typed rpc-query hook
  (`listLrqs` over the LRQ plugin's contract — the same cross-plugin read the
  PR badges use), and the widget's availability gate was tightened to the
  settled verdict (`available === true`), so a probe that settles on
  "unavailable" withdraws the mode instead of leaving it on.

## 0.17.0 — 2026-12-13

### Added
- **Group By LRQ.** With the Linear Resource Queue plugin (bb-plugin-lrq)
  installed, the Grouping widget gains a fourth mode: the sidebar lists every
  parked thread in its LRQ's own bucket — the LRQ's name, color dot and
  resource line in a collapsible header, rows in the queue's order (the top
  pool first), and the top pool's rows tinted with the running tone (the
  queue's working set). One "Non-LRQ Threads" bucket rides at the bottom,
  above the Settled shelf. The queue state is one batch `listLrqs` read,
  refreshed on the plugin's `lrq-changed` channel and reconciled on
  reconnect; everything degrades to the other groupings when the plugin is
  absent.

## 0.16.1 — 2026-11-16

### Changed
- **The @-menu's create pick always sorts last.** bb ranks mention rows by how
  their title matches the query (exact > prefix > substring > none), and the
  create pick's title used to BE the typed query — always an exact match, so
  it jumped to the top. Its row text is now query-free ("Create a new spool"
  with a static subtitle), so it ranks `none` against our always-matching
  spool rows and sits strictly last — the row the up-arrow wrap from the
  search input reaches first.
- **The inserted pill still shows the promised name.** The name rides the
  item id (as before); an app-wide label fixup re-labels the create pill in
  the composer draft to the decoded spool name the moment it lands
  (rebasing neighboring pill ranges), so the message carries
  `@<the spool name>` rather than the row's static text.

## 0.16.0 — 2026-11-16

### Added
- **A spool pill in the composer.** The @-mention menu gains a **Spools**
  provider: the live spools (title + member count), plus a create pick — the
  typed query as a new spool, or "New Spool" when nothing is typed. The pill
  is consumed at bb's `message.dispatch` checkpoint, so every way a message
  reaches the agent files the thread into the pill's spool: a thread's first
  message, a follow-up, a steer, or a queued row draining. A pill naming a
  deleted spool blocks the send twice over (resolve throws at send; the hook
  rejects the dispatch), the create pick validates its name (1–60 chars), and
  an exact-title match files into the existing spool instead of creating a
  twin. Re-attempts re-file the same spool — a no-op — so the handler stays
  idempotent; moves replace the current spool with the sidebar's own release
  semantics (lead + frozen title migrate to the next-oldest member).
- **The thread context row's spool segment.** A quiet chip naming the
  thread's spool, and a **New thread in this Env./Spool** button beside bb's
  own new-thread affordance: it opens the new-thread composer on the thread's
  project and seeds its empty draft with the same spool pill (a draft the
  user already had is never stomped). The segment renders only while the
  thread has a spool.
- **Realtime spool sync.** Every membership write — sidebar, menu, CLI, or
  pill consumption — publishes the plugin's `spools-changed` channel, and the
  sidebar refetches on it (reconnect reconciles anything missed).

## 0.15.0 — 2026-11-16

### Added
- **Tag management on the thread menu.** With Thread Tags installed and
  enabled, the thread context menu gains a **Tag** block (between the
  Spools block and Copy link): every configured tag as a color-swatch
  item — pick one to put it on the thread, pick another to switch, and
  the worn tag reads a checkmark alongside an explicit **Remove tag**
  item that clears the assignment. Re-picking the worn tag is a no-op.
  Writes ride the other plugin's `thread_set_tag` RPC and publish its
  `tags-changed` channel, so badges, spool-card rollups and the menu's
  own checkmark refresh on the signal. Tag definitions (create, rename,
  recolor, delete) remain Thread Tags' territory. The block stays out
  entirely when the plugin is absent or has no tags.

## 0.14.1 — 2026-11-16

### Changed
- **File before spool: the thread context menu now reads the **Move to
  section** block above the **Spools** block** (Open in split · Pin · read
  · Rename · Archive · Delete · Move to section · Spools · Copy link).
  The Spools block carries its own header unconditionally now, so the
  plain-thread "Create Spool from this Thread" entry no longer butts
  against the section list.

## 0.14.0 — 2026-11-16

### Added
- **The model name rides the sub-head.** Every thread's summary line now
  reads status · provider · **model** · time: the model's display name
  only — no provider prefix, no effort level — with the raw model id as
  the tooltip, and it truncates first. The details panel keeps its
  "Model · effort" row unchanged. The execution-options fetch now serves
  every visible row through the same stale-while-revalidate cache
  (folded/hidden rows suspend; minimal summaries skip it unless their own
  details are open; a focus tick revalidates).

## 0.13.5 — 2026-11-16

### Fixed
- **"Archive Spool Threads" from the card menu works again.** The menu item
  ran through a callback that still closed over the first render's (empty)
  spool map, so the batch resolved over zero members: nothing archived, no
  toast — the same stale-closure the spool drag already hit. The callback
  now tracks the current map, and a regression test drives the card menu
  and asserts both members archive with the batch toast.

## 0.13.4 — 2026-11-16

### Changed
- **bb 0.49 SDK.** `@get-bb/plugin-sdk` repinned to 0.6.132 (the SDK this bb
  release ships) and the `engines.bbPluginSdk` floor raised to match. bb's
  sidebar API no longer carries goal activity or the "goal" indicator, so
  the row and card status mapping, the live-arrival set, and the
  running-work sum drop their `goal` cases. Thread action targets carry the
  new required `parentNotifications` field (read straight off the sidebar
  row), and the test fixtures build the current thread and provider shapes
  (`makeProvider` joins `makeThread`).

### Fixed
- `tsc --noEmit` is clean again: the tsconfig gains `DOM.Iterable` for the
  status-chip tests' NodeList spreads, and `visibleRowIds` accepts the
  `document` calls two status-filter tests make.

## 0.13.3 — 2026-11-15

### Fixed
- **Spooled threads hang their families now.** A member's replies (member or
  not) render NESTED beneath it inside the spool card, on the same per-thread
  fold chevron the ordinary rows use — the reported jank (a chevron that
  appeared but expanded nothing, replies showing as flat siblings) is gone.
  The roster dedupes: a reply that is itself a member of the same spool
  renders only inside the family, never as a second roster row, while a
  reply that belongs to a DIFFERENT spool still renders in its own card.
- **No more escaped replies after unspooling.** A non-member child of a
  member no longer promotes to a loose root row when the thread leaves the
  card (the "always shown between the parent thread" bug): it stays in the
  family, nested under its parent, folded and unfolded by the chevron.
- **Card counts cover the nested families**: non-member replies inside the
  card fold into its attention counts (and the section header's), so a
  failing reply inside a folded card still surfaces on the pills. The pip
  stays membership-based.
- **Roster geometry is pinned again**: the bucket's own family steps
  (40/52px) had been outbidding the member rules on source order, silently
  pulling the roster to 40px and its guide off the section icon's axis; the
  member rules now name the bucket (48px roster, 64px family step, family
  elbows landing exactly on the member's provider axis at 57px), and the
  roster guide runs unbroken behind nested families.

### Added
- Tests: the section family policy (same-spool/non-member children stay
  nested, cross-spool members strip, pinned kids render in the Pinned
  group), family-aware card counts, and a render regression for the
  reported fold behavior inside spool rosters.

## 0.13.2 — 2026-11-15

### Changed
- **Section mode reads as a drawn tree** (the approved variant C of the
  section-legibility mockups, `docs-vault: plugins/spools/section-legibility`):
  - **Section captions lead icon-first at the shallow rail** — icon axis
    15px, label 26px, clearly shallower than the spool names they govern
    (46px) — and the collapse chevron right-justifies at the caption's far
    end (flex order; the DOM and the toggle's aria-expanded target are
    unchanged). Other grouping modes keep the leading chevron.
  - **A 1px trunk drops from the caption icon** through the bucket's
    children and elbows out to each child's leading icon (33px) — spool
    headers and loose rows alike; the spool roster guide gains stubs to
    each member icon (57px); family rows keep their shipped elbows. Every
    segment terminates at a glyph, so nothing dangles (the reason the v2
    straight bucket guide was retired).
  - The trunk bridges the fold's 2px entry gap, trims at the last child's
    icon, and follows compact density's lifted gutter icons. Pure CSS — no
    DOM, a11y or interaction changes.

## 0.13.1 — 2026-11-15

### Changed
- **Spool card tag rollups order alphabetically** instead of by their
  wearers' attention. The order now depends only on the tag set itself —
  two spools (or threads) wearing the same tags always show them in the
  same order — with text labels compared case-insensitively and emoji
  falling to plain codepoint order (👀 U+1F440 ahead of 🔥 U+1F525). The
  worn-by tooltips and the `+N` overflow chip stay as they were.

## 0.13.0 — 2026-11-10

### Added
- **Thread summary content setting** (`threadSummary`, default *Show more
  information*): how much the thread box (title + summary line, NOT the
  details panel) shows.
  - **Show more information** keeps the full summary of v2 — status
    word/pill, provider and short time left; the rolled-up replies, the PR
    chip and the project right — and adds two slots that did not exist:
    the thread's **tag badge** (see below) and an **away-host chip** (the
    same home-host rule the details Host row uses; home-only lists show
    nothing).
  - **Show minimal** keeps status (glyph + word/pill), the short time and
    the tag badge; the provider name, PR chip, replies rollup text and the
    project chip yield the line to the title. The attention family rollup
    survives when a folded child **failed** or **needs you** — unread and
    working rollups stay one dot lower. Quiet-row adaptive collapse folds
    to title + time.
- **Thread Tags integration** (VladPolet's `bb-plugin-thread-tags`). Spools
  is a reader: it never writes assignments.
  - Every row's summary box wears the thread's one tag (thread-tags' own
    badge look: solid chip, luminance-flipped tone, single glyph square).
  - The details panel gains a **Tag** line item, plus **Activity** — the
    full relative time, which the sub-head's short time carries only as a
    hover tooltip that touch cannot read.
  - Spool cards roll up their members' tags on the title bar as priority
    items: deduped, ordered by the wearers' attention (failed > needs-
    you > unread > working > idle, then wearers, then label), top four
    plus a `+N` chip; the tooltips name how many of the roster wear it.
    (0.13.1 replaces the ordering with alphabetical.)
  - The settings page carries the **Plugin health** block — the same
    Thread Tags readout the Personas page shows: green check when the
    plugin runs (state + version), red X otherwise, and a one-click
    **Install This Plugin** while missing (pinned community source, bare
    URL fallback). It re-reads on bb's `plugins-changed` signal and on
    reconnect; the badges live on thread-tags' `tags-changed` channel.

### Fixed
- **Touch never collects sticky hover paints**: under `(hover: none)` the
  hover tubes on rows, group and spool headers, chips, segmented buttons,
  the search clear, row chrome and the PR chip release to their resting
  look after a tap; the per-header **+ new thread** affordance shows at
  rest (it was hover-revealed, so touch never reached it).
- **Coarse pointers get touch-scale chrome**: filter input (16px ink, no
  iOS focus zoom), 34px search row, 30px chips and segmented controls,
  larger row/spool ⋯‑chrome hit targets.
- The hover tube routes through a `--spooler-row-hover-bg` variable so
  the touch offset can clear it without re-declaring a row-main selector
  (the css guards forbid accidental duplicates).

### Analysis
- `docs/viewport-gap-analysis-2026-11-10.md` records the viewport-based
  gap assessment of the desktop list vs the mobile drawer, with the
  remaining issues and the recommended next steps (bottom-sheet menus are
  the headline item, deliberately not in this release).

## 0.12.0 — 2026-11-08

### Changed
- **The thread box, v2** (the approved `docs/details-revamp-mockup-v2`).
  - **The details header IS the row's default content.** Every thread box
    reads: provider icon · stateful lead · title (one line, truncate) over
    the sub-head — status word/pill (canonical "Working / Needs you /
    Queued / Failed") · provider name · short time on the left; the
    folded-family rollup, the PR chip and the project RIGHT-justified on
    the right (project truncates first, hairline pivot). The old meta
    line retired; the row's raw indicator label ("Thread working")
    survives only in the accessible name.
  - **The details append flush beneath the header tube** when the chevron
    opens them: a full-width hairline separator, then the facts —
    Goal (tail-size, 3 lines), Model · effort, away-Host, Branch (copy),
    Pull request, Replies, Context — then Open/Split. NO header of its
    own, NO Status row: the panel never duplicates the row (root cause of
    the stranded-icons jank). The panel's own left indent is retired —
    it sits directly under the tube; spool recipients include.
  - **Selection never opens details** — a selected row is only the wash,
    now painting the HEADER TUBE alone (no full-row wash squeezing the
    panel into a two-tone side strip). `spooler-row-open` squares the
    tube's bottom corners against the panel; washes retarget to the tube.
  - **The chevron is back** (`.spooler-row-toggle`), fixed at the main
    line's right edge next to the permanent ⋯; the header title truncates
    to one line, so the trailing chrome can never wrap into any margin.
    Per-row disclosure: several boxes can be open side by side; the
    execution-options fetch fires only while a panel is open.
  - **The context bar is always filled**: a base fill from used/max
    paints regardless of the category snapshot (2px floor), tone
    categories overlay on top only when they account for the usage they
    claim, and the auto-compact tick rides it.
  - Hover never hides the time (the hover-time swap rule retired with the
    cluster); the two-line title grammar retired for thread rows (spool
    card titles keep theirs).

## 0.11.0 — 2026-11-08

### Changed
- **Details, always open for the selected thread** (the approved
  `docs/details-revamp-mockup`). A selected thread's details panel is
  simply open beneath its row — the disclosure chevron is gone.
  - The panel adopts the retired peek card's table: a compact header —
    provider icon, title, and a meta line of provider · status · full
    time — over the details list, with Open / Split at its foot.
  - **Model · effort** is always there: the options endpoint resolves
    defaults for idle threads too, fetched only for the selected row.
  - No **Provider** row (the header carries it) and no **Section** row
    (the sidebar itself carries it).
  - The **goal** prints at the tail of bb's type scale in up to THREE
    clamped lines, weight 400.
  - The panel hugs the icon rail (~24px; the old 42px text-column gap is
    retired), spool rosters' panels one roster step deeper.
- **The hover cluster is disbanded.** A permanent ⋯ replaces it — threads:
  in the title line, left of the short time; spool cards: left of the
  "Spool" label. The count pip is a count again. Hovering rows paints
  nothing but the hover tube.
- **The context menu is the one opener** — ⋯ click, right-click, or touch
  press-and-hold (~450ms, cancel on 8px of movement; the follow-up tap is
  swallowed). The top block reads Open in split · Pin · read/unread ·
  family read · Rename… · **Archive · Delete…** (it moved up from the
  menu's tail); Spools and Move-to-section blocks keep their place, Copy
  link closes it. The menu clamps into the viewport from its measured
  height: the top shifts upward first; it scrolls internally only when
  even that cannot fit the viewport.
- **All spool/thread drag is retired.** No grips (thread or spool), no
  row HTML5 drag, no spool card drag/drop, no thread-on-thread spool
  creation. Relocation is menu-only (plus the existing palette and
  `bb spools` CLI); **Move to section** files rows, spools' menu moves
  whole rosters. Project-header reorder drag survives.
- The U.S. of the provider icon is back on the list: it rides every
  thread row's gutter — the slot where the grip was — painting over the
  nesting guides, which never hide.
- The peek card and its `hoverCard` setting are gone (stored values are
  harmlessly ignored); the empty-section hint asks for the menu, not a
  drag.

## 0.10.0 — 2026-11-06

### Changed
- **The glance redesign.** Every row answers three questions in one line —
  does this thread need you, what is it, when did it change — and everything
  else moved behind a disclosure (the approved `docs/glance-redesign-mockup`
  reference).
  - **One lead glyph, one title line, one meta line.** The 16px lead carries
    the state: a spinner or working glyph (agent / command / workflow / goal
    / plan) in success, an amber needs-you dot, a red ✕ for failed, a green
    check for done, or the family's fold chevron (it moved in from the tree
    gutter; the drag grip stays). The title truncates, ranked by weight:
    400 quiet/child, 500 needs-you/queued/failed, 600 unread/done. The meta
    line holds the status word or pill, the project, and the pull request;
    a folded family shows "3 replies · ● 1 needs you" instead.
  - **Status reads as text, not just colour.** Working shows "Working ·
    Command" etc. in success text; needs threads show a "Needs you" pill
    ("Queued" keeps its name); failed shows a "Failed" pill; done shows no
    word — only the check and the ink unread dot.
  - **The hover cluster** (Pin · Archive · Details · More) overlays the
    time slot on hover or keyboard focus. Details opens an inline panel
    with Goal, Status, Model (+ thinking), Provider, Host (only away from
    home), Branch (with copy), Pull request, Section, Replies and a context
    meter — the same shared facts the hover peek shows. Rename moved into
    the More menu (double-click still renames). The peek card drops its
    action footer; context usage is fetched lazily, once per row.
  - **Short row time**: "now", "12m", "2d" — the full relative text stays
    in the tooltip and in Details, and still re-renders on the minute tick.
- **Status chips renamed and extended**: All · Needs you · Failed · Working
  · Unread, wrapping onto a second row on narrow lists instead of hiding
  labels (the narrow-list chip fold retired). Needs you and Failed take their
  tinted surface when their count is above zero; Working spins. The stored
  ids stay `live`/`waiting`, with `failed` added — no data migration, and
  stored preferences and smart views keep working.
- **The filter header regroups**: search row, then Active/Archived/All, the
  grouping toggle and a ⋯ **View menu** that now holds smart views, density,
  expand/collapse-all and the spool jump. "New section" stays under the
  chips in section grouping.
- **Group headers are caption rows**: chevron, section icon (identity is
  icon-only — **section colours retire**, stored colour values are ignored,
  not migrated), label, quiet total, and action pills only when a count is
  above zero: "N failed" on the destructive surface, "N needs you" on the
  attention surface, "N working" as success text with a spinner. Project
  headers take the same shape without a hue; project-colour chips leave the
  rows entirely.
- **Active deck and spool cards adopt the same grammar**: the Active card
  is glyph + title + home label (spool title, else section, else Inbox);
  spool headers read "Spool · N working" with the SpoolIcon glyph, which
  replaces 🧵 everywhere, and member rosters hang off one hairline guide.
- **The stylesheet paints only with host tokens** — hex/rgb/hsl literals,
  hard-coded font sizes and off-scale weights are gone; type runs through
  the host's `--text-2xs/xs/sm` scale, and `--success-foreground` is locally
  re-mixed in oklab (bb's oklch mix of an achromatic ink paints olive —
  workaround until the host token is fixed).

## 0.9.0 — 2026-11-06

### Changed
- **The sidebar re-skins to bb-app's own idiom ("Shannon style"), with colors
  kept in pills or dots.** The 0.7 slab column retires: no edge-to-edge
  tri-tone slabs, no darkened rims, no all-caps headers, no italic spool
  titles, no row washes, no row glows. What replaces them:
  - **Flat rows on the plain sidebar**: the stock rounded accent tube on
    hover, the same quiet state-active wash bb's own rows use for the
    thread being viewed (the 2px red danger rings retire — there and on
    active spool cards, where the viewed-thread wash now lands on the
    spool header), bb's half-strength accent tint for open-in-split rows,
    and stock depth indents with family guides. Section rows sit one stock
    step off the bucket edge with ONE straight guide at the section-icon
    axis; a spool's roster hangs one step deeper still under one continuous
    guide (family children keep their elbow guides).
  - **Numerals in one pip grammar**: a neutral fg-tinted 18px pill at
    rest; a state may only tint WHOLE pips — running green,
    needs-you amber, failed red — driven by `:has()` on the overlaid status
    (same grammar across section headers, spool cards and the Active deck).
  - **Status words are tone chips** on the title line: tinted pill shells
    whose ink is the status color; the needs-you dot breathes inside its
    chip, and row surfaces stay clean.
  - **Section color in ONE dot**: a 6px dot before the title — saturated
    dot palettes per palette entry per theme; the anchor colors stay as
    legacy variables for old readers, the color pickers preview the dot
    now, and the unfiled **Inbox** carries a neutral gray dot.
  - **Headers are captions**: sentence-case 11.5px (the caps slabs are
    gone), sticky translucent blur shared by every grouping mode, only
    their own hover tube. Unread keeps its small dot + bolded title — the
    `loudUnread` setting now gates that dot instead of the retired wash
    bars.
  - Unchanged: grouping affordances, drag-to-file, hover actions, the two-
    row title clamps and the wrapping detail-pill grid, spool/grip
    behavior, smart views, the Active station and its offset headers, the
    swipe springs.

## 0.8.2 — 2026-11-02

### Changed
- **The Active section's contents now stay pinned with its bar.** The deck
  (bar + duplicate-card row) is one station: `position: sticky` at the
  scrollport's top for the whole scroll, cards included — nothing in the
  overlay can be clipped mid-scroll anymore. Every other group header sticks
  beneath the station, offset by its MEASURED height (`--spooler-active-
  overlap`, tracked by a ResizeObserver), so card wrapping, folding and the
  28px bar all keep the running deck correctly in view.

### Added
- **The Active section folds like every other group.** The bar is a toggle
  button: a chevron at the far right (down expanded, right collapsed) with
  `aria-expanded`, and the card row collapses through the shared Fold
  animation. The choice persists in the ordinary group-collapse state
  (`spooler-sidebar:collapsed:v1` as the id `active`), filters force it back
  open like the rest, and Expand-All / Collapse-All in the toolbar reach it.

### Internal
- The fold helper (grid-rows collapse + delayed unmount) moved into
  `components/spooler/Fold.tsx` and the spool card's local copy now imports
  it too.

## 0.8.1 — 2026-11-02

### Changed
- **The collapsed filter header hides the filter input** — it is the first
  thing to fold away. The one-line form is now the Grouping widget
  (Section / Time / Project) anchored to the row's LEFT with the chevron
  right-justified at the far edge, and nothing else. Pressing <kbd>/</kbd>
  while collapsed expands the header and focuses the filter field. The
  chevron now follows the disclosure convention — pointing RIGHT when
  collapsed, DOWN when expanded (the up/down pair is retired).

## 0.8.0 — 2026-11-02

### Added
- **The Active section** (Group By Section): a fixed, optional top bar over
  the section list that duplicates every running thread — Pinned and Inbox
  included underneath. Its strip has top-bar stay-visible behavior on scroll
  (the ordinary group headers stick just beneath it for the rest of the
  scroll), and each duplicate card carries a jump-home chip pointing at where
  the original lives — the spool's title, the section's name, or the unfiled
  Inbox, which is where the thread remains. Nothing is lifted; members keep
  their rows and spool placements. Configured by the new **Active section**
  setting (default on); the bar simply doesn't render when nothing is
  running. Cards read the same attention priority as their row: failed >
  needs-you > running spinner, and clicking one opens the thread.
- **A collapsible filter header.** A show/hide chevron rides the search bar's
  right edge (same row) and folds the filter area to ONE line that keeps only
  the Grouping widget (Section / Time / Project). The lifecycle switch,
  status chips, smart views, expand-all / density / spool-nav buttons and the
  New-section trigger unmount until it is expanded again; the choice
  persists per client in `spooler-sidebar:filters-collapsed:v1` (default
  expanded), and the returning controls get a short settle-in.

## 0.7.1 — 2026-10-29

### Removed
- **The spool-level hover peek card.** Pausing on a spool header no longer
  opens the portaled member-list panel (`.spooler-spool-peek`) — the
  redesigned slab shows its roster outright (expand the spool, or use the
  ✎ lead/member navigation and the header's count pip menu), so the peek is
  redundant and its hover lag + pointer bridge were noise. Thread rows keep
  their own hover preview card; the `hoverCard` setting still governs that
  one only. The member-status rollup counts and its tooltip stay on the
  spool header.

## 0.7.0 — 2026-10-29

### Changed
- **The Section display is redesigned** to the approved mock: every entry
  (section header, spool, thread) is an edge-to-edge slab on one shared
  **2px rhythm** — no rounded cards, no boxed panels, no interior gutters;
  children manage their own padding.
- **Tri-tone section color:** the header slab carries the anchor (darkest),
  spool strips mix **58%** over the sidebar, thread slabs **30%** — including
  unspooled threads in the section. The unfiled **Inbox** joins as a
  neutral-gray slab with the same derivation. Attention washes still paint
  over the tones.
- **Section headers read title-left, controls-right:** the left rail shows
  the section's chosen icon and the right group runs unread ·
  count-plus-working pill · collapse chevron **furthest right**. The old
  universal `#` glyph is retired; a section without an icon renders none.
- **Section Settings modal** (context menu `Section settings…` or
  double-click the section title) replaces the Rename/Change-color pair:
  name, color and icon with auto-save — name on a short debounce, color and
  icon the moment they are set — reported in ONE status slot beside Done
  (left-aligned). Cancel discards uncommitted drafts; Done flushes and
  closes.
- **Icons:** a curated builtin grid plus **paste in any emoji/unicode
  character** (single grapheme cluster); styles store in
  `spooler-sidebar:section-style:v2` ("`{color, icon}`" per section) with the
  v1 color map migrated on read. The plugin-settings section editor stays in
  sync through the same event bus.
- **Entry typography:** spool titles drop to weight 500 and are ALWAYS
  italic; thread titles sit a notch lower (450), upright. All-caps section
  headers keep the reviewed styling.
- **Two-row titles:** every section-mode entry title wraps to two rows
  before it ellipsizes, always outranking the detail pills, which now run in
  one wrapping flex grid under the title — pills ellipsize inside their own
  boxes (per-kind max-widths) and the grid re-flows across rows without ever
  overflowing the entry.
- **Order:** unspooled threads float to the top of a section; the spool deck
  rides beneath.
- **Rims:** section and spool header slabs carry a darkened bottom border
  (`color-mix(#000 16%)`); a spool's roster starts flush under it — no
  interior top margin, and the old roster hairlines are gone. All entry
  icons (section, spool 🧵, thread provider) share one horizontal axis; the
  spool's drag grip fades in over the 🧵 mark on hover.

### Removed
- The `--spooler-sec-accent` token (the pip spinner color is theme-fixed
  green today, so the token had no remaining consumer) and
  `--spooler-sec-bg` (superseded by `--spooler-sec-anchor`).
- The section header's inline rename editor (superseded by the modal).

## 0.6.6 — 2026-10-29

### Fixed
- **A spool is named ONCE, at creation — adds can no longer retitle the card.**
  The card name derived live from the lead thread's frontier title, so a lead
  marker that slipped away (a release without persisted election) let the next
  join — whose top stamp out-sorts every existing member — become the effective
  lead; every subsequent add then flipped the card to `Spool: <that thread>`.
  Creation now freezes the derived name (`Spool: <lead>` at that moment, or the
  user's `--title`) into `spoolTitle` on the lead, and nothing derives again:
  later adds, the lead thread's own renames, and lead handovers leave the name
  exactly as it shows. Renaming replaces the frozen value and sticks; clearing a
  rename now re-freezes the currently derived name at that moment (the title
  never returns to live derivation). Spools created before this change keep
  their current behaviour until the first add touching them, which freezes the
  name as shown and — when the lead had slipped away — persists the elected
  lead, so arrival stamps can never re-elect underneath the card.
- **Lead migration persists the promoted member.** When the lead leaves
  (archive, release), the elected next member now gets real `spoolLead`
  metadata along with the migrated title — previously only the title moved,
  leaving a lead-less spool whose effective lead re-elected by join order on
  every later add.
- **Release elects a member that actually stays.** Releasing a lead dropped its
  whole family from the spool, but the election considered only the direct
  member list — a released child could be promoted and take the migrated title
  into the exit. The remaining family is now excluded before electing.
- **`bb spools mv-spool … new` names its spool once too** — same frozen title
  semantics as the sidebar (a `--title` name still wins).

### Changed
- `deriveSpools` exposes `leadElected` (true when the lead was recovered by the
  election fallback rather than read from real `spoolLead` metadata); the add
  path reconciles it into real metadata once, idempotently.

## 0.6.5 — 2026-10-26

### Changed
- **Spool members sit flush with the roster.** Member rows lose the indent
  that set them apart from the card's own threads: the 8px row margin, the
  9px roster inset, the 16px metadata inset, and the tree guides that drew a
  family under a parent. The provider icon now starts in the same column as
  ordinary thread rows, so the threads and their metadata get the width the
  indent was eating. Family children keep their indent and guides.
- **No person glyph on threads.** The little person icon that marked a child
  thread repeated what its indent and guide already said, so it is gone
  everywhere, child rows included.

### Fixed
- **The status cluster no longer overlaps the metadata grid.** WORKING, the
  spinner, and the pips were centered on the whole row, so they landed beside
  the metadata grid's first line and could paint over a chip on it; a long PR
  chip could also spill under them. The cluster now shares the title line
  (aligned on the title's first baseline, so a wrapped title keeps it on line
  one), and the grid is pinned to the text column beneath it.

## 0.6.4 — 2026-10-24

### Fixed
- **Uniform margins around the Inbox.** The Inbox pseudo-section has no
  server sectionId, so it never carried the `spooler-group-bucket` styling:
  its content kept the legacy spool-card margins (4px top / 10px bottom) ON
  TOP of the shared 6px fold gap, while the fold's inline gutter and the
  thread-cluster margin resets applied only to real sections — its spool
  cards sat visibly roomier than the colored sections around it. The Inbox
  now counts as a section bucket for styling (same fold rhythm, same gutter,
  same zero-margin cards), while everything server-section-gated (rename,
  recolor) stays keyed on a real sectionId.

## 0.6.3 — 2026-10-24

### Changed
- **The fixed unfiled bucket is now the Inbox and leads the section list.**
  In section grouping the pseudo-section renders FIRST — above every server
  section, where freshly sent threads land — renamed from "Unfiled" to
  "Inbox" with its own inbox glyph; its group id, drop targets, the `unfiled`
  CLI keyword, and every other behavior are unchanged.

## 0.6.0 — 2026-10-17

### Changed
- **Thread rows redesigned as two columns.** Every row now has a left icon
  column that spans the row's full height and centers its provider icon
  (and the fold/grip chevron with it), beside a content column. The content
  is a title line (title + the right-edge status cluster), then ONE wrapping
  metadata grid: time, project, model + thinking (live threads only),
  section, host, branch, and PR — each an outlined chip with its own
  max-width (default 45%, branch 60%, folded-family summary 100%). Facts
  wrap onto further grid lines instead of stacking different kinds on
  disjointed ones; quiet rows fold only the secondary chips (adaptive
  collapse — time, project, branch, PR stay), and compact density keeps one
  unwrapped grid line.
- **The PR badge shows on every thread that has one**, branch or not — it no
  longer rides the branch line, so a running thread's open PR is on the
  panel even before its environment resolves.

### Fixed
- A spool card whose lead thread is unresolvable (deleted, or filtered out
  of the view) no longer renders a title-less card: the derived title falls
  back to the first member, and an empty base reads "Unnamed spool". The
  spool header's 🧵 icon and grip center across the header height when the
  badges line wraps (two-line titles), and the title button keeps a floor
  (80px, content basis) so crowded badges can never squeeze it to zero.

### Added
- **Section colors.** Right-click a section header (Group By Section) and choose
  **Change color…** to pick from an eleven-color palette (neutrals included,
  plus **No color** to clear). The tint paints the section's drawer and its
  sticky
  header, with black or white text kept for contrast; the palette supplies
  light- and dark-theme variants of every color, detected from the host theme
  at runtime. Colors live in local storage keyed by section — the server's
  section record carries only `{id, name}`. Spool cards and unspooled thread
  cards keep their own neutral panel color inside the tinted drawer.
- **Rename section.** On the same header menu: **Rename section…** opens the
  in-place editor on the title (Enter commits, Escape or empty input reverts)
  and applies through the server section record.
- **Unspooled thread cards.** Inside a section, threads that are not spooled
  now render as cards matching their spool neighbors. Spool members stay flat
  inside their spool card, separated by a subtle divider.

### Changed

- **Section grouping is the default** view and sits first (leftmost) in the
  grouping control; an explicit stored choice still wins.

## 0.5.3 - 2026-10-10

BB 0.46 retired the sidebar navigation slot that Spooler's navigation and rail
were built on. On BB 0.46, 0.5.2 can't load: its bundle registers the removed
slot, so the thread list disappears too. This release keeps the thread list
working and leaves navigation to BB's own rail.

### Removed

- Spooler's navigation above the list, the navigation rail and its labelled
  mode. BB's own rail now holds Home, plugins and your destinations, and
  plugins can no longer replace it. The **Navigation rail** (`railNav`) and
  **Labelled rail** (`wideRail`) settings and the rail's project filter over
  the list go with them.

### Changed

- Requires BB 0.46 or later. On BB 0.44 or 0.45, keep 0.5.2, which still has
  the navigation and rail.

## 0.5.2 - 2026-10-04

### Fixed

- Keep BB's sidebar toggle and the updates chips inside the navigation rail.
  The desktop toggle was offset past the rail to clear the traffic lights,
  and the updates chips wrapped out of the footer column.
- Give the updates chips a taller cell in the narrow rail. The project
  tiles keep their size. The destination list scrolls in a shorter stack
  so the footer can use the height it needs. The same separator that sits
  above the project icons also sits above Show labels and Customize.
- Keep the thread list responsive while agents run. Each sidebar update
  re-rendered every row, even when only one thread had changed. Now only
  the changed row re-renders. The minute clock now refreshes only rows
  whose time label moved.
- Unmount rows in a folded group or family once it finishes closing.
  Folded threads no longer cost rendering work or pull-request lookups.
- Stop the sidebar toggle alignment from 0.5.1 slowing down all of BB.
  Its `body:has()` rules made every DOM change restyle the whole page,
  even with the rail off. That covered each streamed chunk and each
  tooltip or menu opening. The rail now renders its overrides for BB's
  sidebar as `<style>` elements in its own markup, applied only while it
  is mounted. It no longer uses `:has()` and never writes to BB's
  elements. Computed styles are unchanged.
  In a 20,000-element benchmark, a chat update drops from about 6.8ms to
  0.35ms, and a tooltip from about 5.8ms to 2µs.
- Lighten the navigation rail. Its height reserve is now a rule scoped to
  the sidebar rather than a custom property on the page root, which cost
  a full-page restyle on every resize frame. Thread updates no longer re-render its destinations
  and project tiles unless something they show changed. Scroll updates
  for its scroll thumb run once per frame.

## 0.5.1 - 2026-10-04

### Fixed

- Align BB's sidebar toggle with the navigation rail's icon column in narrow,
  labelled and mobile layouts. The override releases when the rail is off
  or the desktop sidebar is collapsed.

## 0.5.0 - 2026-10-04

### Added

- Optional **Navigation rail** (`railNav`, default `false`) beside the Spooler
  thread list on desktop and mobile, retaining the published plugin identity
  and the existing navigation above the list when off.
- Project monogram filters, Home to show every project, desktop tooltips with
  shortcuts and tallies, keyboard traversal, and destination arrangement menus.
- Experimental **Labelled rail** (`wideRail`, default `false`), requiring
  Navigation rail and a recognised host shell. Sidebar expansion derives
  from the rail widths and preserves the thread list's room.
- Scoped host footer and Customize layouts that release on deselection,
  setting changes, Settings, and offcanvas collapse; reduced motion and
  mobile safe-area support.
- Narrow-list status chips wrap instead of hiding accessible labels.
- CSS cascade guards and project-scope persistence/lifecycle regression tests.

### Fixed

- Home clears the project filter without creating a thread; New thread keeps
  BB's original action and does not clear the selected project.
- Turning the rail off restores every project while remembering the filter
  for later; an independently selected list offers its own clear control.
- Project tiles sort by real activity rather than read timestamps, with live
  work ahead of idle projects.
- More focuses its first enabled destination so keyboard traversal works
  immediately, in both navigation layouts.
- Entering a compact viewport clears visible and pending desktop tooltips.

## 0.4.1 - 2026-10-01

### Changed

- Large sidebars do less repeated work: date formatting and family
  traversal are cached, and requests and gesture handlers inside folds
  pause while hidden. Fold state and summaries stay reactive.

### Fixed

- The touch nav lays its icons out as a row across the top instead of a
  tall centered column, so the thread list starts near the top on phones.
  Icons wrap to a second row only when more arrive than fit.
- One-line thread titles no longer collapse to zero width on narrow rows
  with a status badge: the project chip shrinks first behind its ellipsis,
  the title keeps a 40px floor, and the time shrinks with an ellipsis
  instead of sliding under the badge.

## 0.4.0 - 2026-10-01

### Added

- **Swipe actions** (`swipeActions`, default `true`): swipe a thread row left
  or right to act on it, with one finger on a touch screen or two fingers on
  a trackpad (a Mac, or an iPad with a Magic Keyboard). Each side is
  configurable (`swipeRight`, default mark read / unread; `swipeLeft`,
  default archive / unarchive) from: mark read / unread, pin / unpin,
  archive / unarchive, open in split, rename, more actions, delete
  (host-confirmed), or nothing.
  - The row tracks the input, a colored pill grows from the edge with its
    icon growing alongside, and the icon pops when the swipe arms (a third
    of the row by touch, over half by trackpad), with a short haptic tick
    where supported. On release a spring carries the input's speed home, so
    a flick flows into the settle; a swipe that rests before release carries
    no speed. The pill keeps the label of what was done while it closes.
  - Archiving (or unarchiving from the Archived tab) slides the row away and
    folds its space before the host acts; on the All tab the row stays and
    springs back, and so does a thread with replies, whose archive the host
    confirms first.
  - Trackpads report no lift-off, so a trackpad swipe stopped short of
    arming rests open with its action as a button, as in Mail on a Mac:
    click it to act; press elsewhere, scroll or press Escape to close; move
    again to carry on. One row stays open at a time. A swipe keeps following
    after the row slides out from under the cursor, and the momentum tail
    after a release is swallowed.
  - Vertical movement stays a scroll, the host drawer does not react to a
    row swipe, releasing a swipe never opens the thread, and a mouse's
    clicks, drags and Shift+wheel are unaffected. A sideways wheel step of a
    whole notch (a tilt wheel) is left to scroll too: a trackpad eases in
    with small steps, and only that starts a swipe.
  - Opening a row by trackpad closes any other row left open, and Escape
    closes an open row without also clearing the search behind it.

### Fixed

- Jump shortcuts (⌘/Ctrl+1–9) skip rows hidden in a folded family or
  collapsed group, so the numbers follow the rows on screen. A search or
  status filter that forces a fold open numbers its rows again.

## 0.3.0 - 2026-09-30

### Added

- **Two-line titles** (`twoLineTitles`, default `false`): long thread titles,
  including mentions, wrap before truncating. Project chip and time stay
  beside short titles when they fit, or wrap below aligned with the text.
  Applies in both densities. Hover actions move to the row's last line of
  plain text, off a wrapped title and clear of the PR badge. Rows use taller
  offscreen height estimates, and the row-height settings (`defaultDensity`,
  `twoLineTitles`) are remembered per client so the first paint uses them
  before settings finish loading.
- Tests use jsdom storage explicitly so Node 26's native `localStorage`
  does not cause preference and sidebar tests to fail.

## 0.2.1 - 2026-09-29

### Fixed

- Folding groups or families clears hidden selections and keyboard targets,
  and restores focus when the focused row disappears.
- Group status prioritizes failures and input waits over running work, counts
  each descendant, and excludes queued or blocked work from running counts.
- Folded-family status describes only hidden descendants, excluding the parent.
- Mounted rows react to changes in celebration, hover-card and adaptive-collapse
  settings, and reuse unchanged provider records to preserve row memoization.
- Navigation follows BB's live order and visibility hook and delegates saves to
  host actions, removing duplicate preference fetches, races and merge logic.
- Section grip drags move the selected threads together and report partial
  failures. Keyboard section dragging works and exposes its grip to assistive
  technology while project sorting retains its own keyboard behavior.
- Archive shortcuts and bulk actions leave completion feedback to BB, which
  may require confirmation before archiving a family.
- Opening a row menu closes its hover preview and cancels pending previews.
- Time buckets use local calendar boundaries across daylight-saving changes.

## 0.2.0 - 2026-09-29

### Added

- Create sections directly in Spooler's section view with **New section**:
  inline naming, keyboard cancellation, pending-state protection and retryable
  error feedback through BB's section API.

### Changed

- Update to BB 0.44 navigation API: use host sidebar navigation hooks, split
  drag handles, and support dedicated skills panel actions.

### Fixed

- Keyboard shortcuts no longer take over the rest of BB. They stay out of
  text fields, open dialogs and menus and controls outside the list, ignore keys another handler already
  handled or that carry ⌘/Ctrl/Alt, and no longer swallow arrow keys when
  the list is empty. Enter keeps its native behaviour on links and buttons;
  Space folds a focused thread family without taking over nested buttons.
- Arrow navigation moves DOM focus with the highlight, so archive, pin and
  selection shortcuts act on the displayed target rather than a stale row.
- Mark family read includes the selected child and its descendants, not just
  its root and siblings.
- Text and status filters reveal matches inside collapsed groups without
  overwriting saved fold preferences.
- Archived pagination stays available when loaded threads do not match the
  active filters.
- Empty sections remain visible as drag-and-drop destinations, including
  when there are no threads or the current filters match nothing.
- Execution details refresh for new runs and newer activity, including rows
  returning from a filter, without stale requests overwriting the cache.
- Completion celebrations expire despite intervening thread updates and
  overlapping completions; pending timers are cleared on unmount.
- The Pinned smart view now filters to pinned threads instead of just
  resetting the filters, and "Save view" only appears when a filter is active.
- Selection is pruned to rows the list still shows, so bulk actions can no
  longer hit threads a filter has hidden. X toggles selection from the
  keyboard, and dragging a selected row now carries the whole selection.
- Bulk pin, bulk mark-read and the pin shortcut report failures instead of
  announcing success, and pin errors from the row and peek card are shown.
- Saved smart views are validated on load, so a corrupt entry no longer
  crashes the list.
- The filtered-count label no longer includes hidden helper threads.
- The preference migration is retried on the next launch when a key could not
  be moved, instead of being marked done.
- Menus: Home focuses the first item and End the last; the More popover no
  longer uses invalid menu/list roles.
- Renaming a thread is no longer overwritten when its title changes
  underneath you.
- Threads whose parents form a cycle no longer disappear from the list.
- Thread rows skip re-rendering when nothing they show changed, and the
  filter box no longer blocks typing on large lists.
- Removed about 1,600 lines of unused UI code and the unused `zod` and
  `@radix-ui/react-checkbox` dependencies.
- BB now shows the spooler icon for the plugin. `bb.branding.icon` named an icon
  BB's own set does not have, so BB fell back to its default; it now points
  at `assets/icon.svg`.

## 0.1.0 - 2026-09-28

### Added

- Activity-grouped thread list: Today / Yesterday / Previous 7 days / Previous
  30 days / Older, keyed off real activity rather than last-read time, so
  opening a thread never floats it to Today.
- Group by project or by section, with sticky headers, expand/collapse all,
  and drag-to-reorder projects.
- Nested thread families: indent guides, gutter folding, and a folded summary
  that rolls up hidden counts, unread state and the loudest hidden status.
- Attention system that separates working, needs-you, failed and
  finished-unread by icon, status word, wash, accent bar and motion; a
  one-time check pop when a thread finishes.
- Per-row provider icon, model and thinking chips (shown only while a thread
  is in flight), pull-request badges, and click-to-copy branches.
- Hover peek card with the initial goal, branch, PR and a stacked
  context-window meter with an auto-compaction marker.
- Smart views: save the current query, status filter and lifecycle as a named
  one-click preset.
- Status filter chips (all / live / waiting / unread), multi-select with bulk
  archive, pin and mark-read, full keyboard traversal, and comfortable or
  compact density.
- Navigation that follows BB's own server-synced sidebar arrangement, so
  arranging destinations in either surface carries over.
- Six settings: five that turn down the louder visuals, and a default row
  density.
- A one-time migration of preferences from the `codex-sidebar:` era.
