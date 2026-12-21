# Foreman

One local web panel for every Claude Code session running on the machine. Read the
conversations, see status, type back — without hunting for the right terminal window.

`npm run install-agent` once, `npm run restart-panel` after any `server/` change →
http://127.0.0.1:48770 (the LaunchAgent's own job environment carries the bind host).
`npm start` is the scratch-server command only. `npm test` runs the parser tests.

This file holds only what every turn needs; detail goes in `docs/panel.md`, `docs/team.md`,
`docs/working-here.md` and `docs/traps/`, never back here.

**The panel does not own the sessions it shows.** Most are started elsewhere and found; it
can also start one — `+ new`, a row's `⧉`, a snapshot restore, a lead's dispatch
(`server/launch.js`) — but starts nothing on its own, and a lead asks you before it
dispatches unless that team's `leadDispatches` switch is on. It *ends* a session in exactly
three places: the bin on a rail row, a task closed `done` once its PR is verified merged,
and **automatic hibernation** — off by default, one guarded `/exit` path
(`Hibernator#hibernate`, `server/hibernate-loop.js`), the row kept to be woken. Everything
else it does is observe and inject.

**Five screens, five parsers, and they must keep refusing each other's boxes.**
`permission.js`, `question.js`, `plan.js`, `model.js` and `effort.js` look alike on screen and
answer nothing alike; `test/plan.test.js`, `test/model.test.js` and `test/effort.test.js` pin
the cross-refusals. The folder-trust gate is read only by `web/trust-gate.js`, answered by a
cursor walk — never a digit, never a blind `Enter` (the maintainer's ruling of 2026-09-19) —
without loosening the shared `OPTION_RE`; `ghost.js` is never folded into `parsePane`.

---

## The substrate

There is no API. Everything is assembled from three places:

| Source | Gives |
| --- | --- |
| `tmux list-panes -a` | the session roster, and the channel to type into |
| `<every known config dir>/projects/**/*.jsonl` | message history, already structured — `~/.claude` plus each `CLAUDE_CONFIG_DIR` seen on a live pane |
| Claude Code hooks → `POST /hook` | live status, and pane↔session binding |

`server/` is one module per concern, and every one with real subtlety has a test in `test/`
(the list is in `docs/working-here.md`) — run it before touching the module.
`test/fixtures/` holds real `capture-pane` output, not reconstructions, and the git wrappers
are tested against **real throwaway repos**, because stubbing git to test a git wrapper
proves nothing.

---

## The team

A **team lead** is a session you talk to that dispatches **workers** — other sessions, each in
its own git worktree — and brings you only the decisions that need you (`+ new` → **Team
lead**). `docs/team.md` says what a team does and deliberately does not; its *The rules, in
full* has everything this section compresses — models, effort, toggles, who owns what.

A role is **launch flags, never files in the repo**: `--append-system-prompt-file` (the
brief), `--mcp-config` + `--strict-mcp-config` (`mcp/foreman.js`, plus approved repo servers
via `server/project-mcp.js`) and `--settings`, which for every role allows `mcp__foreman`.
Every role but a worker carries `--model <launchModel>`; a worker's model and effort are
`resolveWorkerModel` / `resolveWorkerEffort` in `dispatch.js`, from the lists in
`worker-models.js`. State lives under `~/.foreman/` (resolved), never in a repo.

**Five rules that do not bend**, each enforced somewhere rather than merely asked for:

- **The lead never writes code.** Its `--settings` denies the checkout and allows only its
  team dir; no exception for one-liners. It may publish a release (`Bash(gh release
  create:*)`, a standing allow); it still cannot commit, push or merge without the
  maintainer's own word.
- **Workers never launch with bypass.** `skipDangerousModePermissionPrompt` is set globally,
  so a bypass worker would look normal in the rail; the flag is not reachable from the
  dispatch path at all.
- **Destructive git stays denied** (`GIT_DENY` in `dispatch.js`) regardless of mode — a
  worktree isolates files, not history.
- **Nothing merges on anything but an explicit per-PR word from a human — with one named
  exception, which a human turns on themselves.** `mergePRs` (auto-merge) is refused at every
  endpoint. `leadMerges` (off by default) only adds an allow rule for the repo's own forge's
  merge tool (`mergeRule`, `team.js`) so an ordered merge doesn't stop on a prompt.
  `leadDecidesMerges` (off by default) lets the lead decide per PR after
  `task_merge_check` (`mergeVerdict`, `merge-check.js`) — no trigger, no timer, bound to one
  head sha, every call a room line. The panel holds no forge credential, so the wall is what
  this disk proves and the rest is discipline, specified in `selfMergeSection`
  (`lead-brief.js`, pinned by `test/brief.test.js`). Settings and brief are written at lead
  launch, so a toggle reaches the next lead, not a running one.
- **Nothing kills a worker automatically.** Stuck, silent, looping — all of it surfaces; none
  of it `/exit`s. `assertNotBlocked` is the backstop.

**A lead asks before every dispatch, unless the team's `leadDispatches` switch is on**
(`web/lead-dispatch.js`, read per call through `GET /api/team/dispatch`); an `unasked: true`
dispatch is refused with nothing created while it is off, and is a room line while it is on.
**A worker is one of two kinds**: `kind: 'plan'` starts a **planner** (`plannerBrief`,
`plannerStance` in `team.js`) that writes one document to `<teamDir>/plans/<task>.md`,
commits nothing, and reaches the lead through `plan_read` — and **the lead never approves a
plan**; a human does. The lead answers a worker's question only through the panel's guarded
endpoint, behind a toggle, citing grounds — and "blocked" is wider than one status: a
question box is `dialog` + `question`, not `needs-decision`.

---

## Traps, each of which cost real debugging

### Binding

- `server/binding.js` · `server/sessions.js` — **A `<repo>-<branch>` title proves nothing.**
  [→](docs/traps/binding.md#a-repo-branch-title-proves-nothing)
- `server/sessions.js` — **A label can collide with the branch.**
  [→](docs/traps/binding.md#a-label-can-collide-with-the-branch)
- `server/binding.js` — **Ambiguity comes from siblings, not names.**
  [→](docs/traps/binding.md#ambiguity-comes-from-siblings)
- `server/binding.js` — **Freshness is load-bearing.**
  [→](docs/traps/binding.md#freshness-is-load-bearing)
- `server/sessions.js` · `server/launch.js` — **The roster's `label` is not the label you launched with.**
  [→](docs/traps/binding.md#the-rosters-label-is-not-the-label-you-launched-with)
- `server/binding.js` — **A binding survives a sibling.**
  [→](docs/traps/binding.md#a-binding-survives-a-sibling)
- `server/install-hook.js` · `server/status.js` — **The hook posts JSON without saying so…**
  [→](docs/traps/binding.md#the-hook-posts-json-without-saying-so)
- `server/install-hook.js` · `server/tmux.js` · `server/status.js` — **A pane id is only meaningful relative to one tmux server…**
  [→](docs/traps/binding.md#a-pane-id-is-only-meaningful-relative-to-one-tmux-server)
- `server/status.js` · `server/install-hook.js` — **The asymmetry is the fix, and it is deliberate rather than an oversight.**
  [→](docs/traps/binding.md#the-asymmetry-is-the-fix)
- `server/binding.js` · `server/transcript.js` — **A transcript's `cwd` moves; the folder it lives in doesn't.**
  [→](docs/traps/binding.md#a-transcripts-cwd-moves)
- `server/binding.js` · `web/asleep.js` · `web/m/asleep.js` — **A sleeper's `/exit` record makes its transcript the newest file in its folder…**
  [→](docs/traps/binding.md#a-sleepers-transcript-is-its-folders-freshest)

### Pane parsers

- `server/permission.js` · `web/app.js` · `web/m/cards.js` — **Permission option 2 is always a broader yes.**
  [→](docs/traps/pane-parsers.md#permission-option-2)
- `server/permission.js` · `test/fixtures/prompt-bash-broad{,-narrow}.txt` — **An option label wraps, and the run walk used to break on the tail.**
  [→](docs/traps/pane-parsers.md#a-wrapped-option-label-and-the-tip-line)
- `server/permission.js` · `test/fixtures/prompt-chrome*.txt` — **Claude in Chrome's permission box draws no footer and no question, and says Allow/Deny…**
  [→](docs/traps/pane-parsers.md#the-chrome-box-has-no-footer)
- `server/permission.js` · `test/fixtures/prompt-bash-dangerous-rm*.txt` — **A permission box taller than the pane keeps its options…**
  [→](docs/traps/pane-parsers.md#a-box-taller-than-the-pane-scrolls-its-head-away)
- `server/permission.js` · `server/tmux.js` — **Permission prompts never reach the transcript.**
  [→](docs/traps/pane-parsers.md#permission-prompts-never-reach-the-transcript)
- `web/app.js` · `web/m/cards.js` — **A question box also reads as `needs-decision`.**
  [→](docs/traps/pane-parsers.md#a-question-box-reads-as-needs-decision)
- `server/sessions.js` · `web/app.js` — **A session that is asking you something reports no model.**
  [→](docs/traps/pane-parsers.md#a-blocked-session-reports-no-model)
- `server/ghost.js` · `server/tmux.js` · `web/prefs.js` — **Ghost text is one line, it is not one dim run…**
  [→](docs/traps/pane-parsers.md#ghost-text)
- `server/tmux.js` · `server/sessions.js` · `test/fixtures/pane-agents-*.txt` — **Background subagents draw a list *below* the composer…**
  [→](docs/traps/pane-parsers.md#the-agent-panel-below-the-composer)
- `server/agents.js` · `server/tmux.js` · `server/normalize.js` · `web/app.js` — **A row's title is not an id…**
  [→](docs/traps/pane-parsers.md#the-rows-and-what-their-title-is--measured-on-v21322)
- `server/transcript.js` · `server/sessions.js` · `server/tmux.js` — **The footer's right-hand slot rotates.**
  [→](docs/traps/pane-parsers.md#the-footers-rotating-slot)
- `server/context-figures.js` · `server/sessions.js` · `server/tmux.js` — **A narrow pane cuts the footer off mid-number, so a row's `ctx` comes from the status-line payload…**
  [→](docs/traps/pane-parsers.md#a-cut-off-footer)
- `server/effort.js` · `web/app.js` · `test/fixtures/dialog-effort-v{296,350}*.txt` — **v2.1.296 put the Ultracode toggle on the track's own line, and v2.1.350 reworded the keys…**
  [→](docs/traps/pane-parsers.md#the-effort-slider)
- `server/tmux.js` · `server/sessions.js` — **`bypass permissions` is on the mode line but is not a mode.**
  [→](docs/traps/pane-parsers.md#bypass-permissions-is-not-a-mode)
- `server/tmux.js` — **Modes only cycle.**
  [→](docs/traps/pane-parsers.md#modes-only-cycle)
- `server/tmux.js` — **Sending is two paths.**
  [→](docs/traps/pane-parsers.md#sending-is-two-paths)
- `server/tmux.js` · `server/box-over-composer.js` · `test/fixtures/dialog-*.txt` — **A modal makes a session look idle, and one opened mid-work is drawn over a composer that takes no keys**
  [→](docs/traps/pane-parsers.md#a-modal-makes-a-session-look-idle)
- `server/plan.js` · `web/app.js` — **The plan-approval box inverts the option-2 rule.**
  [→](docs/traps/pane-parsers.md#the-plan-approval-box)
- `server/question.js` · `server/permission.js` — **A question box looks like a permission box and answers nothing like one.**
  [→](docs/traps/pane-parsers.md#what-a-digit-means-per-screen)
- `server/question.js` — **The two rows below the rule are the only way to answer in words…**
  [→](docs/traps/pane-parsers.md#chat-about-this-and-type-something)
- `server/question.js` · `server/tmux.js` — **A question wraps, and so do its options.**
  [→](docs/traps/pane-parsers.md#a-question-wraps)
- `server/question.js` · `web/m/cards.js` — **Some question boxes draw a preview panel beside the options.**
  [→](docs/traps/pane-parsers.md#the-preview-panel)
- `server/launch.js` · `test/fixtures/` — **Attaching a Terminal resizes the pane…**
  [→](docs/traps/pane-parsers.md#attaching-a-terminal-resizes-the-pane)
- `server/question.js` — **A multi-select's keys are a diff, not a selection.**
  [→](docs/traps/pane-parsers.md#a-multi-selects-keys-are-a-diff)
- `server/question.js` — **Never submit a multi-select without re-reading the review.**
  [→](docs/traps/pane-parsers.md#never-submit-a-multi-select-unread)
- `server/permission.js` · `server/question.js` · `server/plan.js` · `server/model.js` · `server/effort.js` · `web/trust-gate.js` · `server/ghost.js` — **Five screens, five parsers, and they must keep refusing each other's boxes.**
  [→](docs/traps/pane-parsers.md#five-screens-five-parsers)
- `server/model.js` · `server/own-box.js` · `test/fixtures/dialog-model-*.txt` — **In `/model`, a digit *commits*, and commits as the global default; and a box the panel opened is closed whether or not it can be read.**
  [→](docs/traps/pane-parsers.md#the-model-picker)
- `server/box.js` · `web/box-card.js` · `test/fixtures/box-*.txt` — **A box nobody parses is shown as text, and plain text does not say where the cursor is…**
  [→](docs/traps/pane-parsers.md#a-box-shown-as-text)

### Exposure

- `server/settings-file.js` · `web/app.js` — **Exposure is the one thing a LAN peer may not change…**
  [→](docs/traps/exposure.md#exposure-is-the-one-thing-a-lan-peer-may-not-change)
- `server/settings-file.js` — **A settings write merges; a boot read does not.**
  [→](docs/traps/exposure.md#a-settings-write-merges-a-boot-read-does-not)
- `server/config.js` · `server/settings-file.js` — **The panel can be bound wider than loopback…**
  [→](docs/traps/exposure.md#the-panel-can-be-bound-wider-than-loopback)
- `server/install-agent.js` · `server/settings-file.js` — **The installer must not hardcode the bind…**
  [→](docs/traps/exposure.md#the-installer-must-not-hardcode-the-bind)
- `server/index.js` · `server/install-agent.js` — **Two node servers can bind the same port at once, silently…**
  [→](docs/traps/exposure.md#two-node-servers-can-bind-the-same-port-at-once)
- `server/origin.js` · `server/index.js` — **A WebSocket handshake is exempt from CORS…**
  [→](docs/traps/exposure.md#a-websocket-handshake-is-exempt-from-cors)

### Transcript records

- `server/normalize.js` — **A slash command's output is a transcript record…**
  [→](docs/traps/transcript.md#a-slash-commands-output-is-a-transcript-record)
- `server/normalize.js` — **A `type: 'user'` record is not proof a human typed anything.**
  [→](docs/traps/transcript.md#a-type-user-record-is-not-proof-a-human-typed-anything)
- `server/normalize.js` · `test/fixtures/peer-message-busy.jsonl` — **One peer message, two records…**
  [→](docs/traps/transcript.md#one-peer-message-two-records)
- `server/room-header.js` · `server/normalize.js` — **A room delivery leaves the same record a typed message leaves…**
  [→](docs/traps/transcript.md#a-room-delivery-leaves-the-same-record-a-typed-message-leaves)
- `server/pasted-content.js` · `server/room-header.js` · `server/normalize.js` — **A paste the composer folds reaches the transcript inside one `<pasted_content>` wrapper…**
  [→](docs/traps/transcript.md#a-paste-the-composer-folds-arrives-wrapped)
- `server/index.js` · `web/app.js` — **A subscription dies with the socket…**
  [→](docs/traps/transcript.md#a-subscription-dies-with-the-socket)
- `server/index.js` · `web/app.js` — **A subscription is keyed by socket *and slot*.**
  [→](docs/traps/transcript.md#a-subscription-is-keyed-by-socket-and-slot)
- `server/sessions.js` · `web/app.js` — **tmux pane ids contain `%`.**
  [→](docs/traps/transcript.md#tmux-pane-ids-in-urls)
- `server/transcript.js` · `server/sessions.js` — **`probe` only samples head and tail — except for effort, which looks back up to 4 MB, once per file.**
  [→](docs/traps/transcript.md#probe-samples-head-and-tail)
- `server/compactions.js` · `server/auto-handover.js` · `server/handover-events.js` — **A compaction is a `compact_boundary` record in the same file, and a fall in the percentage is not proof of one.**
  [→](docs/traps/transcript.md#a-compaction-is-a-transcript-record)

### Launch and relaunch

- `web/app.js` · `server/launch.js` — **A duplicate inherits bypass, and that is the point.**
  [→](docs/traps/launch.md#a-duplicate-inherits-bypass)
- `server/tmux.js` · `web/app.js` — **Closing a session is `/exit`…**
  [→](docs/traps/launch.md#closing-a-session-is-exit)
- `server/launch.js` · `server/snapshot.js` — **`--resume` continues the *same* transcript file…**
  [→](docs/traps/launch.md#--resume-continues-the-same-transcript-file)
- `server/snapshot.js` · `server/pins.js` · `web/app.js` — **Relaunching the whole bench can take the tmux server down with it…**
  [→](docs/traps/launch.md#relaunching-the-whole-bench-can-take-the-tmux-server-down)
- `server/session-launch.js` · `server/launch.js` · `server/index.js` — **A `--resume` comes back on the model its transcript last answered on…**
  [→](docs/traps/launch.md#a-resume-comes-back-on-the-transcripts-model)
- `server/exit-box.js` · `server/exit-session.js` · `test/fixtures/dialog-exit-background*.txt` — **`/exit` with background work running raises a box and stays up…**
  [→](docs/traps/launch.md#exit-with-background-work-running-asks-first)
- `server/snapshot.js` · `~/.claude.json` — **A relaunch into a folder whose trust was never recorded lands on the trust gate.**
  [→](docs/traps/launch.md#a-relaunch-into-a-folder-whose-trust-was-never-recorded)
- `server/launch.js` — **The name a launch mints is a contract…**
  [→](docs/traps/launch.md#the-name-a-launch-mints-is-a-contract)
  · [→](docs/traps/one-spelling.md)
- `server/config.js` · `server/sessions.js` · `server/launch.js` — **What a non-matching prefix costs is narrower than "invisible"…**
  [→](docs/traps/launch.md#what-a-non-matching-prefix-costs)
- `web/trust-gate.js` · `server/tmux.js` · `server/permission.js` · `test/fixtures/pane-trust-gate{,-narrow}.txt` — **A new folder's first session lands on the trust gate…**
  [→](docs/traps/launch.md#the-trust-gate)
- `web/trust-gate.js` · `web/app.js` · `web/m/cards.js` · `server/tmux.js` — **The wording changed in v2.1.247**
  [→](docs/traps/launch.md#the-wording-changed-and-the-panel-shipped-a-button-on-it)
- `web/trust-gate.js` · `test/trust-gate.test.js` · `test/trust-gate-api.test.js` — **Demonstrated, not asserted.**
  [→](docs/traps/launch.md#demonstrated-not-asserted)
- `server/hibernate.js` · `test/fixtures/cron-*.jsonl` — **A `/loop` draws nothing the roster reads…**
  [→](docs/traps/launch.md#a-loop-outlives-clear-and-only-the-transcript-and-one-lock-file-know-it-exists)
- `server/hibernate-loop.js` · `server/hibernate.js` — **Hibernation `/exit`s a session nobody pressed anything to close…**
  [→](docs/traps/launch.md#hibernation-is-the-third-place-the-panel-ends-a-session)
- `server/hibernate.js` — **`/exit` writes a timestamped record and `--resume` writes only an untimestamped one…**
  [→](docs/traps/launch.md#exit-and---resume-leave-different-marks-so-the-idle-clock-has-four-inputs)
- `server/launch.js` · `server/snapshot.js` · `server/index.js` — **A sleeper's name is free as far as tmux is concerned…**
  [→](docs/traps/launch.md#a-sleeping-name-is-a-free-name-to-tmux)
- `web/hibernate-choices.js` · `server/settings-file.js` — **The hibernation choices are spelled once…**
  [→](docs/traps/launch.md#the-hibernation-choices-are-spelled-once)
  · [→](docs/traps/one-spelling.md)

### Sending and claiming

- `server/claim.js` · `server/queue.js` — **Nothing may be typed without claiming the pane first.**
  [→](docs/traps/sending.md#claiming-the-pane)
- `server/status.js` · `server/claim.js` · `server/tmux.js` · `mcp/foreman.js` — **An interrupt fires no hook…**
  [→](docs/traps/sending.md#an-interrupt-fires-no-hook)
- `server/queue.js` · `server/queue-flush.js` · `server/index.js` · `mcp/foreman.js` — **An interrupt freezes the queue, or the oldest waiting message beats its text.**
  [→](docs/traps/sending.md#an-interrupt-freezes-the-queue)

### Files and images

- `server/normalize.js` — **An image in a transcript is addressed by an ordinal…**
  [→](docs/traps/files-and-images.md#image-ordinals)
- `server/outputs.js` — **The ordinal rule now has a second reader.**
  [→](docs/traps/files-and-images.md#the-ordinal-rules-second-reader)
  · [→](docs/traps/one-spelling.md)
- `server/index.js` · `server/outputs.js` — **`Cache-Control: immutable` is right for a transcript record and wrong for a disk file.**
  [→](docs/traps/files-and-images.md#the-caching-split)
- `server/outputs.js` — **A `Write` of an existing path is `update`, not `create`.**
  [→](docs/traps/files-and-images.md#a-write-of-an-existing-path)
- `web/styles.css` — **`.files-grid`/`.files-list` carry a `display` that beats `[hidden]`.**
  [→](docs/traps/files-and-images.md#the-files-views-two-containers)
- `web/app.js` · `web/files-new.js` — **The refresh must key on the `toolUseResult` record landing…**
  [→](docs/traps/files-and-images.md#when-the-files-view-refreshes)
- `test/session-launch.test.js` · `server/session-launch.js` — **`test/session-launch.test.js` grepped the serialised MCP config for `PAT` and tripped on any worktree whose path contains "path."**
  [→](docs/traps/files-and-images.md#the-pat-substring-in-a-worktree-path)
- `server/images.js` — **The gallery has to read the whole file…**
  [→](docs/traps/files-and-images.md#the-gallery-reads-the-whole-file)
- `web/styles.css` — **A thumbnail with `width: auto` is zero pixels wide until its bytes land.**
  [→](docs/traps/files-and-images.md#thumbnails)

### Rail and groups

- `web/app.js` — **`web/app.js` is one shared shell plus a `createPane` factory.**
  [→](docs/traps/rail-and-groups.md#the-shared-shell-and-the-pane-factory)
- `web/app.js` · `web/styles.css` · `web/tokens.css` — **The rail is a flat list of siblings…**
  [→](docs/traps/rail-and-groups.md#a-flat-list-of-siblings)
- `web/app.js` · `server/sessions.js` — **A team row is three lines tall, and every other row must stay two.**
  [→](docs/traps/rail-and-groups.md#a-team-row-is-three-lines-tall)
- `server/snapshot.js` · `server/launch.js` — **A role is launch flags, so anything that relaunches a session has to know the role.**
  [→](docs/traps/rail-and-groups.md#a-role-is-launch-flags)
- `server/snapshot.js` — **A worker is not part of the bench…**
  [→](docs/traps/rail-and-groups.md#a-worker-is-not-part-of-the-bench)
- `server/groups.js` · `server/index.js` · `web/app.js` — **A group is filed by the name the rail draws…**
  [→](docs/traps/rail-and-groups.md#how-a-group-is-filed)
- `web/app.js` — **A heading with nothing under it isn't drawn…**
  [→](docs/traps/rail-and-groups.md#an-empty-heading-isnt-drawn)
- `web/app.js` · `web/asleep.js` — **A folder whose only sessions are asleep still draws its heading…**
  [→](docs/traps/rail-and-groups.md#a-folder-of-sleepers-keeps-its-heading)
- `web/group-summary.js` · `web/needs-you.js` · `web/app.js` — **A collapsed group hides every row in it…**
  [→](docs/traps/rail-and-groups.md#what-a-collapsed-group-hides)
- `web/group-summary.js` · `web/app.js` — **The dot used to cover only the ordinary-row half of that trade…**
  [→](docs/traps/rail-and-groups.md#the-collapsed-groups-dot)
- `web/needs-you.js` · `web/styles.css` — **The needs-you stripe shares the left edge with the spine and the marker…**
  [→](docs/traps/rail-and-groups.md#the-needs-you-stripe)
- `web/tokens.css` · `web/styles.css` — **The spine runs at half strength and the marker at full…**
  [→](docs/traps/rail-and-groups.md#the-spine-and-the-marker)
- `web/app.js` · `web/styles.css` · `web/rooms-band.js` — **A `▾` on the row's own path can't be a `<button>`…**
  [→](docs/traps/rail-and-groups.md#the-row-is-not-a-button)
- `web/rail-fold.js` · `web/app.js` — **The fold's title split is bound to the folder…**
  [→](docs/traps/rail-and-groups.md#the-folds-title-split)
- `web/tokens.css` · `web/group-hue.js` · `server/groups.js` — **The spine's ring is its own ten hues…**
  [→](docs/traps/rail-and-groups.md#the-spines-ring-of-ten-hues)
  · [→](docs/traps/one-spelling.md)
- `server/groups.js` — **`GroupStore` drops a field it has never heard of…**
  [→](docs/traps/rail-and-groups.md#groupstore-drops-an-unknown-field)
- `server/pins.js` — **`PinStore` drops `order` on a rollback the same way…**
  [→](docs/traps/rail-and-groups.md#pinstore-drops-the-order-on-a-rollback)
- `web/app.js` — **A drag in the rail owns the rail until it lands.**
  [→](docs/traps/rail-and-groups.md#a-drag-owns-the-rail-until-it-lands)
- `server/index.js` · `server/pins.js` — **Every re-pin lands at the bottom…**
  [→](docs/traps/rail-and-groups.md#a-relaunch-carries-the-pinned-order-by-name)
- `web/styles.css` — **`.menu-item`'s `display: flex` beat `[hidden]`…**
  [→](docs/traps/rail-and-groups.md#the-menu-items-display-rule)
- `web/styles.css` — **Turning `flex-wrap` on hands the container's own `gap` to the row gap as well…**
  [→](docs/traps/rail-and-groups.md#turning-flex-wrap-on)
- `web/app.js` · `web/styles.css` — **An automated Chrome window answers no keyboard input and no CSS transition…**
  [→](docs/traps/rail-and-groups.md#an-automated-chrome-window)
- `web/app.js` · `web/index.html` — **A static copy of `web/` needs `/vendor/marked.js` in place…**
  [→](docs/traps/rail-and-groups.md#a-static-copy-of-web)
- `web/styles.css` · `web/index.html` — **A fifth button does not fit the rail head at the default width.**
  [→](docs/traps/rail-and-groups.md#a-fifth-button-in-the-rail-head)
- `web/m/index.html` · `web/m/m.css` · `web/m/lead.css` — **The phone loads five stylesheets into one `<head>`…**
  [→](docs/traps/rail-and-groups.md#the-phones-five-stylesheets)

### Team machinery

- `server/forge.js` · `server/briefs.js` — **A GitLab remote read as `Gitea`…**
  [→](docs/traps/team-machinery.md#a-gitlab-remote-read-as-gitea)
- `server/deployed.js` — **"Done" force-deletes a branch, so the endpoint checks before it sweeps.**
  [→](docs/traps/team-machinery.md#done-force-deletes-a-branch)
- `server/merge-check.js` · `server/lead-brief.js` · `test/brief.test.js` — **A self-merge is decided on facts the panel cannot check…**
  [→](docs/traps/team-machinery.md#a-self-merge-is-decided-on-facts-the-panel-cannot-check)
- `server/base-branch.js` · `server/worktree.js` · `server/deployed.js` · `server/index.js` — **`main` was hardcoded in four places…**
  [→](docs/traps/team-machinery.md#main-was-hardcoded-in-four-places)
- `server/team.js` — **Deny beats allow, so a narrow write grant has to be a subfolder…**
  [→](docs/traps/team-machinery.md#deny-beats-allow)
- `server/briefs.js` · `server/index.js` · `server/launch.js` · `web/app.js` — **A brief is assembled in one place…**
  [→](docs/traps/team-machinery.md#a-brief-is-assembled-in-one-place)
- `server/team.js` · `server/dispatch.js` — **A path permission rule must say `Edit`, and must double-slash.**
  [→](docs/traps/team-machinery.md#path-permission-rules)
- `server/team.js` · `server/dispatch.js` · `server/session-launch.js` — **A tool call with no matching allow rule goes to the auto-mode classifier…**
  [→](docs/traps/team-machinery.md#the-auto-mode-classifier)
- `server/project-mcp.js` · `server/briefs.js` · `server/index.js` — **`--strict-mcp-config` drops every server a repo's `.mcp.json` declares…**
  [→](docs/traps/team-machinery.md#a-repos-own-mcp-servers-and-who-approves-them)
- `server/tasks.js` — **A task state the store has never heard of is deleted…**
  [→](docs/traps/team-machinery.md#an-unknown-task-state)
- `server/deployed.js` — **"Merged" and "live here" are different facts…**
  [→](docs/traps/team-machinery.md#merged-versus-live-here)
- `web/app.js` — **`composerSig` does not know about tasks…**
  [→](docs/traps/team-machinery.md#composersig-does-not-know-about-tasks)
- `web/app.js` · `web/styles.css` — **The interrupt row's design is that it never moves…**
  [→](docs/traps/team-machinery.md#the-interrupt-row-never-moves)
- `server/watch.js` — **An event inside the nudge's 60 s floor used to be dropped without a trace…**
  [→](docs/traps/team-machinery.md#the-nudge-floor-dropped-events)
- `server/merge-queue.js` · `server/conflicts.js` — **Cache a three-dot diff on both shas…**
  [→](docs/traps/team-machinery.md#cache-a-three-dot-diff-on-both-shas)
- `web/app.js` — **A signature can be joined with what reads as an empty string and is not.**
  [→](docs/traps/team-machinery.md#a-signature-joined-with-an-invisible-character)

### Rooms

- `web/app.js` — **The room's box moves under its own scroll…**
  [→](docs/traps/rooms.md#the-rooms-box-moves-under-its-own-scroll)
- `web/app.js` · `server/index.js` — **A room line's colour is keyed on what the poster said it is…**
  [→](docs/traps/rooms.md#a-room-lines-colour)
- `web/app.js` — **A repaint that measures anything stops holding the reader's place.**
  [→](docs/traps/rooms.md#a-repaint-that-measures-anything)
- `web/rooms-band.js` — **Moving a row round a focused one scrolls the band to the top…**
  [→](docs/traps/rooms.md#moving-a-row-round-a-focused-one-scrolls-the-band)
- `web/styles.css` — **A clamp that can't be measured can't be trusted.**
  [→](docs/traps/rooms.md#a-clamp-that-cant-be-measured)
- `web/app.js` — **A list painted at build time paints nothing…**
  [→](docs/traps/rooms.md#a-list-painted-at-build-time)
- `server/rooms-line.js` · `web/rooms-pane.js` · `server/index.js` · `test/rooms-pane.test.js` — **A room member is resolved `tmuxSession` first…**
  [→](docs/traps/rooms.md#a-room-member-is-resolved-tmuxsession-first)
  · [→](docs/traps/one-spelling.md)
- `server/index.js` · `server/rooms.js` · `web/rooms-pane.js` — **`handed` is not `delivered`…**
  [→](docs/traps/rooms.md#handed-is-not-delivered)
- `web/app.js` — **`to` means two different things one pane apart…**
  [→](docs/traps/rooms.md#to-means-two-different-things-one-pane-apart)
- `server/rooms-line.js` · `server/room-header.js` — **`@name` in a room decides who gets a copy…**
  [→](docs/traps/rooms.md#name-in-a-room-decides-who-gets-a-copy)

### Bots

- `helper/example/` · `server/status.js` — **A `claude -p` run from inside a panel session's shell rebinds that session's row…**
  [→](docs/traps/bots.md#a-claude--p-run-inside-a-panel-session-rebinds-its-row)
- `helper/example/` · `bot-run.sh` · `fake-messages-api.mjs` — **`claude -p`'s `--allowedTools` takes every argument after it…**
  [→](docs/traps/bots.md#the-reference-containers-two-surprises)
- `server/context-window.js` — **The `[1m]` suffix is only in `requestedModel`**
  [→](docs/traps/bots.md#the-1m-suffix-is-only-in-requestedmodel)
- `server/context-window.js` · `server/bots.js` — **One API response is several assistant records…**
  [→](docs/traps/bots.md#one-api-response-is-several-assistant-records)
- `server/bot-subs.js` · `server/index.js` — **`rememberAgentFiles` would let a bot's transcript choose which local file the panel reads.**
  [→](docs/traps/bots.md#rememberagentfiles-would-let-a-bot-choose-what-the-panel-reads)
- `server/bot-subs.js` · `server/transcript.js` — **A `Tailer` follows a path, not a file.**
  [→](docs/traps/bots.md#a-tailer-follows-a-path-not-a-file)
- `web/app.js` — **Every prompt in a bot's transcript is a `type: 'user'` record and none of it is you.**
  [→](docs/traps/bots.md#every-prompt-in-a-bot-is-a-user-record-and-none-of-it-is-you)
- `web/app.js` — **Assistant text is `marked.parse` → `innerHTML` with raw HTML passed through.**
  [→](docs/traps/bots.md#assistant-markdown-is-raw-html-in-a-session)
- `web/app.js` — **Images and subagent chips build per-session URLs.**
  [→](docs/traps/bots.md#images-and-subagent-chips-build-per-session-urls)
- `web/app.js` — **A bot opens where a session does…**
  [→](docs/traps/bots.md#a-bot-is-main-content-and-routing-asks-holdsmain)
- `web/app.js` · `web/bots-band.js` — **The rooms grip's ceiling is net of the bots band…**
  [→](docs/traps/bots.md#the-rooms-grips-ceiling-is-net-of-the-bots-band-and-a-fold-is-not-a-resize)
- `server/index.js` — **A second `WebSocketServer` on the same `http.Server` breaks `/ws`.**
  [→](docs/traps/bots.md#a-second-websocketserver-breaks-the-first)
- `server/index.js` — **The global `express.json` would not eat the append body…**
  [→](docs/traps/bots.md#the-global-json-parser-would-read-an-append-sent-as-json)
- `helper/foreman-helper.mjs` — **Transcripts are `0600`.**
  [→](docs/traps/bots.md#transcripts-are-0600)
- `server/bots.js` — **Records without a `timestamp` are why "last active" reads the newest timestamped record…**
  [→](docs/traps/bots.md#records-without-a-timestamp)
- `server/bots.js` — **`finished` is read off a closing `cost-state` record…**
  [→](docs/traps/bots.md#finished-needs-a-cost-state-record)
- `server/bots.js` · `helper/foreman-helper.mjs` — **Two roots can share one project-dir name…**
  [→](docs/traps/bots.md#two-roots-can-share-one-project-dir-name)
- `server/bots.js` — **A root, project or agent spelling that differs from one already held only in case is refused**
  [→](docs/traps/bots.md#a-spelling-that-differs-only-in-case)
- `server/bots.js` — **Two resumes of one conversation at once interleave in the source…**
  [→](docs/traps/bots.md#concurrent-appends-to-one-conversation)
- `server/read-state.js` · `server/sessions.js` — **`read.prune(liveIds)` runs every poll**
  [→](docs/traps/bots.md#readprune-runs-every-poll)
- `server/bots.js` — **`bots.json` and every `index.json` carry unknown keys through on rewrite.**
  [→](docs/traps/bots.md#stores-drop-what-they-do-not-know)
- `server/bots.js` · `scripts/backup-state.sh` — **A trivial run is about 120 KB on current Claude Code…**
  [→](docs/traps/bots.md#sizes)
- `server/bots.js` — **Liveness has no event.**
  [→](docs/traps/bots.md#liveness-has-no-event)
- `server/bots.js` — **A restarted helper waits out the 90-second instance window before it ships again**
  [→](docs/traps/bots.md#a-restarted-helper-waits-out-the-instance-window)
- `server/index.js` · `server/bots.js` — **A panel that finds its port taken must not prune…**
  [→](docs/traps/bots.md#a-panel-that-stands-down-must-not-prune)
- `server/index.js` — **A registry re-read on an auth miss picks up `bots add`…**
  [→](docs/traps/bots.md#a-registry-check-on-misses-alone-never-sees-a-removal)
- `bin/foreman-panel.js` · `server/config.js` — **`bots add` writes the registry of the state dir *its own* environment resolves.**
  [→](docs/traps/bots.md#register-against-the-panels-own-state-dir)
- `server/bots.js` · `helper/foreman-helper.mjs` — **Retention prunes the panel's copy, never the source…**
  [→](docs/traps/bots.md#retention-prunes-the-copy-not-the-source)
- `server/dispatch.js` — **A worker cannot push a rebased branch…**
  [→](docs/traps/bots.md#a-rebase-cannot-be-pushed-from-a-worker)

### launchd

- **launchd** · `server/install-agent.js` · `package.json` — **`launchctl kickstart -k` does not re-read the plist…**
  [→](docs/traps/platform-launchd.md#launchctl-kickstart--k-does-not-re-read-the-plist)
- **launchd** · `server/install-agent.js` · `server/tmux.js` · `server/worktree.js` — **launchd's `PATH` is `/usr/bin:/bin:/usr/sbin:/sbin` and nothing else…**
  [→](docs/traps/platform-launchd.md#launchds-path)
- **launchd** · `server/node-binary.js` — **A bare program name in `ProgramArguments` fails with exit 78 `EX_CONFIG` and writes nothing…**
  [→](docs/traps/platform-launchd.md#a-bare-program-name-in-programarguments)
- `server/node-binary.js` · `server/briefs.js` · `server/session-launch.js` — **A Homebrew upgrade under a running panel broke every session it launched afterwards…**
  [→](docs/traps/platform-launchd.md#a-homebrew-upgrade-breaks-the-mcp-configs-node-path)
- **launchd** — **Stopping the job does not kill the tmux server…** (the panel's job; booting out the tmux job ends every session)
  [→](docs/traps/platform-launchd.md#stopping-the-job-does-not-kill-the-tmux-server)
- `server/tmux-server.js` · `server/install-agent.js` · `server/launch.js` — **A tmux server the panel starts loses macOS Local Network access when the panel exits, so the server is its own LaunchAgent and the panel never starts one while it exists…**
  [→](docs/traps/platform-launchd.md#a-tmux-server-the-panel-starts-loses-local-network-access-when-the-panel-exits)
- `server/logs.js` · `package.json` · `scripts/backup-state.sh` · `test/logs.test.js` — **The launchd label has three copies and two of them are not JavaScript…**
  [→](docs/traps/platform-launchd.md#the-launchd-label-has-three-copies)
  · [→](docs/traps/one-spelling.md)
- `server/install-agent.js` — **An orphaned plist runs the *current* code under an older label…**
  [→](docs/traps/platform-launchd.md#an-orphaned-plist-under-an-older-label)
- `server/homebrew.js` · `scripts/backup-state.sh` — **Homebrew renamed its own launchd label prefix…**
  [→](docs/traps/platform-launchd.md#homebrew-renamed-its-own-launchd-label-prefix)
- `server/config.js` · `scripts/backup-state.sh` · `test/state-dir.test.js` — **The state dir is resolved on four rungs…**
  [→](docs/traps/platform-launchd.md#the-state-dir-is-resolved-on-four-rungs)
- `server/install-agent.js` · `server/install-hook.js` · `server/install-statusline.js` — **Plist backups go to the state dir, not beside the original.**
  [→](docs/traps/platform-launchd.md#plist-backups-go-to-the-state-dir)
- **launchd** · `server/logs.js` · `server/index.js` — **Renaming a launchd log rotates nothing…**
  [→](docs/traps/platform-launchd.md#renaming-a-launchd-log-rotates-nothing)
- `server/install-agent.js` · `server/logs.js` — **A scratch `FOREMAN_AGENT_LABEL` has to reach the job…**
  [→](docs/traps/platform-launchd.md#a-scratch-foremanagentlabel-has-to-reach-the-job)
- **tmux** — **`$TMUX` is set inside a worker…**
  [→](docs/traps/platform-launchd.md#a-scratch-tmux-server-unsets-tmux)

### Git

- `server/conflicts.js` · `test/conflicts.test.js` — **`git status --porcelain` collapses an untracked directory to `dir/`.**
  [→](docs/traps/git.md#porcelain-collapses-an-untracked-directory)
- `server/conflicts.js` — **A merge in progress stages everything incoming…**
  [→](docs/traps/git.md#a-merge-in-progress-stages-everything-incoming)
- `server/conflicts.js` · `server/merge-queue.js` · `server/deployed.js` · `test/conflicts.test.js` — **`git diff` and `git status` quote paths differently…**
  [→](docs/traps/git.md#git-diff-and-git-status-quote-paths-differently)

### Browser and notifications

- `web/manifest.webmanifest` · `web/m/manifest.webmanifest` · `scripts/make-icons.mjs` · `test/icons.test.js` — **Two manifests on one origin with the same `id` are one app…**
  [→](docs/traps/browser.md#two-manifests-on-one-origin)
- `scripts/make-icons.mjs` · `server/index.js` — **A `.webmanifest` already serves as `application/manifest+json`…**
  [→](docs/traps/browser.md#webmanifest-and-sips)
- `web/app.js` — **A stored preference is not a granted permission…**
  [→](docs/traps/browser.md#a-stored-preference-is-not-a-granted-permission)
- `web/notify.js` · `web/app.js` — **`Notification` needs a secure context…**
  [→](docs/traps/browser.md#notification-needs-a-secure-context)
- `web/notify.js` · `server/sessions.js` · `test/notify.test.js` — **The needs-you notification is derived from the roster…**
  [→](docs/traps/browser.md#the-needs-you-notification)
- `web/styles.css` · `web/rooms-create.js` — **A stock checkbox is drawn by the browser from the *browser's* colour scheme…**
  [→](docs/traps/browser.md#a-stock-checkbox-is-painted-by-the-browser)
- `web/m/history.js` · `web/m/app.js` · `web/m/lead.js` · `web/m/rooms.js` · `test/m-history.test.js` — **On a real iPhone an assigned `location.hash` reloads the phone view…**
  [→](docs/traps/browser.md#an-assigned-hash-reloads-the-page-on-a-real-iphone)

### Rate limits and the status line

- `server/install-statusline.js` · `server/rate-limits.js` — **The status line is event-driven…**
  [→](docs/traps/rate-limits.md#the-status-line-is-event-driven)
- `server/rate-limits.js` — **A manual usage reset lowers a window without a new `resetsAt`…**
  [→](docs/traps/rate-limits.md#a-manual-usage-reset-lowers-a-window-without-a-new-resetsat)
- `server/rate-limits.js` — **`resets_at` is Unix seconds, not milliseconds…**
  [→](docs/traps/rate-limits.md#unix-seconds-not-milliseconds)
- `server/rate-limits.js` — **The payload carries a dollar figure, and none of it is ever kept.**
  [→](docs/traps/rate-limits.md#the-dollar-figure-is-never-kept)

### Accounts

- `server/account.js` · `server/peers.js` · `server/commands.js` · `server/index.js` — **A second account files everything under its own config dir and reads none of `~/.claude/settings.json` — MEASURED on v2.1.331.**
  [→](docs/traps/accounts.md#a-second-account-keeps-everything-in-its-own-folder-and-reads-none-of-the-defaults)
- `server/launch.js` · `server/account.js` — **The account is a `CLAUDE_CONFIG_DIR` prefix on the `zsh -ilc` string…**
  [→](docs/traps/accounts.md#the-account-is-a-prefix-on-the-launch-string-and-it-survives-the-claude-function)
- `server/rate-limits.js` · `server/status.js` · `server/account.js` — **A hook or status-line payload names its account only by its `transcript_path`…**
  [→](docs/traps/accounts.md#a-payload-names-its-account-only-by-its-transcript-path)
- `server/binding.js` · `server/account.js` · `server/sessions.js` — **A second account files its transcripts under its own `<dir>/projects/`…**
  [→](docs/traps/binding.md#a-second-accounts-pane-was-bound-to-the-other-accounts-file)
- `server/rate-limits.js` · `server/account.js` · `web/quota.js` — **A moved session keeps its `session_id`…**
  [→](docs/traps/rate-limits.md#a-moved-session-keeps-its-id)
- `server/install-hook.js` · `server/hook-settings.js` · `server/account-install.js` — **`server/install-hook.js` called `install()` at module scope, so nothing could import it…**
  [→](docs/traps/binding.md#install-hookjs-installed-at-import)
- `server/statusline.js` · `server/account-install.js` — **`looksLikeAWrapper` matched exactly `statusline-wrapper.sh`…**
  [→](docs/traps/rate-limits.md#a-second-config-dirs-wrapper-must-read-as-a-wrapper)
- `server/account-install.js` · `web/app.js` — **An Install reaches the account's *running* sessions within seconds…**
  [→](docs/traps/accounts.md#an-install-reaches-the-accounts-running-sessions-within-seconds)
- `server/snapshot.js` · `server/account.js` — **A snapshot entry is rebuilt from a field list, twice…**
  [→](docs/traps/launch.md#a-snapshot-entry-is-rebuilt-from-a-field-list-twice)
- `server/account.js` · `server/snapshot.js` · `server/hibernate.js` — **`--resume` on an account whose `projects/` lacks the conversation exits after the session was already `/exit`ed — MEASURED (M9).**
  [→](docs/traps/accounts.md#a-resume-on-the-wrong-account-fails-after-the-exit)
- `server/account.js` · `server/launch.js` · `test/fixtures/dialog-bypass-confirm*.txt` — **Bypass onto another account stops on a startup warning the panel will not answer…**
  [→](docs/traps/launch.md#bypass-onto-another-account-stops-on-a-warning-the-panel-will-not-answer)
- `server/launch.js` · `server/snapshot.js` · `server/dispatch.js` — **Trust is per account — MEASURED on v2.1.331…**
  [→](docs/traps/accounts.md#trust-is-per-account-and-a-move-can-land-on-the-gate)
- `server/move-session.js` — **A move to another account is one-way…**
  [→](docs/traps/launch.md#a-move-to-another-account-is-one-way-and-the-original-is-final-only-after-exit)
- `server/hibernate.js` — **A sleep that does not happen on a second-account session is usually the `unread` rule…**
  [→](docs/traps/accounts.md#a-held-sleep-on-a-second-account-was-the-unread-rule-by-design)

### MCP and naming

- `mcp/foreman.js` · `server/rooms.js` · `web/app.js` — **`room_post` and `room_read` were already taken…**
  [→](docs/traps/mcp-and-naming.md#group-rooms-and-the-sibling-name)
  · [→](docs/traps/one-spelling.md)
- `mcp/foreman.js` · `server/session-launch.js` · `test/session-launch.test.js` — **An MCP stdio child inherits `TMUX_PANE`…**
  [→](docs/traps/mcp-and-naming.md#an-mcp-stdio-child-inherits-the-pane-id)

### One spelling

- `server/launch.js` · `server/logs.js` · `package.json` · `scripts/backup-state.sh` · `server/normalize.js` · `server/outputs.js` · `server/rooms-line.js` · `web/rooms-pane.js` · `mcp/foreman.js` · `web/prefs.js` · `web/group-hue.js` · `web/tokens.css` · `server/room-header.js` · `web/hibernate-choices.js` · `web/handover-at.js` · `web/mention-all.js` — **Two spellings of one contract agree the day they are written and diverge silently afterwards.**
  [→](docs/traps/one-spelling.md)

---

## What exists, and what deliberately doesn't

In `docs/panel.md` (same heading) and `docs/team.md`. Kept here: **only sessions with a live
pane make the roster**; **rooms, bots and sleepers ride the roster frame as siblings, never
in it**; and **authentication is a stated non-goal** — read the exposure traps first.

## Working here

One line per rule; the reasons are in `docs/working-here.md`, and they are what stops a rule
being optimised away.

- **Verify against a scratch session in the sandbox, don't assume.** `tmux new-session -d -s
  foreman-test -c <dir> claude`, drive it, read it, kill it — `<dir>` one of the throwaway
  repos in `../foreman-sandbox`: **alpha** (Node on `main`, no lockfile), **beta** (no
  `package.json`, `t/run.sh`), **gamma** (Node, lockfile, on **`master`** on purpose). Never a
  real project, never this folder.
- **Only sandbox projects may be named in anything that gets written down** — fixtures,
  screenshots, commit messages, PRs, reports. This repo is developed in the open; where a
  measurement can only be taken against something real, write its shape, not its name.
- **Capture at a narrow width too.** Pane width is an input to every parser here: 220 and 70
  columns, and 80×23, where a short pane changes what `/model` draws.
- **`capture-pane -p` cannot tell a suggestion from typed text.** Use `-pe` and look for
  `\e[2m`; `server/ghost.js` is the one reader of it.
- **Back `~/.claude/settings.json` up before touching `/model` or `/effort` by hand.** In
  `/model` a digit commits as the global default; in `/effort` Enter does. The panel steps the
  cursor and commits with `s`, never a digit and never `Enter`.
  [pane-parsers#the-model-picker](docs/traps/pane-parsers.md#the-model-picker)
- **The panel is probably already running.** Check `lsof -iTCP:48770` first; a second server
  gets `FOREMAN_PORT` **and** `FOREMAN_STATE_DIR`, every time — on the real state dir it
  double-flushes the queue, overwrites the bench snapshot, and its boot GC sweeps real
  worktrees. Never `pkill -f "node server/index.js"`; kill by port.
- **`kill $(lsof -tiTCP:<port>)` kills the browser too.** It matches client connections; the
  safe form is `lsof -tiTCP:<port> -sTCP:LISTEN`.
- **Prefer showing nothing over showing something wrong.**
- Claude Code re-reads hook config **while running**, so registering a hook and waiting is
  enough; `/clear` mints a new session id and a new transcript, and the panel follows it.
