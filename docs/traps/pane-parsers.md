# Pane parsers

The evidence behind the **Pane parsers** block of [`CLAUDE.md`](../../CLAUDE.md)'s Traps
index — the permission, question, plan, ghost, mode, dialog and pane-width screens, and
what each one costs when it is read as one of the others. Each section below is one trap,
opening with the bold sentence its index line quotes.

## Permission option 2

**Permission option 2 is always a broader yes.** "Yes, and don't ask again", "Yes, allow
all edits this session". `No` is option 3. v1 sent `Down, Enter` for deny and therefore
*granted a standing rule*. Never answer a prompt positionally — parse the real options
and send the option's own digit. `test/permission.test.js` pins this.

**…and a box can offer more than one of them, which is what broke `classify`.** A four-option
Bash prompt reads `1. Yes` / `2. Yes, allow reading from /private/tmp from this project` /
`3. Yes, and switch to auto mode` / `4. No` — two broader yeses, and the second of them does
not widen a rule, it *ends the prompting*. `classify` tested five phrases (`ask again|allow
all|always|this session|add.*allowlist`), matched none of them, and returned plain `approve`
for both, so the desktop drew the pair as ordinary one-tap buttons. The rule is now
**structural rather than a phrase list** — the bare `Yes` is the only narrow approval and any
yes that qualifies itself is read as saying what more it grants — because a phrase list only
knows the phrases it has met and the asymmetry is stark: a yes wrongly called broad costs one
extra click, a yes wrongly called narrow is a standing grant bought on one, from anything on
the LAN. Three kinds now, not two (`approve` / `approve-always` / `approve-mode`), and both
clients arm anything that is not the narrow `approve` — spelled as a negative on purpose,
since naming the broad kinds is exactly how `approve-mode` nearly shipped unarmed on the
phone. One carve-out: the trust gate's `Yes, I trust this folder` stays `approve` — measured,
both widths, `test/pane.test.js` pins it — because that screen is *refused* rather than
classified. `web/trust-gate.js` reads labels and copy, never a `kind`, so no rule in
`classify` decides whether the gate is answerable, and moving its kind would only edit a
recorded measurement.

*Guards:* `server/permission.js` (`classify`, `parsePrompt`) · `web/app.js` · `web/m/cards.js`.

## A wrapped option label, and the tip line

**An option label wraps, and the run walk used to break on the tail.** At 70 columns that
same box wraps option 3 onto `      for you`, the walk stopped there, the run came back one
option long, it failed the two-option floor and `parsePrompt` returned **null** — so on a
narrow terminal the panel drew "the prompt could not be read" over a perfectly ordinary box.
The tail is joined onto the option above it, and **the alignment test is the whole of what
makes that safe**: this is the one place the parser reads an *unnumbered* line as part of an
option, so the tail must be indented to at least that option's own label column, and a run
whose lines don't line up breaks rather than joins. Without it the join is just "swallow the
next line", which is how a body line above the run — `   cat /private/tmp/probe.txt` sits at
three columns, a real tail at six — gets spliced onto an option label that will then be sent
to the server as `expectLabel`. Declining beats guessing here for the usual reason: a box the
panel refuses to read is answerable in the terminal, a box it reads wrongly is not.
Both widths now yield identical labels, which is also what keeps `expectLabel` honest if the
terminal is resized between the render and the click. Same lesson as "A question wraps, and
so do its options", one box over — `test/fixtures/prompt-bash-broad{,-narrow}.txt` pin it,
and `test/permission.test.js` pins the refusals: misaligned by two columns, and not indented
at all.

**…and the box's own advice used to win the subject slot, on exactly the prompts where the
command matters most.** Claude Code prints a tip *inside* the box, between the title and
the subject — `Tip: auto mode handles these prompts for you — choose "switch to auto mode"
below` — and the body walk took the first line under the title, so the tip became `subject`
and the command was demoted into `detail`. The card header read `Bash command · Tip: auto
mode handles these prompts for you — choose "switch to`, truncated mid-word, on the desktop
and with less room still on the phone. And it appeared **only** on the prompts that offer
the auto-mode row — the ones that grant something broad — so the loudest slot on the card
showed advice where reading the command matters most. Nothing about the digit or the
classification was ever wrong; only the line a human reads, which is the whole of "prefer
showing nothing over showing something wrong".

`dropTip` removes it rather than keeping it as a field, and the reason is that **nothing is
lost**: the tip's whole sentence is already on the card, carried by the option it is advice
about (`3. Yes, and switch to auto mode · auto mode handles these prompts for you`), sitting
against the button that acts on it — and the panel classes that option `approve-mode`, the
broadest thing on the box, and arms it behind a second click, so repeating the nudge in the
card's own voice would be the panel arguing for the thing it guards against. A `tip` field
nobody renders is dead weight that invites a later reader to render it.

Three measurements it rests on, taken on v2.1.257 in the sandbox. **The tip wraps, flush.**
At 220 it is one line, at 70 two, at 40 three, and every continuation sits at the *title's*
own column while the subject and detail are indented past it — so a walk that dropped only
the line matching `Tip:` would leave `auto mode" below` as the subject, the same defect one
line down. **Two independent stops**, either first: a blank line (the box puts one between
the tip and the subject at every width) and a deeper indent. Each is pinned on its own in
`test/permission.test.js` — remove either and a test fails. **And only auto-mode-offering
prompts carry a tip at all**: `Edit file` and `Create file` offer `switch to accept edits`
and get none, which is why the fixtures are Bash prompts. The honest limit, since no rule
could cover it: a tip followed with no blank by a subject at the tip's own column would be
indistinguishable from a wrap. No prompt shape produces that today.

The match is anchored and narrow (`^Tip:\s`) on purpose, and note it runs the *opposite* way
to `classify` one function up. There, a phrase list is the wrong shape because a yes wrongly
called narrow is a standing grant. Here the asymmetry inverts: a tip we fail to recognise
costs one wrong header line — today's bug — while a body line wrongly taken for a tip loses
the command from the card entirely: same reasoning, opposite answer.

## The Chrome box has no footer

**Claude in Chrome's permission box draws no footer and no question, and says Allow and Deny
instead of Yes and No — MEASURED on v2.1.296, in the sandbox.** It is its own component in
Claude Code, not the `Tool use … (MCP)` box every other MCP tool gets (that one was captured
the same afternoon from a scratch stdio server and still parses: title, `(MCP)` subject,
`Do you want to proceed?`, `Esc to cancel · Tab to amend`). The Chrome box is:

    ──────────────────────────────────────────
     Claude in Chrome wants to navigate on 127.0.0.1:48796
    ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
     http://127.0.0.1:48796/
    ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
     ❯ 1. Allow
       2. Allow all actions on 127.0.0.1:48796 for this session
       3. Deny (esc)

or, for an action that names no page, the bare title over a blank line and `1. Allow` /
`2. Deny (esc)`. Nothing is drawn below the last row — not a footer, not the composer, and
**not the background-agent list either**: with two subagents running, that list is drawn
under the composer and comes back the moment the box is answered, but never under the box
(`prompt-chrome-agents-80x23.txt`). `parsePrompt` found no `FOOTER_RE` line in the last
three, returned null at its first test, and `dialogTitle` still found the sentence under the
rule — so the panel named the box a dialog, drew "… is open in the terminal", and offered no
buttons. A regression only in the sense that the box is new; nothing here had ever read it.

What reads it now, all in `server/permission.js`:

- **`ESC_ROW_RE` stands in for the footer**, on three conditions as narrow as the footer: the
  **last** non-empty line (a footer may sit anywhere in the last three; this may not), in
  exactly `OPTION_RE`'s shape, with the label exactly `Deny (esc)`. `OPTION_RE` itself is not
  loosened. Every other screen — question, plan, model, effort, trust gate — draws a footer or
  key hint under its last option, and each of their parsers is pinned refusing all eight
  captures, and `parsePrompt` refusing theirs, by the existing cross-refusal lists.
- **No question is searched for** on that box: a fenced URL that ends in `?` is the subject.
- **The title is rejoined** (`joinTitle`), because a long host at 70 columns wraps the
  sentence onto a second line at the title's own column, and read the ordinary way the host
  became the subject and the URL slid into detail. Only on this box: the Edit box's
  `Edit file` / `sample.txt` share a column too, and are two fields.
- **`classify` reads `Allow` as it reads `Yes`.** The bare `Allow` is narrow, an `Allow` that
  qualifies itself is broad — option 2 here is a standing grant for every action on the site,
  the option-2 trap in new words — and `Deny` refuses. Left as `other`, the broad row would
  have been armed by neither client.

The captures are seven at 220, 80×23 and 70 plus the agents one; every box was raised by a
sandbox `alpha` session asking the Chrome tools to act on a page served on loopback, and
every box was answered Deny — in the terminal, and once from a scratch panel's own button,
which is the end-to-end proof. Raising the three-option box needs no Allow first: a
`navigate` call with an explicit tab id goes straight to it. The mode line the box hides
reads `⏸ manual mode on`, which `MODES` already knew; it was never a suspect in the end.

*Guards:* `server/permission.js` (`ESC_ROW_RE`, `joinTitle`, `classify`) · `test/fixtures/prompt-chrome*.txt`.

## A box taller than the pane scrolls its head away

**A permission box taller than the pane keeps its options and gives up its top, and draws
`↑ N more lines` between the last option and the footer — MEASURED on v2.1.332, in the
sandbox.** Found live: a worker's Bash command ending `rm -rf "$(cat …)"` raised Claude Code's
`Dangerous rm operation on statically-unresolvable target` box, the room said "blocked on a
permission prompt", and the lead's answer came back "not on a permission prompt with that
option" until the box blocked itself on its own countdown. The option walk climbs from the
footer and stops at the first line that is neither an option nor an aligned tail, so it met
the marker first, returned an empty run, and `parsePrompt` answered null. Nothing about the
two-option floor or the 1..N check was wrong; the run was simply never reached.

    │ Dangerous rm operation on statically-unresolvable target: command substitution output
    ⚠ Claude Code will automatically block this request in 1:31, to avoid holding up an unattended session


    Do you want to proceed?
    ❯ 1. Yes
      2. No
    ↑ 4 more lines                  <- the rule, `Bash command`, `Run shell command`, a divider
    Esc to cancel · Tab to amend

Four captures of one thirteen-line command (`test/fixtures/prompt-bash-dangerous-rm*.txt`),
and what they settle:

- **It is height, not width.** 220×50 draws the whole box and no marker; 220×24 says
  `↑ 4 more lines` and 80×23 `↑ 7 more lines`. The count is exactly the box lines above the
  first one visible. Same lesson as the `/model` window (CLAUDE.md, *Working here*): a wide
  capture proves nothing here.
- **The options are always whole.** The box gives up its head, never its run, so the marker
  says only "the top is missing" — the 1..N check still proves every option is on screen.
  `SCROLLED_RE` is therefore skipped **only** directly under the run and **only** as `↑`. No
  `↓` twin was seen (`PageUp` scrolls nothing, the arrows move the cursor and wrap), and a
  `↓` would say something below the run is missing — which could be an option — so that box
  stays unread. `OPTION_RE` is untouched; the row is skipped, never read as a label.
- **The head is not on screen, so nothing visible is called the title.** The first visible
  line of a scrolled box is whatever the scroll left there — at 80×23 it is `│ git status
  --short`. So a scrolled box reads `title: null`, `subject: null`, every visible line in
  `detail`, and both cards fall back to their own word for the head. Prefer showing nothing.
- **The countdown line cost the title even on the box that fit.** It begins with `⚠`, which
  `TRANSCRIPT_RE` reads as the transcript above the box, so the body walk stopped there and
  the 220×50 box — the shape the 2026-11-27 `rmdir` box had, which *was* answerable — parsed
  with no title, subject or command. The countdown is chrome: it changes every second, wraps
  at 80 columns onto a flush `up an unattended session`, and vanishes at the first key pressed
  into the pane (the `-attended` capture; the marker stays). It is let past the `⚠` stop by
  its literal anchored sentence and dropped with its wrap by the same rule as the tip
  (`dropNotice`); any other `⚠` line still ends the walk.

Proved end to end on a scratch panel: the 80×23 box re-raised, read as `Yes`/`No` through
`/api/sessions`, answered `{option: 1, expectLabel: "Yes"}` through
`POST /api/sessions/:id/answer`, and the command ran. `parsePane` already called the unread
box `needs-decision` (its `DECISION_RE` matches `Do you want to`), so `assertNotBlocked` was
never fooled; it was only the answer that could not be given.

*Guards:* `server/permission.js` (`SCROLLED_RE`, `COUNTDOWN_RE`, `dropNotice`) · `test/fixtures/prompt-bash-dangerous-rm*.txt`.

## Permission prompts never reach the transcript

**Permission prompts never reach the transcript.** The pane is the only source — and the
converse bit them: prompt-*shaped* text in the transcript was read as a live box. A session
editing this repo shows diffs of the permission fixtures, so "Do you want to proceed?",
`1. Yes` and `Esc to cancel` scroll past while it works. `parsePrompt` and `DECISION_RE`
are now gated on the composer being absent, the same test dialogs already used: if Claude
Code is drawing somewhere to type, nothing above it is waiting on an answer.

## A question box reads as needs-decision

**A question box also reads as `needs-decision`.** The composer must offer the question
card *first* and fall back to the permission bar, not the other way round — with the
branches in the other order the panel showed "the prompt could not be read" while holding
a perfectly parsed question.

*Guards:* `web/app.js` (`buildComposer`) · `web/m/cards.js`.

## A blocked session reports no model

**A session that is asking you something reports no model.** Model and `ctx:` are scraped
off the composer footer, and a question box, a permission prompt or a picker covers it
completely — so `scrape.model` is `null` for exactly as long as the session is blocked,
which can be hours. This is the `bypass` trap again and it was missed the first time:
`rememberFooter` in `sessions.js` keeps the last real footer per pane, the same way
`#bypass` keeps the last real mode line, and the two values move together because they are
one line (a footer drawn without a `ctx:` clears the percentage rather than leaving a stale
number beside a live model). Effort escapes all of this by living in the transcript. What
made it expensive: `shortModel` in `web/app.js` did `model.replace(...)` unguarded, so the
null threw *inside* `buildComposer` — after it had decided to draw the question card — and
unwound the whole build. No card, no textarea, and every later roster broadcast threw again
in `updateComposerHint`, so the pane never healed. The one session you could not answer was
the one asking you something. Both halves are fixed; keep both.

## Ghost text

**Ghost text is one line, it is not one dim run, and the terminal truncates it — three
separate measurements, and getting any of them wrong ships a wrong suggestion.** The
composer's suggested next prompt is `❯` + U+00A0 + the text, dim, and `server/ghost.js` is
the only thing in this repo that reads the attribute. Measured on v2.1.257 at 220, 70 and
34 columns:

- **The attribute is re-emitted per word as often as not.** The same phrase came back as
  one `\e[2m…\e[0m` in one capture and as `\e[2mfix\e[0m \e[2mslugify\e[0m …` in the
  next, spaces between the runs carrying nothing at all. "Read the first dim run" therefore
  answers `fix` on one capture and the whole phrase on the other — from the *same session
  at the same width*. The rule is **every non-blank character after the caret must be dim**,
  which comes out identical everywhere, and the tests pin that both widths spell one string.
- **Typing removes the dim entirely**, so that structural test *is* the "only when the box
  is empty" guard rather than a second check beside it. A working session draws the same
  empty input line with no dim run, so it answers nothing here either.
- **It truncates rather than wrapping.** At 34 columns the suggestion read
  `fix slugify and add a test for …` — an ellipsis, no second line to collect. A read
  ending in one is **refused**: prefilling somebody's composer with a literal `…`, or with
  auto-send on *sending* it, is the "showing something wrong" this file keeps choosing
  against. So a narrow terminal shows no line at all, which is correct and is not a bug.
- **`38;5;2` is an ordinary 256-colour green whose colour index is 2.** A parser reading
  each `;`-separated number on its own takes that for SGR 2 and hands back typed text as a
  suggestion — the one false positive that ends with the panel offering to send somebody's
  half-written message. The extended-colour forms are consumed, not scanned.

Two things about where it sits. It takes its **own** `capture-pane -pe`, gated on the pane
being plainly `idle` and riding inside the roster poll's existing `Promise.all` (2.9ms) —
switching the shared `capturePane` to `-e` would put ANSI bytes in front of all five
numbered-screen parsers to buy a muted line, and `-p` output was measured byte-identical to
stripped `-pe` output, which is exactly the kind of "it'll be fine" that this file is a list
of. And `rememberGhost` **drops** the suggestion the moment the pane stops being idle rather
than holding it the way `rememberFooter` holds a model: a stale model is a wrong label, a
stale suggestion is a wrong *button*.

On the client it is above the composer and **never in the transcript** — an offer that
expires is not something that happened — it is deliberately outside `composerSig` (a
suggestion changes at the end of every turn, and a signature carrying it would tear the
textarea down under a reader's cursor), it goes **before** the interrupt button so that
button still never moves, and it is gone while the box has anything in it, which is what
makes "use" unable to destroy a half-written message. The auto-send flag is half its
repaint signature, not decoration: without it a button reading `use` stays behind a setting
that now sends — and it lives in `web/prefs.js`, imported by the desktop and by both phone
files, because `/` and `/m/` are one origin and two spellings of one `localStorage` key is
a setting that appears to work. `web/trust-gate.js`'s reasoning, in the trust-gate trap.

*Guards:* `server/ghost.js` (`parseGhost`, `rememberGhost`) · `server/tmux.js` (`readGhost`) · `web/prefs.js`.

## The agent panel below the composer

**With background subagents running, Claude Code draws a list of them *below* the composer,
and that list pushed the composer out of every reader's window — MEASURED on v2.1.257 and
again on v2.1.280, in the sandbox.** The shape is one blank row under the mode line, then
`⏺ main`, at most five `◯ <type>  <title>` rows, and `↓ N more` for the rest. `hasComposer`
reads the last six non-empty lines and `parseMode`/`parseBypass` the last five, so at four
agents `mode`, `bypass`, `model` and `ctx` all went null on a session that still read idle,
and at five `hasComposer` missed and the pane read as a `dialog` titled with its own footer
line — `assertNotBlocked` then refused everything, and `POST /send` answered `queued` into a
session sitting at an empty composer. Through a real panel, before and after.

At 70–80 columns there is one more line, and it is easy to miss because it comes and goes:
the footer's right-hand slot (`/rc`) is drawn beside the mode line when it fits and on a line
of its own *below* it when it does not — which happens when the rotating
`/tasks to see subagents` hint makes the mode line long. That moves both breaks down by one
(three agents blank the footer, four read as `dialog`), and it is why `stripAgentPanel`
allows exactly one slot-only line (no `⏵⏸`, no `|`) between the mode line and `⏺ main`. The
plan this was built from wanted the mode line *immediately* above the run, measured at
220 columns; at 80 that stripped nothing.

Three rules, all in `server/tmux.js`. **Strip, never widen** `hasComposer`'s window — its six
is what stops a session showing this repo's permission fixtures from reading as a live box.
**Anchor at both ends**: the run is the last thing on screen and the mode line is directly
above it, because `⏺` is also the transcript's reply glyph. **Count `rows + N`**, never the
`◯` rows alone. And on the mode line, **`← 1 agent` is not a count** — it reads `1` on every
session with nothing running and `1` with seven agents running, and it is in every older
pane fixture here; `shells` and `monitors` are read by an allow-list of nouns, because
`1 feedback draft` has the same `N noun` shape. Below ~44 columns (~52 under bypass) the
counts are cut with no ellipsis, so the noun is required and a cut count reads as absent.

`parseGhost` reads its own capture and searches the bottom eleven lines for the composer's
lower rule: the panel at its seven-line maximum puts that rule at the eleventh, and with the
slot wrapped as well, the twelfth — so no suggestion is offered there. Nothing, not
something wrong; but there is no slack left if Claude Code ever draws an eighth panel row.

### The rows, and what their title is — MEASURED on v2.1.322

The background line above the panel's composer unfolds into a list of these rows, so
`stripAgentPanel` keeps them (`parseAgentRow`: type, title, elapsed, tokens) instead of only
counting them. Re-measured on Claude Code **v2.1.322** in the sandbox's `alpha`, two background
agents, one session created at 220×50 and one at 80×23 and never resized
(`pane-agents-2-v322{,-narrow}.txt`): the panel's shape is unchanged from v2.1.280 — one blank
row, `⏺ main`, `◯` rows — so the strip and its composer guarantee stand as they were.

Four things the measurement found, each of which decides something:

- **The title is the Agent call's `description` — until it isn't.** A minute or two into a
  run it can become a progress summary (`Waiting out 100-second sleep`, for a call described
  `Count test files`), and that summary is written **nowhere on disk**: not in the session's
  transcript, not in the subagent's own `subagents/agent-<id>.jsonl` (whose tool calls were
  described `Wait 100 seconds`), not in its output file. It came and went between runs. So a
  title is never an id.
- **The numbers are the join that survives it.** Every task notice carries `<usage>` with
  `<subagent_tokens>` and `<duration_ms>`, the run's totals when it stopped, and they equal the
  row's: 34614 → `34.6k tokens`, 143365 ms → `2m 23s`, on the same run at the same moment. The
  elapsed time is the subagent's own working time, not the wall clock, so it stands still
  while the agent waits — which is exactly when the summary titles appear. `server/agents.js`
  joins on the title first and on these totals second, only when exactly one run fits.
- **Every Agent call is async on v2.1.322**, including one asked to run in the foreground: the
  result is `status: 'async_launched'` with an `agentId` at once, and the end is a task notice
  whose `<task-id>` is that `agentId`. Most notices also carry `<tool-use-id>`; some do not,
  so a notice is matched on either.
- **A notice is not the end of a run.** An agent that stops with background work of its own
  still going notifies (`<status>completed</status>`), stays in the panel, and notifies again
  when it really finishes. Only the summary's prose says which — and prose is not read here —
  so **the panel's list wins over a notice**: a listed agent is running, whatever the
  transcript says. The bench caught the opposite: before the numbers join, a row titled with a
  summary matched nothing and its still-running run was filed under "Earlier".

And the elapsed time and tokens **never reach the roster** (`background.running` is `{type,
name}`): the roster is broadcast on a diff, and two numbers that move every poll would
rebroadcast every busy session every two seconds.

*Guards:* `server/tmux.js` (`stripAgentPanel`, `parseBackground`) · `server/sessions.js` · `test/fixtures/pane-agents-*.txt`.

*Guards:* `server/agents.js` (`agentList`, `collectAgents`) · `server/tmux.js` (`parseAgentRow`) · `server/normalize.js` (`parseTaskNotice`) · `web/app.js` (`renderBackgroundLine`).

## The footer's rotating slot

**The footer's right-hand slot rotates.** It shows `/rc`, "new task? /clear to save…",
and *sometimes* effort. Read effort from the transcript (`effort` on every assistant
record), never by scraping. Model and `ctx:` are stable in the footer and are read there — `ctx:` as the
fallback, since a narrow pane cuts it off ([below](#a-cut-off-footer)).

*Guards:* `server/transcript.js` (`effort`) · `server/sessions.js` · `server/tmux.js` (the footer scrape).

## A cut-off footer

**A narrow pane cuts the footer off mid-number, so a row's `ctx` comes from the status-line
payload and the footer is only the fallback.** Seen live on an 80×23 worker pane with a long
branch name: `… | Opus 5.5 | ctx: 3…`. That is 3% or 38%, so `CTX_RE` requires the `%` and reads
it as "don't know" — correct, and it left that worker's percentage blank for good, so automatic
handover could never arm on it. Long names are what workers have.

The footer's number is not a second measurement. The status-line script prints
`context_window.used_percentage` from the payload Claude Code pipes to it, and the wrapper posts
that whole payload to `/status`. `server/context-figures.js` keeps the field per `session_id`, and
`contextPctOf` hands a row its own id's figure or else the footer's. Three edges:

- **Asked for by the row's current session id, never by pane.** `/clear` changes the id in place,
  and a pane key would dress the new conversation in the old one's percentage.
- **A null figure beats the footer.** It means "no reply yet", and the footer may still be showing
  the conversation before. A `0` with an empty `current_usage` is read the same way: the
  status-line docs say `current_usage` is null or all zeros after a compaction until the next reply.
- **No figure at all** (no wrapper on that account, no post since the panel started) is when the
  footer answers.

The limit: nothing expires a figure. If the wrapper is uninstalled under a running session, the
row holds the last one posted until `/clear` or a panel restart.

*Guards:* `server/context-figures.js` · `server/sessions.js` (`contextPct`) · `server/tmux.js` (`CTX_RE`) · `test/context-figures.test.js`, `test/fixtures/pane-footer-cut-narrow.txt` (capture-shaped, not a capture).

## The effort slider

**v2.1.296 put the Ultracode toggle on the track's own line, and the picker had been
passing a detached anchor since 2026-09-01. Both were MEASURED.** Either one alone was
enough to make "press an effort level" do nothing. All of it was measured on v2.1.296 in
the sandbox's `alpha`, through a scratch panel on a scratch tmux server, with
`~/.claude/settings.json` backed up first and restored byte-identical.

**The screen.** v2.1.232 drew six stops, `ultracode` the last of them, with nothing on the
track's line but the track. v2.1.296 draws five stops and puts Ultracode beside the track
as a `Tab` toggle:

    ──────────────────────────────▲───────────      Ultracode  off
    low     medium     high     xhigh      max      Tab to toggle

`TRACK_RE` is anchored at both ends, so it refused that line, `parseEffortDialog` answered
null, and `POST /effort/open` answered **502 "The effort slider did not come up"** at 220,
80 and 70 columns. Below about 67 columns the toggle wraps to two lines under the labels,
and the old parser read that screen fine, which is why a narrow capture alone would have
said nothing was wrong. While the `max` stop is selected, a warning paragraph can sit
between the labels and the wrapped toggle. While Ultracode is on, the caption
`Ultracode: dynamic workflows on every task` appears, and it is not the toggle. The fix
cuts the two tails off **by name** (`TOGGLE_TAIL_RE`, `TOGGLE_HINT_TAIL_RE`) and refuses
any label that starts past the track's end. Loosening the track test, or letting the label
scan run on, would have read `Tab to toggle` as three more stops. Fixtures:
`dialog-effort-v296{,-narrow,-short,-wrapped,-wrapped-ultracode}.txt`, each captured from a
session created at its own size (220×50, 70×30, 80×23, 56×30) and never resized.

**The keys**, each checked against a hash of `settings.json`:

| key | v2.1.296 | writes |
| --- | --- | --- |
| `←` / `→` | moves the marker | nothing |
| `Tab` | flips Ultracode | nothing |
| `s` | *"Set effort level to high (this session only)"* | nothing |
| `Enter` | *"… (saved as your default for new sessions)"* | `modelSettings.<current model>.effortLevel` |

v2.1.232 offered no `s`, and its Enter wrote the top-level `effortLevel`. `commitKey`
presses `s` wherever the footer offers it (the phrase wraps onto the footer's second line
at 56 columns, so both lines are read) and falls back to Enter only on a screen with no
`s`. The menu reads the same `sessionOnly` flag off the open dialog and says which before
anything is picked.

**The anchor.** Opening the slider hides the composer footer, so the next roster frame
changes `composerSig`, `renderHead` rebuilds the composer, and the button the click handler
captured is detached by the time `/effort/open` answers. Since 2026-09-01 `openMenu`
refuses a detached anchor and runs `onDismiss`, which is the picker's `cancel`, so the
menu never appeared and the slider was Escaped straight away. In the browser that shows up
as `200 /effort/open` followed at once by `200 /effort/cancel`. The model picker was given
"resolve the anchor after the await" in the same change. The effort picker now does the
same thing (`composerEl?.effort`).

**v2.1.350 reworded the keys and hid the slider again**, with the drawing unchanged: `tab to
toggle`, and `←/→ to adjust · s to use this session only · enter to save · esc to cancel`. The
parser required `Enter to confirm`, so `/effort/open` answered 502 at every size. The slider is
now recognised by its heading, its track and its labels, and the key line is read only to learn
how to commit. Every key was measured again and writes what it wrote before. Two things are new:

- **At `max`, and when nothing but Ultracode has changed, the line offers no `s`.** It says
  `enter to use this session only`. `s` was pressed in both states and commits for this session
  only (`settings.json` byte-identical), so `commitKey` presses `s` there as well.
- **Enter is the answer to one wording only**, v2.1.232's `Enter to confirm · Esc to cancel`. A
  key line that matches neither is refused, because falling back to Enter on words nobody has
  read is how a pick for one session becomes a default for all of them.

**Not this trap, but it looked like one on the bench.** On a fresh session with one reply,
the button read `effort` rather than the level. A 129 KB attachment record follows that
reply, so `probe`'s 64 KB tail window never reaches the assistant record. It goes away
once a session has a few turns. See
[transcript#probe-samples-head-and-tail](transcript.md#probe-samples-head-and-tail).

*Guards:* `server/effort.js` (`parseEffortDialog`, `commitKey`) · `web/app.js` (`buildEffortPicker`) · `test/fixtures/dialog-effort-v296*.txt` · `test/fixtures/dialog-effort-v350*.txt`.

## bypass permissions is not a mode

**`bypass permissions` is on the mode line but is not a mode.** A session started with
`--dangerously-skip-permissions` draws `⏵⏵ bypass permissions on` exactly where every
other session draws `auto mode on`, so `parseBypass` reads it off the same line — free,
live, and better than the `ps` walk an earlier version used, which could only report how
a session was *launched*. It must never join `MODES`: that list is the shift+tab cycle
`changeMode` steps through, and an entry there would give the panel a way to switch a
session into running without asking. `null` (no mode line on screen, because a box or a
picker owns the footer) is not `false` — `sessions.js` keeps the last real answer per
pane, or a session stops looking dangerous for as long as it spends asking you something.

## Modes only cycle

**Modes only cycle.** shift+tab steps `auto → manual → accept edits → plan → auto`.
There is no way to jump. `changeMode` presses and re-reads until it matches — never
count presses. It refuses while a permission prompt is open, where shift+tab means
"amend".

## Sending is two paths

**Sending is two paths.** Single line → `send-keys -l` (this is what makes slash
commands execute). Multi-line → bracketed paste (`-l` would submit each line separately).
Before either: `C-u` to clear the prompt, and re-check the pane still runs Claude — the
roster is up to a poll stale, and a session that exited leaves a shell that would
*execute* your text. Force `LC_ALL` or `-l` mangles non-ASCII.

*Guards:* `server/tmux.js` (`sendText`).

## A modal makes a session look idle

**A modal makes a session look idle** — and the hook agrees with it. While `/model`,
`/effort`, `/config`, `/resume` or an `AskUserQuestion` box is open, nothing is running,
so `Stop` has fired and the hook says `idle`. `parsePane` returns `dialog`, and it outranks
the hook exactly the way a permission box does.

The test is the **absence of the composer footer**, and nothing else. An earlier version
also required a key-hint line (`Esc to cancel`) and that was too clever: the review screen
a multi-select ends on has no hint at all, so it read as `idle` — and its two options are
"submit" and "cancel". If Claude Code will accept typing, it draws the box to type into.
`❯` is useless as a composer marker; every picker marks its selected row with one.
`test/fixtures/dialog-*.txt` are real captures — regenerate them rather than editing.

**…and one screen draws both, with the composer dead — MEASURED on v2.1.350.** `/model` and
`/effort` open at once even while the session is working, and then the box is drawn **above**
the composer rather than in its place: rule, box, rule, `❯`, rule, footer, `⏵⏵ auto mode on`.
The box has every key. It stays like that after the work ends, until somebody answers it. By
the rule above that pane was `idle`, and two things followed. The panel could not see the box it
had just opened, so it reported "did not come up" and left it there. And the pane was *free*:
the queue could type a waiting message into the picker, where a digit, or the Enter that submits
the message, sets the default model of every future session.

`cutDeadComposer` (`server/box-over-composer.js`) takes the dead composer off before anything
reads the screen, and from there it is an ordinary box. It is narrow on purpose, since a wrong
match makes a working session unreachable: only the three headings the panel knows, only directly
under a rule, and only with no transcript row between that rule and the composer's. Other
commands that open mid-work were not measured.

It also makes panes short. At 80×23 the two share the screen and the picker gets **one** row,
or, with the cursor on `More models`, no numbered row at all.

*Guards:* `server/tmux.js` (`parsePane`, `hasComposer`) · `server/box-over-composer.js` · `test/own-box.test.js` · `test/fixtures/dialog-*-working*.txt`.

## The plan-approval box

**The plan-approval box inverts the option-2 rule.** When a session leaves plan mode
Claude Code draws `Claude has written up a plan and is ready to execute. Would you like to
proceed?` over a numbered run — and here **option 1 is the broad yes**, exactly backwards
from a permission box. Worse, the list is built at every render (`iPw` in the bundle, 2–5
rows), so the safe answer is at no fixed number, and the first row can be
`Yes, clear context (N% used) and bypass permissions` — one press that throws the
conversation away *and* stops the session ever asking again. A digit selects **and
submits**, verified by hand. `plan.js` owns it, answers by the option's own digit, and the
card puts the *narrow* yes first because the top button is the one that gets pressed
unread.

Two more things about that screen. Its free-text row's sub-line sits *below* the numbered
run, so `readOptionBlock` never attaches it and `plan.js` looks one line past the end —
miss it and "Tell Claude what to change" becomes a button that opens a text input in a
terminal nobody is watching. And `shift+tab` there means **approve with this feedback**,
not "cycle mode": `Enter` is what keeps planning. `changeMode` now refuses explicitly
while a plan box is up; before, it only refused because it couldn't read a mode.

## What a digit means, per screen

**A question box looks like a permission box and answers nothing like one.**
`AskUserQuestion` renders numbered options under an `Esc to cancel` footer, so it reads as
a permission prompt and is not one. `question.js` owns it; `permission.js` must keep
refusing it (the run 1..N breaks at the rule above `6. Chat about this`, which is the only
thing stopping answer buttons appearing on the wrong parser). What a digit *means* changes
per screen — and nothing on screen tells you when you get it wrong:

| screen | a digit does |
| --- | --- |
| single-select, one question | selects **and submits** |
| single-select, in a set | selects and **moves to the next question** |
| single-select with a preview panel | **moves the cursor only** — `Enter` selects |
| multi-select | **toggles** that row; `Tab` then `1` submits |
| review | `1` **submits everything**, `2` cancels |
| `Type something.`, single-select | **opens an editor** on that row — type, then `Enter` |
| `Type something`, multi-select | **ticks it**, cursor unmoved, no editor |
| `Chat about this` | **declines the questions** and hands the composer back |
| `Background work is running` (`/exit`'s box) | selects **and submits** — the close walks the cursor instead |

## Chat about this, and Type something

**The two rows below the rule are the only way to answer in words, and they were missing
from the card.** They sit outside the numbered run — `permission.js` refuses the box
*because* of that rule — so the panel showed 1..3 of a box that offered five things, and a
question whose answer was "neither" could not be answered at all: while a box is up the
composer queues instead of sending. `planChat` and `planFreeText` own them now, and note
how little they have in common. **Chat** is one press on every layout and always the same:
the tool call is declined (`User declined to answer questions`), the box closes, the
composer is free. **Type something** is three steps — the digit opens an editor on the row
(the footer grows `ctrl+g to edit in Vim`), what you type *replaces the row's label*, and
`Enter` sends it — and it is **single-select only**, because on a multi-select the same
digit merely ticks the row and anything typed after it lands nowhere. All of it pressed by
hand; nothing on screen says any of it.

Two consequences of the label being replaced. The box stops matching `Type something.`, so
recognition had to grow a second witness (the numbered `Chat about this` row) or a
half-typed box stops parsing as a question and the card vanishes from under whoever is
typing — `test/fixtures/dialog-choice-typed.txt` is that state. And the endpoint verifies
the typed text against the **raw capture**, not a re-parse: at that moment the screen is a
question box whose free-text row no longer looks like one.

## A question wraps

**A question wraps, and so do its options.** `questionAbove` took the nearest line only, so
a card read *"lighter preparation-and-reminder track?"* over a terminal asking "Should
durable_power_of_attorney be a full first-class workflow, or a lighter
preparation-and-reminder track?" — the half carrying the subject was the half dropped. It
now collects upward to the box's own chrome, and stepping past a rule is only safe *before*
anything is collected, or a wrapped assistant line gets spliced onto the front. Descriptions
accumulate for the same reason (they ended mid-clause). `dialogTitle` in `tmux.js` had the
same bug from the other end: it takes the line ending in `?`, which on a wrapped question is
its tail — the composer hint read "together? is open in the terminal".

## The preview panel

**Some question boxes draw a preview panel beside the options.** The mock-up sits welded
onto the option lines in `capture-pane` output, which corrupts every label and pushes the
option run out of the tail window the block finder searches. `stripPreviewPanel` cuts the
box back to the panel's column — starting at the panel's own first row, since the question
line above it is full-width and would otherwise be beheaded. That layout also drops the
`Type something.` row and leaves `Chat about this` unnumbered, so a question box is no
longer recognised by the free-text row alone. And it navigates differently: the digit only
moves the cursor there, so `planAnswer` appends `Enter` (`needsConfirm`). Both behaviours
were pressed by hand in a scratch session — a plain box still selects on the digit alone,
and previews are single-select only, so a multi-select never takes this path.

*Guards:* `server/question.js` (`stripPreviewPanel`, `planAnswer`) · `web/m/cards.js`.

## Attaching a Terminal resizes the pane

**Attaching a Terminal resizes the pane, and pane width is an input to every parser here.**
`+ new` can start a session detached (`terminal: false`) and the pane header offers to
attach one later — but the launcher opens sessions at 220×50 and a default Terminal window
is **80×23**, measured on a scratch session, not guessed. Nothing breaks (the fixtures keep
a narrow capture of every box for exactly this reason), but a pane you last read at 220
columns is a different shape of screen the moment somebody presses that button, and the
option boxes, the plan header and long labels all wrap differently. The button deliberately
sets no size: forcing 220 back would leave you scrolling sideways in the window you opened
to read it. Its tooltip is the only warning, so don't remove it.

The button is drawn from `#{session_attached}` on the roster row, read live off tmux each
poll — never from how the session was launched. A window you close an hour later has to
bring the button back, and one you open has to make it go away; a launch-time flag does
neither. It is also the one control in the header that sends no keys, which is why it has
no `assertNotBlocked` guard: there is no keystroke to land in the wrong place.

*Guards:* `server/launch.js` (`attachTerminal`) · `test/fixtures/`.

## A multi-select's keys are a diff

**A multi-select's keys are a diff, not a selection.** The box remembers what is ticked, so
sending the digits you want turns *off* anything already on. `planAnswer` compares against
what the pane shows and presses only the difference — `test/question.test.js` pins it.

## Never submit a multi-select unread

**Never submit a multi-select without re-reading the review.** `Tab` opens a screen listing
what is about to be sent; the endpoint re-parses it and refuses the submit digit unless
every chosen label appears there. Selections made and nothing submitted is a recoverable
state. A wrong answer sent on the user's behalf is not.

## Five screens, five parsers

Moved here from `CLAUDE.md` on 2026-12-03 to keep that file small, unchanged apart from link paths. Where it says "the Traps above" or "the trap below", it means the Traps index in [`CLAUDE.md`](../../CLAUDE.md).

**Five screens, five parsers, and they must keep refusing each other's boxes.**
`permission.js` (a permission prompt — every yes past the plain one is broader, and there
can be more than one of them), `question.js`
(`AskUserQuestion` — a digit toggles, advances or submits depending on the layout),
`plan.js` (the box that ends plan mode — option *1* is the broad yes, and it can be "clear
context and bypass permissions"), `model.js` (`/model` — where a digit commits **as the
global default**, so the cursor is stepped and `s` commits instead, and where `s` sometimes
raises a second box that *is* answered by a digit) and `effort.js`
(`/effort` — not a list at all but a marker on a track with an Ultracode toggle beside it,
where Enter writes a default for every future session and, since v2.1.296, `s` commits for
this session only and is what the panel presses). They look
alike on screen and answer nothing alike. `test/plan.test.js`, `test/model.test.js` and
`test/effort.test.js` pin the cross-refusals; keep it that way.

**And there is a sixth screen, which for a year nothing was allowed to answer.** The
folder-trust gate looks like an ordinary permission box — full prompt, no `dialog`, a row
`Yes, I trust this folder` — so the panel has to *recognise* it in order to treat it as
anything else. `web/trust-gate.js` is that one witness and now also its reader, shared by
`parsePane`, the desktop composer, the phone, the answer endpoint and the dispatch. Two
things about it that a reader will otherwise re-derive wrongly. **Claude Code v2.1.257 draws
it unnumbered with the cursor on `No`**, where v2.1.247 numbered it and started on `Yes`, so
`OPTION_RE` cannot read it and `parseTrustGate` does — without loosening the shared regex,
which is what keeps the five parsers refusing each other. And **the panel may answer it**,
by the maintainer's ruling of 2026-09-19, made with the LAN exposure put to him plainly and
reversing the standing refusal: the answer is a cursor walk, never a digit and never a blind
`Enter`. See the trap under Traps before touching any of it.

**And one seventh thing that is a parser but is not a screen.** `ghost.js` reads the
composer's *suggested next prompt* — dim text inside the input line rather than a box over
it — so it refuses nothing and is refused by nothing; it simply answers `null` for every
pane that is not idle with a suggestion in it. It is the only reader in this repo of
`capture-pane -pe`, and the only one that would be wrong to fold into `parsePane`. Its trap
is under Traps and it is sharper than its size suggests.

## The model picker

Moved here from `CLAUDE.md` on 2026-12-03 to keep that file small; what v2.1.350 changed is at the end. Where it says "the Traps above" or "the trap below", it means the Traps index in [`CLAUDE.md`](../../CLAUDE.md).

**In `/model`, a digit *commits*, and commits as the global default.** Not "moves the
cursor", not "selects and waits for Enter" — pressing `4` picks Sonnet **and** rewrites
`model` in `~/.claude/settings.json` for every session you start afterwards. Measured the
expensive way: it happened, and the file was restored from a backup taken minutes before.
Every other numbered screen here is answered by the option's own digit; this is the one
where a digit is the thing you must never send. `server/model.js` steps the cursor with
`Down`/`Up`, re-reading after each press, then commits with `s` — and `Enter` is never
sent from the panel at all. **Back `~/.claude/settings.json` up before touching that
dialog by hand.**

**…and `s` is not always the last key.** If the conversation is already cached for the
model it is leaving — meaning a message has been sent under it — one more box appears:
`Switch model?`, `1. Yes, switch to X`, `2. No, go back`, and **until it is answered
nothing has changed**. It carries no key-hint footer at all, so it reads as
`needs-decision` with no prompt behind it — a shape this file used to attribute to the
trust gate as well, wrongly; that one has a full prompt — which is exactly how it was
found: the panel reported a model it had not set, over a session now blocked on a box
the browser couldn't draw. Here a digit *is* the answer (it selects and submits, and the
session-only scope survives it — measured, `settings.json` untouched), so the endpoint
presses the yes row's own digit after checking the model it names is the one that was
clicked, and Escapes back out if it isn't. Note `Esc` goes back to the **picker**, not to
the composer: `closeOwnBox` (then `closeModelDialog`) presses and re-reads rather than pressing once. Whether
the box appears at all depends on the cache, so both paths are live — a fresh session
switches on `s` alone.

**…and on a short pane it is not a list at all but a window onto one, which is how the
panel came to strand a session behind a box it had opened itself.** At **80×23** — the
size the panel's own attach-terminal button shrinks a pane to, because a default macOS
Terminal window is 80×23 — Claude Code v2.1.257 draws the picker as a **three-row
scrolling window**: `↑`/`↓` in the *cursor column* where `❯` goes, and a `… +2 models`
row. `↓ 3.` does not match `OPTION_RE`, so the run came back as 1..2 or as 3..4 — not a
1..N run — and `parseModelDialog` answered **null**. `POST /model` then stepped once,
re-read null, answered 409 "the model picker is not open" and **left the box up**; every
later `/model/open` answered 409, `closeModelDialog` returned `true` without pressing
Escape *because it asked the same failing parser*, and the composer stayed blocked until
somebody pressed Esc in the terminal. Hit live, on a lead.

Four measurements, taken in the sandbox's `alpha`, and the first is the one that decides
where to look. **It is height, not width**: 220×23 windows exactly as 80×23 does, while
220×50 draws all five rows — so a wide capture proves nothing here and the fixtures are a
matched set at both sizes. **A marker is never the cursor**: with the cursor on the edge
row the marker is simply not drawn, so `↑`/`↓` can be blanked without ever losing a `❯`.
**`… +N models` counts everything hidden, not what is below** — `+2` at the top of the
list and `+2` at the bottom — so `visible + N` is the length of the list; true at every
size the panel produces and **one short at 60×10**, where the window degenerates to a
single row, which is why nothing is decided by it. And **the list wraps**: `Down` from the
last row lands on the first.

Two rules come out of it. The window is flattened **inside `model.js`** — marker column
blanked, `… +N` lifted out, the run rebased to start at 1 and the offset added back — so
`OPTION_RE` and `readOptionBlock` are untouched and the other four parsers see nothing
new; loosening the shared regex to admit `↓ 3.` would have taught every screen in the
panel to read a scroll marker as part of an option. And **getting out must not depend on
reading**: `modelDialogOpen` / `modelConfirmOpen` are witnesses by title and footer alone,
and every path that used to abandon an unreadable picker now Escapes it and says so. A box
the panel opened and cannot read is a box it must close. (The footer half of that witness is
what failed on v2.1.350, below.)

What the endpoint does with all that: `/model/open` walks the cursor round the list with
arrow keys — the only keys in this dialog that commit nothing — merging what each window
shows, then walks it back to where it found it, so the browser's menu offers all five
models. **The stall test is the cursor, not the yield**, and that is the one trap inside
the fix: written as "two presses that revealed no new row, so stop", it fired after two
presses *inside* a three-row window and returned three models of five — from exactly the
state a freshly opened picker is in when the current model is row 1. A press that does not
move the cursor is the end of a list that does not wrap; nothing inside a window imitates
that. It was found by driving the real menu from a browser, because every run driven from
the CLI had happened to start on a row where the first press scrolled the window.

**v2.1.350 broke all of it by rewording one line, and left the box up again.** The footer went
from `Enter to set as default · s to use this session only · Esc to cancel` to `↑/↓ to navigate ·
s to use this session only · enter to save · esc to cancel`. The parser and the witness both
required the old words. So the picker could not be read, *and* `closeModelDialog`, which was
written so that getting out would not depend on reading, decided there was nothing to get out
of. The witness had been made independent of the rows and not of the footer. Two rules replace
it:

- **The box is its heading and its rows.** The footer answers one question only: whether `s` is
  on offer (`sessionOnly`), and without it nothing is committed. The picker that `/config` leads
  to has the same heading and rows and only a global commit, so this is not a formality.
- **Whether to press Escape is asked of the composer, not of the box** (`server/own-box.js`).
  The panel types `/model` only into a pane showing a composer. If that composer is then gone,
  what replaced it is the panel's own box, whatever it says, unless it reads as a permission
  prompt, a plan or a question. Every press is made on a capture taken just before it, and the
  next one waits for the screen to answer the last, because an Escape that lands after the box
  has gone interrupts the session. `/effort/cancel` used to press one blind.

Opening waits up to five seconds for the box instead of reading once at 450 ms, which on a loaded
Mac could be before the box was drawn and left it up behind a "did not come up".

What else changed on that version, all measured:

- `s` still means this session only, with and without `Switch model?`. `settings.json` was
  byte-identical after every run.
- **The list ends with an unnumbered row, `▸   More models`.** On it the footer drops `s` for
  `enter to expand`. The panel never presses Enter here, so those models are not in its menu.
  `stepToward` answers null both for "arrived" and for "cursor unknown", so a cursor on this row
  is reported as `cursorOnMore` and an unknown one is refused before `s`.
- **The window says `↑ 2 more` and `↓ 1 more` on rows of their own**, with no marker in the
  cursor column, and the counts include `More models`. Six rows fit at 80×23; three showed at
  80×16.
- **`Switch model?` gained a footer, `enter to confirm · esc to cancel`**, which is all
  `permission.js` needed to read it as a permission prompt with a "broader" yes. It is now
  refused there by its title.
- The model's name moved from the blurb to the label, and `Opus 5` can be listed beside
  `Opus 5.5`, so `confirmNames` compares a version as one word.

**v2.1.354 (Opus 5.6 and Sonnet 5.6) changed the versions and nothing else.** The main rows read
`Opus 5.6` and `Sonnet 5.6`; Opus 5.5 and Sonnet 5.5 moved under `More models`, which on expand
lists ten numbered rows (6–15) down to Opus 4.6, so a box a human expanded carries `Opus 5.5` and
`Opus 5.6` at once — the case `confirmNames` keeps a version as one word for, now pinned on a
real capture. The fast-mode hint still says `Opus 5.5`. `s` and `Switch model?` behaved as on
v2.1.350, and `settings.json` was byte-identical throughout.

*Guards:* `server/model.js` · `server/own-box.js` · `server/permission.js` (`NOT_A_PERMISSION_RE`) · `test/model.test.js` · `test/own-box.test.js` · `test/fixtures/dialog-model-v350*.txt` · `test/fixtures/dialog-model-v354*.txt`.

## Effort by hand

Moved here from `CLAUDE.md` on 2026-12-03 to keep that file small, unchanged apart from link paths. Where it says "the Traps above" or "the trap below", it means the Traps index in [`CLAUDE.md`](../../CLAUDE.md).

**Effort's Enter is a global write, and `s` is not — MEASURED on v2.1.296.** `/effort`
now offers `←/→ to adjust · Enter to confirm · s for this session only`. Its Enter writes
`modelSettings.<current model>.effortLevel` into `~/.claude/settings.json` (*"saved as
your default for new sessions"*), while `s`, `Tab` (the Ultracode toggle) and the arrows
write nothing, each checked against a hash of the file. So the panel commits with `s`.
Up to v2.1.232 there was no `s` and Enter wrote the top-level `effortLevel`, and an old
binary can still be running in a session, so `commitKey` falls back to Enter only where
the screen is that old one, and the menu says which before you pick. The effort row inside
`/model` wrote globally even on `s` when last measured, so do not route effort through
it. **Back `~/.claude/settings.json` up before pressing anything in `/effort` by hand.**
[pane-parsers#the-effort-slider](pane-parsers.md#the-effort-slider)

## A box shown as text

**A box nobody parses is shown as text, and plain text does not say where the cursor is —
MEASURED on v2.1.350 at 220×50, 70×50 and 80×23.** `server/box.js` draws one card for every
box the five parsers, the trust gate and the exclusions leave over, and answers it with up,
down, Enter and Esc. Opening thirteen of Claude Code's own boxes to build it turned up what
the next person will otherwise get wrong:

- **`/memory` draws `❯` on two rows at once**, and only the colour says which one Enter takes
  (`box-memory.txt`, `box-memory-up.txt`). So a box's identity is a hash of the **`-pe`**
  capture, and the plain text is stripped from those same bytes rather than captured again.
  With two rows marked, Enter is refused: the person reading the card cannot tell either.
- **`/resume`'s heading counts the cursor** — `Resume session (1 of 25)`. "Is this the same
  box?" is asked of the heading with its digits blanked, or every `Down` would be a new box.
- **The model picker has a second footer.** Reached from `/config` → *Model* it ends
  `enter to confirm · esc to go back`, with no `s to use this session only`, so
  `modelDialogOpen` answers **false** on it (`dialog-config-model.txt`) while its Enter still
  writes the default for new sessions. The exclusion goes by the title as well, and by the
  sentence *default for new sessions*. Any new wording for a screen that writes a default
  belongs in `leftToTheTerminal`.
- **On a short pane the composer's own top rule is drawn under the box**, with the session's
  name in it. It is trimmed; it is not the box's.
- **A composer with a footer `parsePane` cannot read looks exactly like a box**, headed by that
  footer, over a session that may be working — and Esc there is an interrupt. So the
  composer's *shape* (a rule, `❯` on the next line, a rule) refuses the card too.

The card needs the box's top rule. A box drawn without one gets no card and keeps the old
hint, because without it nothing says where the box starts and the transcript ends.

And two about the client. The card is patched on the roster beat and is **not in
`composerSig`**, where a moved cursor would rebuild the textarea. And a roster frame read just
before a press can land just after it, so for `STALE_FRAME_MS` the card ignores the screen it
pressed from, or the cursor would be seen to jump back.

*Guards:* `server/box.js` (`parseBox`, `leftToTheTerminal`, `pressBoxKey`) · `server/claim.js` (`PaneLock#take`) · `web/box-card.js` · `test/box.test.js` · `test/fixtures/box-*.txt`.
