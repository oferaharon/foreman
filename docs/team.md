# The team

[README](../README.md) · [The panel](panel.md) · **The team** · [Running it](running.md)

A **team lead** is a Claude Code session you talk to, which dispatches **workers** —
other Claude Code sessions, each in its own git worktree — and brings you only the
decisions that actually need you. You describe what you want in the composer; the lead
scopes it, asks before it starts anything, and reports back. **Non-goals** at the end of
this section says what was considered and deliberately left out.

Nothing about the panel's normal behaviour changes. A lead is a session in the rail, a
worker is a session in the rail, and you can select either one, read its transcript,
attach a Terminal, and type into it directly if you want to go over the lead's head.
Nothing here is headless or hidden.

![A phone-sized screen: the project name with a chat and tasks tab pair under it, then a
lead's conversation — a message sent to it, two tool calls folded into one-line chips, and
its answer — with a reply box at the bottom.](images/phone.png)

`/m/` is a phone-sized view of the whole panel now, not leads alone — three tabs, Leads,
Standalones and Rooms — and a lead's card lists its workers underneath, each line opening
that worker's conversation (since 2026-10-08; workers were never opened from the phone before).
See [the phone view](panel.md#the-phone-view) for the rest of it.

### Starting a lead

Tick **team lead** in `+ new`. That turns the launch into something different: it seeds
the team's state on disk, attaches a session-scoped tool surface, hands the session its
brief, pins the row, and forces the label to `lead` — so it becomes
`<prefix><repo>-lead`.

The forced label is enforcement, not tidiness. **One lead per project is permanent**: two
leads on one repo means two things writing one task list with no answer to "which lead
owns this worker?", so a second attempt collides on the name and is refused outright with
a 409. The tick also refuses a folder that isn't a git repository, since every dispatch
from such a lead would fail — it says so in the dialog rather than starting something
doomed.

A session's role comes from **launch flags, not files in the folder**: the brief rides
`--append-system-prompt-file`, the tools ride `--mcp-config` with `--strict-mcp-config`,
and the permission stance rides `--settings`. No repository gets a new file and no
`CLAUDE.md` is edited for any of this to work. That matters for a reason worth stating:
config placed in the folder would hand the lead's powers to *every* ordinary session
opened there. The strict flag has one cost, and a per-team list puts it back: see [The
repo's own MCP servers](#the-repos-own-mcp-servers).

A worker inherits the repo's own `CLAUDE.md` for free, because a worktree is a full
checkout — it follows exactly the house rules you do, with nobody wiring it up.

### What a worker is

A tmux session in a fresh worktree under `~/.foreman/worktrees/`, branched from a
freshly fetched `origin/main`, on a branch named after the task. The label the lead mints
names all four things at once:

| | |
| --- | --- |
| label | `add-a-search-index`, or `issue-14` when it came from an issue on the forge |
| branch | `agent/add-a-search-index` |
| worktree | `~/.foreman/worktrees/alpha-add-a-search-index/` |
| tmux | `foreman-alpha-add-a-search-index` |

So a worker reads like any other session in that repo, because it is named like one.
Workers nest under their lead in the rail, indented with a thin connecting rule, so a
team reads as one unit — in the order they were dispatched, newest on top, and they stay
in it: everything else in the rail re-sorts itself by what moved last, and a block you
read top to bottom should not rearrange because somebody spoke to the middle one. A worker
that is blocked or unread stays nested too — nothing in the rail moves because it wants you
— and once its stuck timer fires it wears the needs-you stripe there (until then it is its
lead's to answer, and wears none).

Which is why a team session gets a **third line**, and nothing else does: pinned to the top,
or filtered away from its lead, a worker has left its lead behind and the indent no longer
says anything. The line is a role and the one fact worth the width — `worker · agent/add-a-search-index`
under a worker, `lead · 4 tasks` (open ones) under a lead. The `lead` badge moved down onto
it rather than being repeated there; the meta line above is for *state* (bypassing, asking,
queued) and a role is not state. Every row that is not on a team stays two lines exactly as
it was, which is the whole reason this shape was chosen over a coloured stripe or a fifth
badge. A worker whose task is done, failed or abandoned loses the line entirely — the branch
it named has been merged or swept, and a row still pointing at it would be pointing at
nothing.

Worktrees live flat, outside your Code folder and outside Drive sync: a worktree inside
the repo can be committed by accident, one beside the repo pollutes the folder the rail
groups by, and a synced one means Drive uploading `node_modules` every time a worker
installs. A setup command runs once in a new worktree before the session starts, so a
worker's first act isn't discovering it can't run the tests — and the panel works that
command out from the project's own files (`package-lock.json` → `npm ci`, `Package.swift`
→ `swift build`, and so on; `server/setup-detect.js`) rather than asking anyone to type
it. When it genuinely can't tell, it says so and the worker starts without one.

Workers run in **auto mode**, like your own sessions, plus that project's own build and
test commands. Never with bypass, and destructive git — force-push, branch deletion, `gc`
— is denied regardless of mode, because a worktree isolates files but shares the real
repository's history. The consequence is the design: a prompt a worker actually hits is
not friction to engineer around, it is the signal. Routine work never asks; if a worker
stops, something is genuinely a judgement call.

**What a worker runs on is two team defaults, and the lead's word against them.** The
*model* is the lead's call per task, judged on its size and complexity; omitted, it is the
team's worker model (Opus 5.5 unless you change it). The *effort* is the team's worker
effort — `high` unless you change it — and the lead departs from it only rarely, for one
task, with a reason. Either departure is written into the room, which level or model and why,
so you can see when the lead called it wrong; an unknown model or level fails the dispatch
instead of starting anything. Effort reaches the worker as `claude --effort`, which lasts for
that session only and writes nothing to your own Claude Code settings. Before this existed
every worker inherited your global effort — xhigh, for Opus — whatever the task was. Haiku
4.5 takes no effort level at all, so a Haiku worker starts without one and its task says so.

**A worker runs on its lead's Claude account** — read off the lead's row at dispatch, so a lead
started on a second subscription dispatches workers that spend that subscription, and there is
no setting to disagree with it. It is said in the room (`runs on the <account> account`) when it
is not the default, and a dispatch is refused, with nothing created, if that account has no panel
status hook installed (settings → Account tags → Install) — a worker there would report nothing.
[`docs/panel.md`](panel.md#workers-on-the-leads-account) has the rest.

A worker outlives its PR. When it finishes it stays idle in the rail until the PR is
merged or closed, because the first thing that happens to a PR is somebody wanting a
change, and the worker that wrote it still holds every bit of context about why.

### Three boundaries worth knowing

Everything the team adds applies to **workers**, and nothing on screen says where that line
falls. Three consequences, none of which is a gap to be fixed:

- **The conflict scan only sees workers.** `server/conflicts.js` compares the task records
  against each other, and a session you drive by hand has no task record — so your own
  session and a worker can be editing the same file, in the same repository, and nothing
  will say so. Two workers doing it gets posted to the room; you and a worker does not.
- **The force-push denial lives in each worker's settings file.** `GIT_DENY`
  (`server/dispatch.js:79`) is written into the `--settings` a worker is launched with, at
  dispatch. It does not cover your own sessions, and it never did: a worktree isolates
  *files* while history stays shared, so the rule has to ride on the session rather than on
  the checkout.
- **Ordinary sessions get no worktree and no branch.** That is the design rather than an
  omission. The panel observes and injects, most sessions never came from it in the first
  place, and a tool that imposed a workflow on every session you started would be a
  different tool. They do carry one generated permission rule now — an allow for the
  panel's own `foreman` tools (`session-settings.json` in `server/session-launch.js`, via
  `--settings`) — but nothing beyond it: no deny list, no path restriction, no git floor.

### The repo's own MCP servers

A repo can declare MCP servers of its own in a checked-in `.mcp.json` — one that builds and
runs the app, say, or drives a simulator — and an ordinary session opened there gets them once
the repo's Claude Code settings approve them. A lead and its workers did not: they launch with
`--strict-mcp-config`, which is what keeps a role's tool surface known, and it drops every
server the repo declares. A hand edit to the generated file is overwritten at the next launch.

So each team carries a list, `projectMcpServers` in `team.json`, ticked in the team panel
(below). At every lead launch and every **build** worker's dispatch, `resolveProjectMcp`
(`server/project-mcp.js`) — one function, called by both, with the same repo and the same
list, so a lead and its workers cannot disagree — copies a server into that session's MCP
config only if **all** of these hold:

- it is on the team's list;
- the repo's `.mcp.json` declares it;
- the repo's **own** Claude Code project settings approve it — `enabledMcpjsonServers` names
  it, or `enableAllProjectMcpServers` is on, and `disabledMcpjsonServers` does not name it.
  Both `.claude/settings.json` and `.claude/settings.local.json` are read, from the **main
  checkout** — a worktree has no `settings.local.json`, since it is normally gitignored. The
  precedence is the one Claude Code itself was measured to use (v2.1.280): the two enable
  lists add up, a disable in either file wins over every enable, and the enable-all switch is
  read from the local file when that sets it at all, so a local `false` closes a shared
  `true`. Your user-level settings are not consulted: an approval the panel acts on for a
  whole team is one the repo's own files show;
- its entry carries no credential — in `env`, `headers`, the URL or a `--flag` in `args` —
  because the generated files are world-readable. The same refusal the forge entry gets.

Every name asked for and not given is said: an alert line in the room at the lead's launch
(restores and relaunches included) and at each dispatch, naming the server and the reason.
A copied server gets the bare allow rule `mcp__<name>` in that session's settings, so in auto
mode its calls are not routed to the classifier — and only a copied one: a name that was
skipped gets no rule. **Planners never get them**: a planner reads and writes one document,
behind a stance that walls it off from anything else.

Names are refused outright when they could never be right: `foreman`, `gitea` and `github`
(the panel's own entries use those keys, and `mcp__<name>` on one of them would reach its
tools), anything containing `__` (the separator inside a tool name), and anything outside
letters, digits, `-` and `_`.

**What it does not do: share the thing those tools drive.** A simulator, a device or a browser
is one thing on this Mac, used by every session here. The panel does not serialize it; the
lead's brief carries the rule instead — at most one worker that drives such a resource at a
time — and the worker's brief tells it so. A change to the list reaches the **next** lead
launch and the **next** dispatch; nothing already running is touched.

### Planners

Some work needs a plan before it needs code, and working that plan out in conversation
with the lead is the worst place to do it: it holds the lead up for as long as it takes,
and it fills the one context that has to last the whole project. So the lead can dispatch
a **planner** instead — a worker that reads the repo, writes one plan document, and stops.

It is a worker in every mechanical way: its own worktree, its own branch, the same room,
the same slot against the cap. Two things are different. Its brief tells it what a plan
contains — why, scope as a numbered list of dispatchable items, the rules that don't bend,
what done looks like, the traps it found in the code, and the questions it couldn't
settle. And it **cannot write code**: its permission settings deny edits to its worktree,
to every other worker's worktree, to the real checkout, and deny `git commit` and
`git push`. Its branch ends empty, which is the correct outcome. The row in the team panel
carries a quiet `plan` chip so it doesn't read as a build worker that achieved nothing.

The plan lands in your team folder, at `~/.foreman/teams/<repo>/plans/<task>.md` — a
plan is not a source file, and the point of it is that it exists before any code does. The
lead reads it as a document, never through the room, and brings it to **you**. The lead
does not approve plans; that is your call, the same way merging is. Once you have said
yes, the plan's scope items are the lead's dispatch list and its traps go into the briefs
of the workers that build it. Closing the plan task removes its worktree and branch and
leaves the plan where it is.

One honest limit: those are file-permission rules, and a shell redirect is a Bash call no
path rule sees. A planner that decided to implement anyway would have to deliberately
route around the panel to do it. It is a wall, not a sandbox.

### The room

A team's coordination log — one append-only file per team, shown in the right-hand panel
of the lead's pane, **view only**. You talk to the lead; the lead talks to the room. If
you want to reach a worker directly, select its row and use its own composer.

Messages are addressed. A worker only ever receives what was sent to it, so the worker
fixing the admin page cannot act on an instruction meant for the core feature — that
isolation is structural, not a matter of workers behaving well. Everything is rendered in
one stream so there is one place to watch, with system lines (dispatched, blocked, went
idle, PR opened) styled apart from workers' own words.

The room reads as three tiers of loudness rather than one flat list of identical cards.
Every entry gets a marker, an author line and a body; how loud it gets is carried by shape
alone, never by a step in the type size.

**Machinery** — dispatched, blocked, went idle, PR opened, a task closed — draws as a
one-line log row: time, author, a one-word keyword, the sentence, with a 2px rule down the
left gutter carrying whatever colour the line has. A dispatch is green — a worker starting
is the one piece of machinery that is good news — two workers on one file stays amber, and
a task merely recorded but not yet started is a dashed grey rule, quieter than the default
rather than louder. A lead merging on its own judgment is the accent colour, the same one
the panel spends on authority everywhere else. Everything else — including the
commonest machinery shapes, a task closing, a PR opening, a worker starting, a worker's
model or effort, a worker started without asking — gets a keyword and no colour at all: a hue here means *look at this*, and routine
bookkeeping is the opposite of that. The colour comes from what the poster said the line
*is* (`event: 'dispatch'` on the entry, or `kind: 'conflict'`), never from reading its
sentence, so rewording the message cannot silently turn a colour off.

**Talk** — a worker's own words — draws as a full-width bubble, in the same style the
panel's own [rooms](panel.md#rooms) already use: one stable colour per speaker, carried on
its pill and nowhere else, so a worker is recognisable by colour before its name is read.
The lead's own line is the one exception — an accent left edge and a faint accent tint
instead of a hue — and when it is addressed at a worker (`lead → [worker]`) the recipient
is drawn in that worker's own colour, so the same worker reads the same hue whichever end
of the line it's on. What gives the bubbles any traffic at all is that a worker's report is
posted **as the worker** — `from: <task id>`, `kind: 'status'` — rather than as a system
line from `panel` about it, which is how a multi-paragraph summary used to arrive dressed
as one-line machinery. `report: 'review'` on the entry carries the fact that it *is* the
done report, shown as a `review` or `plan` tag beside the author's name; the lead reads it
back out of `room_read`.

**Needs you** — an escalation or an alert — is the one framed, tinted card left in the
room, and the only red anywhere in it; red is a budget and this is the whole of it. The two
share the shape and are told apart only by who's speaking: an escalation is a worker, an
alert is `panel`.

![The room, read top to bottom: a green dispatch line, a worker's report folded to five
lines behind a quiet view more and tagged review with its branch, a grey PR-opened line, an
accent self-merge line folded behind 7 checks ›, a grey task-closed line, a second green
dispatch line, a plain started-working line, a lead → worker line addressed to that
worker's own coloured pill, and the start of that worker's own report bubble.](images/team-room.png)

**A long entry folds to five lines.** A worker's DONE report runs to several paragraphs
and this panel is 340px read beside the conversation with the lead — one report used to be
the whole room. Bubbles and machinery sentences both clamp, with a quiet `view more` inside
the entry; what fits keeps its own height and grows no control at all, because whether an
entry overflows is measured rather than guessed at from its length. **A self-merge's own
evidence list folds the same way**, behind a quiet `N checks ›`, closed by default — five
of them once cost a third of this panel's height on their own, in front of you every time
whether or not you were looking. On an escalation, only its `grounds` and what it's doing
meanwhile clamp; the question, its options and its recommendation stay open always, because
hiding four fifths of a decision behind a control is the exact failure the loud card exists
to prevent. Opening any of these leaves the reader exactly where they were and does not
count as scrolling away; what is open is remembered by the entry, so the next arriving line
does not fold it back under whoever is reading it.

The room is a log, not a transport: workers write to it and never read it, because
lead→worker already has a better channel — a message dripped into the worker's actual
composer, one per idle window, behind the same lock everything else types through. Those
are mirrored into the room so you can see them.

**The lead gets nudged.** A Claude Code session only acts when something gives it input,
so a worker finishing or blocking would otherwise reach a lead that had ended its turn.
When something in the room deserves attention the panel queues a short `[room]` message
to the lead, which reads and decides. A burst coalesces into one nudge, with a floor of a
minute per team and never more than one waiting at a time — otherwise a busy team spends
its day telling the lead it is busy.

**A room is not this room.** The panel also has [rooms](panel.md#rooms) — named places where
a handful of *peer* sessions coordinate on one thing, each member's post typed into every
other member's terminal. That is the horizontal surface and this is the vertical one: a team
room is one lead and the workers it dispatched, and it is a chain of command rather than a
conversation between equals. **Workers are never in rooms.** They have no `group_*` tools, the
panel refuses them by role at both ends, and a worker cannot be ticked in the create box —
its channel is its lead, and a peer telling it something would be an instruction from
somewhere its lead cannot see. A room post is never a substitute for `worker_send`, an
escalation or a dispatch confirmation. Nothing about rooms touches this room, the dispatch
path, or the merge path.

### The team panel

The right side of a lead's pane, stacked in three:

**Tasks** — every task the team holds, with its state as a chip. The chip is derived, not
just stored: a worker whose pane is holding a question reads `blocked`, and one that has
been blocked or silent past the team's timer reads `stuck` and pulses. Rows carry the
branch, a link to the PR once there is one, and a `✕` that abandons the task behind a
two-click confirmation — which refuses, with the reason on screen, while that worker has
anything open in its terminal. The lead's own `team_status` tool mirrors this list in its own
context, but only for open and pending tasks — a closed one comes back as a count plus a
short recent list, never its full record, so a long-lived team's merged history doesn't ride
along on every call.

**Every task also carries one tag saying what it is** — `bug`, `feature`, `research` or
`chore` — drawn as a coloured pill right after the task's id. It is not a state and has
nothing to do with the chip: `blocked` is the chip a worker earns by sitting on a question,
and a tag never reads or changes it. The lead sets the tag when it records or dispatches a
task (`what` on `task_add` / `task_dispatch`) and changes it with `task_set_tags`; you can
change it yourself by clicking the pill, and it stays on the task from `pending` to `done`. A
task recorded before tags existed shows a faint `+ tag` until someone names one. A tag
authorizes nothing: nothing starts, merges, orders or refuses a task because of it, and a
pending task still needs your own yes to start. The list is spelled once, in
`web/task-tags.js`.

![The task list: one task blocked with a link to its PR, two pending, one done and carrying
a deployed pill, one done plan task — each with its state as a chip and its branch
underneath.](images/team-tasks.png)

**Settings** — the autonomy toggles plus the team's knobs: how many workers may run at
once, how long a worker may sit stuck before the room is told, and the **worker model** and
**worker effort** every worker starts on unless the lead says otherwise — all editable while
the team is running, and a change reaches the next dispatch, never a worker already going. Three detected values sit beside them read-only, each with the reason
it was chosen: the **setup** command, read off the project's files; the **forge**, read off
the repo's own `origin` (see [The forge](#the-forge)); and the **base branch**. None of the
three is a box, deliberately — a wrong value there is a bug in detection, not something for
you to correct. Under them, **project tools**: every MCP server the repo's own `.mcp.json`
declares, with a switch each (see [The repo's own MCP
servers](#the-repos-own-mcp-servers)). A server the launch would not copy — unapproved in the
repo's settings, carrying a credential, or no longer declared — is drawn unavailable with the
reason under it, and can only be unticked. A repo that declares none shows one muted line.

**Room** — the log, below.

The whole panel folds down to a narrow strip from the band on its left edge, which is also the
grip you drag to set its width — see [Folding the side
panels](panel.md#folding-the-side-panels).

Split view is disabled for a lead, so the panel owns that half unconditionally. It is
unchanged for every other session.

### Stuck, silent, looping

The panel watches worker transitions off the same roster the rail draws, and posts the
interesting ones to the room. Three of them are failures rather than events:

- **Blocked too long** — past the team's stuck timer, the lead is told to surface it to
  you *even if it thinks it could answer*. A worker stuck that long is exactly what you
  want to see.
- **Idle and silent** — no room post, task not in review, past the same timer. The lead
  pokes it once; if it stays silent, it surfaces. (A post from the worker restarts the
  clock, so a talkative worker is never called silent.)
- **Looping** — the same message posted over and over. Surfaced, never acted on.

Each fires once per episode and re-arms when the worker's state changes. **Nothing kills
a worker automatically**, ever; ending a session is your call, or an explicit
instruction.

What the lead *can* do without asking you is stop a **turn**. `worker_interrupt` presses
Escape in a worker's terminal — the same key the panel's own interrupt button sends, down
the same endpoint — ending the turn the worker is running and leaving the session alive at
its composer. It is not `/exit`: nothing is killed, no worktree is swept, and the worker
reads its next message as though the turn had simply finished. It exists because a
`worker_send` reading "stop" is handed to the send queue and waits behind the very turn it
was meant to end, so the worker burns that turn first and only then reads you. The lead
reaches for it when a worker is looping or is still working on something you have
cancelled, and it can carry a message to deliver straight after the stop. **Nothing calls
it automatically** — no watcher, no loop detector: it is the lead's own judgment, per
worker, and every call writes one line to the room, so each time it pulled the cord is
visible to you. Stopping a turn is not a substitute for surfacing a stuck worker, and the
brief says so in those words.

### Conflicts

Two workers editing the same paths is the one thing they genuinely need to know about
each other, and the only broadcast the room carries. A scan compares what each worker has
committed on its branch *and* what is merely dirty in its worktree — the second matters
more, since a worker mid-task hasn't committed most of its work yet. An overlap is posted
once; the same pair with the same files never repeats, but a *new* shared file is news
again. The lead decides the ordering.

### Housekeeping

At boot the panel prunes stale worktree bookkeeping, and sweeps the worktrees of tasks
that failed more than fourteen days ago — the branch and the worker's leftover config
files go with it. It posts to the room *before* removing anything, never after. A failed
worker's worktree is evidence, which is why nothing touches it until it's two weeks cold.

### What the lead may do on its own

Every autonomous power is a per-team toggle, and they start **off**:

| Toggle | Default | What unlocking it means |
| --- | --- | --- |
| Answer design questions | off | the lead may answer a worker's `AskUserQuestion` box |
| Answer permission prompts | off | a machine pressing yes on permission boxes |
| Approve plans | off | plan boxes, which can clear context and bypass permissions |
| Flag worker conflicts | on | post to the room when two workers touch the same files |
| Lead merges without a prompt | off | its merge call stops at no prompt; what that grants differs by forge |
| Lead decides merges | off | the lead decides a merge per PR, within the conditions in [Merging](#merging) |

Behind every one of them sits a rule that is not a toggle: **the lead may answer only
when it can cite the grounds** — a line in the repo's own `CLAUDE.md`, a ruling you gave
it earlier, or something you said in the conversation it is still holding. "It seemed
reasonable" is not grounds; without them it escalates to you. Every autonomous answer is
posted to the room with its citation, so you can audit what was decided on your behalf
without reading a single worker transcript.

When the lead does answer a question box, it goes through the panel's own guarded
endpoint — the one that already knows about multi-select diffs, review screens and
preview panels — and never by typing keys at a terminal.

The lead also **never writes code**. Not a one-line fix, not "just this once": its
permission settings deny the checkout and allow only its own team folder. Reading is
unrestricted, including worker diffs, because reviewing the work is part of the job.

### The forge

**The forge is worked out per repo, from that repo's own `origin`.** There is no setting,
and no token is ever stored. One project can be on GitHub while every other is on a
self-hosted Gitea — each lead is given only the tools its own repo needs, and the panel
shows what it found on the team panel's `forge` line, read-only.

Detection asks two independent questions, and the answer is a pair: what does `origin`
point at, and is tooling for it installed here?

| Reading | What it means | What the lead does |
| --- | --- | --- |
| **GitHub** | `origin` is on github.com, and `gh` (preferred) or a `github` MCP server is installed | opens and merges PRs |
| **Gitea** | `origin` is elsewhere, and a `gitea` MCP server is registered | opens and merges PRs |
| **push only** | a remote is configured, no tools for it are installed | work stops at the pushed branch |
| **no remote** | no `origin` at all | work stops at the branch, here on this machine |

**Gitea means any Gitea instance** — self-hosted, or the hosted service at `gitea.com`.
There is no list of blessed hosts: detection reads your `origin` and the MCP servers you
have registered, never a particular address.

**What has actually been run, since these docs should claim only that.** The **Gitea** path
is the one this project was built against and is exercised daily, on a self-hosted
instance. The **GitHub** path was exercised end to end against a throwaway private
repository: a worker dispatched, committed and pushed, a PR opened with `gh pr create`,
merged with `gh pr merge`, and the task closed and swept.

**Any other remote reads as `push only` — branches are pushed and PRs are opened by hand.
Open an issue if you want another forge added.** That is GitLab, Bitbucket, SourceForge and
sourcehut today, and the invitation is meant literally: this list only ever grows because
somebody asked.

**Forgejo is untested.** It is the Gitea fork and its API is close enough that it may well
work — which is exactly why it is said outright rather than left to be assumed. Nobody has
run this code against it, so it reads `push only` like anything else until somebody does.

Two limits worth knowing before they surprise you. A **self-hosted GitHub Enterprise** or a
**self-hosted GitLab** cannot be told apart from a self-hosted Gitea by hostname alone, so
either reads `Gitea` if you have the gitea MCP server registered; the lead's first tool
call then fails, loudly, rather than doing something wrong quietly. And detection asks
whether the tooling is *installed*, never whether it is *logged in* — checking that would
put a network round trip on every repaint.

**Prerequisites for the GitHub path**, both of them ordinary and neither obvious:

- **`gh` on your PATH**, logged in (`gh auth login`). It is preferred over the GitHub MCP
  server on purpose: `gh` keeps its credential in the system keychain, while the standard
  MCP server carries a personal access token in its `env` — and a lead's `mcp.json` is
  written world-readable. The panel refuses to copy any MCP entry carrying something that
  looks like a credential, and says so in the launch result.
- **`gh auth setup-git`**, once. `gh`'s login is not git's: without this a worker's plain
  `git push` fails with *"could not read Username for 'https://github.com'"*, and the
  worker reports its branch as unpushed. Measured on a bench repo, not guessed.

### The base branch

Also detected, also per repo, also shown read-only: `origin/HEAD` if the remote names a
default branch, otherwise whatever branch the checkout is on. Workers branch from it and
`done` is checked against it — so a repo on `master` or `trunk` works, which it did not
when `main` was hardcoded.

### Who starts a worker

**The lead asks you before every dispatch, unless you turn that off.** It tells you what it
means to start — label, scope, one line — and waits for your yes.

Turn on **Lead starts workers without asking** (`leadDispatches`, off on every team until you
turn it on) and it stops asking: it starts as many workers as the work needs, up to **max
workers**, and tells you what it started. The switch is the team's, so it holds for every
session of that lead until you turn it off, and it is read at each dispatch — on and off
take effect straight away. A lead already running when you update to a panel with this
switch needs one relaunch to learn about it.

It waives the asking and nothing else. A worker still has to serve something you asked for; a
**pending** task still needs its own yes; merges and plan approvals still come to you (a
planner may be started unasked, and nothing is built from its plan until you approve it);
another session's `> ` line still authorizes nothing; and max workers is the limit. The panel
itself still starts nothing — no timer, no trigger. A worker exists because the lead called
for one.

A worker the lead says it started without asking is a line in the room (`unasked`), with what
you had asked for that it serves. With the switch off such a dispatch is refused and nothing
is created.

What the panel cannot enforce, said plainly, as under [Merging](#merging): **it cannot see
your conversation.** A lead that starts a worker you did not confirm and leaves `unasked` off
is not caught, and the bounds above are the lead's discipline rather than a wall. The switch
and max workers are settings in `team.json`, like every other toggle here; the lead's brief
tells it not to touch them, and nothing on this Mac stops it.

### Merging

Where the repo has a forge, work lands as a pull request. The lead opens it, tells you what
changed, and gives you the link. Where it has none, work lands as a branch: the lead tells
you what changed and the branch name, and you merge it locally.

**Closing a task as `done` is checked before anything is deleted.** Closing removes the
worker's worktree and force-deletes its branch, so the panel first requires that branch to
be an ancestor of the base — looking at `origin/<base>` and at local `<base>`, fetching
first, and refusing if it cannot tell. The refusal names what to do. Discarding work
deliberately is the *abandon* outcome, which is what that word is for.

**…and nothing is deleted until the worker's session is gone.** Closing types `/exit` into
the worker and waits for its tmux session to leave. A worker with background work running —
a shell, a monitor, a scheduled task — gets a *Background work is running* box from Claude
Code instead of an exit; the close answers it with *Exit and stop tasks*, since it is already
the order to end that session and delete its folder, and the room's close line names what
that stopped. A session that still has not gone is a refusal that changes nothing: the task,
its worktree and its branch all stay, and the room says why.

**Unless you say otherwise, the decision to merge is yours, and it is never inferred.**
Not from green checks, not from a timer, not from silence, not from the lead's own
confidence in the diff. On your explicit word, per PR, in conversation — "merge it",
"merge #49" — the lead performs the merge, verifies it landed, then closes the task, which
ends the worker's session and removes its worktree. The click is delegated; the decision
is not. There is a `mergePRs` toggle and it exists so the answer to "can it merge on a
trigger?" is visibly *no* rather than unspecified — it is refused everywhere, and cannot
be turned on from the panel.

**You can hand the routine ones over — per team, per PR, and only if you say so.** Turn on
**Lead decides merges** (`leadDecidesMerges`, off on every team until you turn it on) and
the lead may merge a worker's PR on its own judgment instead of waiting for your word. It
is not auto-merge and cannot become it: there is no trigger, no timer and no deferred
merge, and the lead has to ask the panel first, one PR at a time, through a check that
either allows that exact commit or refuses it.

What the panel enforces itself, computed from your own checkout, where nothing the lead
says can change the answer:

- the toggle being off — that is the whole answer, and the PR waits;
- the task's shape: this repo, in review, not a plan, with a PR recorded;
- **the head sha**: the lead passes the commit it read on the forge, and the verdict is
  bound to it. A branch that moved afterwards needs a new check;
- a branch whose changed files could not be read — an unreadable branch refuses;
- **the review paths**, below.

**The folders you always want to look at yourself.** `humanReviewPaths` is a short list of
paths — a file, or a folder and everything under it — that the lead may never merge on its
own. A PR touching any of them is refused, with the file named, and comes to you like
every other PR. `server` reserves `server/index.js` and does not reserve `serverless.js`;
these are path prefixes, not patterns, so the question stays "which folders do I want to
see?" rather than "which glob do I mean?". An entry it cannot read refuses the whole list
rather than dropping the bad line, because a shorter safety list fails in the direction of
merging something you wanted to see.

And what it cannot enforce, said plainly because it matters more than the rest: **the
panel never talks to your forge.** It holds no credential and makes no network call, so
"is this PR mergeable, are its checks green" arrives *from the lead*, in its own words,
and is recorded in the room where you read it back. That half is discipline, not a wall —
the lead's brief tells it exactly how to read a forge honestly, and every check it runs is
posted to the room, refusals included. A merge decided this way is named in the task's
close line; a task closed with no decision recorded says that instead, so a lead that
merged without asking leaves a visible gap rather than a silence.

The two toggles are independent on purpose. With **Lead decides merges** on and **Lead
merges without a prompt** off, the lead may decide and then still stop at a permission
prompt you answer — safe, and quietly back where you started, which is worth knowing
before you wonder why it stopped.

### The merge queue

A fixed list of the PRs waiting on you: on the desktop, in the control strip above the
composer beside the interrupt button; on the phone, in the same slot above the composer
that the answer cards use. One row per task in review — a link, what it touched, and a
`merge` button.

Pressing it doesn't merge anything. It types the merge sentence into your lead's own
conversation, exactly as if you had typed it yourself — the lead then does what it
already does: merges, pulls, restarts the panel if `server/` changed, verifies, closes
the task. When two or more waiting PRs touch the same file, `merge all` is replaced by a
sentence saying which ones and why, so you merge them one at a time instead; a single
PR's own button is never withheld, only labelled with what it shares.

### Where the state lives

Everything outlives the browser tab, and none of it is inside your repositories:

```
~/.foreman/
  teams/<repo>/
    team.json       config, the autonomy toggles, and the repo's MCP servers to carry
    room.jsonl      the room, append-only
    decisions.md    what you have ruled on, in your words — survives the lead's /clear
    plans/          one file per planner task; outlives the task that wrote it
  tasks.json        every task, its state, branch, worktree and PR
  worktrees/        one checkout per task
  worker-settings/  the per-worker permission file passed at launch
  worker-logs/      setup command output
```

`decisions.md` is the load-bearing one, and the least obvious — it has its own section
below.

**Which directory that is, is resolved rather than fixed.** `$FOREMAN_STATE_DIR` first, then
`~/.foreman` if it is already there, then the directory an older build of this tool used if
*that* is there, then `~/.foreman`. A fresh install only ever meets the first and last, and
the `State:` line at boot names the directory and which rung answered. Nothing is ever moved
or copied between them: the third rung exists so an existing install keeps reading what it
already has, and a first-run automatic migration is exactly the thing it is not.

### The rulings file

One per team, at `~/.foreman/teams/<repo>/decisions.md`. It lives **outside the
checkout**, like everything else here, so nothing is written into your repository. A new
team's file starts as a short explanation of itself with **no rulings in it**, because
every line it ever holds is meant to be one you decided.

It fills up by talking to your lead. When you settle something — how branches get named,
which directory is off limits, what must always be asked about first — the lead appends it
there, dated, with the task it came out of. You never edit a file to make that happen,
which is the point: the alternative is a config file nobody remembers to update.

**It survives the lead's `/clear`, and that is the whole reason it exists.** A lead's
context does not last forever, and when it goes, anything you decided that lived only in
that conversation goes with it — next week you are asked the same question again. Every
lead's brief tells it to read this file before its first reply, so a cleared lead comes back
knowing what you have already ruled on.

**A worker is held to it too.** Its brief points it at the same file at dispatch, and any
ruling that bears on its task is binding — including one its own task description says
nothing about. Where a ruling and a task genuinely contradict each other, it stops and asks
rather than picking one.

An empty file on a new team means nothing has been decided yet. It is not a sign that
something is missing.

### Where your name comes from

A lead's brief and a worker's brief are prose, and they refer to you in it — *"The human
(jdoe) talks to you"*. That name is **read from `git config user.name`** at the moment the
brief is generated. There is no setting for it, nothing stores a copy, and nothing tries to
turn a handle into a real name: if git says `jdoe`, the brief says `jdoe`. Where git has no
name configured, the briefs say *"the human"* instead, which reads correctly everywhere it
appears.

It is read per repository, so it follows git's own rules. To change it:

```
git config --global user.name "Your Name"    # everywhere
git config user.name "Your Name"             # this repository only
```

A brief is generated at launch, so a change reaches the next lead or worker rather than one
already running.

### Non-goals

Things the team was designed *not* to do, listed so nobody has to re-argue them:

- **No auto-merge**, on any trigger — see [Merging](#merging). Nothing merges on a timer,
  on a webhook, or because checks went green with nobody looking. The `mergePRs` toggle
  means exactly that and is refused at every endpoint, so the answer is visibly *no*
  rather than unspecified. What *can* be turned on is a different thing: behind an
  off-by-default per-team toggle, the **lead** may decide a merge per PR, having read the
  diff and the forge, within conditions the panel enforces. A decision taken by something
  that looked, one PR at a time, is not a trigger firing.
- **Nothing kills a worker automatically.** Stuck, silent, looping — all of it surfaces and
  none of it ends a session. That is your call, every time.
- **No worker-to-worker messaging.** The room is the only coordination surface: one place
  to look, not N. Workers write to it and never read it, so cross-talk is impossible by
  construction rather than by convention.
- **No cross-repo leads.** One lead, one project, permanently — two leads on one repo would
  mean two things writing one task list.
- **No unattended intake.** The lead does not watch an issue tracker and start work while
  you sleep. It works on what you point it at, and asks before each worker unless you
  have turned that off ([Who starts a worker](#who-starts-a-worker)) — and even then it starts
  nothing you did not ask for.
- **No new chat UI.** A lead is an ordinary session in the rail; the composer already
  exists. Likewise no dashboard — the rail is the dashboard.
- **No file dropped into your repo.** A role is launch flags, never files in the folder: no
  repo gets a new file and no `CLAUDE.md` gets edited for a session to take part, because a
  role declared in the folder is a role handed to every *ordinary* session opened there.
