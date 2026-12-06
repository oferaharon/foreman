# Rooms

The evidence behind the **Rooms** block of [`CLAUDE.md`](../../CLAUDE.md)'s Traps index —
the room panel's scroll and repaint rules, what a line's colour is keyed on, the five-line
clamp, how a member is resolved, and what `@name` does and does not change. Each section
below is one trap, opening with the bold sentence its index line quotes.

## The room's box moves under its own scroll

**The room's box moves under its own scroll, and nothing says so.** `renderRoom` pinned
to the bottom on every paint, which was both too much and not enough. Too much: a full
repaint fires on every incoming post, so a worker's report — now a bubble you can spend a
minute reading — yanked you to the newest line mid-read. Not enough: the tasks list and
the settings block above it arrive over HTTP a beat after the aside mounts, and each one
*shrinks* the room, so a scrollTop set while the box was 947px tall is 454px short of the
bottom once it is 493 — silently, with no scroll event, on every single open since the
aside existed. Following is now an intention flipped only by a real scroll, and the two
things that resize that box call `pinRoom` when they repaint. A `ResizeObserver` is the
general answer and was tried; it never fired, and neither did `requestAnimationFrame`,
because **an automated Chrome window reports `visibilityState: 'hidden'`** and Chrome
suspends both there. Worth knowing before you spend an hour blaming your own code:
`document.visibilityState` is the first thing to check when a callback that should be
free never arrives on a bench.

**…and a room that doesn't yank you needs to say what you're missing.** The other half of
the same rule: leaving the scroll alone means arrivals land off-screen with nothing to mark
them. A muted `N new below ↓` pill hangs off the room's bottom edge (absolutely positioned
against `.room-panel`, so it never reflows the list under the reader), exists only while
`follow` is false, and clicking it rejoins. The condition on it was "keep it quiet" —
muted ink, no accent, no motion. The counter is floored at zero on purpose: a full `room`
frame can *shrink* the list, and a negative count would hide a hint that was due.

*Guards:* `web/app.js` (`renderRoom`, `pinRoom`, `pinRooms`).

## A room line's colour

**A room line's colour is keyed on what the poster said it is, never on how it reads.**
A dispatch line was asked for in green, the way a conflict is amber — and there was nothing
on the entry to tell one system line from another. `about` looks like the key
and is not: it is the *task id*, carried by every task-scoped system line, so a dispatch and
the `→ working` transition a minute later are identical by it. Every `kind: 'system'` post
in the repo (gc.js, watch.js's `postSystem`, and index.js's dispatch, model, PR and close
lines) carries exactly `{from, to, kind, about, text}` plus `alert`. So the dispatch post
gained `event: 'dispatch'` — riding the same `...rest` that `conflict`, `report` and `alert`
already use, `room.js` untouched — and `roomEntryNode` matches it exactly, so adding `event:
'pr'` later colours nothing by accident. **Do not match the sentence.** The text is a
message to a human and will be reworded; the day it is, a string-matched colour turns off
silently and the room looks fine. Two consequences worth knowing: this half is a `server/`
change, so it needs a panel restart, and `room.jsonl` is append-only history — lines already
written carry no `event` and stay grey, so the colour starts at the next dispatch rather
than filling in behind itself.

## A repaint that measures anything

**A repaint that measures anything stops holding the reader's place.** The room got the
scroll rules above without ever preserving `scrollTop` across a paint, and it didn't need
to: `replaceChildren` followed by a run of appends never forces a layout, so the old offset
survived the swap untouched. Then the five-line clamp added a measurement — every candidate
is marked clamped, appended, and only *then* read — and that read is a layout, after which
every height settled above the reader slides the list under them. Measured at **66px per
incoming line**, which is exactly the four `view more` buttons that sat above the fold
during the measured layout and were taken away after it; with no scroll event to notice it
by, this box's signature failure. Two halves to the fix and both are load-bearing: nothing
is drawn until it is known to be needed (the button is built in the write pass, for the
three entries in twenty that overflow, instead of built for all twenty and removed from
seventeen), and `renderRoom` holds `scrollTop` across the whole paint. Note **where** that
read has to happen — `list.scrollTop` *after* `replaceChildren` is a forced layout on an
emptied box, which clamps the answer to 0 before you have read it, and the first draft put
the reader at the top of the room on every arriving line. Read it before the swap.

## Moving a row round a focused one scrolls the band

**Moving a row round a focused one scrolls the band to the top, and the rail's rooms band
did it on every click.** The band's `patchBand` used to `append` every row on every frame —
each one moved to the end, in order, so the band came out exactly as it went in, which read
as free. It is free until a row holds focus, and a mouse-down on a row always gives it one.
Chrome's scroll anchoring takes the focused element as its anchor, reads its siblings
moving round it as the anchor moving, and scrolls the list to compensate, clamped at 0.
Nothing in the code writes `scrollTop`, so there was nothing to find by reading it.

MEASURED on Chrome 155 in the sandbox, eight rooms, the band scrolled to the bottom: logpoints
on every step of a click read `scrollTop` 54 up to the start of `patchBand` and 0 straight
after it, on the first patch whose signature moved (the room turns `is-open`) — the step
the click path calls from inside `openGroup`, not the split, the fold or the slide. In the
page itself, re-appending every row kept 54 with nothing focused, went to 0 with one row
focused, went to 0 with the focused row *never moved* and only its siblings re-appended, and
kept 54 in every case once `.rooms-list` carried `overflow-anchor: none`. So it is neither
the focus being lost nor the nodes being re-inserted; it is anchoring. Every shape of the
click reproduced it — one pane, a room already open, a lead's aside folding first, the band
dragged to its own height — and so did two things nobody had reported: a later patch under a
row still focused from an earlier click (a room renamed on the server: 54 → 0), and the
archived fold, whose own button is focused when its press repaints the band (79 → 0 opening,
162 → 0 shutting).

The fix is `place`: a row already at its index is not touched at all, and the nodes a frame
no longer draws are removed *before* the pass rather than after it, because a stale node left
in the list sits at an index a survivor belongs at and makes the pass move every row behind
it. Two alternatives were measured and turned down. `overflow-anchor: none` stops the jump in
one line, but still takes focus off the row just pressed and gives up anchoring's real job —
with `place`, a room created above the fold keeps the row under the cursor where it was
(81 → 109), which the old re-append also defeated. Holding `scrollTop` across the patch, the
room's own rule one section up, stops it too, but in `renderRail` the read lands right after
`el.railList.replaceChildren`, so it would force a layout of the whole rail on every band
patch and the restore another: exactly the repaint-that-measures this file warns about.

**A row that changes section is the one row that has to move, and it goes out of the list
first.** Archiving takes a room from the open list into the fold, and unarchiving brings it
back. Left in place, that node sits at an index a survivor belongs at, so `place` moves every
row behind it round it. `patchBand` therefore removes a crossing row with the stale ones,
before the pass, and inserts the same node where it now belongs. MEASURED on Chrome 155
(headless), nine open rooms and one archived, the fold open, a focused row at the top of the
scrolled band archived by a request from the page: without that, `scrollTop` went 28, 111 and
83 → 134, the end of the list; with it, each gave up one row's height (28 → 1, 111 → 83,
83 → 56), which is anchoring holding the neighbours still. A press on the row's own archive
control held `scrollTop` exactly either way, because disabling the button for the request
drops its focus.

*Guards:* `web/rooms-band.js` (`patchBand`, `place`).

## A clamp that can't be measured

**A clamp that can't be measured can't be trusted.** `-webkit-line-clamp` is what the room
uses, and the standard `line-clamp` is deliberately *not* set beside it: Chrome 151 answers
`CSS.supports('line-clamp','5')` with false, so it is inert today — and the shape it will
ship is `continue: discard`, which removes the clamped lines from the box rather than
hiding them. The overflow test is `scrollHeight > clientHeight`; discard the lines and
those two are equal, every entry reads as fitting, and the control silently stops
appearing on exactly the entries that need it. Add the property the day it can be measured,
not the day it parses.

*Guards:* `web/styles.css` (`.room-clamp`).

## A list painted at build time

**A list painted at build time paints nothing, and a quiet feature hides it.** Everything
in `web/app.js` that renders through an `isConnected` guard — `renderRoom`, `renderTasks`
— must be called *after* its container is in the document, not inside the builder that
creates it. `renderMain` mounts the lead's aside and then paints. Get it backwards and
the guard silently skips, and the next repaint only arrives with the next incoming
message: a busy room self-heals in seconds and looks perfect, while a quiet one stays
blank for hours. That is exactly how it shipped and how it was caught — seven entries in
`room.jsonl`, none on screen. The general lesson is about benches, not guards: a feature
proven against a *busy* fixture is not proven against a quiet one.

## A room member is resolved `tmuxSession` first

**A room member is resolved `tmuxSession` first, and the recorded decision said the
opposite.** The ruling said "by pane + name", and pane id is the *weakest* of the three ids
here: a session id rotates on `/clear` (so the store keeps none), a **pane id survives
`/clear` and not a relaunch** — relaunch-all can take the tmux server down and pane ids then
restart at `%0`, which `queue.js` already prunes on `paneCreatedMs` for — and a tmux session
name survives all of it, being minted before the pane exists and put back under the same
name by relaunch-all. So a stored `%12` can be **live and belong to somebody else**, which
is a post typed into a stranger.

`resolveMember` (`server/rooms-line.js`) is therefore `tmuxSession` → `paneId` **and** `name`
together → nothing, and two edges are pinned by name. One tmux session can hold more than one
Claude pane (a user split), and then `tmuxSession` names two rows — settled only by an exact
`paneId`, because `label` is *derived from the tmux session name* and both rows carry the
same label, title and project by construction, so no name witness can ever break that tie; a
set it cannot settle falls through and resolves to nothing. And the fallback needs **both**
witnesses, never one, because a session relaunched under a name a different session has since
taken is exactly what one witness would match. `participant()` is applied **after** the
resolution and never as a filter in front of it: filtering first would let a member whose row
has become a worker fall through and match some *other* row. `web/rooms-pane.js`'s `memberRow`
mirrors the same order for its status dot and cannot import the real one (that pulls in
`server/observe.js`), so `test/rooms-pane.test.js` drives both against one set of fixtures and
asserts they agree — held together by a test rather than by a comment.

**And a caller is decided by the same resolution, never by comparing pane ids — which is how
the panel first got it wrong in the other direction.** Delivery resolved `tmuxSession` first
from the start, but "is this calling pane a member" — the post check, and the `?paneId=`
listing that `group_list` and `group_read` read — compared the caller's `TMUX_PANE` string
with the stored `member.paneId`. A restart (the bin's restart, relaunch-all) keeps the tmux
session name and mints a new pane, so a restarted member went on *receiving* every post while
its own `group_post` was refused `not-a-member` and its `group_list` answered `[]`; the only
way back was removing it and adding it again. MEASURED on v2.1.280 in the sandbox: alpha
restarted through `POST /api/sessions/:id/relaunch` came back on `%2` with the room still
storing `%0`, was handed beta's post, and got `%2 is not in "restart probe"` from its own.
The same comparison was also too *loose*: after a tmux server restart the old pane id can be
a stranger's, and it would have let the stranger post in the member's name.

`callerMember` (`server/rooms-line.js`) is the one answer now: the caller is the member that
`resolveMember` resolves to the live row holding the caller's pane. Every caller site asks
it — `POST /api/rooms/:id/post` and `GET /api/rooms?paneId=`, which must share a matcher or a
session is listed a room its next post is refused from — and everything downstream follows the
resolved member rather than the raw pane: the limiter keys on `memberKey` (the strongest
stored id, so a restart neither refuses the member nor resets its count), the fan-out skips
the author's *row*, and `from` is the member's name. The store's `roomsFor` was retired with
it, so the old question has nowhere left to be asked; `memberMatches` and `isMember` stay as
store lookups by a stored id, which is what `post` re-checks with. The stored `paneId` is
deliberately **not** rewritten when it goes stale: resolution is enough, and `rooms.json` is
rewritten wholesale, so every write to it is a chance at `TaskStore`'s erasure. Because the
caller's pane no longer matches its stored one, the listing marks the caller's member
`you: true` — that, not a pane comparison, is how `group_list` tells a session which member
it is. And since this decides membership off the roster, which is a poll behind, a caller
whose pane the roster does not hold yet gets one `registry.refresh()` before the answer
(`rosterForCaller`), or a session restarted a second ago is refused for the length of a poll.

## `handed` is not `delivered`

**`handed` is not `delivered`, and the window between checking and writing it down had to be
closed by hand.** `sendOrQueue` types or queues; a queued copy waits for a pane to go idle,
which may be hours and may be never, and `queue.prune` silently drops everything for a pane
that has gone away or come back with a different birthday. Nothing writes back to an
append-only log, so **an entry that says `queued` says it forever** — that is the state, not a
bug, and the retired `/api/shared-room/message` made the call first, in a comment that went
with it. Every surface says
`handed`: the log entry's key, the room pane's line under a bubble, the tool description, and
`test/rooms-pane.test.js` greps for the word. Making a dropped copy visible (a `dropped` event
out of `queue.prune`, a `system` line in the room) was costed and deliberately left unbuilt,
so that it stays a decision rather than a side effect.

The machinery beside it is the part the plan did not ask for. The refusals must gate the
typing — `rateFault` is public for exactly that — but the handoff marks ride on the entry, so
the order is forced: **check → fan out → append**. That leaves a window where two posts to one
room both pass `rateFault`, both type into every pane, and the second is then refused by
`post()` with the copies already delivered and nothing written down. For a single poster the
limiter only ever gets more forgiving as time passes, so the window needs a *second* poster —
which is precisely what a room is for. `roomTurn` in `server/index.js` is a promise chain per
room, the way `PaneLock` serialises per pane.

## `to` means two different things one pane apart

**`to` means two different things one pane apart, and both are built by near-identical
functions in one file.** A group-room entry carries `to` as an **array of member names** — who
an `@name` post addressed — while a shared-room entry carries `to` as an **object**,
`{name, cwd}`, naming the one session a native message went to. `groupEntryNode` and
`sharedEntryNode` are three hundred lines apart in `web/app.js` and read the same: a `.*-meta`
row, a name pill, an optional tag, a timestamp appended, then `wrap.append(meta)`. So the
obvious anchor for "put the new span after the timestamp" matches the **wrong one first**, and
it did — the mentions label was built into the shared room, where `e.to` is an object, and
drew nothing while looking entirely correct in the diff. What made it harmless rather than a
wrong label is `addressedNames`' `Array.isArray` guard, which is therefore load-bearing and
not defensive noise: it is the only thing standing between these two fields. When adding
anything to either node, anchor on that node's **own** class prefix (`group-time`,
`shared-time`) rather than on the shape they share, and read back which one you edited.

## `@name` in a room decides who gets a copy

**`@name` in a room decides who gets a copy — the maintainer's ruling of 2026-11-20, which
reversed their ruling of 2026-09-05 — and the log, not the copies, is the shared record.** A
post naming one or more members is typed into those members' terminals only; a post naming
nobody, or saying `@all`, goes to every other member; `@all` beside a name is still everyone;
a name nobody answers to is plain text and narrows nothing. The author's own pane never gets
a copy, and an author naming only itself narrows nothing either, rather than typing its post
to nobody. The 2026-09-05 ruling had refused exactly this — the room was the shared record,
and a question two members could not see was a side conversation nobody could catch up on.
What reversed it is the cost on the other side: **every copy typed into a terminal is an
interruption and a turn for the session receiving it**, and a room of eight paid that seven
times for a question meant for one. The shared record never needed the copies: the room's
log keeps every post whoever it was typed to, `group_read` reads it, and the entry says who
was handed one (`handed`) and that it was narrowed (`narrowedTo`). So a narrowed post is
**not private**, and every brief says so.

What reasoning gets wrong about it, and every one of these is load-bearing:

- **One parse, one decision.** `addressing` in `server/rooms-line.js` is the only reader of
  what counts as a mention, `@all` included, and `deliveryFor` the only decision built on it;
  `mentionsIn` is `addressing(...).to`. A second spelling of `@all` — in the browser, in the
  MCP process — would be a room where one side thinks a post went to everyone. The composer's
  `@` menu offers `all` as its first row, and the word comes from `web/mention-all.js`, which
  the parse imports too — the menu suggests it, the parse alone decides what it means.
- **`all` is a word of the parse, never a member.** A member whose stored label is literally
  `all` cannot be named alone; `@all` means everyone even then. Longest-first is what keeps
  `@all-hands` a member and not `@all`.
- **The parse matches the *stored* member label (`memberLabel`), never the live row's name**,
  and the fan-out's "is this member on the list" test asks the same function. Two spellings
  would name a member and then skip it — a relaunch under a changed label is enough.
- **Longest-name-first**, or a room holding both `alpha` and `alpha-main` reads `@alpha-main`
  as `@alpha` — which is now a post typed to the wrong session, not a wrong label.
- **Narrowing only removes members from the loop.** It never adds a destination, and every
  copy still goes `sendOrHold` → `sendOrQueue` → `PaneLock` → `assertNotBlocked`; a sleeping
  named member is held exactly as before. Check → fan out → append and the word `handed` are
  untouched (above).
- **A member left out is not in `handed`.** The list is who a copy was handed to; listing the
  others as `unreachable` would dress a decision as a failure.
- **The arrow says who got a copy, not who was named.** A narrowed copy reads `→ you` or
  `→ you and gamma-master`; everything else reads `→ all`, including `@all` beside a name.
  The old fourth arrow, `→ beta-main (not you — for your information)`, is never composed —
  `arrowFor` refuses a copy for a member a narrowed post does not name — and is still **read**
  by `readRoomDelivery`, because transcripts on this Mac hold it. Do not loosen `HEAD_RE` or
  drop `NOT_YOU` while tidying: the header is one of the two witnesses
  ([the transcript trap](transcript.md#a-room-delivery-leaves-the-same-record-a-typed-message-leaves)).
- **An old entry with `to` and no `narrowedTo` went to everyone**, because before 2026-11-20
  every post did. The pane reads it that way (`to beta-main`, against `only to beta-main` for
  a narrowed one), and the append-only log is never rewritten to say otherwise.

The composer's `@` menu still types a name **into** the body and the send still carries
`{text}` and nothing else — the server's parse of that body is what narrows. It is not the
retired peer-message picker, which chose a destination client-side and lifted the token out.

*Guards:* `server/rooms-line.js` (`addressing`, `deliveryFor`, `memberLabel`) · `server/room-header.js` (`readRoomDelivery`) · `POST /api/rooms/:id/post`.
