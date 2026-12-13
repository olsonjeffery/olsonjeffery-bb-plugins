# Personas for BB

Build a small team of AI personas inside BB.

Each persona has its own name, pool of prompts, model provider, model, and
reasoning level. Create a persona once, give it a clear job, and use it whenever
you need it without repeating the same instructions every time.

Your writing persona can stay focused on clear writing. Your research persona can use a
different model. Your coding persona can use the model and reasoning level that
works best for code.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/front-page-dark.png">
  <img alt="The Personas panel in BB: a rail of personas on the left, and the selected persona's instructions, composer, and chats on the right." src="assets/screenshots/front-page-light.png">
</picture>

<sub>A fleet of personas in the BB sidebar — each with its own instructions, provider, model, and reasoning level.</sub>

## What you get

- Personas for writing, research, coding, planning, reviews, or any repeatable work — each an ordinary BB thread, with BB's composer, attachments, archive, and delete experience intact
- A prompt pool per persona: as many prompts as the job needs (3500 characters each), editable at any time; changes apply to future chats
- A provider, model, and reasoning level chosen per persona, used as the defaults for its chats — you can still change them before sending the first message
- A Floating Note straight into a prompt pool when the Floating Notes plugin is installed and enabled — the entry shows the note's current content, and editing the note later updates every chat that receives it
- A document from a Docs vault the same way — the entry reads the file's current content live (BB's built-in Docs plugin provides the vaults; nothing extra to install)
- A sidebar badge on every chat a persona starts when the Thread Tags plugin is installed: the persona picks one of the plugin's tags (or gets a default built from its own emoji or title), and the Plugin health box offers a one-click **Install This Plugin** button while Thread Tags is missing
- Any number of Outcomes attached to the persona when the Outcomes plugin is installed: every chat the persona starts gets those Outcomes attached, arming their triggers — nothing runs until each Outcome's own trigger definition says it should
- A project connection when a persona needs repository context, and projectless personas for everyday conversations
- A persona button on the New Thread composer: pick a persona for this session from a popup of your published fleet — a persona chip rides along in the draft, and the message you send starts a thread owned by that persona
- A persona button in every thread header showing who the conversation is chatting as — the persona's emoji and name — with a click-through into that persona's settings; on compact viewports it folds into the thread menu
- A Default User Message per persona (max 500 characters) that seeds the New Thread composer when you arm a persona against an empty draft
- A settings-first persona page: selecting a persona in the rail opens its settings directly (everything autosaves); its chat history lives at the bottom of the same page
- A draft-before-publish workflow: set up the prompt pool, provider, and model, then click **Publish** to make the persona available
- A persona rail with each persona's own emoji, name, and avatar color (Auto, or one of six curated colors), plus running-state spinners
- Export to a `personas.json` file and import into another BB: prompts verbatim (live prompts carry their source's content at export time), emoji and color included, and same-named personas import as "Name (NEW-IMPORT)" instead of overwriting anything

## Requirements

- bb `>=0.39.0`
- The [Floating Notes](https://github.com/vburojevic/bb-plugin-floating-notes) plugin, installed and enabled, for note prompts (everything else works without it)
- The [Thread Tags](https://github.com/VladPolet/bb-plugin-thread-tags) plugin, installed and enabled, for sidebar badges on persona chats (everything else works without it — and the settings page can install it for you one-click)
- The Outcomes plugin, installed and enabled, for attaching Outcomes to every chat a persona starts (everything else works without it)

## Install

Install from the BB Community marketplace:

```sh
bb plugin install personas
```

Install directly from this repository:

```sh
bb plugin install git:https://github.com/olsonjeffery/bb-plugin-personas.git
```

## Create your first persona

1. Open **Personas** from the BB sidebar.
2. Click **New persona**.
3. Give the persona a name, pick its icon and color, and add prompts to its prompt pool.
4. Choose its provider, model, and reasoning level.
5. Optionally select a project if the persona should work with a repository.
6. Click **Publish persona** — published personas are chat-ready.
7. Start a chat from any New Thread composer: press the **robot persona
   button**, pick the persona, type your message, and send. Its settings
   stay open in the Personas panel any time.

<img alt="The Set up persona form: name, emoji, prompt pool, provider, model, reasoning level and project, with Publish persona disabled until the required fields are filled." src="assets/screenshots/persona-creation-light.png">

<sub>New personas start as drafts. Publish stays disabled until the persona has a name, a provider, and a model.</sub>

For example, you could create:

| Persona | What it does |
| --- | --- |
| Writing partner | Rewrites messages in clear, natural English |
| Code reviewer | Reviews pull requests using your team's standards |
| Research assistant | Investigates a topic and gives a sourced summary |
| Product thinker | Helps turn rough ideas into product decisions |
| Personal assistant | Handles your everyday planning and notes |

## How personas work

Every persona has its own prompt pool. When you start a chat with that persona,
every prompt in the pool is applied automatically for that conversation.

You can edit a persona at any time. Changes apply to future chats; an active chat
keeps the instructions it started with.

Personas can be connected to a BB project, but they do not need to be. A project
gives the persona access to repository context. A persona without a project is useful
for writing, thinking, planning, and other general conversations.

The provider, model, project, and reasoning level are used as defaults when you
start a chat. You can still change them before sending the first message.

Each persona has its own name, emoji, and color. The icon chooser's palette
(**Auto** plus six curated colors) tints the persona's avatar everywhere it
appears — the sidebar, the editor, and its home. **Auto** keeps the stable tint
derived from the persona's id, which is what personas created before colors
wear.

## The prompt pool

A persona's standing instructions live in its prompt pool. The editor lists every
prompt as an entry — the first 50 characters plus an ellipsis when the text is
longer — with **Edit** and **Remove** buttons beside it. Type a prompt into the
text box (up to 3500 characters) and click **+ Add** to put it in the pool.

The pool is yours to curate: duplicates are allowed, and every entry keeps its
own durable id independent of its display text.

BB caps a persona's per-turn instructions at 4096 characters, so the pool
obeys budgets: each prompt (typed or live) carries at most 3500 characters,
cut at the nearest sentence with an ellipsis marking the trim. When the
pool's joined text exceeds the injection budget, chats still get the whole
persona: the head injects per turn, and the remainder — cut at sentence
boundaries — is delivered to the chat right after it starts as ordinary
messages you can read, so nothing is silently lost. The editor warns on the
spot with the split (pool size, per-turn budget, delivered remainder) so you
can trim the pool to fit entirely in the per-turn injection.

### Attaching a Floating Note

When the Floating Notes plugin is installed and enabled, the **+ Add** button
grows a dropdown arrow whose menu offers **Add Floating Note**: a modal lists
your notes with inline search, and picking one adds a live entry that keeps
the note's durable id — the entry shows the note's **current** content (first
50 characters plus an ellipsis), chats receive the note's current text, and
editing the note later updates the persona automatically. Note entries can't
be edited in the pool — only removed.

### Attaching a Docs vault document

The dropdown's other item, **Add Docs document**, sources prompts from BB's
built-in **Docs** plugin (Settings → Docs vaults): a modal lists every vault
with its Markdown documents — a vault selector appears when you have more
than one — and it is multi-select: click rows to check them, switch vaults or
narrow the search freely (the checks stay), then commit them all with **Add n
documents**; the pool receives one live entry per document, in the order you
checked them. Each entry keeps the vault id and the file's path and reads the
file's **current** content exactly like a note entry reads its note, so
editing a document (by you or by an agent) updates every chat that receives
it. A leading YAML front matter block — file metadata such as ids, tags, or
colors, as note exports synced into vaults carry — is stripped, and the body
is capped at 3500 characters like any typed prompt: only the document body,
within budget, reaches the entry's display and the persona's chats. Docs
entries can't be edited in the pool — only removed.

While neither source plugin is available, the dropdown (and any Add-source
affordance) disappears entirely and **+ Add** stays a plain typed-text
button. Personas already holding live entries keep working: their text falls
back to "[Floating note is unavailable]" or "[Docs file is unavailable]"
until the source returns.

### Sidebar badges via Thread Tags

When the Thread Tags plugin is installed and enabled, a **Thread tag** picker
appears in the persona settings' provider/model grid. Each persona picks one of
the tag set's tags; a persona with no tag (or one whose tag was deleted) gets a
default created for it — its emoji, or its name, on the chip color of its avatar
tint. From then on, every chat started through the persona's pill carries that
badge in the sidebar. The picker shows the badge exactly as the sidebar does.
Pick-write is immediate (no autosave wait), and the picker disappears entirely
while the plugin is missing — the persona's chosen pointer is kept in case the
plugin returns, but nothing is tagged until it's installed again.

While Thread Tags is not installed, the Plugin health box's Thread Tags row —
always visible — offers the **Install This Plugin** button instead.

### Outcomes attached to every chat

When the Outcomes plugin is installed and enabled, the persona settings' provider/model grid carries an **Outcomes** multi-select. Check as many Outcomes as the persona should carry (up to 10); each attached Outcome is listed with a Remove button, and a stored id the Outcomes library no longer knows reads as "unavailable" rather than disappearing silently. From then on, every chat started through the persona's pill gets each chosen Outcome **attached** — which arms that Outcome's triggers on the thread. Nothing runs immediately: an Outcome fires only when its own trigger definition says it should (per the Outcomes plugin's trigger system and its auto-triggers setting). An Outcome that was deleted or disabled since it was chosen is skipped for that thread — and only for that one; the rest still attach. While the Outcomes plugin is missing, the control disables itself and new threads simply bind without any attachment. Outcomes live in
[olsonjeffery/bb-plugin-outcomes](https://github.com/olsonjeffery/olsonjeffery-bb-plugins).

### The persona chip and its settings-first page

The persona chat flow lives on the **New Thread composer's persona button**
(robot icon; hover: "Select persona for this session"). Choosing a persona
from the popup inserts or replaces **one persona chip** — an @-mention pill
wearing the persona's emoji and name — into the draft; choosing **No persona**
(or deleting the chip) disarms. The chip is the whole state: it
survives reloads, it replaces a previous choice, and your text is never
rewritten. Arming a persona on an otherwise-empty draft seeds its Default
User Message after the chip.

Send like always. The chip rides with the message; on its first dispatch, the
server binds the new thread to the chip's persona (the same mapping the
prompt-pool injection was always written from) and the thread becomes an
ordinary persona chat — every turn gets the pool injected, exactly as
composer-started chats always did. The persona picker also answers the
ordinary @-mention menu, so typing can reach the same chips.

Choosing a persona in the **Personas rail** opens its **settings** directly —
name, icon, color, pool, provider, model, reasoning level, project, and the
Default User Message, all autosaving as typed. There is no Done button; the
persona's chat history is listed at the bottom of the same page.

### The Default User Message

Each persona also has a **Default user message** (max 500 characters, noted
right on the field) — the seed the New Thread composer receives when you arm
a persona against an empty draft. **Empty or whitespace-only means none
provided** — nothing is injected. Your typed text always wins: seeding
happens only when the draft holds nothing but the chip.

New personas start as drafts. This gives you space to set up their prompt pool,
provider, and model before using them.

Once published, the persona is ready to use from the Personas sidebar.

## Chats stay in BB

Persona chats are normal BB threads. You can open them, archive them, delete them,
and find them in the sidebar like any other BB conversation.

Deleting a persona does not delete its existing chats. Those chats stay available,
but they no longer receive that persona's instructions.

## Settings

**Settings → Installed plugins → Personas** includes a **Plugin health**
section with two things:

- **Install source** — where this Personas install came from. A local path
  checkout shows as an **in-progress build**; a git, npm, or catalog install
  shows its managed source, so you can tell an official install from one you
  are developing.
- **Floating Notes** — a green check when it is installed and enabled, a red X
  when it is not. While it is missing, the row links to its plugin page
  ([vburojevic/bb-plugin-floating-notes](https://github.com/vburojevic/bb-plugin-floating-notes)).
- **Thread Tags** — the same install/status readout for
  [VladPolet's Thread Tags](https://github.com/VladPolet/bb-plugin-thread-tags),
  which badges every chat a persona starts. While the plugin is missing the
  row carries a one-click **Install This Plugin** button that installs it
  in place — no plugin-page detour — and then re-checks the status row.
- **Docs** — the same readout for BB's built-in Docs plugin, the source of
  the Add-Docs-document picker. It ships with BB, so the row has no install
  link: a red X means Docs is disabled, and re-enabling it in settings turns
  the picker back on.

The rows read the installed-plugin list fresh on every visit, so installing,
enabling, or disabling a plugin is reflected the next time the page opens.

## Development

```sh
bb plugin install .
bb plugin dev
bb plugin logs personas -f

npm test
npm run typecheck
```

## License

MIT
