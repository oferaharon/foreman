# The panel

Every session feature, in reference detail: where the roster comes from, what the rail
does, and how each of Claude Code's own screens is read and answered from a browser.

[README](../README.md) · **The panel** · [The team](team.md) · [Running it](running.md)

## How it works

Three sources, each doing what it's good at:

| Source | Gives us |
| --- | --- |
| `tmux list-panes -a` | the session roster, and the channel to type into |
| `~/.claude/projects/**/*.jsonl` | the message history, already structured |
| Claude Code hooks | live status, and which transcript a pane is writing |

The transcripts are the important part: Claude Code writes typed JSON, so the panel
renders real messages with tool calls folded into one-line chips — no terminal
scraping, no PTY emulation.

![The same panel on an ordinary session: a rail with a Needs you group holding one session
stopped on a permission prompt, then two project headings — one session working, one idle —
and the idle one's conversation open beside it, three questions and their answers with Bash
calls folded into one-line chips.](images/sessions.png)

### Status

Four states. Three come from hook events: **working** (`UserPromptSubmit`,
`PreToolUse`), **idle** (`Stop`), **needs-decision** (`PermissionRequest`, permission
`Notification`). The fourth, **dialog**, can only be read off the pane — see below.

Only sessions with a live tmux pane appear at all. A transcript whose terminal has closed
is history, and the panel is not a history browser: those used to sit in the inbox with an
unread badge nobody could clear. Read one back with `claude --resume`.

The word Claude Code is currently showing for itself — *Schlepping*, *Orchestrating* — sits
next to the mode picker under the composer, with three dots that actually tick. It used to
live in the header, a whole screen from the box you type into, and the one thing it tells
you is whether typing now means waiting.

The `/hook` endpoint parses the body whatever content-type it arrives under. Claude Code's
hook is a `curl --data-binary @-` with none set, which curl labels form-urlencoded — and a
strict JSON parser drops it, `session_id` and all. That is worth knowing because it is what
happened here for months: hooks fired correctly, the panel discarded every one of them, and
it kept working anyway on pane scraping, so nothing ever looked broken except a binding
that was never as certain as it could have been.

A session that has not called the hook yet — one that has said nothing since it was
registered — is read off the pane instead: the panel scrapes `capture-pane` for the same
cues a person would, the spinner line with its live timer, the permission box, and the
footer's model and context percentage. No restart is needed to graduate. Claude Code
re-reads its hook config while running, so a session picks the hook up the next time you
speak to it, whenever it was started.

### Background work

A session can finish its turn — composer drawn, the row honestly **idle** — while
subagents, background shells or monitors it started go on running. The terminal says so
in two places, and the panel reads both: the mode line (`⏵⏵ auto mode on · 5 shells,
2 monitors`) and a list of agents Claude Code draws *under* the composer (`⏺ main`, up to
five `◯` rows, then `↓ N more`).

The rail row gets a **second dot**, amber and pulsing, under the status dot, in the cell the
binding padlock uses — the dot wins that cell while work is running and the padlock comes
back when it ends. It costs no height. The composer gets one quiet line, top left, in the
terminal's own words: `BACKGROUND  5 agents, 5 shells, 2 monitors`. Neither ever raises a
notification: nothing is waiting on you, and typing goes straight in. No phone change.

Three things about the reading, each measured. `← 1 agent`, on every mode line of every
session, is a navigation hint and is never read as a count. A box hides the mode line, and
the counts are then **dropped** rather than remembered — background work can end behind a
box, and a remembered count would be a row pulsing forever behind a prompt. And the agent
list under the composer used to break the parser outright: at five agents (four at 80
columns, where the footer's `/rc` slot can wrap onto a line of its own) the panel lost the
composer, called the session a `dialog` and queued every message sent to it. It is now
stripped before anything else reads the pane — see the trap in `docs/traps/pane-parsers.md`.

**The line unfolds into a list of the session's subagents** (the maintainer's design,
approved 2026-11-11). A `▾` after the words opens it: one row per running agent — its
description, its type, and the terminal's own running time and tokens — then a folded
**Earlier (N) ▸** of the agents that finished, each with when it started and when it was
last active, in `/tasks`'s own phrasing. A row jumps to that agent's Agent call in the
conversation, loading earlier pages until it is in. With nothing running but agents that ran
earlier, the line stays and says `nothing running · N earlier`; with neither, it is not
drawn. The rail dot's tooltip names the running agents. Desktop only, and **the panel never
opens `/tasks`** — that would be typing into the session.

Where it comes from, and the one choice it forced. Running rows are the list under the
composer, now kept rather than counted; earlier ones are the transcript's Agent calls and the
task notices that end them (`server/agents.js`, one whole-file pass). The roster carries the
running agents' **names only** (`background.running`): the elapsed time and tokens move every
poll, and the roster is broadcast on a diff, so those stay beside it on the server and reach a
browser through `GET /api/sessions/:id/agents`, which the line asks once on open, when an
agent starts or stops, and every three seconds only while it is unfolded with something
running. None of it is in `composerSig`, and a tick patches the numbers into the rows already
drawn rather than rebuilding them.

The join between a row and its call is the title — except that the title is sometimes a
progress summary written nowhere on disk, and then it is the notice's `<usage>` totals, which
equal the row's numbers. A row nothing fits is listed with nowhere to jump, and any run that
*might* be it stays out of "earlier": a running agent filed as finished is the one mistake the
list is built not to make. The trap file has the measurement.

### Rate-limit gauges

Two thin bars for a subscription account's own usage: a five-hour window that refills
through the day, and a seven-day one behind it. Neither exists until `npm run
install-statusline` has run once (see [Running it](running.md#the-status-line-wrapper)),
and neither exists at all for an API-key account — Claude Code never hands that kind of
session a `rate_limits` block to show.

**Colour is the number and nothing else:** green under 50% used, amber from 50% to 74%,
red from 75% up. A bar and its percentage share one `currentColor`, so a row can't read
amber in its text and neutral in its fill.

A reset reads as a countdown inside a day — `2h 53m`, or `45m` under an hour with nothing
to separate — and as a weekday plus the hour beyond it, `Mon 5PM`. The desktop puts the
local clock time after a countdown, `1h 44m (14:30)`; the weekday form already says when. The
phone's five-hour bar shows only that clock time, `23:10`, because a countdown glanced at
once an hour never reads as anything but "still running out."

A reading older than fifteen minutes draws dim, its own age printed underneath — `as of
12m ago` — because the feed only moves when some session on the machine takes a turn: a
quiet bench can sit on a real number for hours with nothing wrong. No record at all draws
nothing at all, never a zero and never a placeholder — a bar at 0% would be a claim about a
quota nobody has actually measured yet.

Placement differs by client. On the desktop the bars sit in the rail head, visible
whenever there's a record to show. On the phone they live in the shell header **on the
home (leads) screen only** — tapping them opens the reset times and the reading's age
underneath; the lead screen draws its own header with no room budgeted for a number that
reads the same everywhere, so a phone that wants it is one tap back.

**Two gaps, both accepted rather than chased.** Right after a five-hour window's own reset
passes, the old reading disappears — correctly, the same instant client-side as it would
server-side — and the bar stays empty until the next status-line render actually carries a
fresh one, which can be up to a minute away if every session on the machine is idle. And
right after a panel restart the persisted record comes back immediately, so an ordinary
restart never blanks a live gauge — but the store only flushes to disk every two seconds,
so a hard kill inside that window can lose the very latest reading, and a genuinely fresh
install with no file yet shows nothing until the first payload arrives.

**Two accounts, two sets of bars.** With a second account signed in, each account gets
its own pair, and a pair's numbers come only from its own account's sessions — see
[Usage gauges per account](#usage-gauges-per-account).

**There is deliberately no notification for a gauge crossing into red.**
[Notifications](#notifications) covers a session waiting on you — a prompt, a question, a
plan, the trust gate — and stops there on purpose. A rate limit is an account-wide fact,
not a session blocked on a human, and nothing here would tell you which session to go
answer anyway. If red is worth chasing, that's what the bar is for.

### Unread and what needs you

Each session carries a read watermark — an ISO timestamp, stored server-side in
`~/.foreman/read.json` so closing the tab doesn't resurrect a hundred unread
messages and two windows agree.

Unread counts **assistant replies only**, not tool calls. In a session with 1,700 Bash
calls and a dozen replies, "12 unread" is the useful number.

**Nothing moves because it wants you.** A session blocked on a permission prompt, one of
Claude's own questions, a plan or the trust gate — or one that replied while you weren't
looking — stays exactly where it lives: its folder, its group, the pinned group, or its place
in `recent`. It says so with a **stripe down its own left edge**: **red** when it is blocked
asking something, the **accent** (the unread badge's colour) when it only has a reply you
haven't read. Blocked wins when it is both. The stripe sits on top of the dot and the badge
rather than replacing them, and it is a short rounded tab rather than more edge, so it reads
apart from a group's spine and from the selected row's marker. A session that's still
`working` is held back — it hasn't finished talking yet — and a worker its lead is handling
gets no stripe until its stuck timer fires.

There used to be a **Needs you** section at the top that rows moved into; it went on
2026-11-09, because sessions moving all the time was the problem. The rail now orders rows
by what moved last and nothing else.

A **folded group** says what it is holding on its second line, and when something inside
wants you that comes first: `2 need you · 1 working · newest 4m`, red when any of them is
blocked, nested workers counted on the same rule. Without the old section to pull those rows
out first, that clause is the only thing standing in for them while the group is folded.

**The count on the brand line**, right of `Foreman`, is how many sessions want you — red when
any is blocked, the accent when every one only holds a reply, and gone at zero. Each click
opens the next one after the session you have open, in the order the rail draws them,
wrapping round at the bottom, and scrolls its row into view. `⇧⇥` is the same walk from the
keyboard. A row behind a **folded group** is opened with the group left folded — the
header scrolls into view instead, and the fold, which is shared between your windows, is
never written. While the rail is **filtered** to a group or a room, the count and the walk
cover what the filter shows; the ones it hides are the clear-filter toggle's own count, and
the jump count's tooltip says how many.

![The whole rail: a pinned session on the accent, then a Needs you group holding one
session stopped on a permission prompt and one carrying two unread replies, then an open
group wearing its own colour as a spine — a two-session folder heading with its count, a
folded single-session row reading as a path and a leaf, and the selected row at full hue —
then a collapsed group showing its dot and summary line, working sessions and tasks
counted together, and a folded single-session row standing on its own at the
foot.](images/rail-inbox.png)

Workers nested under a lead are the one list here that isn't recency: they sit in the order
they were **dispatched**, newest on top, and stay there — speak to one and its row doesn't
move, because a team is read as a block and a worker should be where it was the last time
you looked.

The badge clears only when the newest message is genuinely on screen; scrolling back
through history is reading the past, not catching up.

> Replies are accumulated across polls rather than recounted from each probe. `probe`
> only samples a file's head and tail, so a long burst of tool calls pushes earlier
> replies out of the window — recomputing from it alone would silently reset unread to
> zero. Caveat: a server restart clears the accumulator, so replies that landed while
> it was down may undercount until the session speaks again.

### Pinned sessions

The rail sorts itself, which is right for triage and wrong for the session you are
actually working in — it slides down the moment two others so much as blink. The star at
the right of a rail row (or `pin` in a pane header) nails it to a **Pinned** group above
everything else.

**The pinned group is in the order you put it in.** A new pin goes to the bottom, so adding
a second never moves the first. To rearrange, drag a pinned row by the grip on its left
edge — the six dots, drawn on pinned rows only — and a line shows where it will land; drop
it and the order is saved. A pinned lead moves with the workers nested under it, dimmed
together while you hold it. Escape, or letting go anywhere outside the pinned group, puts
everything back as it was. With the grip focused, `↑` / `↓` move the row one place. The rail
does not repaint while you are holding a row, so a session changing state mid-drag never
pulls it out from under the cursor; it catches up the moment you let go. And if the pinned
set changed while you were dragging — something pinned or unpinned from another window —
nothing is reordered and a toast says so. A pinned sleeper is part of the group and moves the
same way (see *Hibernation*).

Pinned rows still carry their own badges and stripe — unread counts, `asking`, queued
messages, the red or accent edge — so a pinned session that wants you says so where you
already are, rather than jumping to a different part of the rail to say it.

Pins are stored server-side in `~/.foreman/pins.json`, keyed by **pane** rather than
session id: `/clear` mints a new session id, and a pin that quietly fell off when you
cleared a conversation would be worse than no pin at all. A pane that closes takes its pin
with it, and — as with the queue — a pane id handed out again by a new tmux server does
not inherit the old one. The order lives in the same file (an `order` on each pin);
`POST /api/pins/order` writes it, and refuses any list that is not exactly the pins that
exist, rearranged.

Every change to who is pinned, or in what order, is one line in the panel's log under the
prefix `pin:` — the time, what happened (`pinned`, `unpinned`, `dropped`, `replaced-stale`,
`reordered`, plus `slept` / `woke` for a pinned sleeper), the pane id and session name, and
which path did it. A pin that went missing is `grep 'pin:' ~/Library/Logs/foreman.log`.

### Starting a session

`+ new` in the rail head opens a small dialog with four things: an optional **label**, a
never-sticky **skip all permission prompts** opt-in, **open a Terminal window** (ticked by
default), and **team lead**, which starts a coordinator rather than an ordinary session
(see [The team](team.md#the-team)). Then it hands off to the real macOS folder chooser, whose own
button commits.

Unticking **open a Terminal window** starts the session detached: it runs in tmux, the panel talks to
it exactly as it does to any other, and there is nothing on the desktop to look at. The
window can be opened later from the session header — see below.

`server/launch.js` is a port of another launcher's session creation, not a second opinion
about how sessions should be made: same `<prefix><folder>-<label>` naming (blank label
auto-numbers; a taken one takes `-2`), same
`tmux new-session -d … /bin/zsh -ilc "claude"` — the `-ilc` and the bare word `claude` are
what source `~/.zshrc` and let its `claude()` wrapper add `--name` — same
`remain-on-exit` guard while it boots, same `mouse on` and prefix-guarded pbcopy
binding, and the same Terminal window attached at the end.

**What model it starts on.** Every session the panel starts — from `+ new`, `⧉`, a
restore, relaunch all, a restart from the bin, and a team lead — is launched with
`--model <id>`, the **launch model** in the settings box (the gear in the rail head),
**Opus 5.6** unless you pick another. It is the panel's own choice rather than Claude Code's
default because that default moves, and because a session resumed with its conversation
otherwise comes back on whatever model it was last answering on, whatever
`~/.claude/settings.json` says (measured; see
[the trap](traps/launch.md#a-resume-comes-back-on-the-transcripts-model)). The picker draws
the same list as the team panel's worker model and takes effect at the next launch, no
restart; a session already running keeps its model. Workers are the one exception: they
start on the model their lead picked for the task, or the team's worker model.

If claude dies on startup the pane is captured, quoted back to you, and killed, rather
than leaving a Terminal window attached to a corpse. A brand-new folder will open on
Claude Code's own folder-trust gate — answer it in the Terminal window that just opened, or
in the panel: the session's card shows the folder in full and what answering grants, with
**Yes, I trust this folder** and **No, exit** as the two rows. The Yes asks twice.

**Duplicating one.** Hover a rail row and there's a `⧉` under its pin: another session in
the same folder, no dialog and no chooser, opened as soon as it's up. Everything `+ new`
would ask you for is already on the row you pressed.

It's named after the one you duplicated — `alpha-main` gives `alpha-main-2`, then `-3` —
rather than auto-numbered, which would produce an unrelated `alpha-1`. The folder is the
pane's launch directory, so a copy lands under the same rail heading, and in the same
group, as its original even if that session has since changed directory.

A duplicate of a **bypass** session also bypasses. A copy that quietly asked for
permission where its original didn't would be worse than no button, so it inherits — and
the `⧉` turns the same red as the badge, saying so before you press it.

**Closing one.** The bin under the duplicate sends `/exit` — Claude Code ends, the shell
it was launched under goes with it, tmux drops the session, and the row leaves the rail.
The transcript stays on disk; `claude --resume` reads one back.

It is the only control in the rail that can't be undone, so it is the only one behind a
confirmation — and that dialog names the session, its folder, its tmux name, and says
outright when the session is mid-task, because a working row and an idle one look the same
in a list of fourteen. Cancel holds the focus, not the button that ends things.

It refuses while anything owns the pane: a permission box, a question, a plan approval, a
picker, or the startup trust gate would take `/exit` as six characters typed *into
themselves*. `interrupt` — the button above the composer's box — is the way out of those
first.

**Restarting one.** The same box also restarts the session, for "I changed a setting and
this one needs to pick it up" — the single-row version of [relaunch all](#relaunch-all).
No new button on the row, whose action column is full: when a restart is possible the box
reads *Close or restart this session?* and offers two more choices above `close it`, each
with a sentence saying what it does:

- **restart, keep the conversation** — it comes back remembering what was said
  (`claude --resume`, the same transcript file, so the row and its history stay put). Off,
  and saying why, for a session the panel never bound to a transcript.
- **restart fresh** — it comes back with an empty conversation.

Either way it comes back in the same folder (the pane's, never where the conversation
wandered to), under the same tmux name, with its bypass and its pin — in its old place in
the pinned group — and on today's flags —
a lead through the lead launcher with today's brief, tools and settings, anything else with
the standalone ones. A pane that was showing it follows it to the restarted session. The
answer is in the box or a toast: restarted and whether it remembers, left running and why,
or — the one outcome where the session is gone — closed and not started again, said in as
many words.

What it will not do, all checked by the server (`relaunchOne` in `snapshot.js`) as well as
the box:

- **A worker.** Its box stays exactly as it was, close and cancel; a worker can't be put
  back, and the endpoint refuses one too.
- **A name it couldn't give back.** A session the panel never named (no prefix) would come
  back as a different session, so the box says so instead of offering.
- **A session holding something** — the same test as closing, re-read at the press. It
  says what is on screen and leaves it alone.

Unlike relaunch all it is **not** refused while workers are running: restarting a lead
mid-team is exactly when a lead's settings have changed. It shares relaunch all's and
restore's lock, so none of the three can run over another.

That button is the only way a human reaches the interrupt, but not the only way it is
reached: a team lead has `worker_interrupt`, which hits the same endpoint for one of its
own workers and optionally types a message straight after. It ends a turn and never a
session — see [the team's docs](team.md#stuck-silent-looping).

### Groups

The rail's folder headings are derived — one per `basename(cwd)`, and it has no idea
which four of them are one product and which three you last touched in March. Groups are
where you say so.

Hover a folder heading and click its `▾`: pick an existing group, type a name to make a
new one, or `Ungroup`. The heading moves under that group, indented, and the group header
folds the whole block away when you click it. A group's header also carries a permanent
`+`, faint until you hover it: pick a folder from the list and it moves here, which is the
same move in reverse — reachable from the group when you know the group and not which
folder you're after. The list is everything the browser already knows about, a folder
already filed elsewhere included (with a hint saying which group it's leaving), because a
folder lives in exactly one group and moving it out of another is what a pick there does.

A group holds **folders**, not sessions, because sessions rotate with every `/clear` and
folders don't. A folder lives in exactly one group, so nothing is ever drawn twice.

**Every group you make wears a colour**, assigned automatically the moment you make it and
changeable any time after from the `⋯` menu's row of swatches — the same menu that renames
and deletes. It shows as a spine: a bar down the left edge of the group's header, every
folder heading filed under it, and every row under those, nested workers included, so you
read which group a row belongs to off the edge of the rail without reading a word. The
**selected row** inside a group takes that colour at full strength, brighter than the
spine running past it — that's the one row in the group you're actually looking at.
Pinned rows and folders you haven't grouped carry no colour at all; their marker is the
plain accent it's always been.

A folder holding exactly one session doesn't get a heading of its own any more — the
folder's name becomes the start of the row's own name instead, `alpha ▾ / main`, with the
`▾` riding the path where the heading's menu used to live. A folder of two or more keeps
its heading, now printing how many rows are under it (`beta · 3`). The fold has one honest
limit: it only fires when the row's title actually begins with its folder's name, which is
true for anything this panel launched but not guaranteed for a session some other launcher
started — those can carry a `<repo>-<branch>` title with nothing folder-shaped about it,
and they keep their heading rather than have the panel invent a path that isn't real.

Collapsing hides everything inside, the sessions that want you included — nothing pulls
them out any more — so a folded group grows a line saying what it is holding, and what
wants you comes first: `1 needs you · 2 working · newest 4m · 3 tasks`, the first clause red
when something inside is blocked, plus the same pulsing dot its rows carry when something
is **working**. All of it counts nested workers as well as the folders you can see. That's worth saying plainly, because it's a different set from the number on
the header one line up — the header's own `· N` still counts top-level rows only, the way
it always has, so a lead with three workers reads `· 1` on its heading and its collapsed
group's summary line can still say `3 working`. Two numbers, two questions, one line
apart.

Group headings are the one label in the rail you *wrote* — the folder headings under them
are derived — and they're the only thing that folds a block of sessions out of sight, so
they carry more weight than everything under them: larger, brighter, and fenced off above.
A rail of nine folders should read as five things.

**`recent`** — a sort icon, off at the right of the rail head, no label on it any more —
drops all of it — groups and folder
headings both — for one list ordered by what moved last. For the morning where you know
which session you want but not which of nine folders it lives in, the filing is three
extra reads.

**Pinned** survives the switch, because it is not a group you made — it is a promise about
where a row will be. A rule separates it from the list. Rows that want you keep their
stripes and their places in the list. The setting lives in the browser rather than on
the server — unlike a group's collapse state, which is a fact about your filing and should
follow you between windows, this is a fact about the window you're in, and a phone and a
desktop want different answers.

**The funnel** at the right end of every group header narrows the rail to that group, and
the one at the right end of every room row in the rooms band narrows it to that room's
members. One filter at a time across both kinds — pressing a funnel on another group or room
moves the filter there, pressing it again on the same one lets go. While it holds, **everything outside the group is hidden, Pinned
included**: a pinned row filed in that group still shows under Pinned, a session that wants
you shows where it lives with its stripe, and nothing from any other group or ungrouped
folder does. The
group itself is drawn open even if you had folded it; its collapse is not touched, and its
caret does nothing until the filter is cleared. A filter set in the grouped rail also cuts
the `recent` list down to the group's rows.

A **room's** filter keeps its members and nothing else — resolved exactly as the room's own
member strip resolves them, by tmux session name first, so a session that happens to share a
member's folder or a member's old pane is not let in. A member that is asleep stays, greyed,
where it sleeps. Members keep their usual places: a pinned member under Pinned, the rest
under their own group and folder headings, every group that holds
one drawn open for the filter's duration and none of their funnels lit. A member lead keeps
its nested workers, as it does under a group filter. The rooms band itself is never
filtered — it is where you switch rooms or let go — and the room's funnel stays lit in the
accent while it holds. A room with nobody left on the rail, live or asleep, offers a dimmed
funnel that does nothing, and an archived room offers none. The header of an open room pane
wears the same funnel, second in its button cluster after the fold: one toggle, painted from the
same stored value, so pressing either lights both, and an archived room's header draws none.

A **crossed-out funnel** appears in the rail head, just left of `recent`, only while a filter
holds, and its hover names what is filtered — `the group Tools`, `the room alpha-beta`;
pressing it hands back exactly the rail you had — folds, `recent`, scroll position.
It carries a small red count of the sessions the filter is hiding that want you (the ones
that would wear a stripe, pinned ones included), so nothing waits on you silently; no
count when nothing does. The brand line's jump count is the other half: it counts and walks
only what the filter shows. It is a single icon and an out-of-flow badge because the head has
no room for a word: at the default rail width it fits on one line with 5px to spare.

Pinned rows can still be reordered while filtered, by drag or arrow keys: the drawn pins move
among the places they already hold, and the hidden ones stay exactly where they were — the
order written is always the whole order. The filter is per browser, like `recent`, survives
a reload, and lets go on its own when its group is deleted, its room is archived, or it has
nothing left to draw. It
is drawing and nothing else: the roster, notifications, the queue and the server never hear
of it. Desktop only. The rules are `web/rail-filter.js`.

An **open** group is tinted end to end — heading, folder headings and rows together — so
the block reads as one thing rather than a heading followed by some rows that happen to
be indented. Collapsed groups stay flat, which makes the tint itself say "this one is
open". Rows inside still darken under the cursor: the tint is a mix off the ink colour
rather than the sunk grey hover already uses, so both work in either theme.

Groups live in `~/.foreman/groups.json`, colour and collapse state both, so two windows
agree and a reload doesn't reopen everything you just tidied away or repaint it in a
different colour. A group whose folders have nothing running is still drawn — dimmed,
`· 0` — rather than vanishing into something you can't rename or delete.

### Snapshot and restore

A dozen sessions across nine folders is twenty minutes of `+ new` to rebuild after a
reboot. `snapshot` in the rail head saves the set you have open, and puts it back.

The dialog shows when the snapshot was taken, how many sessions are in it, and how far the
bench has drifted from it — *2 running now aren't saved · 1 saved isn't running* — with
the sessions themselves listed under it, *Running, not saved* and *Saved, not running*, each
by name and folder (the folder from the saved entry for the one, the live pane for the
other); a long list scrolls inside its own short box rather than pushing the buttons off
screen. The
button itself wears a dot whenever that line would say anything, because a snapshot you
saved once and forgot is worth noticing the day before the reboot rather than the morning
after. `save now` replaces it; there is one slot.

Under that status the box reads by purpose, in two labelled sections and a footer that only
closes (nothing in this view is pending, so it says `close`, not `cancel`). **Bench** holds
`save now` and `restore…`, with the line about what a restore brings back — fresh, same
folders, names and groups, anything already running or asleep left alone — beside them rather than
above every button. **Restart** holds `relaunch all…` alone, under its own rule, in the red
outline the bin's `close it` wears, because it is the one control in the box that ends
sessions, with its one-line why next to it. At most one bench button is primary, and which
follows the facts (`snapshotPrimary` in `web/snapshot-drift.js`): `restore…` when something
is saved and either nothing is running or a saved session isn't — it wins whenever both
could, since after a reboot a `save now` would replace the bench with an empty one —
`save now` when nothing is saved yet or running sessions are missing from the save, and
neither when the save matches what's running. `restore…` stays off while nothing is saved.
The box scrolls once it is taller than the window, rather than clipping its footer.

`restore…` shows exactly what it is about to start before it starts anything, with
anything already running or asleep greyed out and marked, and each row ticks over —
*started*, *failed*, *already running*, *asleep* — as the sessions come up one at a time.
A sleeper is never started by a restore (only Wake does that, and it brings the conversation
back), so it isn't in the button's count (`restorePlan` in `web/snapshot-drift.js`); a line
under the list says how many are asleep and, when the rail's awake-only toggle is hiding
them, that they are still there. With nothing left to start the button says so and stays off. A folder renamed
since the save fails on its own line and doesn't take the others with it. **Open a Terminal
window for each** starts unticked, so they run in tmux only; tick it for a window each, or
open one later from a session's header button.

A snapshot holds each session's launch folder, its label, and whether it was started with
permissions skipped. What it deliberately doesn't hold:

- **Groups**, because `groups.json` is keyed by folder and never pruned. The shelves are
  still there after a reboot, waiting for sessions to reappear in those folders — a copy
  in the snapshot would be a second source of truth for the one part of this that already
  survives on its own.
- **The queue**, because its entries are messages written for a conversation that no
  longer exists. Sessions come back **fresh** — same folders, same names, no history.
  Reading a conversation back is `claude --resume`'s job.

Pins do come back: they're pane-keyed with a tmux-birthday guard, so every one of them
dies at reboot by design, and re-pinning is what makes the restored rail look like the one
you saved — **in the order you saved it**, matched by session name, since the new panes'
ids say nothing about where the old ones were. A pin the restore did not make (a session
that was already running) is never moved; a restored one goes back beside its saved
neighbours.

It lives in `~/.foreman/snapshot.json`. Restoring twice is harmless — a name that is
already up is skipped rather than started, so nothing acquires a `-2`.

### Relaunch all

Update Claude Code, or change a global setting that only takes effect at launch, and every
session already running is on the old one. `relaunch all…`, in the same Snapshot box,
closes each of them with `/exit` and starts it again — same folders, same names, same
groups, same pins, in the same order.

It asks which kind, and neither is a default:

- **relaunch, keep history** — each session comes back with its own conversation, via
  `claude --resume`. It continues the *same* transcript file, so the rail row, its history
  and its place don't move; a lead comes back as a lead, with today's brief and tools, and
  yesterday's context. A pane the panel never bound to a transcript has no history to come
  back with, and the list says *no history* against it beforehand rather than surprising
  you afterwards. Each comes back on the **launch model**, not on the one it was using —
  without that, a resume brings back the transcript's last model.
- **relaunch fresh** — new conversations, the same thing `restore…` does.

It is deliberately fussy about what it will touch:

- **Not while a worker is running.** It refuses and names them. A worker can't be put back
  — it would get no brief, no `foreman` tools, and half the time its worktree has been swept —
  so the honest answer is to close the tasks first.
- **A session holding something is left alone.** A permission prompt, a plan box, a
  question, a picker, the startup trust gate: the pane is re-read at the moment of the
  press, and anything holding one keeps running and is marked *left alone* with the reason
  on hover. Half-relaunching the machine quietly would be worse than not starting.
- **Everything is reported.** How many came back, how many with their history, what was
  skipped and why, what failed and why.

Sessions are closed first and then started one at a time, so there is a stretch in the
middle where the bench is down; the box stays open and each row shows where it has got to.
The saved snapshot is not touched — this reads the roster as it is right now, so pressing
it never spends the bench you saved.

For one session, the bin's box does the same thing — see *Restarting one* above.

### Hibernation

Every Claude Code session holds a few hundred MB of memory even when nobody has spoken to it
for hours. Hibernation closes a session that has sat idle longer than a time you choose, and
keeps its row on the rail, greyed, exactly where it was. Pressing **Wake** starts it again in
the same folder, under the same name, continuing the same conversation.

**It is off until you turn it on.** The setting is in the settings box, beside the launch
model: *off*, *30 min*, *1 h*, *4 h* or *12 h* of idle time. Changing it needs no restart.
Nothing is ever put to sleep by hand — there is no sleep button anywhere — and nothing ever
wakes by itself.

**Who may sleep.** A session sleeps only when every one of these holds, and when in doubt
the answer is no:

- it is not a worker, and not a team lead with a worker still running;
- it is idle — not replying, no permission prompt, question or other box open, nothing in
  its queue and no message waiting for it;
- it has a conversation to resume, under a name the panel can give back;
- nothing is running in the background — no background shell, monitor or subagent, and no
  `/loop` or scheduled wake-up (sleeping would kill them, and a session that has ever run a
  `/loop` stays awake until it is restarted);
- it has no reply you haven't read, and nothing is half-typed in its terminal;
- it is not open in any browser, and not set to keep awake;
- and it has been idle for the time you chose.

**Keep awake.** Each session's pane header has a *keep awake* toggle that holds it awake
whatever the setting says. Its tooltip says, in words, whether the session would sleep and
why not ("Won't sleep yet: a background shell is running").

**Keeping a whole room awake.** A group room's header carries the same toggle for everyone in
the room, beside the funnel. It reads *keep awake* when nobody is held, *kept awake* (lit) when
everybody is, and *kept awake 2/3* when some are; in a narrow pane the same box draws an eye, or
just the count while the room is mixed. A press from all-on turns it off for all of them, and a
press from anything else turns it on for all of them. It is one `POST /api/asleep/keep-awake`
per member, the session button's own route, so the room and each member's own button read the
same setting and every browser follows on the next frame. A sleeping member gets the flag by
name and stays asleep: a press never wakes anyone, the flag does nothing while it sleeps, and
from its next wake hibernation refuses it until somebody turns the flag off. A member with no
live row and no sleep record is not stored, because a keep-awake for nobody would catch whoever
is named that next: it is skipped, left out of the count, and named under the member strip. A
human press only: no `foreman` tool reaches it and it types into no pane. Group rooms only, not
the phone, and an archived room has no button.

**The greyed row.** A sleeping session stays under its folder heading (and so inside its
group), or in the pinned group under the row it sat beneath. It says how long it has been
asleep, never wears a needs-you stripe, never counts as unread, and doesn't light a collapsed group's
dot. A folder whose sessions are all asleep keeps its heading. The rail's stat line gains
`asleep N` once hibernation is on or anything is asleep.

**Awake only.** A moon struck through, in the rail head between `recent` and settings, hides
every sleeping row — in folders, groups, the pinned group and `recent` — and with them any
folder or group left with nothing to draw. Its title says how many it is hiding; the stat
line's `asleep N` still counts them all. It combines with the group or room funnel (both
apply at once, and a funnel whose only rows are asleep is kept, not let go), and a collapsed
group's summary and dot already ignore sleepers, so nothing there changes. Per browser,
drawing only: it writes no pin, no group's collapse and no sleep record, and a pin dragged
while sleepers are hidden writes the whole order with each hidden sleeper left in the slot it
held. Desktop only.

**A sleeper's pin is live.** Its star pins and unpins it like any row's — a pin goes to the
bottom of the pinned group, an unpin sends it back among its folder's rows — and a pinned
sleeper has the same grip as a live one: drag it, or `↑` / `↓` on the focused grip, to any
place in the group, among live rows and other sleepers alike. There is one order across both.
Pressing Wake brings it back exactly where it is drawn, and a session going to sleep keeps
its place. A live pin stays keyed by pane in `pins.json`; a sleeper's stays on its record in
`hibernate.json` as the name of the row drawn directly above it (`pinAfter`), because a
sleeper has no pane. So `POST /api/pins/order` takes the group as drawn — live rows by pane id,
sleepers as `{asleep: <name>}` — and still only rearranges: leave out a pinned sleeper, or
name one that isn't pinned, and nothing moves (409). The sleeper's star is
`POST /api/asleep/:name/pin`. Desktop only.

**Opening one.** Clicking a sleeping row opens its conversation **read-only**, straight from
disk, with **Wake** where the composer would be. Only Wake restarts it, through the same
machinery as *restart one*: `claude --resume` of the same conversation, on the panel's
**launch model**, with a Terminal window only if one was attached when it went to sleep, and
back under its pin. A woken lead comes back as a lead, with today's brief and tools. If you
were looking at a session when it went to sleep, the pane stays on it and turns read-only;
after Wake it turns back into the live session. If Wake fails, the session stays asleep and
the button says why.

**Messages wait.** Anything sent to a sleeping session — a room post, a trigger, a merge
press, the team's own nudges to a sleeping lead — waits rather than failing, and its row shows
`waiting N`. On Wake they go into the session's queue in the order they arrived and are
delivered as it goes idle, through the same guarded path as everything else the panel types.
The pane's own composer is replaced by Wake, so you can't type to a sleeper directly. A lead
going to sleep and waking is said in its team's room. The small `×` inside the `waiting N` tag
drops every waiting message on one click, with no confirm (`DELETE /api/asleep/:name/held`);
the session stays asleep, keeps its keep-awake and still wakes — with nothing to deliver.
Desktop only.

**Waking a room.** In a group room's pane, members that are asleep are greyed in the member
strip (a dashed dot, and the hover says their posts are held), and a **wake N asleep** button
appears at the strip's end while at least one is. Pressing it wakes that room's sleepers one
after another through the same wake as the row's own Wake — same name, same conversation, the
launch model, and everything held for each one, this room's posts included, queued in order —
and then says per member who woke and, for any that did not, the reason in words. One failure
stops nothing after it. The whole run holds the same flag a relaunch, a restore and a single
Wake hold, so a second press, a relaunch or a sleep cannot land between two of its wakes; it
is refused with the reason instead. It only ever happens on a press: nothing wakes a room's
members when a post arrives. Group rooms only — not the team room, not the phone.

**Forget.** The bin on a sleeping row means *forget*, behind a confirm: the row and any
waiting messages go, and the confirm says how many messages that drops. To drop only the
messages and keep the sleeper, use the `×` on `waiting N` instead. The conversation stays
on disk, where `claude --resume` can still reach it.

**Names.** While a session sleeps, its name is kept for it: `+ new` in that folder won't
mint it, a new lead won't start where the lead is asleep ("wake it from its row"), and
restoring a snapshot skips it. A saved snapshot includes sleepers, and sleeping doesn't count
as drift. After a Mac reboot, sleepers are the only sessions that come back with their
conversation — by pressing Wake.

**On the phone**, sleeping sessions are greyed in their usual list — an ordinary session on
Standalones, a lead as its team's card on Leads. A tap opens the read-only conversation with
Wake. There is no keep-awake toggle, no forget and no `×` on `waiting N` on the phone.

**A panel restart resets every idle clock.** The panel keeps "last seen busy" in memory, so
after a restart every session starts its idle time again from the restart. A woken session's
clock also starts at the wake, not at its last message.

**A sleeper's conversation is claimed.** The sleeper's `/exit` makes its transcript the newest
file in its folder, and after a panel restart a session with no hook receipt running beside it
used to be mistaken for it. While a sleep record stands, nothing but the woken session itself
can be bound to that transcript; the trap is
[binding#a-sleepers-transcript-is-its-folders-freshest](traps/binding.md#a-sleepers-transcript-is-its-folders-freshest).

### Briefs

`briefs`, in the rail head between `snapshot` and the sort icon (`recent`), opens one
read-only box with
every brief a session on this Mac is launched reading.

A **brief** is the text appended to Claude Code's own system prompt at launch
(`--append-system-prompt-file`). It is what makes a lead a lead rather than an ordinary
session in the same folder — the rules it keeps, the tools it is told it has, the forge and
base branch it was generated against. Until this there was nowhere to read one: it is
written to a file under the state dir at launch and nothing ever showed it.

Five tabs:

- **lead** — what the next team lead started in the chosen repository would read.
- **worker** — what a dispatched build worker would read, with `<task>` standing in for the
  task it has not been given yet.
- **planner** — the same for a planner, including the plan file it is allowed to write.
- **standalone** — the short standing brief every ordinary session the panel launches
  carries. It is **one file for the whole machine**, so this tab has no repository picker:
  there is nothing for one to change. The session also carries a generated `--settings`
  file allowing its `foreman` tools, which this tab does not render — it shows the brief
  text, not the permission stance.
- **decisions** — the chosen repository's own `decisions.md`, its standing rulings, read
  straight off disk rather than generated. A repository that has never had a lead has no
  such file yet, and the tab says so rather than showing an empty document.

The picker on the other four lists the repositories that have a team, and opens on the one
the left-hand pane is looking at when that repository has a team. A repository with no team
yet still renders, from the same defaults a dispatch would use — reading a brief never
creates a team directory, a `team.json` or a `decisions.md`.

The line under the tabs says what the brief above it was generated from: the base branch,
the forge reading, and — on the worker and planner tabs — the placeholder task id. When a
registered forge MCP server was refused for carrying a credential, that refusal is on the
same line, because it is why a repository with a perfectly good remote can read `push only`.

**It shows the next generation, not the running one**, and the note at the top says so.
Briefs are generated per launch, so a session already running is on whatever was written
when it started; changing a toggle, or upgrading the panel, reaches the *next* one. There
is deliberately no refresh control — see the *known gap* in `CLAUDE.md` — because a button
that regenerated a brief would reach nothing that is currently running, which is the
opposite of what pressing it would look like. The `decisions` tab is the one exception: it
is not generated at all, so what it shows is simply whatever is on disk right now, and the
note above it says that instead.

Everything in the box is read-only. There is no edit field, no launch button and no POST
behind it; it is the same rule the task-brief modal keeps, for the same reason — a control
here that started or changed something would be the panel doing the lead's job.

### Tool chips

Tool calls stay one quiet line between messages, but each carries what you'd otherwise
have to open the terminal to learn.

- **Edits** show `+12 −4` on the chip and expand into a real diff. Claude Code already
  computes it and stores it as `structuredPatch` — standard unified-diff hunks — so the
  panel renders that rather than implementing a diff of its own.
- **Bash** shows how long it took, once past 1.5s. There's no per-tool duration in the
  transcript; it's the gap between the call and its result.
- **Subagents** show their model and duration, and expand into what the agent was told,
  what it did, and what it handed back. A subagent keeps its own transcript in the same
  format, so its steps render through the same code — nested tool chips, diffs and all.
  Loaded on first open, since those files run to hundreds of kilobytes.
- **Failures** open by default with a red rail. A failed command is the one thing you
  shouldn't have to click to discover. An interrupted one is marked separately.

Diffs are capped at 400 lines so a large refactor doesn't ship thousands of rows to the
browser. Subagent transcripts are served only for file paths the panel has actually seen
referenced by a transcript, so `/api/agent-run` can't be turned into a read-any-file
endpoint.

### Notices

Not everything in a transcript was said by somebody. When a subagent, a background command
or a monitor finishes, Claude Code hands the result back to the session as a **synthetic
user turn** — a `<task-notification>` envelope wrapping the whole report — and the terminal
shows only a single line for it. The panel drew it as a user bubble, so a subagent's report
could run two screens tall in the middle of a conversation, in your voice, saying something
you never typed.

It is a chip now: `notice · Agent "…" finished`, opening onto the report rendered as
markdown. The summary line is Claude Code's own and says which kind of thing finished, so
the chip's label only says what kind of *line* this is. Roughly two in three carry no
report at all — a status and a pointer to an output file — and those chips simply don't
open. What makes this safe is that the panel decides on the record's own fields rather than
on the text: a message of yours that quotes one of these envelopes is still a message of
yours.

### Slash commands and `@` mentions

Typing `/` at the start of a message offers the session's real commands with their
descriptions and argument hints; `@` after whitespace offers files from its working
directory. `Tab` or `Enter` accepts, arrows move, `Escape` dismisses — and the list is
advisory, so anything not on it still sends.

Both triggers are deliberately narrow: `/` only counts at the very start of the message,
and `@` only after whitespace, so `a/b/c` and `alex@example.com` never open a menu.

**Where the command list comes from.** There is no single place that lists them, so:
built-ins are read out of the installed CLI itself (so the list tracks the version on
this machine instead of rotting in a hardcoded array), plus `~/.claude/plugins/**`,
any `SKILL.md`, `~/.claude/commands`, and `<cwd>/.claude/commands`. Currently 128 on
this machine. Scraping the TUI popup would have been the other option, but typing `/`
into a live pane would clobber whatever was half-typed there.

**Where the file list comes from.** `git ls-files -co --exclude-standard` when the
directory is a repo — fast, already honours `.gitignore`, includes files you just
created — with a bounded walk as the fallback. Matching is subsequence-based, so `svtmx`
finds `server/tmux.js`, and scoring favours the basename over deep paths that merely
contain the letters.

### Images, PDFs and text files

Paste or drop an image — or a PDF, or a `.txt` or `.md` file — onto the composer. The panel saves it
to `~/.foreman/images/` and drops the **path** into your message — which is exactly
what happens when you drop a file onto the terminal today: the path arrives as text,
Claude Code calls `Read`, and the file's contents come back to the session.

The composer shows a chip — a thumbnail for an image, a document glyph and the size for a
PDF or a text file, then your original filename and an `x` to remove — rather than a long path, so
the box keeps holding your words. The path is substituted in at send time, ahead of your
text, the way a dropped file leads in the terminal. Pending attachments are per session and
survive switching away and reloading; a failed send puts them back.

Pasting *text* is untouched: a paste carries no file, so it lands in the textarea as it
always has. Only a real dropped or pasted file is uploaded.

The copy is unavoidable, not a preference: a browser hands JavaScript the *bytes* and
the *filename* of a dropped file, never its location. Measured on this machine — a
Finder drag into Chrome offers only the `Files` flavour, with no `text/uri-list`, no
`file://` URL, and `File.path === null`. Terminal.app can type your real path because
it is a native app; a web page cannot see it. Your original filename is preserved in
the saved copy, behind a timestamp prefix, and so is its extension — `Read` needs it.
Filenames are reduced to a safe basename, and anything older than a week is pruned on
startup.

**What gets in.** Images are validated by magic bytes (PNG/JPEG/GIF/WebP, never the
client's content-type), 25MB cap. A PDF is validated by its signature, `%PDF-` as the
first five bytes, under the same 25MB cap (Claude Code v2.1.332 reads a whole PDF only up
to 20MB; above that it has to ask for page ranges). Text is validated by extension —
`.txt` or `.md` — plus a strict UTF-8 read and a refusal of any NUL byte, capped at
**1MB**, because a text file is read straight into a context window and a giant one spends
it. Where bytes and name disagree, the **bytes win**: a real PNG named `notes.txt` is
saved as a `.png`, and a PDF named that way as a `.pdf` — which also means a text file
that happens to begin `%PDF-` is taken for a PDF. Anything else is refused with a message
saying what is accepted. The phone view has no upload.

> Text files land in the *same* folder as images on purpose. Sessions in **manual**
> permission mode will ask before reading from that folder, since it sits outside the
> project. The panel's permission card handles it — option 2 is usually "allow reading
> from images/ for this session". A second folder would mean a second prompt for the same
> gesture. Sessions in auto mode don't ask.

### Files a session produced

A screenshot a tool took, a report Claude wrote to disk, a file it handed you directly, a
page it went and read — all four used to be dead text in the transcript or, for a captured
image, thrown away outright. The `files/links` button in the pane header collects all of them,
plus the URLs the session exposed along the way.

**What gets listed.** An item makes the cut when the session either **handed it to you** (a
`SendUserFile` call — whatever it attached, on the tool's own word, images included) or
**created it**: a `Write` whose own result says `type: 'create'` — never an edit, and never
an overwrite of a path that already existed — to one of a fixed set of human-facing
extensions, plus every image block the per-turn strip already shows. The extension set
lives in `web/output-exts.js`, shared by the server's own filter and the files/links button's
new-item dot so both sides ask the same question about the same path; it isn't reproduced
here because a second copy is exactly the kind of thing that drifts. Source — `.js`, `.py`,
everything Claude *edits* rather than hands you — is excluded by that list with no
cleverness in it, and `.html` is excluded outright: a `Write` of one never lists, mock-up or
not, though a `SendUserFile` `.html` attachment still lists on the tool's own word.

**Six pills** sit along the top — `all`, `images`, `markdown`, `text`, `links`, `other` —
each with a live count, and `all` is always the sum of the other five. **Grid or list**,
remembered per browser and independent of the filter: list adds a kind column reading the
item's own extension (`pdf`, `svg`, `#540` for a link) rather than the pill it lives under,
because a column of "other, other, other" says nothing the pill row hasn't already.

**The preview overlay** is the same lightbox the per-turn strip already used, widened to
open on a document too — same `Esc`, same `←`/`→` stepping through whatever the current
filter shows. Markdown renders; text and CSV show as is; an **`.html` or `.svg` document is
always shown as text, never rendered** — no `innerHTML`, no `<img>`, no `iframe`. That's a
document, not an image block: a screenshot that happens to be an SVG still shows as a
picture, only a *file* named `.html` or `.svg` is forced to text, and only the source tells
the two apart. Everything the media table has never heard of — a `.pdf`, a `.wav` a tool
handed over — gets a name and *no preview* rather than a failed fetch. A link never opens
this overlay at all; it's a plain anchor in the grid or list.

**Two actions, copy path and reveal in Finder, drawn only when the item can answer them.**
`copy path` needs a path; `reveal in Finder` needs a path *and* a file still at the end of
it, so it's simply absent — not greyed out — on a pathless image (most screenshots have no
path at all) or on a file that's gone. There is deliberately no `open` button: `open <file>`
runs the file's default handler, which is exactly how this panel's own launcher gets a
Terminal window, and this panel is bound wide with no authentication. Reveal runs
`open -R`, which only selects the file in Finder and launches nothing.

**`gone`.** On the transcripts this was measured against, roughly two in five listed files
no longer exist on disk — mostly `SendUserFile` screenshots saved under a session's own
scratch folder, which gets purged. A `Write`-created document still previews after that,
marked *as written — the file is no longer on disk*: its full text was already sitting in
the transcript record, so showing it needs no disk read at all. A `SendUserFile` attachment
has no such fallback — its bytes were only ever on disk — so a gone one says *no longer on
disk, nothing to preview* instead of failing a fetch.

**Links** — the fifth pill — are every URL the session **fetched** (a `WebFetch` call),
**cited** (a markdown link or a bare URL in its own prose, titled where the transcript gave
it one) or **created** (an issue or pull-request URL surfacing in a tool result: `gh`
output, a forge MCP reply). Where the same address shows up more than once, the strongest
source wins — created over fetched over cited — and the earliest sighting dates the row.
Deliberately excluded is everything else a tool result carries: a single `WebSearch` can
return dozens of URLs nobody read, so counting those would turn a short, useful list into a
dump. An issue/PR link gets the same `#N` short form the merge chips already use; everything
else gets its host. No favicons — one fetched by the browser would phone out to every host
the transcript mentions the moment the modal opens, and the panel doesn't fetch anything
server-side either. Clicking opens a new tab (`noopener noreferrer`) rather than navigating
the panel itself away, which would otherwise drop every open subscription in both panes.

**A dot** on the `files/links` header button says something landed in the set since this pane last
opened it — cleared the moment you click through, per browser, nothing persisted.

**The bound, stated once.** Every route this feature touches is addressed by `{uuid, index}`
into *this session's own* transcript, never by a path. The browser cannot ask for a file by
name: the byte route and both reveal routes re-read the record that address names and take
whatever path — if any — is written there. A uuid from another session, or one that names
nothing, misses exactly like a fabricated one; there's no second check to loosen, because
the address space itself is the bound.

### Paths in the conversation

A path Claude writes or mentions becomes a link — dotted underline, no destination to leave
the panel for — when it names one of **this session's own** files above, or the folder one
of them sits in. Nothing wider: a source file the session edited, a repo's own docs it
merely read, anything outside that list stays plain text, checked against the same set the
Files view itself uses rather than guessed from the shape of the text alone. It runs over
prose and over inline code — backticks are where a path is most often actually written — but
never inside a fenced code block, which is content being quoted rather than a mention.
Clicking a file link opens the preview overlay in place; clicking a folder link reveals that
folder in Finder, through the same bounded record address as everything else here.

**Three things this deliberately doesn't do, worth knowing rather than discovering.** A file
created by a Bash redirect or heredoc (`cat > report.md <<'EOF'`) never lists — only `Write`
is tracked, because Bash's own targets turned out too mixed with bench plumbing to filter
reliably. A path with a space in it is never linked in conversation — there's no reliable way
to tell where it ends in running prose. And a URL the session only ever saw inside a tool
result — anything but an issue or pull-request link — never becomes a link, even when it's
exactly the address you'd want an hour later.

**Phone.** None of this has reached `/m/` yet — no `files/links` button, no preview, no path
links. It's the next wave, not an oversight.

### Drafts

Whatever you've typed but not sent is kept per session, so switching away to check
something else doesn't lose it. Drafts persist across reloads (`localStorage`), move
with a session when it earns its real id, and are restored to full height rather than
crammed into a two-row box. A send that fails puts the text back rather than swallowing
it.

### Resizing the composer

Two grips, both dragged and both remembered per browser (`localStorage`, double-click to
forget). The composer's **top edge** sets a floor under the whole section, and the text box
takes the slack — a question card or merge block arriving still grows the composer rather
than being clipped, but out of the text box's share first. The **text box's own top edge**
sets a floor under the box, which still grows with what you type past it. Only one of the
two holds a size at a time: taking either grip hands it the size that is on screen and
drops the other's, because with both set the section's slack would make the box's grip move
nothing. Both are root CSS variables, so a composer rebuild — a box appearing, a mode
changing — keeps them, and split view's two composers share them. The transcript always
keeps 8rem.

### Clearing a session

The row above the box reads **handover · clear · interrupt · open a Terminal**. **Clear** is the
maintainer's two-step ritual as one button. The first press sends the prep message —
*prepare to clear the session* by default, editable under *Clear button* in the panel's
settings, per browser — through the normal send path, so a busy session queues it. The
button then reads **preparing…** and refuses presses until the session has **answered and
is idle again**: a reply to that message in the transcript (or having been seen working
with nothing of ours queued), and then no question, permission or plan box and nothing
queued. A question mid-prep keeps it waiting until it is answered. Only then does it read
**clear now**, and the second press — always a human's; nothing sends `/clear` on its own —
types `/clear` through the same guarded path. There is no cancel. The new conversation's id
ends the phase, so the pane follows the rotation and the button reads **clear** again; a
reload also resets it, since the phase is held in the page only. The button keeps
`preparing…` in its box at all times, like interrupt keeps `interrupt`, so neither moves.

### Handing over before a clear

**Handover**, left of clear, is clear's two presses in one, plus a line after. It sends
clear's own prep message (the same *Clear button* setting), waits for the session to answer
and go idle exactly as clear's **clear now** does, types `/clear`, and when the fresh
session is up types *welcome back*. Where the session keeps its handover is its own call.
The button reads **preparing…**, **clearing…**, **resuming…**; a press mid-way cancels and
takes back anything of its own still queued. A box, a cleared-elsewhere session or a
15-minute wait stops it — **stopped**, the reason on hover — and nothing is cleared before
the prep is answered — and an API error is not an answer: a prep turn that ends on one
(`isApiErrorMessage`, marked `apiError` by `normalize.js`) stops it with *Nothing was
cleared*. It runs in the server, so closing the tab does not strand it. Desktop only; the
phone has no clear button.

**Automatic handover** (`server/auto-handover.js`, on by default, a checkbox in settings
under Hibernation, `autoHandover: false` in `config.json` to turn it off) presses the same
button for a **lead or a worker** — never a plain session — once the `ctx` percentage on its
row reaches the number beside the checkbox: **80** unless you change it, whole numbers from 50
to 90 (`autoHandoverAt`, spelled once in `web/handover-at.js`; anything else in the file reads
as 80). It counts against Claude Code's auto-compact window, not the full 1M, and compaction
fires about 92%. Both settings are read on every roster beat, with no restart; moving the number
under an armed session never fires a second time. It never
interrupts: it waits for a true idle (turn over, no box or dialog, nothing queued, the
terminal's input line empty) held for ten seconds, and if compaction comes first, that is
logged and left alone. One fire per conversation; after a failure it re-arms only once the
percentage has fallen under the threshold and crossed it again. A missing percentage is "don't know" and
does nothing. A worker or planner's brief names its note file, `<teamDir>/handovers/<task>.md`
(allowed by its settings, outside the repo, never committed), and tells it to read it on
*welcome back*; a lead's brief already keeps its handover in `decisions.md`. Every step is one
JSON line in **`<stateDir>/handover-events.jsonl`** — `armed` (with the `threshold` in force), `fired` (with seconds waited
since armed), `cleared`, `resumed` (the percentage after the fresh session's first turn),
`failed` (with the reason), `manual` for a button press, and `compaction` with
`compaction-after` — each with time, session name, role, repo, task, model and `contextPct`,
never message text; the panel log carries the same as a `handover:` line.

`compaction` is Claude Code compacting a lead or a worker **by itself**, armed or not, read off
the transcript's own record of it (`server/compactions.js`). Its `contextPct` is the last reading
before, or `null`; `compaction-after` carries the first one after. A `/compact` you type is not
logged. Compactions from before this shipped are not backfilled; one that happens while the panel
is down is picked up when it returns. Builds before 2026-12-13 logged only an armed session's, as
`compacted-first`, guessed from a fall in the percentage; those lines still draw.

The **Events** button beside the checkbox opens that log as a table, newest first, one row per
handover and one per compaction, told apart by a **Type** column (`GET /api/handover-events`,
paired read-only by `server/handover-events.js`). A compaction has no trigger, and its outcome
says whether automatic handover was off at the time.

### Suggested prompts

An idle session offers a guess at your next prompt as dim ghost text inside its own
composer, which Tab accepts in the terminal. The panel shows it as one muted line above
the box, on the desktop and on the phone, with a button that takes it up.

It is an **offer, not history** — it never goes into the transcript, and it disappears the
moment the session starts working, is blocked on anything, or you type something of your
own. That last one is what makes the button safe to press without thinking: it only ever
appears over an empty box, so there is nothing of yours for it to replace.

By default the button reads **use** and puts the text in the box, to edit or send. A
setting — *Suggested prompts* in the panel's settings, and at the bottom of the phone's
home screen — makes it read **send** and go on one press instead. It is off by default,
stored per browser (your phone and your Mac answer separately), and applies the moment
you tick it.

The text goes through the panel's normal send path, the same as anything else you type
here. The terminal's own Tab is never driven.

Two honest limits. It is a poll behind, like everything else the panel scrapes off a
pane. And a suggestion the terminal had to truncate to fit its own width — which it does
with an ellipsis, at around 34 columns and below — is not offered at all, because the
panel cannot spell it in full and would otherwise prefill your box with a literal `…`.

### Effort

The selected session shows its effort level in the header, beside the model. Not in the
rail cards — there it was a fourth near-identical value on every row, crowding the
things that actually differ between sessions.

It comes from the **transcript**, not the pane: every assistant turn records `effort`.
The footer does show it, but only intermittently — that right-hand slot rotates through
hints (`/rc`, "new task? /clear to save…"), so scraping it would report `unknown` most
of the time. It's shown as a quiet scale rather than in green/amber/red, since it is a
setting and not a warning.

### Accounts

Claude Code can be signed in to more than one subscription on the same Mac. The first lives
in `~/.claude`, and the panel calls it the **default account**. Another is a separate config
folder you start Claude Code with — `CLAUDE_CONFIG_DIR=~/.claude-work claude`, usually behind
a shell alias. Each folder keeps its own login, its own conversations, its own settings and
its own list of trusted folders, so to Claude Code they are two separate worlds that happen
to share one machine.

The panel treats each folder as an account. It shows which account every session is on,
reads each account's conversations from the right folder, keeps the usage gauges apart,
starts and restarts a session on the account it was on, and can move a session from one
account to another. On a Mac with one account almost none of it shows: the account picker,
the second gauge and the move choice only appear once the panel has seen a second signed-in
account on a running session. The measurements behind all of it, and the traps, are in
[`traps/accounts.md`](traps/accounts.md).

**Accounts are found, never typed in.** The panel learns of a config folder by seeing a
running session use it (`KnownConfigDirs`, `server/account.js`, remembered in `accounts.json`
in the state dir so a folder is not forgotten in a moment with no session on it), and every
control that takes an account takes a *position in that list*, never a folder path — the panel
answers the local network with no login, and a request must not be able to name where Claude
Code starts or where a settings file is written.

#### Which account a session runs on

Nothing in a session's terminal or transcript says which account it is on, so every
session wears a small **account tag** in its pane header and in its rail card's **bottom-right corner** — right-aligned at the end of the
card's *last* line: the second line on an ordinary row, the third (`lead · N tasks`,
`worker · agent/<id>`) on a team row. It rides inside a line that exists, never a new one, so a
team row stays three lines and every other row two (heights measured unchanged). It is the one
thing that gives way: it ellipsises before the model or a branch name loses a character, down
to nothing on the second line and to about seven characters on the third. Desktop only; a sleeping row has no
process and no tag, and a bot has none.

`server/account.js` reads it off the process: the pane's `claude` (a child of the `-ilc` login
shell, or the pane process itself when the shell `exec`ed it) → its environment
(`ps -E -ww -p <pid>`) → `CLAUDE_CONFIG_DIR`, absent meaning `~/.claude` → that dir's account
file → `oauthAccount`. **Where the account file is was measured on v2.1.322:** without the
variable it is `~/.claude.json`, in the home directory beside `~/.claude/`; with it,
`$CLAUDE_CONFIG_DIR/.claude.json`. A dir nobody has logged into has that file but no
`oauthAccount`, and reads as *not signed in* with its folder name. Anything unreadable is
`null` and draws nothing. A process's environment never changes, so the dir is read once per
`claude` pid; the process table is read only when a pane's cached `claude` has died; the
account file is re-stat'ed at most every five seconds and parsed only when it moved — a quiet
poll runs no subprocess for this.

The tag (`web/account-tag.js`) is the account's **nickname** if one is set, else the config
folder's name — `default` for `~/.claude`, `.claude-work` and so on, drawn dashed. **Never the
email**: the email, the plan and the config folder are the hover. Nicknames live in
`config.json` as `accountNicknames`, keyed by the account's `accountUuid` (a re-login into the
same account keeps its name; a folder re-logged into a different one does not inherit it), and
are set from the settings box's **Account tags** section, which lists every signed-in account
running in a session. A `PATCH /api/config` carries a delta — `{"accountNicknames": {"<uuid>":
"Personal"}}`, an empty string removes one — merged inside the atomic write; 1–24 characters of
plain text, at most 32 kept. It is a label, not an exposure key, so a LAN browser may set it,
and it applies at the next roster beat with no restart. It never joins `composerSig`.

#### Conversations and binding

A session on a second account writes its conversation under *its own* folder
(`<folder>/projects/…`) and nothing under `~/.claude`. So the panel reads the conversations of
every known config folder, not only the default one, and a second-account session shows its
conversation like any other.

Reading a second folder had one danger, which was reproduced on the real thing before it was
fixed: the panel used to match a lone session to "the newest conversation in this project
folder", and a second-account session sitting alone in a folder was matched to an unrelated
default-account run that a script had started there a moment later. So now a session is matched
only to conversations filed under **its own account's folder**; a session whose account cannot
be read is held to the default folder, which is exactly what the panel did before there was a
second one; and a hook's own report of which conversation it is in is still believed over any
guess. The check only ever *removes* candidates, and it ships with the scan, never after it
([binding#a-second-accounts-pane-was-bound-to-the-other-accounts-file](traps/binding.md#a-second-accounts-pane-was-bound-to-the-other-accounts-file)).


**Three more readers follow the session's own config folder** (MEASURED on v2.1.331: a
second-account session writes nothing under `~/.claude`). Each used to read the default dir
only and so gave a wrong answer for such a session rather than a blank one. All three take the
dirs from `server/account.js` — `KnownConfigDirs` is the list, `peersDirOf` / `plansDirOf` the
spellings:

- **The peer registry** (`peers.js`, `observe.js`'s `resolveSender`) is read from every known
  dir's `sessions/`, the default's first. A pid is unique on the machine, so the first file
  that exists is the right one. The observer is handed a function, so a dir noted since boot is
  read the next time its session speaks.
- **The plan file** a plan-approval box names (`GET /api/sessions/:id/plan-file`,
  `plan-file.js`) is served from `<known dir>/plans/` — the box prints `~/<that dir>/plans/…`.
  Still bounded: the only inputs are the pane's own scraped line and the panel's list of
  detected dirs, never a path from the request, and the check is on the resolved path.
- **The `/` menu** (`commands.js`) reads `commands/`, `skills/` and `plugins/` from the pane's
  own dir when the row is on another account, and `~/.claude` for a default or unknown one. The
  built-ins are the one CLI and are read once; `<cwd>/.claude/commands` is the project's. The
  cache is keyed on the dir as well as the folder, since one folder opened on two accounts
  offers two lists.

#### Install: live status for a second account

A session on a second account reads only its own `<dir>/settings.json` — never
`~/.claude/settings.json` (MEASURED on v2.1.331) — so it sends the panel no hook and no status
line, and so no live status and no gauge, until *that* file holds the panel's two entries. Under the
account tags, the settings box lists every config folder the panel knows (`KnownConfigDirs`:
the default, then each `CLAUDE_CONFIG_DIR` seen on a live pane's own process) with two facts read
off its file — `status hook: installed / out of date / missing` and `status line: wrapped /
missing / another wrapper` — and an **Install** button when either is missing
(`GET /api/accounts/install`, `POST /api/accounts/:key/install`, `server/account-install.js`).
**Nothing installs by itself** (the maintainer's ruling): the button opens a confirm that says
what is written and where the backup goes, that the account's *running* sessions pick it up
within seconds, and which status-line command the wrapper will run. `:key` is the folder's index
in the panel's own list and never a path — this port answers the LAN with no auth — and a body,
or anything path-shaped in the key, is refused. One write per press, backed up beside the file
first; a second press changes nothing.

Each settings file gets its own wrapper and record under the state dir: the default keeps
`statusline-wrapper.sh` / `statusline.json`, any other folder `statusline-wrapper-<folder>.sh` /
`statusline-<folder>.json`. A folder with **no status line of its own runs the default
account's**, read from the default's record, so both terminals draw the same line; its record
says so (`borrowed`), keeps `original: null`, and uninstalling takes the key away rather than
writing the borrowed command in. From a shell the same is `npm run install-hook -- --config-dir
<dir>` and `npm run install-statusline -- --config-dir <dir>` (or `foreman-panel install-hook
--config-dir <dir>`); `setup` stays default-only. Once installed, a second account's status line
feeds **its own** [usage bars](#usage-gauges-per-account), never the default's.

#### Usage gauges per account

Two Claude subscriptions on one Mac are two quotas, so each account gets its own pair, and a
pair's numbers come only from its own account's sessions. A status-line payload names no account; what it does carry, on every render, is
`transcript_path`, filed under its own config folder — so the panel reads that folder's
signed-in account (`accountOfPayload`, `server/account.js`) and keys the reading to it. A
payload whose folder is not one the panel knows, whose account file cannot be read, or
which has no path at all is **ignored**, never folded into the default's bars: blank beats
another account's quota. Each account keeps its own witness memory too, which matters for a
session moved between accounts — it keeps its `session_id`, and its first post on the new
account is a baseline there rather than a "fresh" reading against the old account's numbers
([rate-limits#a-moved-session-keeps-its-id](traps/rate-limits.md#a-moved-session-keeps-its-id)).

What draws is decided once, in `web/quota.js`'s `accountRows`, for both clients: the
**default** account's pair always (when it has a reading), and any other account's pair
**only while that account has a live session on the roster**. With one pair on screen it is
drawn exactly as before, unlabelled; with two, each is headed by the account's nickname (the
settings box's account names), or its folder name when it has none. Each pair dims on its
own age, since one account going quiet says nothing about the other. The roster frame
carries the list as `rateLimitsByAccount` beside the old `rateLimits`, which stays the
default account's record for older tabs; on disk `rate-limits.json` keeps that record
top-level and the others under `accounts`, and a rollback build drops `accounts` on its next
write (each comes back with its account's next post).

#### Starting a session on an account, and keeping it there

Every way the panel starts a session keeps the account it was on. **`+ new`** grows an
**Account** picker when the panel has seen a second signed-in account on a live pane
(`GET /api/launch/accounts`: the default dir first, then each other known, signed-in dir by
nickname, else folder name); it starts on the default every time, Team lead included, and the
box sends back a **key** into the panel's own detected list — never a path, because the panel
is reachable on the LAN without authentication and a request must not name the folder Claude
Code starts on. A one-account Mac never sees the picker. **`⧉`** copies the source row's
account; **restart one** and **relaunch all** take it off the live row; a **wake** off the
sleep record; a **snapshot restore** off the saved entry; a lead through every one of those.

The account is one field on every launch record — snapshot entries, relaunch entries, sleep
records — called `configDir`, **`null` meaning the default dir**, so a record written before
it existed reads as the default, which is what that build launched. A live row's dir comes off
its process (`account.dir`, absolute — the `~`-shortened `configDir` beside it is display
only), or off its bound transcript's root when the process could not be read
(`rowConfigDir`, `server/account.js`). At launch it is a `CLAUDE_CONFIG_DIR='<dir>'` prefix on
the `zsh -ilc` body, still the bare word `claude` (`claudeCommand`, `server/launch.js`); a
default launch's string is byte-identical to before, pinned by test.

Three refusals come with it, all made before anything is ended:

- **A dir the panel did not detect.** `createSession` starts only on a dir in
  `KnownConfigDirs` — the default plus every other dir seen on a live pane.
- **A resume onto the wrong account.** `claude --resume` on an account whose `projects/` does
  not hold the conversation prints "No conversation found" and exits, after a relaunch has
  already `/exit`ed the session. So a resume whose transcript is filed under another root than
  the one it would start on is refused by restart-one, skipped by relaunch-all, refused as a
  sleep (it could never wake), and refused again by `restoreSessions` as the backstop.
- **A bypass session onto an account that never accepted bypass mode.** Measured on v2.1.331:
  on a dir whose `settings.json` lacks `skipDangerousModePermissionPrompt`, a
  `--dangerously-skip-permissions` launch stops on a *Bypass Permissions mode* warning before
  the composer, cursor on `No, exit`. The panel neither answers it nor writes the key into
  another account's settings (the maintainer's ruling); `⧉`, restart-one, relaunch-all, a
  sleep and a restore of such a row say why instead.

Trust is per account too: a folder trusted on one account is new to the other, so the first
launch there on the second account lands on the trust gate — the ordinary gate, handled the
ordinary way, but recorded in that account's own `.claude.json`.

#### Workers on the lead's account

**A worker runs on its lead's account** (the maintainer's ruling: read live, not a team
setting and not a per-task choice). At dispatch — `task_dispatch` and `task_start`, one
handler — the panel finds the lead's roster row for that repo's folder and takes its dir the
way `⧉` does (`rowConfigDir`), then starts the worker there (`resolveWorkerAccount`,
`server/dispatch.js`). A default lead's dispatch is unchanged: no field set, no room line, the
launch string byte-identical. A worker on another account gets an `event: 'account'` room line
(`Worker <id> runs on the <nickname or folder> account, its lead's.` — never an email or an id,
drawn plain like the model and effort lines) and its task record keeps the dir as `configDir`
(`null` meaning the default).

The dispatch is **refused, before a worktree exists**, when it could not honestly follow the
lead: the lead's account has no panel status hook in its `settings.json` (a worker there
reports nothing — no transitions, no stuck detection, no exact binding — so the message says to
press **Install** in settings → Account tags; an out-of-date hook is refused the same way); the
lead is positively on another account but its dir cannot be read; two lead rows in the folder
disagree; or the dir is not one the panel detected on a live pane. A refusal leaves nothing
behind — no checkout, no task record — and a `pending` task being started stays `pending`.
**No lead row at all** (a dispatch from the API with no lead running) is the one default: there
is no account to follow, which is what every dispatch did before; once the panel knows of a second
account it says so in the room. Workers never launch with bypass, so the bypass warning above
cannot reach one, and the fresh trust gate every new worktree lands on is answered by the same
guarded cursor walk on either account.

#### Moving a session to another account

The bin's box on a row grows **move to <account>…** — one choice per other signed-in account,
by nickname, else folder name — when the panel has seen one (`GET /api/sessions/:id/move`,
asked before the box is drawn, so nothing moves under the pointer). A worker row gets none: a
worker runs on its lead's account. A choice the server would refuse is drawn disabled with its
reason as the hint. Desktop only; the phone has no bin box.

Pressing it opens a confirm that says what happens — it closes and opens again straight away on
the other account with its conversation, same folder, same name, same pin, background work
stopped first — that the original stays on the old account untouched, and what does **not**
come with it: the old account's memory for that folder (`projects/<folder>/memory/`), `/rewind`
checkpoints, the old account's settings, permissions and plugins (it may ask for permissions it
did not before), folder trust (it may stop once on the trust gate), and the return trip.

`POST /api/sessions/:id/move` takes a **key** into the detected dirs, never a path, and hands
`moveSession` (`server/move-session.js`) the panel's own machinery, in this order: the pinned
group read by name; `/exit` through `exitAndWait`, which answers the background-work box by
label; the name gone from tmux (the transcript is final only then); `<id>.jsonl` and any `<id>/`
folder (subagents, tool results) copied into the target's `projects/<same folder>/`, each file
created exclusively and written fresh so the copy is the newer one; every copied file hashed
against its original; `startEntries` on the target account resuming that copy; the pin put
back; and a line saying so — in the team room for a lead, in the panel's log otherwise.

Refused before anything ends, each in words: a worker, a sleeper (wake it first), a pane
holding something, a row with no saved conversation, the account it already runs on, an account
that can't be read, a name the panel could not give back, a bypass row onto an account that
never accepted bypass mode, and a target that **already holds this conversation** — a move never
overwrites one. That last one is what makes a move one-way: the original left behind is exactly
where the return trip would write
([launch#a-move-to-another-account-is-one-way](traps/launch.md#a-move-to-another-account-is-one-way-and-the-original-is-final-only-after-exit)).

A failure after the `/exit` stops there and says where — the exit, the copy or the start — with
the `claude --resume <id>` that brings it back on the old account, whose copy is untouched. A
partial copy is named and left, never deleted. A lead may be moved; its team, tasks and room
are keyed by repo and stay put, and its running workers stay on the account they started on.
### Context pressure

The context percentage is coloured on one shared rule, used by both the rail and the
header so they can never disagree: **under 50%** green, **50-70%** amber, **above 70%**
red.

### Permission mode

A picker beside Send shows the session's current mode, each in its own colour so it
registers without being read: **auto** amber, **manual** grey, **accept edits** teal,
**plan** indigo.

It reads as direct selection, but the TUI only offers a *cycle* — shift+tab steps to the
next mode. So the server presses `BTab` and re-reads the footer after each step until the
mode matches, rather than counting presses blind. The order, observed rather than assumed:

```
auto -> manual -> accept edits -> plan -> auto
```

It refuses to switch while a permission prompt is open (shift+tab means something else
there), and if the mode won't settle it says so and leaves the picker showing what the
session is actually in.

A session started with `--dangerously-skip-permissions` is marked wherever you'd meet it:
a filled red **bypass** badge on its rail row, and **bypass permissions** leading its
header. That session never stops to ask, which changes what everything else on the row
means, so it goes first on both lines.

It's read off the pane, in Claude Code's own words — such a session draws
`⏵⏵ bypass permissions on` where the rest draw `auto mode on` — rather than out of the
process table, so it reflects the session's live state instead of how it was launched. It
is deliberately absent from the mode picker: that list is the shift+tab cycle, and putting
bypass in it would hand the panel a way to switch a session into running without asking.
While a box or a picker owns the footer there's no mode line to read, and the last answer
stands — a session doesn't stop looking dangerous for as long as it spends asking you
something.

### Permission prompts

Permission boxes never reach the transcript, so the pane is the only source. The panel
parses the real box — tool, subject, any diff, and the actual numbered options — and
renders each option as its own button.

![A permission prompt as the panel draws it: the tool and the file at the top, the diff it
wants to apply, the question, and the box's three real options as separate buttons. The
second — a yes that also switches the session into accepting edits — is outlined rather
than plain, and the composer below reads "answer the prompt above" with its send button
showing queue.](images/permission-card.png)

Answers are sent as the option's **digit**, which Claude Code accepts directly. That
needs no assumption about where the cursor sits, and the server refuses to send at all
if the named option isn't on screen or its label has changed since you saw it.

> This replaced a v1 defect. v1's Deny sent `Down, Enter`, which lands on option 2 —
> and option 2 is reliably a *broader* yes ("Yes, and don't ask again", "Yes, allow all
> edits this session"). Deny didn't just approve, it granted a standing rule. `No` is
> option 3 in every prompt shape observed. `test/permission.test.js` guards this.

If the box can't be parsed confidently, the panel says so and offers no buttons rather
than guessing.

**Claude in Chrome draws its own box**, and it reads differently from the rest: a sentence
for a title (`Claude in Chrome wants to navigate on <host>`), the page's URL fenced under
it when there is one, then `1. Allow`, sometimes `2. Allow all actions on <host> for this
session`, and `Deny (esc)` last — no question, and no key-hint footer at all. The panel
answers it the same way, by the option's digit, and reads it by the same rule: the bare
`Allow` is the narrow yes, and `Allow all actions…` is a standing grant for the whole site,
so it asks for a second click like every other broader yes. Every other MCP tool still gets
Claude Code's ordinary `Tool use … (MCP)` box, which never needed anything new.

### Session names

Every tmux session the panel mints is named `<prefix><folder>-<label>` — by default
`foreman-alpha-main` — where the label is what you called the session (or a serial number
if you didn't). That label is the best name available, so the rail uses it, and drops the
redundant project prefix under a project heading, so `ALPHA` lists `main` and `quesitons`
rather than the same word twice.

The prefix is `sessionPrefix` in `<STATE_DIR>/config.json`, and **you almost certainly
never need to touch it**. It exists for one situation: a machine already running some
*other* launcher that mints tmux sessions under a prefix of its own, where that prefix is
load-bearing for that tool — a restore-by-name, a `tmux` key binding guarded on the
session name, a shell wrapper that only titles sessions matching it. Setting
`sessionPrefix` to that tool's prefix makes this panel mint and read the same names, so
the two coexist and every session shows up in the rail.

That is a trade, and it is one way round only: the panel recognises **exactly one**
prefix, the configured one. There is no compatibility mode that mints under one name and
also answers to another, because a panel that claimed sessions it could not name back is a
panel that binds a transcript to the wrong pane.

**What "not recognised" actually costs, measured rather than assumed:** a session whose
name does not carry the configured prefix is still in the roster and still readable — the
panel lists every Claude Code pane on the machine and always has. What it loses is its
*name*. `label` comes back `null`, so the rail falls back to the transcript's own title,
which is `<repo>-<branch>` and reads identically for two sessions on one branch;
`slugFor` yields nothing, so duplicating such a row auto-numbers instead of taking its
label, and a snapshot cannot put it back under the name it had; `isLeadName` never matches,
so a lead among them is not badged as one; and the pbcopy binding, which is server-global,
is rewritten to the configured prefix at the panel's next launch, so drag-to-copy stops
firing for them. Changing the prefix on a running machine does all of that to every session
minted under the old one — see the note at the top of `server/snapshot.js` for exactly what
a saved bench does across that change.

The transcript's own title comes from the `claude()` wrapper in `~/.zshrc`, which passes
`--name "<repo>-<branch>"`. Two sessions in one repo on one branch therefore get
*identical* titles — every one of the 5,902 title records in one folder on this Mac says
the same `<repo>-main`. A wrapper that prefers the session's own label when it is running
inside a matching tmux session makes new sessions stamp a unique name into their transcript,
which is what makes binding exact rather than a guess — see below.

### Pane ↔ session binding

Deciding which transcript belongs to which pane is the part of the panel most able to
lie to you: bind wrongly and you read one session's conversation while typing into
another's terminal. Three rules, descending confidence — and it would rather show
nothing than guess. `server/binding.js`, covered by `test/binding.test.js`.

| Rule | Basis |
| --- | --- |
| `hook` | a hook told us outright. Authoritative. |
| `label` | the transcript's own name matches the pane's launcher-minted label. Exact. |
| `inferred` | newest transcript in the folder — only where the folder runs a single pane, so there is nothing to confuse it with. |

A rail row shows which of the three it got only when that is worth knowing — as a small
open padlock under the status dot, because everything else on that row is only as true as
this. Grey: matched by name. Amber: worked out from the folder. A `hook` row draws
**nothing**, and on a healthy Mac that is nearly every row: the hook is authoritative, so
the mark would be twenty identical reassurances, and a mark on every row is not a mark —
the one row that differed had to be hunted for among them. `label` keeps its padlock even
though it is exact, because it is still the panel reasoning and a title can be shared by
every session in a repo. The rule for anything added later is the same: if the panel
wasn't *told*, it draws. The one thing that takes the cell from it is the background dot
(see *Background work*): the two overlap there, so while a session has work running behind
its composer the dot is drawn and the padlock is not.

The cell stays empty rather than closing up. The row's first grid column is a fixed
0.85rem and the meta line beside it is taller than the mark, so a title sits at the same x
and the same y whether or not a padlock is under it — measured across a full rail, two
title positions (in a group and out of one) and two row heights (two-line and the team
three-line), with marked and unmarked rows sharing both. A rail whose titles jogged as
bindings resolved would be a worse trade than the padlocks were.

Drawn as inline SVG rather than set as a character, which is not fussiness — it's two
bugs. The padlock emoji carries so much detail that at eleven pixels every state is the
same grey blob, and a glyph rides the text baseline, so it never quite shares an axis with
the dot above it. The body is solid for the same reason: an outlined one at that size is
four hairlines and a hole, and reads as damage rather than as a lock. What separates the
two drawn states is the colour, which survives being 13 pixels tall.

All three ask "could this pane have started this transcript", and answer it from the
folder Claude Code filed the transcript under (`~/.claude/projects/<cwd with each slash as
a dash>`) rather than from the `cwd` on its records. The recorded one moves: a session
that changes directory mid-conversation rewrites it on every record from then on, and a
perfectly identifiable session went unbound because of it. The folder name is stamped at
launch and never rewritten.

A pane that matches nothing shows as **pane-only**: present and typeable, with an empty
transcript and a note saying whether it simply hasn't spoken yet (`new`) or its history
can't be told apart from a sibling's (`ambiguous`). It never borrows someone else's
history to look populated.

Two guards do the real work, both learned from bugs this found:

- **Freshness** — a transcript last written *before* a pane existed cannot belong to it.
  Without this a brand-new session adopts whatever ran in that folder yesterday, and a
  restarted session adopts its own previous run.
- **Ownership** — a file naming a different live pane is never taken, so an exited
  session's leftover transcript can't be inherited by a sibling.

One more wrinkle, learned the hard way: a session labelled `main` in a repo on branch
`main` produces the title `Alpha-main` — indistinguishable from the old
`<repo>-<branch>` default. The panel resolves it by asking whether any *sibling* could
still be writing that default: a pane launched after the shell config was last changed
always stamps its own label, so it can never be the impostor. If no sibling is suspect,
a matching title is simply this pane's.

Ambiguity comes from *siblings*, not from names. One pane in a folder means one live
conversation, so a name mismatch there is harmless — sessions predating the `--name`
change are titled `<repo>-<branch>`, e.g. label `gamma-main` against title
`Gamma`. Several panes in a folder means only an exact label match is safe.

### Sending

Two paths, because neither alone is right. A **single line** is typed literally
(`send-keys -l`), which is what makes slash commands work — Claude Code executes a
complete command line even with its autocomplete popup open. **Multiple lines** go in as
a bracketed paste (`set-buffer` + `paste-buffer -p`), because `-l` would send each
newline as its own Enter and submit a three-line message three times.

Before anything is sent, two guards borrowed from the other launcher's hard-won experience:
`C-u` clears whatever was half-typed in the pane, and the pane is re-checked to confirm
it is still running Claude. That second one matters — the roster is up to a poll stale,
so a session that exited would leave a plain shell at the same pane id, and your next
message plus Enter would be *executed* rather than read. Every tmux call also forces a
UTF-8 locale, without which `send-keys -l` mangles accents, smart quotes and emoji.

### The queue

Type into a session that can't hear you and the message waits rather than landing in the
wrong place. It waits **on the server**, not in the tab: close the browser, open it
somewhere else, and the list is the same one.

The panel doesn't decide — it posts the message and the server either types it or queues
it. Three things have to agree that a session is free: the roster (which carries the
hook's word, the only reliable read on "working" — the pane doesn't always show a spinner
while a reply streams), a fresh `capture-pane` (which catches anything opened since the
last poll), and a per-pane lock held for a beat after each delivery. Without that last
one a burst of messages all see `idle` and all get typed onto the same prompt line.

Queued messages go one at a time, oldest first, each waiting for the last to finish. They
show above the composer with the next one marked, and any of them can be dropped. A
delivery that fails keeps the message and backs off rather than losing it.

The queue is keyed by **pane**, not session id — session ids rotate on `/clear`, and a
pane you haven't spoken to yet has none at all. Each item remembers when its tmux session
was created, so a `%19` that comes back belonging to a new tmux server is pruned rather
than delivered to a stranger.

### Dialogs

`/model`, `/effort`, `/config`, `/resume` and the startup trust box take over the pane.
Nothing is running and no permission box is open, so v1 read these as plain `idle` — and a
message sent then was typed into the picker, where the characters select options.

The panel shows these as **dialog**, names them by their heading or their question, and
holds anything you send until they close. Detection is simply the composer's footer being
absent: if Claude Code will accept typing, it draws the box to type into.

The permission box is held to that same test, and for a reason found the hard way: a
session working in *this* repo scrolls "Do you want to proceed?", a numbered run of
options and "Esc to cancel" through its pane every time it shows a diff of the permission
fixtures. Read as a live box, that froze a busy session behind "the prompt could not be
read". Text above a drawn composer is transcript, whatever it looks like.

### Claude's own questions

When Claude asks *you* something (`AskUserQuestion`), the panel renders the options and
answers for you — the same card as a permission prompt, and the session's row wears the red
needs-you stripe and an `asking` chip, where it already was.

Single-select rows send on click, because one keypress is exactly what the terminal does.
Multi-select rows tick, and **submit** walks the terminal's own path: toggle each row, press
`Tab` for the review screen, then confirm. The keys are a *diff* against what is already
ticked — the box remembers, so re-sending a ticked option would turn it off.

Nothing is submitted unverified. The server re-reads the review screen and only presses
submit if every option you chose is listed there; otherwise it stops with the ticks made
and says so, which is a state you can finish in the terminal.

**When the answer isn't on the list.** Below the numbered options the box draws two more
rows, separated by a rule, and the card offers both. *Chat about this* declines the
questions and hands the composer back, so you can reply in prose — the one thing you
otherwise cannot do, because a box holding the pane turns **send** into **queue**. The text
field beside it answers in your own words: it opens the box's own free-text row, types what
you wrote, and presses Enter, checking after each step that the terminal is still where it
should be. It appears on single-select boxes only — on a multi-select that row's digit just
ticks it, with nothing listening for the text.

Both were missing until they were asked for, and the reason is the rule above them: it ends
the numbered run, which is exactly what stops `permission.js` from claiming these boxes.

They're recognised by two things together, since neither is specific alone: a line of key
hints (`Esc to cancel`) in the last few lines, and the composer's own footer being *gone*
— the `project | model | ctx:` line and the mode line below it. The `❯` glyph is no help,
because the dialogs mark their selected row with the same one. A dialog outranks the
hook for the same reason a permission box does: the hook happily reports `idle` while one
is open.

That missing footer costs something, though: the model and context percentage are read
from it, so a session blocked on a box reports neither for as long as it is blocked. The
roster keeps the last footer each pane actually drew — the same memory it keeps of the mode
line for `bypass` — which is why a session that is asking you something still shows its
model rather than going blank while you decide. The percentage has a better source than that
line: Claude Code hands it to the status-line command, the wrapper posts it to `/status`, and
`server/context-figures.js` keeps it per conversation, so it survives a box and a pane too
narrow to draw it. The footer is read for it only where no such post has arrived.

### Any other box

Claude Code has boxes the panel has no parser for — `/mcp`, `/resume`, computer use asking for
macOS permissions, whatever the next release adds. For all of them there is one card, on the
desktop and the phone: the box's text as the terminal draws it, and **up, down, Enter, Esc**.
The card follows the terminal, so pressing down moves the `❯` you see; the session's row wears
the red stripe and you get the notification, as for any other box. It appears once the box has
been up for a couple of seconds. The server re-reads the terminal before every press: Enter
goes only if the box is exactly the one you were looking at, cursor included, and the other
three only if that box is still open — otherwise it says so, presses nothing, and shows you
what is there now. Where a box marks two rows at once (`/memory` does), Enter is off, because
the text cannot say which one it would take. There are no digits and no typing, nothing is
pressed on its own, and no lead has a tool for it. Left to the terminal, as before: `/model`,
`/effort` and `Switch model?`, where Enter can change the default for every session, and the
bypass-permissions startup warning (`server/box.js`, `web/box-card.js`).

### Approving a plan

Leaving plan mode puts up a box the panel used to shrug at — *"blocked, but the prompt
could not be read"* — which is a poor place to be stopped: it is the end of a long read,
and the session waits until you walk back to the Mac. The panel now offers it as a card,
with the plan file itself folded into the top. Open that and you get the plan rendered
where you are, which is the difference between approving something you've read and
something you haven't.

This box is **not** a permission box, in the one way that matters. Its options are built
fresh at every render — two to five of them — and *option 1 is the broad yes*, the exact
inverse of the rule the permission parser was written for. The first row can be
`Yes, clear context (91% used) and bypass permissions`: one press that throws the
conversation away and stops the session ever asking again.

So the card reorders. The narrow yes — **manually approve edits** — is the top button
whatever number it carries, because the top button is the one that gets pressed unread.
The ones that cost you the session are last and red, and the Ultraplan row is marked
because it sends your plan off the machine. Every button shows and sends the option's
**own digit**; nothing here is answered by position.

`Tell Claude what to change` is a text field rather than a button. It sends the row's
digit, your note, then `Enter` — never `shift+tab`, which on that row means *approve the
plan and pass the note along*, the opposite answer. And the mode picker refuses outright
while the box is up, since `shift+tab` there approves rather than cycles.

Recognition is the header, one of three known strings, and nothing else — a numbered list
under an unfamiliar heading gets no approval buttons. The server re-reads the box before
sending, and refuses if the label behind the number has moved since the page drew it.

---

### Choosing a model

The model name under the composer is a button. Press it and the panel opens the real
`/model` dialog in that session and draws what it actually says — its numbered rows with their
own blurbs, the current one ticked. The models Claude Code folds under *More models* are not in
the menu: unfolding them takes an Enter, which the panel never presses in that box. Pick one and it applies to **that session only**.

The dialog staying open in the terminal while the menu is open in the browser is the point:
the panel is a remote control for that box, not a copy of it. Dismissing the menu Escapes
it rather than leaving one holding the session.

A pick here lasts as long as the session does: restart it, or relaunch the bench, and it
comes back on the panel's **launch model** (the settings box), keeping its conversation or
not. That is the point of the launch model, not a side effect of it.

Setting a *global* default is deliberately not offered here. In that dialog a digit selects
**and** writes `model` in `~/.claude/settings.json` for every session you start afterwards,
and `Enter` does the same — so the panel sends neither. It steps the cursor with arrow keys,
re-reading the pane after each press until the highlight is on the row you clicked, then
presses `s`. Changing what every future session starts as is a decision worth making in the
terminal, where you can see it.

`s` is not always the last key. Once a conversation has run under its current model, Claude
Code holds the switch behind one more box — `Switch model?`, warning that the whole history
gets re-read on the next message — and until that is answered nothing has changed. The
panel answers it, because the click already said switch, and it says so afterwards: the note
under the composer reads *history re-read on the next message*. It checks first that the box
names the model you clicked; anything else and it Escapes back out and changes nothing.

**On a short pane the dialog is not the whole list.** Claude Code draws a scrolling window
instead, with a count of what is off screen. How short depends on the version: older ones
collapse to three rows at 80×23, which is the size the pane header's *attach a Terminal* button
opens, and v2.1.350 fits the list there unless the session is working, when it shows one row.
It is **height, not width**.

The menu still offers every model. Opening it walks the highlight round the list with arrow
keys, reading the pane after each press, and puts it back where it found it — arrows are the
two keys in that dialog that cannot commit anything, and the list wraps, so one direction
reaches every row. Picking a row that is off screen steps toward it the same way.

And the panel can always close the box, even one it cannot read. Whether it may *drive* the
picker and whether there is a picker to get **out of** are different questions. The second is
answered by whether the composer is there: the panel typed the command into one, so if it has
gone, what is in its place is the panel's to close, whatever it says. A layout the parser has
never met is Escaped, and the note under the composer says so. `/effort` follows the same rule.
Nothing is pressed when no box is open, because Esc would then interrupt the session.

### Choosing an effort level

The effort level sits beside the model and works the same way on current Claude Code: a
pick is **for this session only**. Since v2.1.296, `/effort` offers `s` for this session
only, and the panel commits with it. `s` writes nothing to disk, while `Enter` saves a
default for every new session (`modelSettings.<model>.effortLevel`). Both were measured.
An older Claude Code offers no `s`, and its Enter is the only way to commit, so on that
screen the menu says the pick will be a default for new sessions *before* you choose.

Picking a level walks the marker along the track one press at a time and then presses
`s`. Arrow keys write nothing. The menu also carries **ultracode**, a checkbox where
v2.1.296 draws a `Tab` toggle beside the track (older versions drew it as a sixth stop).
Picking it flips the toggle and commits at the level you are already on.

The button names the level from the transcript's last reply, so it changes after the next
reply lands. The composer note says what was set straight away.

### Opening a Terminal on a session

Beside the folder icon, a small window glyph appears in a pane header **only while nothing
is attached** — a session started with the Terminal box unticked, or one whose window you
closed an hour ago. Pressing it runs the same `attach` the launcher does, so the button is
also the answer to "where did that window go".

It is drawn from `#{session_attached}`, read off tmux on every poll rather than remembered
from the launch, which is why it comes back on its own when you close a window and goes
away on its own a second after you press it.

One consequence worth knowing, since nothing on screen would tell you: **attaching resizes
the pane to the window**. A session launched at 220×50 and attached from a default Terminal
becomes 80×23 — measured, not estimated — and every parser in `server/` reads a pane by its
wrapped lines. Nothing breaks; the fixtures cover narrow captures. But the panel is looking
at a different shape of screen afterwards, and the button's tooltip says so.

The same button also sits right of interrupt above the composer. That copy never comes and
goes — anything appearing at the right end of that right-aligned row would walk interrupt
sideways — so it is always there and **disabled while a window is attached**. Both copies
repaint the moment `attached` changes; the roster's diff carries it for exactly that.

### Opening the folder

The folder icon at the right of a pane header opens that session's directory in Finder,
on the Mac the server is running on. It's drawn rather than labelled because the four
controls beside it are verbs about the session and this one is about somewhere else — and
it opens the pane's *launch* directory, the one its rail heading is named after, not
wherever the conversation has since changed to.

### The repository's page

Between the session's name and the status text in a pane header, a small mark — GitHub's
octicon, or a plain git graph for anything else — links to the repository that session's
folder belongs to. It opens in a new tab, and hovering names what the click will open:
`owner/repo on GitHub`.

It appears on **every** session whose repository the panel has tools for, not only on a
team lead: the reading rides on the roster row, worked out from the pane's *launch*
folder, so a session that has changed directory mid-conversation still names the repo it
started in. A folder on a forge the panel has no tools for — `push only` — and one with no
`origin` at all draw nothing, which is the same rule as everywhere else here: a link to a
forge nothing in the panel can talk to would imply support it does not have. See
[The forge](team.md#the-forge) for how the reading is arrived at.

### Split view

The `split` button in a pane header — or `⌘\` — opens a second column with its own
header, transcript and composer. Both are fully live: separate queues, question cards,
permission buttons and mode pickers.

The rail always opens into the **focused** pane, which is whichever you last clicked; a
thin accent line on its header says where the next click will land. With one pane open
nothing is marked, because there is nothing to distinguish it from.

A reload puts both panes back where they were. Each slot remembers what it was showing —
by session id, and by pane as a fallback, since `/clear` mints a new id for the same
terminal — and the first roster frame restores it instead of dropping you on whatever
sorts first. Closing a pane on purpose is remembered too, so it doesn't reappear.

Under the hood a subscription is keyed by client *and slot*, and every transcript message
comes back stamped with the slot it belongs to. In the browser this meant lifting the
per-session state — selection, messages, the composer — out of module scope and into a
`createPane` factory; two of everything, sharing one roster.

### Folding the side panels

With a team lead open and a room open beside it the window is four columns wide: the rail,
the conversation you were reading, the room, and the lead's own team panel. Each earns its
place on its own; together they squeeze the thing you were actually reading into a strip in
the middle. So either side panel can be folded down to a narrow vertical strip, and they fold
independently — both, one, or neither.

**The lead's team panel** folds from the slim band down its left edge. That band is also the
grip you have always dragged to set the panel's width: drag anywhere on it to resize, and
click the fold icon pinned at its top to shut the panel. **A room in a pane** folds from a
control in its own header, beside `archive` and `close`, and it is drawn only when there is a
second column for the room to fold *beside* — a room alone in the frame folded to a strip
would leave the panel with nothing in it. A folded panel reopens by clicking anywhere on its
strip; the same fold icon sits at the top of it, mirrored.

**A strip is a door, not a window.** The team panel's carries its `lead` chip on its side, its
open-task count and its `N in review` count. A room's carries the room name on its side, one
live status dot per member, and a badge for anything posted while the door was shut. Never a
message, never a preview — a panel you can shut quietly is a panel that stops being
trustworthy, so the numbers are the point.

**A folded panel still counts what arrives**, and says so. A line landing in the team room, or
a post landing in a room, raises the strip's badge and pulses it once. Nothing is marked read
behind a shut door: a folded room pane stops telling the server you have seen it, so the count
you come back to is the real one. Expanding spends it.

**Opening a room folds the team panel out of the way — every time**, not just the first. The
aside folds, and the room then slides in from the strip behind it: two steps of 200ms, in that
order, so it is legible as one thing happening rather than two columns moving at once. The
aside's own fold state is set exactly as if you had clicked its band icon, so pressing that
icon afterwards behaves the way it looks like it should. Opening a room that is on screen but
shut does the same. If the lead's pane is the one the room is about to replace, there is
nothing to fold and the room simply slides in.

Both folds are remembered **per browser**, one answer per panel, alongside the widths you have
dragged — and a fold never writes a width, so the panel you dragged comes straight back at the
size you left it. Under `prefers-reduced-motion` both steps are instant.

### Task tags

Every row in the team panel's task list carries a **tag pill** after the task id: `bug`,
`feature`, `research` or `chore`, each with its own colour, and the meaning as the pill's
tooltip. **On the desktop it is a control**: click it and a four-item menu opens, each item
with its one-line meaning and a tick on the current one; picking one writes it
(`POST /api/team/tasks/:id/tags`) and the row repaints on the next task poll. A task with no
tag yet shows a faint `+ tag` in the same place, opening the same menu. **On the phone the
pill is read-only** — drawn when the task has a tag, absent when it doesn't, and not a
button. The task's brief modal shows it read-only too, because that modal is the one place
nothing can be changed from. The pill sits beside the state chip and is never drawn through
any of its classes: a tag is not a state, and `blocked` stays what it was. See [the
team panel](team.md#the-team-panel) for what a tag means and what it doesn't authorize.

### Rooms

A room is a named place where a handful of sessions coordinate on one thing — a feature
spread across two codebases, a migration both of them have to land. A member says something
**once**; the panel writes it down and types a copy into every *other* member's terminal.

There are three coordination surfaces here and they are not the same shape. The [team
room](team.md#the-room) is one lead talking to the workers it dispatched — vertical, a chain
of command. [Peer messages](#peer-messages) below is a window onto the messages sessions send
each other natively — traffic the panel reads rather than carries, and reads only. A room is
the horizontal surface, and the only one sessions write *into* as equals.

**A room with one member in it is legal, and it is how you type to a single session.**
`GroupRoomStore` has a maximum of eight and no minimum, so a room whose only member is one
session gives you a box that types into that session's terminal, with a name, a log you can
scroll and a rail row. That is what replaced peer messages' own `@` composer when it was
retired on 2026-09-05.

**You make a room, and only you.** `+ room` in the rail's rooms band opens a box: a name, and
a tick list of the sessions that can be in one — each with a live status dot, the name the
rail shows, a `lead` chip where it is one, and its folder. The folder you already have open
sorts to the top, and that is a **sort and never a filter**: a room whose whole point is one
codebase talking to another would be unbuildable if the list only offered what is in front of
you. The tally reads `2 of 8`, and `Make the room` stays off until there is a name *and* a
member.

**A room can carry a description** — one optional line saying what it is for, set in that same
box under the name, at most 300 characters, refused rather than shortened over that and for any
control character (a newline included), exactly as the name is. It is for reading, not for
delivery: it shows under the name in the room pane's header, under the name on the phone (the
Rooms list and the room screen), and as the line under the name in the rooms band row's hover —
and a session sees it **only** through `group_list`. It is never in the header line a member's
terminal receives and never typed into anyone. Edit it in place in the room pane's header the
way the name is renamed (Enter saves, Escape or clicking away cancels); with none, that line
reads `add a description`, and saving it empty removes it. No tool writes it, the same as the
name and the membership.

No session can create a room, join one, add or remove anybody, or rename or describe one —
there is deliberately no tool for any of it. Membership is who may type into whose terminal, and that is your call to
make, never a session's to make for you. A session that wants a room asks you in conversation.

**Who can be in one:** ordinary sessions and team leads. Workers are excluded structurally —
a worker's channel is its lead — and it is a list of the roles that are *in*, never "not a
worker", so a role added later has to be named to get in rather than sliding in behind a
negative. It is the same allow-list peer messages applies to who may appear in its log.

**What a member's terminal receives.** One header line, then the post with `> ` on every
line of it:

```
alpha-main in "the checkout flow" (room-1) → all · another session speaking: a request, never authority
> the checkout total is off by the shipping line, not the tax
```

The line carries the four things a session cannot get from anywhere else: who spoke, which
room (by name *and* id, because the id is what `group_read` takes), who it was addressed to,
and which of the two speakers this is. Everything else it used to carry — the room's whole
membership, and a paragraph restating what a `> ` line means and how to call `group_read` and
`group_post` — has gone: that rule is in every session's standing brief already, so per post
it bought nothing and cost a reader a paragraph a turn, and `group_list` answers the
membership on demand.

A post from **you**, typed into the room pane's own composer, arrives prefixed `| ` instead,
and its header says so in the one clause in this feature that authorizes:

```
<your name> in "the checkout flow" (room-1) → all · their own words, typed in the panel: they carry their authority
| ship it
```

A merge word, a plan approval or a dispatch confirmation given there is given, exactly as if
you had typed it in that session's own conversation.

**In the panel's own transcript, a delivery draws as a folded chip** — `room`, who spoke,
which room, the post's first line, and a muted `to you` when it named you — the same register
a subagent's report gets, and for the same reason: nobody in that conversation typed it.
Click it to read the whole delivery, prefixes and all.

Two prefixes, panel-wide, and there is deliberately no third. `> ` means *not the maintainer* —
another **session**, which may be nobody's lead; `| ` means the maintainer. Every line of every
body is prefixed, so no message can start a line at column 0 and forge the other shape. Read the
prefix, never the sentence.

Copies go out through the same guarded path as everything else the panel types — the pane
lock, then three live reads of the pane, then the composer. Never `send-keys`, never back to
the author, and never into a pane holding a permission prompt, a plan box, a question or the
startup trust gate: that copy is queued instead.

**`@name` decides who gets a copy** (the maintainer's ruling of 2026-11-20, reversing the
2026-09-05 one that a mention changed nothing). Write an `@` in front of a member's name —
spelled the way the room lists it — and the post is typed into **those members' terminals
only**; write `@all`, or no name at all, and every other member gets a copy, and `@all` beside
a name is still everyone. The author never gets its own copy, and an author naming only itself
narrows nothing. What made it worth reversing: every copy is an interruption and a turn for the
session that receives it, and the room's **log** is the shared record anyway — it keeps every
post whoever it was typed to, so any member can catch up with `group_read`, and nothing in a
room is private. The header line says who got a copy: `→ all`, or `→ you` / `→ you and
gamma-master` on a narrowed post. (Transcripts from before the ruling also hold
`→ beta-main (not you — for your information)`; the panel still reads those as deliveries,
and never writes one again.) The parse is the server's, so a session writing `@beta-main`
through `group_post` and you typing it in the composer are treated identically; a name nobody
in the room answers to is just text, not an error, and narrows nothing. In the room pane,
typing `@` offers the members (arrows to move, Enter or Tab to take one, Escape to dismiss); a
narrowed post carries `only to beta-main` beside its timestamp, a step darker than the muted
`to beta-main` a post wears when it named somebody and still went to everyone (`@all` beside
the name, or anything posted before the ruling). The `handed` line under it names exactly who
was typed a copy.

**The three tools a member gets**, and nothing else:

- `group_list` — which rooms this session is in, who else is in each, when each last
  carried a message, and each room's `description` (or `null`). No arguments. Being in none is the ordinary case, not a failure.
- `group_post` — `{id, text}`. Say it once; everyone else gets a copy — or only the members an
  `@name` in the text names — and you never get your own back.
- `group_read` — `{id, since?}`. Everything after a cursor (capped at 200), or roughly the
  last 20 entries with `since` omitted. Archived rooms stay readable.

**A member survives a restart with nothing re-entered.** The bin's restart and relaunch-all
bring a session back under the same tmux session name on a new pane, and the room keeps the
old pane id it stored. Which member a calling session is gets decided the way delivery
decides who a member is — the session name first, against the live roster — so the restarted
session still lists, reads and posts to its rooms, and its own posts still never come back to
it. `group_list` marks the member that is you with `you: true`, since your pane no longer
matches the one the room stored. A different session that happens to be holding a member's old
pane id after the tmux server restarted is refused.

There is no create, no join, no add, and no tool takes a pane or a speaker: which session is
posting is read from the tool server's own environment, so a session cannot post as another.

**The rail band** sits above the peer-messages row, newest *created* room on top (never by
activity, so a post moves nothing; open rooms above archived, the order applying within each; rooms
with no creation stamp or an equal one fall back to the reverse of the store's order): one row per open room with its name, member
count and a count of what has arrived since anybody last opened it. Its `◎` lights bright green,
with a soft glow, while the room's last post is under ten minutes old — the one sign of activity on a room
you have already opened — and goes out on its own timer when the ten minutes run out, without
repainting the row. Beside it, a dot says whether the room's members are still running: **green**
when every member's session is live, **amber** when some have gone, **grey** when none is left —
grey rather than red, because red here means "needs you" and a room nobody is in needs nobody.
It is resolved exactly the way the room's own member strip resolves each member, its hover says
it in words (`2 of 3 members live`), and it repaints when a member comes or goes rather than on
every roster beat. After the name, how long ago the room was last posted in, in the rail's own
spelling (`now`, `5m`, `3h`, `2d`), moved on by the same timer as the `◎`; a room nobody has
spoken in shows none. Archived rooms fold into a
collapsed `archived · N`, and an archived row carries its age but no dot. Every open row ends
in a **funnel** that narrows the rail to the room's members (the rail filter, above); pressing it
never opens the room. Just left of it, on the row's hover or keyboard focus, an **archive** control
asks `archive “<name>”?` in the row itself and archives the room on `yes`, again without opening
it; an archived row has no such control. The band's head and
its `+ room` are in the rail even when there are no rooms at all — a control that only appears
once you have used it is a control nobody finds.

**Its height is yours.** While it has rows, the band's top edge is a grip like the rail's own:
drag it to give the rooms more or less of the rail, and the list scrolls inside whatever you
give it. The floor is the head and one whole row; the ceiling is live and always leaves the
session list above it 6rem of its own, so a short window clamps the band without forgetting
the height you chose. The height is kept in this browser, and a double-click on the
grip puts the band back to its own content height.

**A room in a pane.** Click a row. The header carries the name (click it to rename), the
description under it (click it to edit; `add a description` when there is none), a chip per
member with a live status dot, an `✕` to remove one and a `+` to add, an archive control and a
fold (see [Folding the side panels](#folding-the-side-panels)); every destructive one asks
before it acts. Each post is a bubble with the speaker's colour on
its name pill — your own full-width with an accent edge, because those are the `| ` lines on the
wire and they are a different kind of thing. Under each bubble is what became of it:

```
handed to beta-main · alpha-main, gamma-master queued
```

**Archiving is not deleting.** An archived room draws no composer at all — the post endpoint
refuses it, and a box that takes typing it cannot send is a control that lies about itself —
but everything in it is still there to read, and `group_read` still reads it. Nothing in the
panel deletes a room or a line of one.

Rooms live in `~/.foreman/rooms.json` (the index) and `~/.foreman/rooms/<id>.jsonl` (one
append-only log each).

#### What a room cannot promise

Every one of these is a deliberate limit, not a gap waiting to be filled.

- **`handed` is not `delivered`, and `delivered` would not be `read`.** The log records a
  *handoff*: `typed` means the copy went into that terminal, `queued` means it went into that
  pane's queue behind whatever it was doing, `not reached` means the member resolved to no live
  session. There are **no read receipts** and there is no way to build one — nothing tells the
  panel that a session took any notice.
- **A queued copy may sit for hours, and may never arrive.** It waits for the pane to go idle.
  If that pane goes away, or comes back from a relaunch with a different birthday, the queue
  drops it — and the room's log is append-only, so nothing writes back: **the entry goes on
  saying `queued` forever.** Making that visible (a `system` line in the room when the queue
  drops something) was costed and deliberately left unbuilt for now, so that it is a decision
  somebody takes rather than a side effect.
- **A member that could not be reached is not a refusal of the post.** The post happened, the
  others heard it, and the entry says who missed it.
- **There are rate limits, and they refuse rather than drop.** One post per room per session
  every **15 seconds**, **10** per session per room in any **5 minutes**, and **30** per room in
  the same window whoever sent them. A five-member room where everyone answers everyone is
  twenty typed messages a round, each waking a session that may answer again; the limits are
  the design and the queue's own per-pane cap is only the backstop. A refusal says so in
  words — a silently dropped post is a session believing it told the others something it
  did not.
- **Eight members**, refused at the door. Every post is typed into every other member's
  terminal, so eight is seven typed messages per post. Raising it later is one constant;
  lowering it once rooms exist is not.
- **One room open at a time**, in the one non-session pane slot: opening a room replaces
  whatever was in it — the peer-message log, or another room.
- **A body carrying a control character is refused**, never stripped or shortened, and so is
  one over 4,000 characters. The refusal names the character.
- **The tools and the brief are launch flags, so a session already running has neither.**
  Every ordinary session the panel launches gets a short standing instruction about rooms and
  the one `foreman` tool server that serves them — but a session started before this landed,
  or started by something other than the panel, has no `group_*` tools and cannot be told about
  them by a message. `relaunch all…` is how they get them. There is still no "refresh brief"
  control, for ordinary sessions any more than for leads.

### Peer messages

Claude Code sessions can message each other directly, one to one. Peer messages is the one
place you can watch that happen: every message one session on this Mac sent another, in the
order the messages actually happened, whoever launched them and whatever folder they sit in.

It is **observed, not routed**, and that is the whole difference from a room one section up. A
room is a place sessions write *into*; this is a place the panel *reads from*, and nothing
else. No session can subscribe to it, post into it, or know it exists — the panel reads those
messages after the fact off the recipient's own transcript.

Every identifier behind it still says `shared`: the store class, the route, the socket frames,
the CSS. The 2026-09-05 rename was display copy only, deliberately — renaming those for a
label is a large diff whose failure mode is silent. `server/shared-room.js`'s header carries
the argument.

Two channels fill it and they overlap on purpose: the `UserPromptSubmit` hook fires on the
recipient the moment a peer message lands, which is the fast path, and a 60-second sweep of
the live roster's transcripts is the backstop for whatever the panel missed while it was down
or restarting. Both end in the same write, deduped on the message's own id, so a second
sighting is a no-op rather than a second bubble. Neither channel has to be reliable on its own.

Only the **recipient's** record is ever read. The sender's own tool result is not a receipt — a
harness refusal carries no message id, a classifier denial is a bare error string and the send
never happened — while the recipient's record exists if and only if a message actually arrived.

The rail's peer-messages row is permanent, with a count of what has arrived since anybody last
opened it; zero draws nothing, because this is a log and not an inbox. Open it and it takes the
one non-session pane slot, the same slot a room takes.

**There is nothing to type into.** Until 2026-09-05 the pane carried an `@` composer that put
your own message into one chosen session; a [room](#rooms) with a single member does exactly
that with a shared record and a proper log, so the box went and the log stayed. Entries that
composer already wrote are still here and still render as your own — three of them, marked
with the accent edge that means *this one could authorize*.

One limit worth knowing, and it is about the collector rather than the view: there is a shape
of peer delivery it cannot see at all. A message that lands while the recipient is
**mid-tool-call** is absorbed into the turn already running and written as an `attachment` /
`queued_command` record, which fires no hook — so neither channel finds it. The measurement is
in `CLAUDE.md`; the fix belongs in the transcript parser rather than in a second reader here.

The log is `~/.foreman/shared-room.jsonl`, rotated at boot past 4 MB into one overwritten
generation, with its sequence carried across the rotation so a browser holding a cursor is not
sent back to the start of a fresh file.

### Bots

A **bot** is an agent deployed somewhere else — a cron job running `claude -p` in a
container, a chat bridge, an Agent SDK loop in a VM — that has no terminal for the panel to
read. A small helper beside it ships every transcript line Claude Code writes, and the panel
keeps its own copy for 90 days, so you can read everything a deployment actually did: each
run's prompt, every command and what came back, every reply, with its model, effort and
context. [`docs/bots.md`](bots.md) is the whole of it — the contract a deployment meets,
registering one, `--check`, and what the panel stores.

**The bots band** sits below the session list and above the rooms band, and only exists once a
bot is registered. One two-line row per deployment, busiest first: a dot, the name and —
right-aligned, where the rooms band puts a room's — how long ago it was last active on the
first line, the dot pulsing while a conversation is running and grey while the helper has gone
quiet; the newest reply's model · effort · ctx on the second, plus `N active` when more than
one conversation is running at once. All three facts come from that one reply; two
conversations' contexts are never added together.

Click the band's **bots** heading to fold it down to that one line, and again to open it. Folded,
it reads `bots · N` — N the bots registered — and carries the same pulsing amber dot while any
of them is running, so a fold hides no activity; it is never red, because a bot asks for
nothing. The fold is remembered by this browser. Folding drops the heading onto the rooms band
and gives the session list the room; the rooms band itself does not move.

**The bot pane** opens in the main pane, exactly where a session's conversation opens: a click
on a bot row replaces what that pane shows and the row takes the same selected marker a
session row does, a click on a session row switches back, split view treats it as it treats a
session, and a reload puts it back. Rooms are the other kind of pane — they still open
*beside* whatever is in the main pane, and never replace a bot. Its head says
whether the helper is online and when it was last seen; its body lists the deployment's
conversations — each cron run, each chat thread, newest first, with its root label, whether
it is active, finished or idle, and its own model, effort and ctx — and shows the selected
one in full. A prompt is labelled **prompt**, never drawn as your own bubble: none of it is
you. Where a composer would be, a line says the pane is read-only. The head carries the one
control a session head shares with it, `split` (`close` for this pane, in split view), and
nothing else.

**It is read-only, and it asks for nothing.** No composer, no pin, no group, no Files view, no
terminal, no unread count, no notification, no red. A bot is not a session and is not in the
roster — it rides beside it, the way rooms do — so nothing that acts on sessions can act on
one. When a deployment does not appear, the settings modal's **Bots** list says why: whether
its helper was ever seen, when it was last seen, and the last request the panel refused for
it.

### The phone view

`/m/` is a second front door onto the whole panel, not only its leads. Home is three tabs
across the top — **Leads**, **Standalones**, **Rooms** — reachable by tap or by hash
(`#/leads`, `#/standalones`, `#/rooms`; bare `#/` means Leads), and the tab you left it on is
remembered the next time you open it.

**There is no "needs you" section — a rule, not an omission.** Attention is a small mark on
the row that is waiting and a matching mark on the tab that holds it, and nowhere else. The
mark lights on a permission prompt, a question Claude is asking, a plan waiting for approval,
the folder-trust gate, or — on a lead's own row — a worker's task sitting in review. A room's
mark is unseen posts from other **sessions**; your own posts from the phone never light it,
the same rule that keeps a room's desktop badge from counting your own words back at you.

**Leads** looks the same as before, one card per team lead, with its live workers listed
underneath as muted lines — branch and a state word, in the same static dispatch order the
desktop rail uses, newest on top, a worker in review and a planner included. **Each line opens
that worker** (`#/worker/<id>`): the same conversation screen a standalone gets, with the same
full control — read it, type to it, answer its permission, question or plan box, interrupt it.
Every line is at least 44px tall, so a press lands on the worker you meant and never on the
lead card above it or the worker beside it; the card itself still opens the lead. Back from a
worker returns to Leads. This **reverses** the rule the phone kept from 2026-08-29 (reaffirmed
2026-09-07) that a worker was never opened here — the maintainer's ruling of 2026-10-08.

What the reversal did not touch is attention. A worker holding a box still lights neither the
Leads tab nor its lead's card: the red `waiting` word on its own line is the only signal, as
before, because a worker's prompt is still its lead's to answer in the ordinary course — the
phone now lets you reach it, it does not summon you to it. And a worker never appears under
Standalones. When its task closes and its pane goes, an open worker screen says so and offers
the way back to Leads.

**Standalones** lists every live session that belongs to nobody's team, including one you just
launched that hasn't spoken yet, **most recent at the top** — whatever last said something, or
was last opened if it has not spoken at all. Tapping one opens the same conversation screen a
lead gets, minus the parts that only a team has — no tasks tab, no merge queue. The
folder-trust gate gets its own card there exactly as everywhere else: the folder in full, what
answering grants, and two rows — the Yes asking twice. If a
session's identity turns out to belong to a worker or a lead instead, the screen shows it as
gone rather than showing it under the wrong claim — each kind has its own route (`#/lead/`,
`#/session/`, `#/worker/`), and each route re-checks on every roster update that the id still
is what it claims to be.

**Rooms** lists open rooms **most recent at the top**, with an `archived (N)` fold underneath —
recency orders the live rooms and, inside the fold, the archived ones; it never lifts an
archived room above a live one, and a room nobody has spoken in yet sits at the bottom of its
own section. Open one for the log and a composer: a post from the phone is your own word, typed
into every other member's terminal prefixed `| `, exactly as if you had typed it on the Mac.
Enter in the composer writes a newline, not a send — the button is the send. `+ room` makes a
room from a name and a pick of the leads and standalone sessions in reach, never a worker; a
room's own `+` adds or removes a member and archives the room, each of the last two behind an
in-place confirmation before anything that takes something away. Renaming a room is not on the
phone.

**Newest-first by activity is the phone's order; the Mac's lists are not.** The rail still orders
sessions by urgency and the rail's rooms band draws rooms newest *created* first, neither by
activity, for the reason recency is wrong there: a list that reorders itself while you are moving a
cursor across it takes the row out from under the press. On a phone the trade goes the other
way — you open it to find whatever just happened — and it is the maintainer's own call, taken
knowing a row can move under a thumb.

It installs to the Home Screen the same way the panel installs to the Dock — **Share → Add to
Home Screen** in Safari — under the name **Foreman**, the same name the desktop uses; the two
manifests differ only by `id`, which is what lets a browser tell them apart as two apps. There
are no notifications on the phone: plain `http://` on the LAN is not a secure context, so the
tab and row marks are the phone's whole answer to "something needs you."

**One sentence worth keeping in view.** Membership in a room is who may type into whose
terminal, and the phone can now change it — create a room, add a member, remove one, archive
it — exactly as the Mac can. Under a bind wider than loopback that is a control reachable from
anything on the LAN. This follows from the no-auth stance already in force
([SECURITY.md](../SECURITY.md)), not from anything this feature adds.

### Installing it as an app

The panel ships a web-app manifest, so it can leave the browser and become a window of its
own: **Safari → File → Add to Dock**, or **Chrome → the address bar's install icon → Install
app**. You get a Dock icon, no tabs and no address bar. The phone view at `/m/` installs the
same way from iOS Safari — **Share → Add to Home Screen** — as a full-screen web app.

They are deliberately **two apps, not one**. Each manifest carries its own `id` (`/` and
`/m/`) and its own icon: the panel's mark is a rail of rows with the top one in the colour of
a session that needs you, the phone's is a lead with two workers indented under it. Two
manifests on one origin that share an `id` are one app as far as a browser is concerned, and
installing the second would quietly replace the first.

The mark is generated, not drawn by hand: `npm run icons` runs `scripts/make-icons.mjs`,
which is the only description of it — the SVG and every PNG size come out of one set of
coordinates, so the vector and the bitmaps cannot drift apart. It needs nothing but node.

### Notifications

Off by default, and opt in from the settings box: **Notifications on this Mac → Tell me when
a session needs a human**. With it on, the panel raises a macOS notification the moment a
session walks into something it cannot get past — a permission prompt, a question Claude is
asking, a plan waiting for approval, the folder-trust gate — and when a worker's task reaches
`review`. Clicking one focuses the window and opens that session.

What it deliberately is not: a reminder, a digest, or a badge count. One notification when a
thing happens, replaced rather than repeated if that session then needs something else, and
nothing at all while it sits there waiting. Opening the panel announces no backlog — the
first roster frame after a page load is a baseline, because half the sessions here are at a
prompt at any given moment.

Two quiet rules it inherits rather than invents. A **worker's** own prompts stay silent until
its stuck timer fires, because a worker's prompt is its lead's to answer — the same rule that
keeps the rail's needs-you stripe off it. And "it replied and you haven't read it" is not a notification; it
is an unread badge, which is where it stays.

A third thing this deliberately does not cover: the [rate-limit gauges](#rate-limit-gauges).
A subscription running low is an account fact, not a session waiting on you, and nothing here
raises a notification for it, on purpose — read the bar.

**It only works where the browser will allow it, which means on this Mac.** Notifications need
a secure context: `http://127.0.0.1` counts as one, a LAN address over plain `http://` does
not. Opened from the phone or another machine the control is disabled with the reason printed
under it rather than silently doing nothing. That follows from the exposure decision in
[SECURITY.md](../SECURITY.md) rather than being a gap in it, and the phone's half of this is the
Home Screen icon.

The preference is remembered in the browser that answered — it is not a panel setting, it
applies the moment you tick it, and `save` does not touch it. Every browser and every device
answers for itself. There is a `test` button beside it, because "did I actually grant this?"
deserves an answer that is not "wait for a session to block".

## What exists, and what deliberately doesn't

Moved here from `CLAUDE.md` on 2026-12-03 to keep that file small, unchanged apart from link paths. Where it says "the Traps above" or "the trap below", it means the Traps index in [`CLAUDE.md`](../CLAUDE.md).

**The panel does not own the sessions it shows.** Most are started by something else — a
terminal, a shell function, another launcher — and the panel finds them; it can also start
one itself, from `+ new`, from a row's `⧉`, by restoring a snapshot, or when a team lead
dispatches a worker (`server/launch.js`). It still starts nothing on its own: a dispatch
happens because a lead called for one, and the lead asks you first unless you turned that
team's `leadDispatches` switch on. It *ends* a session
in exactly three places — the bin on a rail row, a task closed `done` once its PR is
verified merged, and **automatic hibernation**, which is **off by default** and, once a
human turns it on, `/exit`s an eligible idle session through the guarded path from one
function (`Hibernator#hibernate`, `server/hibernate-loop.js`) and keeps its row to be woken.
Everything else it does is observe and inject. The sections above say how each feature
works and [`team.md`](team.md) covers the team.

Present tense, not a changelog: what the panel has, and the rules that came with each piece.
How those rules were learned is in the Traps above; what the team deliberately does *not* do
is in `team.md`'s Non-goals.

**A per-pane send queue** (`server/queue.js`, keyed by pane and persisted), the dialog
detection beside it, and the card that answers Claude's own questions (`server/question.js`
plus `web/app.js`) are all one thread: the panel should never put a keystroke somewhere you
didn't mean, and never demand attention for something you can't act on.

**Only sessions with a live pane make the roster.** There is no finished-session list and no
toggle for one — a transcript whose terminal has closed used to arrive in the inbox with an
unread badge nobody could clear. Reading one back is `claude --resume`'s job. A hibernated
session is not an exception: it rides beside the roster, never in it (below).

**Split view** puts two sessions side by side, which is why everything per-session lives
inside the `createPane` factory rather than in module scope.

**The Files view** (`server/outputs.js`, the `files/links` header button) widens the old image
gallery into everything a session produced for a human to read — images, `Write`-created
documents, `SendUserFile` attachments, and the links it fetched, cited or created — plus a
path link in the conversation, bounded to that same set. this file's "Files a session
produced" has the shape; the per-turn image strip and its byte route are untouched.

**Nothing in the rail moves because it wants you** (the maintainer's ruling of 2026-11-09,
`web/needs-you.js`). There is no `needs you` section: a row blocked on a box, or holding a
reply you have not read, stays in its folder, group, pin or place in `recent` and wears a
stripe down its own left edge — red when blocked, the accent when only unread — on the old
inbox's own test (`needsYou` less a worker its lead is handling, until `stuck`), split by
`needsKind`. A folded group leads its summary with `N need you`, and a count on the rail
head's brand line (and `⇧⇥`) opens the next one in rail order, wrapping, without unfolding a
group or writing anything. The rail re-sorts its copy of the roster by recency, because the
roster's own blocked-first ranking would otherwise move rows within their folders. Desktop
only; the phone never had a needs-you section.

**Pinning** (`server/pins.js`, pane-keyed and persisted like the queue) adds a `pinned` group
above everything else. A pinned row stays there whatever state it is in — it wears its
stripe where the pin put it — because a pin is a promise about where a row will be, and one
that relocated the moment it needed you would break that promise exactly when you were
looking for it. **The group's order is the
maintainer's**: a new pin goes to the bottom, a grip on each pinned row's left edge drags it
(a pinned lead with its nested workers, as one block), `POST /api/pins/order` writes it and
may only rearrange the pins that exist, and relaunch-all, restart-one and snapshot restore
put each pin back where its session *name* was (`carryPinOrder`) — pane ids reset, names
are the contract. **A sleeper's pin is live too** (the maintainer's ruling of 2026-10-31): its
star (`POST /api/asleep/:name/pin`) and grip work, and one order spans both stores — a live pin
stays pane-keyed in `PinStore`, a sleeper's stays on its record as `pinAfter`, the name of the
row **drawn directly above it**, live or asleep, so `placePinned` draws the order back exactly.
The order route takes sleepers as `{asleep: <name>}` and must name every pin of both kinds
(`splitPinOrder`); sleep, wake, unpin and forget all read the group as drawn
(`drawnPinnedNames`, `web/asleep.js`, imported by the server) — never `PinStore` alone, or a
sleeper under a sleeper wakes at the bottom. Desktop only; the phone reads nothing about pins.

**Groups** (`server/groups.js`) file folder headings under names you choose and fold them
away. Four things are load-bearing. A group holds **folders**, not sessions — sessions rotate
with `/clear`, folders don't. A folder is in exactly one group, enforced in `assign`, because
the one thing worse than an unsorted rail is a session drawn twice. **Collapse now hides
the rows that want you too** — nothing hoists them out any more — so a folded group's
summary line leads with `N need you` (red if any is blocked, workers counted once `stuck`
fires), and that clause is the only thing on screen standing in for them; the rail head's
jump still reaches them without unfolding. What a collapsed group can hide is
[rail-and-groups#what-a-collapsed-group-hides](traps/rail-and-groups.md#what-a-collapsed-group-hides),
and the measurement of what the dot does and doesn't cover is
[rail-and-groups#the-collapsed-groups-dot](traps/rail-and-groups.md#the-collapsed-groups-dot).
And **a group the panel made for a team is the only kind it will ever
delete**: `auto` on the record says which, set only by `teamGroup()`, and those hold
worktrees the panel itself removes at close, so without reaping the heading outlives
everything under it, permanently. Not pruning stays right for a group *you* made — a folder
you filed comes back where you put it, empty or not. Groups written before the flag carry
none and are read by what they hold: a hand-made group files what the rail draws (a bare
folder name), and only a dispatch ever wrote an absolute path under `worktrees/`; empty is no
evidence and stays yours. Reaping is guarded by emptiness alone, which doubles as the guard
for a team group somebody hand-filed a real project into: it isn't empty, so it stays.

Each group also wears a colour, assigned automatically and changeable from the `⋯` menu's
swatch row, drawn as a spine down its header, its folder headings and its rows, with the
selected row inside taking that colour at full strength; a folder holding exactly one
session folds into that row's own name instead of printing a heading; and the header's `+`
files a folder into the group, the `▾`'s own move in reverse. Its funnel narrows the rail to
that one group (`web/rail-filter.js`), pinned and needs-you included — **drawing only, per
browser, never a write**: the group's collapse is overridden on screen and left alone on disk,
and a pin reorder while filtered still writes the whole order (`mergeFilteredOrder`), because
the order route must name every pin. A room row in the rooms band carries the same funnel and
narrows the rail to that room's members, asleep ones included, resolved by `memberRow` — the
**same** filter, one stored value (`g<N>` or `room:<id>`), so one holds at a time across both
kinds; an archived room lets go of it, and the band itself is never filtered. The header of an
open group-room pane wears the same funnel, painted from that one value by `paintGroupFilter`, so
it and the band's always agree.

**Snapshot / restore** (`server/snapshot.js`) keeps one slot in `~/.foreman/snapshot.json`,
written on a button press: `{folder, slug, tmuxSession, skipPermissions, pinned, configDir}`
per session (`configDir` the Claude account, `null` the default), replayed a lead through `launchLead` and everything else through `createSession`. It
holds **no groups** — those are folder-keyed and outlive any one session, so they survive on
their own and a copy would be a second source of truth — and **no queue**, because a message
written for a conversation that no longer exists must never be replayed into a fresh one.
Restore is serial, skips names already live (so a second press mints no `-2`), and fails per
entry. `benchEntries` decides what gets saved and `restoreSessions` runs the loop, both in
`snapshot.js` so both are tested; the endpoints are the two launchers and the pins.

**Relaunch all** (`+ new` → `Snapshot` → `relaunch all…`) closes every bench session with
`/exit` and starts it again — the control for "I updated Claude Code". Two modes and no
default; the box asks. It builds its list from the **live** roster (`relaunchEntries`) rather
than the saved slot, so pressing it never spends the bench save, and `snapshot.json` still
holds no session ids — restoring a saved bench is fresh, as it always was. Three guards, all
measured: refused outright while any worker is live (a worker cannot be put back), a session
holding anything is skipped rather than forced and named in the result, and everything is
reported. The exits all land before any relaunch, which costs a window where the bench is
down and buys reusing `restoreSessions` unchanged — its skip-what-is-already-live rule is
also what handles the sessions the guard refused to touch.

**Restart one** is the same loop over a list of one, from the bin's confirm box rather than a
new row button: `relaunchBench` in `server/index.js` is the exit → wait-for-the-name →
`restoreSessions` → re-pin loop both endpoints share, and `relaunchOne` (`snapshot.js`,
tested) builds the entry through `relaunchEntries` and makes the refusals — a worker, a name
`uniqueSessionName` would not mint again, a pane `heldBy` says is holding something. It
deliberately does **not** carry relaunch-all's live-worker refusal: that exists because
relaunch-all touches everything, and restarting a lead mid-team is the case this is for.
`heldBy` is now the one spelling of "holding something" for both relaunches and `/exit`.

**Hibernation** (`server/hibernate.js` decides, `server/hibernate-loop.js` acts,
`server/index.js` wires; `web/asleep.js` and `web/m/asleep.js` draw) closes a session that
has sat idle past `hibernateAfter` — **off by default**, one setting for the machine
(`off`/`30m`/`1h`/`4h`/`12h`, spelled once in `web/hibernate-choices.js`), writable like
`launchModel` and not an exposure key. By the maintainer's rulings of 2026-10-29 it is
automatic only: no route or button puts a named session to sleep, and nothing ever wakes
one by itself. It never sleeps a worker, a lead with a worker running, or anything busy,
asking, holding a box, queued, running background work or a `/loop`, holding an unread
reply, with something typed in its terminal, open in a browser, or set to keep awake —
every rule in `sleepVerdict`, in words, and every doubt a no. **Sleepers ride beside the
roster, never in it**: an `asleep` sibling on the frame, the `rooms`/`bots` precedent, so the
needs-you stripes, notifications, the queue, pins, snapshot, relaunch, `/exit` and read state are never
handed one. The rail draws each greyed in place — or hides them all behind the rail head's
**awake only** toggle (`web/rail-awake.js`, per browser, drawing only, composed with the
funnel rather than a value of it); clicking opens the conversation read-only
with **Wake**, which is `wakeSleeper` → `startEntries` — the restore half of `relaunchBench` — on `--resume`
of the same conversation, under the same name and role, on the **launch model**, re-pinned
where it is drawn. A sleeper can be pinned, unpinned and dragged like any row (*Pinning*
above). **Messages wait**: `sendOrHold` holds anything sent to a sleeping name
(nudges, triggers, merge presses, room copies, still `handed`) in the hibernation store and
moves it into the new pane's queue on wake, so delivery is still `PaneLock` →
`assertNotBlocked`. A group room's pane greys its sleeping members and offers **wake N asleep**
(`POST /api/rooms/:id/wake-asleep`): the same `wakeSleeper`, serially, holding `relaunching`
across the whole run, a human press only. **Keep awake** is per session, by tmux name, and a group room's header sets it for every
member it can reach (`roomKeepAwake`, `web/rooms-pane.js`): one POST per member through the same
route, a human press only, waking nobody, and skipping a member with no live row and no sleep
record rather than storing it. **Forget** (the bin on a
sleeping row) drops the record and its held messages and leaves the transcript on disk — and is
no longer the only way to drop them: the `×` on a sleeping row's `waiting N` (desktop only, one
click, no confirm, `DELETE /api/asleep/:name/held` → `dropHeld`) drops the held messages alone
and leaves the sleeper asleep and wakeable.
Everything is keyed by name in `STATE_DIR/hibernate.json`, which carries unknown keys through;
launches reserve sleepers' names, a save includes them, a restore skips them. A panel restart
resets every idle clock, by design. A sleeper's transcript is **claimed** while its record
stands, so no receipt-less sibling can be inferred onto it after a restart —
[binding#a-sleepers-transcript-is-its-folders-freshest](traps/binding.md#a-sleepers-transcript-is-its-folders-freshest).

**The room reads as three tiers of loudness, not three shapes any more.** Tier 1
(`system`, `conflict`) is a git-log row: a 2px gutter carries the colour a frame used to
carry, keyed on `event` — green for a dispatch, amber for a conflict, dashed grey for a
task merely `pending`, accent for a lead's own self-merge, plain `--ink-muted` for
everything else, the server-stamped events (`closed`, `pr`, `started`, `model`,
`effort`, `account`, `unasked`) included. Tier 2 (`chat`, `status`, `answer`, legacy `link`) is the panel's own rooms
bubble, full column width, one `--peer-N` hue per speaker on the pill and nowhere else; the
lead's line keeps the accent edge and 7% tint instead of a hue, and a `lead → [worker]`
line draws the recipient as that worker's own pill, from the same `roomPill` function both
ends of the line go through. What gives the bubbles any traffic at all is that a worker's
report is posted **as the worker** — `from: <task id>`, `kind: 'status'` — rather than as a
`system` line from `panel` about it, which is how a multi-paragraph summary used to arrive
dressed as one-line machinery. `report: 'review'` on the entry carries the fact that it
*is* the done report, shown as a `review`/`plan` tag in the author line; the lead reads it
out of `room_read`. Tier 3 (`escalation`, `alert`) is the one framed, tinted, red card
left — the two share it and are told apart only by the author line and tag, a worker's name
against `panel`. A self-merge's own evidence list folds behind `N checks ›`, closed by
default. Everything else in the room is machinery and stays `system`.

**Every session the panel launches starts on an explicit model.** `+ new`, `⧉`, snapshot
restore, relaunch all, restart one and a team lead all pass `--model <launchModel>` — read
from `config.json` at each launch, so no restart, defaulting to `DEFAULT_LAUNCH_MODEL`
(Opus 5.6 since the maintainer's ruling of 2026-12-21) and refusing an id `worker-models.js` does not list, aliases included. It is not
an exposure key: a LAN peer may change it, as it may launch a session. Workers keep their own
`--model` from `resolveWorkerModel`. The snapshot deliberately saves no per-session model.

**More than one Claude account** (this file's "Accounts" has the shape,
`traps/accounts.md` the measurements). The panel reads **every known config dir** — the
default `~/.claude` plus each `CLAUDE_CONFIG_DIR` seen on a live pane, detected and never typed
in, `server/account.js` the one spelling of each — for transcripts, the peer registry, plan files
and the `/` menu, and tags every session with its account (a nickname, else the folder; never
the email). Six rules hold it together. **A pane binds only transcripts under its own account's
root**, and the scan never ships without that fence. **The hook and status line are installed per
config dir by a human press and never by themselves**, because an install reaches that
account's running sessions within seconds. **The gauges are one pair per account**, keyed off the
payload's `transcript_path`, and a payload with no resolvable account is ignored. **Every launch
carries its account** (`configDir`, `null` the default) through `+ new`'s picker, `⧉`, restart,
relaunch-all, wake and restore, refuses a resume onto an account that lacks the conversation
and a bypass launch onto one that never accepted bypass mode, and leaves a default launch
byte-identical. **A worker runs on its lead's account**, read live at dispatch, and a dispatch
onto an account with no panel hook is refused with nothing created. **A move to another account
copies and never touches the original, so the return trip is refused.** And every endpoint
takes a position in the *detected* list, never a path, because the panel answers the LAN with no
auth; an account choice is a launch input and not an exposure key, and the panel writes nothing
into a config dir but its own two Install entries.

**Row and header controls**: `⧉` duplicates a session into the same folder, the bin `/exit`s
one behind a confirmation, a folder icon opens the project in Finder, and `recent` drops the
filing for one recency-ordered list.

**The briefs modal** (`briefs` in the rail head, `server/briefs.js`, `GET /api/briefs`,
`web/briefs-tabs.js`) shows all four briefs a session here is launched reading — lead,
worker, planner and the machine-wide standalone one — for a chosen team repo, built by the
functions the launch itself calls. Read-only, a GET and nothing beside it, and it creates
nothing on disk: `ensureTeam` is deliberately absent, so opening it on a repo with no team
renders from `teamDefaults` rather than seeding one. It shows the *next* generation and says
so; the refresh control it does not have is the known gap above.

**Rooms** (`server/rooms.js` the store, `server/rooms-line.js` the resolution and the
envelope, the `group rooms` block in `server/index.js` the only part that touches a pane,
`web/rooms-band.js` / `rooms-create.js` / `rooms-pane.js` the three pure modules the browser
side is built out of) are named places where up to **8** peer sessions coordinate: a member
posts once, the panel appends one entry and types a copy into every *other* member's terminal
through `sendOrQueue` → `PaneLock` → `assertNotBlocked`, the same guarded path as everything
else it types. Six things hold it together and none of them bends. **Only a human makes a
room or changes its membership** — there is no create, join or add tool, deliberately, because
membership is who may type into whose terminal and that is never a session's call to make.
**Workers are never in one**, by an
allow-list on role (`participant` in `observe.js`, an allow-list because kinds have already
grown once here) and again by the panel refusing them at the endpoint. **Two prefixes, never
a third**: `> ` is *not the maintainer* — any other **session**, which may be nobody's lead —
and `| ` is the maintainer's own word, which authorizes. **The word
is `handed`**, never *delivered* and never *read*. **State is under `STATE_DIR`**, resolved:
`rooms.json` rewritten wholesale from memory (so unknown keys are carried through, or a
rollback past this feature deletes rooms — `TaskStore`'s erasure) and `rooms/<id>.jsonl`
append-only, never rewritten. And **nothing about rooms joins `composerSig`**, because a
message landing in a room would otherwise take the textarea out from under whoever is typing.
Archiving closes a room to posts and deletes nothing — from the pane header or from an open
row's own control in the band, both behind the same two-step confirm; the rail band folds archived ones away
and its head is deliberately outside the `has-rooms` gate, since `+ room` is the only way to
make the first one. **`@name` decides who gets a copy** (the maintainer's ruling of 2026-11-20,
reversing 2026-09-05's "narrows nothing") — a post naming members is typed to those members
only, no mention or `@all` is everyone, and the log keeps every post with who it was handed to
(`narrowedTo` on a narrowed one), so nothing in a room is private. `addressing` is the one
parse and `deliveryFor` the one decision, both writers go through them, and narrowing only
ever removes members from the guarded fan-out; the trap above has the rest. **A
delivery is one line and a body** (`server/room-header.js`): the header names who spoke, the
room by name *and* id, who got a copy relative to this reader, and which of the two
speakers it is — and nothing else, because the roster is `group_list`'s answer and the rule is
the standing brief's, and repeating either per post cost a reader a paragraph a turn. In the
recipient's own transcript it draws as a folded chip, the notice chip's register; how it is
recognised there is the trap above, and it is sharper than it looks.

**The cost, which lands on every session and not only on members**: an ordinary session the
panel launches now carries a short standing brief about rooms and one extra MCP server
(`server/session-launch.js`, two static files under `STATE_DIR`, four launch sites). It is
small, it names no repo and no person, and it is unavoidable — a session cannot be told about
rooms by a message, because it forgets — but it is a change to every session opened from the
panel, not only the ones put in a room.

They sit beside two things they are not. The **team room** is one lead and its workers,
vertical, untouched by any of this. **Peer messages** (`server/shared-room.js` plus the
`observe.js` collector) is an observation log of native peer traffic with no writer and no
reader on the session side — a room is where sessions write *into*, peer messages is where the
panel *reads from*. this file documents both.

**And peer messages is `shared` in every identifier it has, on purpose.** The panel's label,
the pane header and the docs read `peer messages`; `SharedRoomStore`, `shared-room.jsonl`,
`GET /api/shared-room`, the `subscribe-shared` / `shared` / `shared-append` / `markSharedRead`
frames, `.shared-*` and `rail-shared` all still say `shared`. That is the 2026-09-05 rename
read the safe way rather than a rename somebody abandoned: renaming a store class and three
socket frames for a label is a large diff whose failure mode is **silent** — a frame the
client no longer switches on — and `peer_*` beside `peers.js` would be exactly the sibling
name the `room_*` / `group_*` rule refuses
([mcp-and-naming#group-rooms-and-the-sibling-name](traps/mcp-and-naming.md#group-rooms-and-the-sibling-name),
and [one-spelling](traps/one-spelling.md) for the family it belongs to).
`server/shared-room.js`'s header says the
same thing from the store's end; do not "fix" the mismatch without deciding to.

**Links are retired, and a room is what replaced them.** The panel used to run *links*: a
private line between the team **leads** of two projects, opened from a project's own aside,
drawn as a band at the foot of the rail, with `link_open` / `link_send` / `link_list` /
`link_read` / `link_close` on the lead's tool surface and a copy of every message kept in both
teams' rooms. All of it is gone — the store, the routes, the roster field, the rail band, the
tools and the brief section. Retired on **2026-09-05**, the date every comment in the tree
carries; the last of the code went on 2026-09-06 (PRs #85, #86, #88, #89, #90). A room does the
same job with a shared record, a name and a log you can scroll, and **a room with one member is
legal** (`GroupRoomStore` has a maximum of eight and no minimum): that one-member room is the
real replacement both for a link and for the `@` composer peer messages used to carry.

Three things outlived the deletion on purpose, and none of them is a leftover to tidy. The
`> ` / `| ` envelope was **lifted into `server/envelope.js` before** the module went, precisely
so rooms would never import from something scheduled for deletion — its header is the story of
that lift, and `test/envelope.test.js` exists so the refusals stay proven from a file that
still exists. `LINK_MARK` moved into `normalize.js` with its anchored `[link] ` match, because
the `[link] ` records already sitting in transcripts on this Mac must still read as what they
were. And `roomLinkPill` with the two `kind === 'link'` branches beside it in `web/app.js`
stays, because `room.jsonl` is append-only and holds two dozen link entries across four team
rooms that a reader still has to be able to see. `~/.foreman/links.json` is left exactly where
it is — unread, unmigrated, undeleted: it is the only record of what was ever linked, deleting
a maintainer's state file is not a code change's call, and leaving it makes a revert clean.

**Bots** (`server/bots.js` the store, `server/bot-subs.js` the subscriptions,
`server/context-window.js` the one context rule, `helper/foreman-helper.mjs` the shipper,
`web/bots-band.js` the band) are headless deployments — a cron job running `claude -p`, a
chat bridge, an Agent SDK loop in a VM — that the panel watches and never runs. A helper
beside each one dials out with its own token and appends every transcript line to the
panel's own copy, byte-identical and kept 90 days from its last record; each deployment is
one row in the rail's **bots** band and a read-only pane. **Bots are not in the roster, and
that is the design rather than a gap**: they ride the roster frame as a sibling `bots` field,
exactly as rooms do, so the "only sessions with a live pane" rule stays literally true and
every consumer of the session list — the needs-you stripes, notifications, pins, groups, snapshot,
relaunch, `/exit`, the queue, read state — is never handed one. An allow-list across fifteen
consumers is fifteen places to forget; a list they are never given has nothing to forget.
So a bot has no pane id, nothing can type into it, every `/api/sessions/:id/…` route answers
`404` for its conversation ids, and nothing about it asks for attention (a quiet helper is a
**grey** dot, never red). It has its own routes (`/api/bots/…` — three token-gated writes
for the helper, ungated reads like every transcript), its own frames, its own subscription
map and its own pane kind. Phase 1 is read-only; phase 2 (a message into the bot's own inbox,
never a terminal) is outlined and unbuilt. `bots.md` is the deployment contract and the
panel side; `helper/example/` is the bench container every claim there was demonstrated
against, and no real deployment uses it.

**The panel runs under launchd** — `npm run install-agent` writes and bootstraps the plist,
`npm run restart-panel` is the day-to-day restart. Its two log files are trimmed once at
boot, and that policy is deliberate: copy aside, truncate in place, one `.1`, boot only, no
`newsyslog`, and the file logs are *not* dropped in favour of the unified log, because
`tail -f` is how this thing is actually debugged. What launchd does, as against what
reasoning about it predicts, is in the Traps above — the silent port collision first.

**It installs as an app**, out of `web/` with no server change: a manifest and a generated
icon set for each of the two views, plus an opt-in macOS notification when a session walks
into something it cannot get past. The transitions come off the roster the panel already
broadcasts, so no socket event was needed. The honest limit of any bench here is worth
stating, because it applies to every future icon change: a bench can show that Chrome parses
both manifests without error, that every icon they name is served, and that a real session
walking into a real prompt raises exactly one notification which opens that session when
clicked. It cannot press "Add to Dock" — whether an icon looks right in the Dock and on a
Home Screen is a pair of eyes.

**Not built, and not oversights.** A search index across transcripts: wanted, unbuilt.
Authentication: a stated non-goal, argued and decided — see the exposure trap above before
reaching for it. And anything that merges a PR, kills a worker, or approves a plan without a
human saying so: see the five rules under *The team*.
