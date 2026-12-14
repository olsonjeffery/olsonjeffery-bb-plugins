# bb-plugin-lrq — Linear Resource Queue

Throttle a stack of threads: park threads into an LRQ (a FIFO bucket), run
only the top of its queue at a time on a designated provider + model, and
let an attached Outcome decide keep / done / failed per thread.

Depends on the **Outcomes** plugin (the Outcome library it polls; its side
effects resolve threads through `bb lrq`); the **Personas** plugin is
optional (a persona binding per LRQ).

A thread's own Outcomes win over the queue's: when a parked thread carries
attached Outcomes (directly, or through its persona) that share a trigger
with the LRQ's Outcome, the LRQ's Outcome yields on that thread — its armed
triggers judge it instead.

## Install

```sh
bb plugin install git:https://github.com/olsonjeffery/olsonjeffery-bb-plugins.git --subdirectory bb-plugin-lrq
```

## Configure

Settings → Installed plugins → **Linear Resource Queue** is the whole UI —
there is no sidebar. Each LRQ card carries its name, color, top-pool size,
provider + model resource, optional persona, the Outcome + poll interval (the
Outcome also runs at turn end, so a thread with no work left is resolved
promptly instead of loop-nudged), and
the live FIFO queue with move-to-top / shift-out per row.

## Use

- Park a thread: the composer's **LRQ dropdown** (always present, opt-in),
  the settings card, or `bb lrq push <threadId> --lrq <lrqId>`.
- Watch the queue: parked threads wear an LRQ chip in the sidebar — with its
  live queue position / top-pool state — and only the top pool runs.
- Resolve from an Outcome: `bb lrq mark <threadId> --resolution done|failed`.
- See which threads judge themselves: `bb lrq overrides <lrqId>`.

See `skills/lrq/SKILL.md` for the full operating contract.

## Develop

```sh
npm install
npm test             # vitest
npm run typecheck    # tsc --noEmit
bb plugin build      # dist bundle before install or release
bb plugin dev        # watch: rebuild and reload on every save
```