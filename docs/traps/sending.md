# Sending and claiming

The evidence behind the **Sending and claiming** block of [`CLAUDE.md`](../../CLAUDE.md)'s
Traps index — nothing types into a pane without claiming it first, what an interrupt
leaves behind, and the two windows in which the pane's own answer and the roster's
disagree. Each section below is one trap, opening with the bold sentence its index line
quotes.

## Claiming the pane

**Nothing may be typed without claiming the pane first.** The roster is a poll behind, so
five messages fired in one second all saw `idle` and all landed on the same prompt line.
The lock lives in `claim.js` — `PaneLock` takes it *before* re-reading the pane and holds it
for a beat after delivery. Both the send endpoint and the queue flusher go through it;
neither types directly.

*Guards:* `server/claim.js` (`PaneLock`) · `server/queue.js` (the flusher) · `POST /api/sessions/:id/send`.

## An interrupt fires no hook

**An interrupt fires no hook, and the receipt it leaves behind lasts ten minutes —
VERIFIED.** `Escape` is not a natural stop, so Claude Code's `Stop` hook never runs and the
status engine's last word on that session stays `working` for the whole `STATUS_STALE_MS`.
Nothing else was ever going to correct it: the hook is the only thing that writes `states`,
and the one that would have has already declined to fire. Measured on a scratch panel with
the fix disabled — ninety seconds after an interrupt the roster still said `working`, the
composer button still read `queue`, and a message sent into a session plainly sitting at its
composer went to the queue instead of the pane. It was hit live, and the tell is that the
tmux window was the faster route.

So the **interrupt endpoint** drops that session's receipt (`StatusEngine#interrupted`),
because the panel is the only party that knows. Three things about it. It **drops** rather
than writing `idle` — `stateOf` answers `unknown` for a session it has never heard of, and
`unknown` is the one word `sessions.js`'s precedence hands straight back to the pane
scrape; writing `idle` would assert an outcome nobody observed, and the Escape may have
landed on a box. The precedence at `sessions.js:398` is **not** the bug and must not be
inverted — the hook still beats the scrape for everything that is not a prompt, plan or
dialog, for the three separate reasons above. And the **join is the part that silently does
nothing**: `states` is keyed by the hook's `session_id` while the caller holds a pane id and
the registry's id, which agree except for the beat after a `/clear`, so both spellings are
cleared. With it, the button flips in **0.77s** — the next roster refresh, which the
`changed` event triggers.

**…and the pane does not stop being `working` when the endpoint answers — 57–76ms, and it
is the whole reason `worker_interrupt` has a beat in it.** Escape is delivered before
`POST /key` returns, but the TUI has not redrawn, so `parsePane` goes on saying `working`
while the composer is drawn. Measured on a scratch panel against a working session in the
sandbox's `alpha`, polled through the real `parsePane`: **57–76ms** from the endpoint's
answer to the first `idle` read, nine runs, at 220 columns and again at **70** — width made
no difference here, which is worth knowing because it is the one parser input that usually
does. So a follow-up message fired the instant the interrupt returns is read by
`PaneLock#claim` as landing on a busy pane and **queues** — benched, every time, with the
queue flusher then delivering it at the next roster tick and the worker answering it
normally. Safe, and still wrong to ship: `queued` is the lead's only signal for "typed or
waiting", and a flag that says *waiting* in the ordinary case has stopped saying anything.
`INTERRUPT_SETTLE_MS` in `server/queue-flush.js` (it was `SETTLE_MS` in `mcp/foreman.js`
until the interrupt's text moved into the `/key` call itself) is that window with room over
it, and it is a best effort rather than a guarantee — a slower redraw puts the text at the
**front** of the queue, which is the safe path ([next section](#an-interrupt-freezes-the-queue)). Note it is
**not** the ~1.8s spinner window one paragraph down: that one is `idle` read while working,
this one is `working` read while idle, and they are opposite errors on the same scrape.
Roster-side, the same runs put the flip off `working` at **482ms–1.6s** — the receipt drop
plus the next refresh, which is the 0.77s above measured a second way.

**…and the live pane read now decides a claim, which is looser in exactly one measured
window.** `PaneLock#claim` asks the lock, then reads the pane, and the pane's answer is
final. The version before it asked the *roster* first (`session.status !== 'idle'`) and only
then read the pane, so the live read could veto a send and never rescue one — which defeats
the reason it is there. What that ordering was quietly covering, and now isn't: **the first
spinner frame of a turn does not match `WORKING_RE`.** Claude Code draws `✢ Burrowing…`
with no parenthesised suffix, and the pattern is `/⎿\s+Running…|\S+…\s*\(/` — it wants the
`(`. Sampled at 120ms against a real session: **~1.8 seconds** at the top of every turn
where `parsePane` says `idle` and the session is working. Once the `(3s · ↓ 12 tokens)` tail
appears it is `working` for the rest of the run — 280 of 280 samples through a two-minute
tool call. So a message flushed inside that window is typed into a session that has just
started; Claude Code absorbs it as a follow-up rather than losing it, and `COOLOFF_MS`
(1500ms) covers most of the window when the panel is what submitted the prompt. It is not
covered when a human typed in the terminal. Widening `WORKING_RE` is the real fix and was
left alone deliberately — it changes the roster status of every session in the panel and
wants its own fixture. Weigh that 1.8s against the ten minutes it bought.

*Guards:* `server/status.js` (`StatusEngine#interrupted`) · `server/claim.js` (`PaneLock#claim`) · `server/tmux.js` (`WORKING_RE`) · `server/queue-flush.js` (`INTERRUPT_SETTLE_MS`).

## An interrupt freezes the queue

**An interrupt with messages waiting used to deliver the oldest of them, not its own.** The
Escape leaves a free composer; the flusher runs on every roster tick, reads that composer as
idle, and types the head of the queue — a message that may have waited forty minutes behind
a long task. The worker starts again on it, and the interrupt's own text, sent afterwards
down `/send`, joins the back of the line. Net effect: the interrupt neither stopped the
worker nor reached it. Leads were seen stacking seven messages on one busy worker with no
way to see them.

So `POST /key` with `action: 'interrupt'` (the human's button and `worker_interrupt` both)
goes through `interruptPane`, and three things about it are load-bearing:

- **The freeze is taken before the key, synchronously.** Frozen, `MessageQueue#due` hands
  out nothing ordinary. Taken after any `await`, the flusher can win the gap — the test
  `test/queue-flush.test.js` runs the flusher *inside* the Escape to make that gap certain,
  and with the freeze disabled four of its six cases fail.
- **The interrupt's text travels in the same call**, never a later `/send`. Typed when the
  pane can be claimed (it is then not in the queue at all); otherwise added **urgent**, which
  puts it ahead of every ordinary item and exempts it from the freeze. Two interrupts keep
  their own order between them.
- **Frozen is about these messages, not the pane.** A freeze on an empty queue is a no-op;
  a frozen queue that empties (delivered or deleted) or whose pane dies is unfrozen; the
  flag is persisted in `queue.json` under `$frozen` — a non-pane key an older loader skips,
  so the file reads in both directions — and survives a restart.

A direct `/send` to an idle pane still types straight past a frozen pile: that is someone
deciding after the interrupt, which is what the freeze waits for. Hibernation's *held*
messages are a different store (`takeHeld`) and are not frozen by anything here.

*Guards:* `server/queue.js` (`freeze`, `due`, `urgent`) · `server/queue-flush.js` (`interruptPane`) · `POST /api/sessions/:id/key` · `mcp/foreman.js` (`worker_interrupt`, `worker_queue`).

## A session cannot touch the state dir without a box

**A session cannot write *or read* under `~/.foreman/` without a permission box unless its
launch settings grant it, and a running session never picks up a grant — MEASURED on
v2.1.337.** A plain session in the sandbox's `alpha`, `--permission-mode default`, asked to
`Write` a note outside its folder drew *"Do you want to create new.md?"*; the fresh session
after `/clear`, asked to `Read` the saved note, drew *"Read file … Do you want to proceed?"*.
Auto mode let both through on the classifier's say-so, which is not something a button can
count on. (An earlier probe looked as if the Read went through: it had been issued in
parallel with the Write's box, and the Escape that answered the Write cancelled both.)

With `Edit(//<dir>/**)` and `Read(//<dir>/**)` in the session's `--settings`, the same Write
and Read in the same mode ran with no box at all. So every role the panel launches carries
exactly that pair on `<stateDir>/handovers/` (`handoverRules`, `server/team.js`) — `Edit`,
because `Write(path)` rules match nothing (`team-machinery.md#path-permission-rules`), and a
subfolder beside `teams/` and `worktrees/`, so no lead or planner deny sits above it
(`test/team.test.js` checks both stances).

**The grant arrives only with a launch.** The same file rewritten under a running session —
in place, the grant added — still drew the box ~35 s later. So a session launched before
this rule, or started outside the panel, has no grant until it is relaunched. For those the
Handover button **stops rather than falls back**: the box it hits asks to create the note's
own file, whose timestamped name nothing else on the Mac uses, so `noteBoxed` recognises it
and the button says *no handover grant — relaunch it*. Nothing answers the box. The earlier
fallback (the note as a marked-up reply, pasted whole into the fresh session) is gone on the
maintainer's word: the note is long, and the fresh session gets one line pointing at it.

*Guards:* `server/team.js` (`handoverRules`, `handoversDir`) · `server/dispatch.js` (`writeWorkerSettings`) · `server/session-launch.js` (`sessionSettings`) · `web/handover-phase.js` (`noteBoxed`, `NO_GRANT`).
