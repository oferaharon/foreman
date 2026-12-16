# Working here

The full text of `CLAUDE.md`'s *Working here* rules — how to verify a change without touching anyone's real work, and the commands on this Mac that cost something when got wrong. `CLAUDE.md` keeps one line per rule; the reasons live here. The `/model` and `/effort` notes moved to [`traps/pane-parsers.md`](traps/pane-parsers.md#the-model-picker).

[README](../README.md) · [The panel](panel.md) · [The team](team.md) · [Running it](running.md)

- **Verify against a scratch session in the sandbox, don't assume.** Nearly every wrong
  turn this project has taken came from reasoning about the TUI instead of capturing it.
  `tmux new-session -d -s foreman-test -c <dir> claude`, drive it, read it, kill it. The
  `<dir>` is not a free choice any more: it is one of the three throwaway repos in
  `../foreman-sandbox`, beside this checkout — **alpha** (Node on `main`, a
  `package.json` with no lockfile), **beta** (no `package.json` at all, shell scripts and
  a `t/run.sh`), **gamma** (Node, with a lockfile, and deliberately on **`master`** —
  this repo hardcodes `main` as a base branch in places, and gamma is the only way anyone
  would notice). They are real repos with real tests and nothing in them is anybody's
  work, so break them freely. Never a real project, and never this folder: a scratch
  session here is titled after this repo in the rail, indistinguishable from the real
  one, and messages meant for one land in the other.
- **Only sandbox projects may be named in anything that gets written down.** The reason
  is not tidiness, and knowing it is what stops the rule being optimised away. This
  panel's purpose is watching real Claude Code sessions, so proving a change works has
  always meant touching real work — and the proof then carries those projects' names into
  test fixtures, measurements, commit messages and PR bodies. None of that is anyone's to
  publish, and this project is developed **in the open**, where a branch is public the
  moment it is pushed and permanent afterwards. So `alpha`, `beta` and `gamma` are the only
  project names allowed in a fixture, a screenshot, a commit message, a PR or a report.
  Where a measurement can genuinely only be taken against something real, write down its
  *shape* and not its name — "a session in another folder", not the folder. And note what
  the rule does not do, because assuming otherwise is how it fails: it does not stop anyone
  *seeing* every project on the machine, since any panel lists every tmux session on it. It
  governs what is written down, because that is what gets published.
- **Capture at a narrow width too.** Pane width is an input to every parser here. The
  launcher opens 220 columns; sessions started from a plain terminal are far
  narrower, and at 70 the plan box's header, its footer path and long option labels all
  wrap. "Verified end to end" at one width is not verified — `test/fixtures/` keeps a
  wide and a narrow capture of that box for exactly this reason.
- **`capture-pane -p` cannot tell a suggestion from typed text.** Claude Code offers a
  next prompt as dim ghost text in the composer; plain capture strips the attribute, so it
  reads as though someone typed it. Use `capture-pane -pe` and look for `\e[2m` if it
  matters. Harmless to sending — `C-u` clears the line first — but it will fool you.
  `server/ghost.js` is now the one reader of that attribute; read its trap under Traps
  before reaching for the dim run yourself — the run is not one run.
- **The panel is probably already running.** Check `lsof -iTCP:48770` before starting
  one, use `FOREMAN_PORT` for a second, and never `pkill -f "node server/index.js"` — that
  pattern matches the one the user is using; kill by port, with `-sTCP:LISTEN` on it (see
  the bullet below — without that flag the same command kills the browser). Give the second
  one `FOREMAN_STATE_DIR` too, and that is not just tidiness. Two servers must not
  run the queue at once (they share
  `~/.foreman/queue.json` and would both flush the same message), a test run would
  otherwise be saving snapshots over the bench you actually rely on, and **a second
  server boots its own worktree GC**: pointed at the real state dir it will sweep real
  worktrees and branches belonging to real failed tasks, post the receipt into a real
  team's room, and be entirely within its rights. Scratch state dir, scratch port, every
  time.
- **`kill $(lsof -tiTCP:<port>)` kills the browser too, and this line used to recommend it.**
  `lsof -tiTCP:<port>` matches every socket on that port, **ESTABLISHED client connections
  included** — so the pid list holds whatever browser has the panel open, and the `kill`
  sends it SIGTERM along with the server. It took Chrome's tab group down twice on one
  bench, on a scratch port; against 48770 it would take the panel the user is reading with
  it, mid-session, and nothing about the command says so. The safe form is
  `lsof -tiTCP:<port> -sTCP:LISTEN`, which is the listening socket and nothing else.
- **Prefer showing nothing over showing something wrong.** A blank transcript that
  explains itself beats a plausible one belonging to another session.
- Claude Code re-reads hook config **while running** — measured, not assumed: a session
  whose `claude` started at 01:07 was posting to a hook registered at 01:38, and one
  running since a week earlier began reporting the moment it was next spoken to. An
  earlier note here said the opposite (read once at launch, restart to pick up a change)
  and it was wrong. Registering a hook and then waiting is enough.
- `/clear` mints a new session id and a new transcript. The panel follows the rotation.

## Modules with tests

Moved here from `CLAUDE.md`'s *The substrate* on 2026-12-03, unchanged.

`server/` is one module per concern. The ones with real subtlety all have tests: on the
panel side `binding.js`, `permission.js`, `question.js`, `plan.js`, `model.js`,
`effort.js`, `own-box.js`, `box-over-composer.js`, `ghost.js`, `agents.js`, `exit-box.js`, `box.js`, `exit-session.js`, `queue.js`, `queue-flush.js`, `claim.js`, `status.js`, `settings-file.js`, `rooms.js`,
`rooms-line.js`, `session-launch.js`, `briefs.js`, `bots.js`, `bot-subs.js`, `context-window.js`,
`hibernate.js`, `hibernate-loop.js` and
`parsePane` in `tmux.js`; on the team side `tasks.js`,
`team.js`, `room.js`, `worktree.js`, `setup-detect.js`, `forge.js`, `base-branch.js`, `watch.js`, `conflicts.js`,
`gc.js`, `launch.js` and `project-mcp.js`. Run them before touching any of them, and note that `test/fixtures/` holds
real `capture-pane` output, not reconstructions — and that the git wrappers are tested
against **real throwaway repos**, because stubbing git to test a git wrapper proves
nothing.
