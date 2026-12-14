# bb-plugin-lrq — Linear Resource Queue

Throttle a stack of threads: park threads into an LRQ (a FIFO bucket), run
only the top of its queue at a time on a designated provider + model, and
let an attached Outcome decide keep / done / failed per thread. A parked
thread can be **blocked** (inactive — set aside pending user activity); it
stays parked but holds no top-pool slot, is inert (no Outcome evaluates it
until the user acts), and the user's next message returns it to the back of
the queue.

Depends on the **Outcomes** plugin (the LRQ attaches its Outcome to the
threads in its top pool — strictly; queued threads carry none — so the
Outcome's own triggers judge them; its side effects resolve threads through
`bb lrq`); the **Personas** plugin is optional (a persona binding per LRQ).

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