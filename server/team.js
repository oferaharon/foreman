import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIR } from './config.js';
import { DEFAULT_WORKER_MODEL, DEFAULT_WORKER_EFFORT, readStoredModel } from './worker-models.js';
import { mcpServerRule } from './project-mcp.js';
import { LEAD_DISPATCHES } from '../web/lead-dispatch.js';

/**
 * A team is a folder under `STATE_DIR/teams/`, keyed by the repo's full path with each
 * slash as a dash — the `~/.claude/projects` convention, and for the same reason: two
 * repos called `api` in different places must not share a team. The team outlives any
 * particular lead session; a lead is disposable, its team folder is not.
 *
 * What lives here:
 *   team.json           config + autonomy toggles (Wave C reads the toggles; they exist
 *                       now so there is one place to look, with every answer visibly off)
 *   decisions.md        the maintainer's rulings, appended by the lead, survives /clear
 *   brief.md            the lead's system-prompt addition — regenerated each launch
 *   mcp.json            the lead's tool surface — regenerated each launch
 *   lead-settings.json  the lead's permission stance — regenerated each launch
 *   plans/<task>.md     what a planner worker wrote — the one place a planner may
 *                       write, and the reason it is a *subfolder*: the planner's allow
 *                       rule points at `plans/`, so decisions.md (the maintainer's rulings) and
 *                       lead-settings.json (the lead's own stance) stay out of reach.
 */

export const TEAMS_DIR = path.join(STATE_DIR, 'teams');

/** `/Users/x/Code/Api` → `Users-x-Code-Api`, the projects-dir convention. */
export function teamKey(repo) {
  return String(repo).replace(/\/+$/, '').replace(/\//g, '-').replace(/^-/, '');
}

export function teamDir(repo) {
  return path.join(TEAMS_DIR, teamKey(repo));
}

/**
 * Where a planner's output lands — one file per task, named for it.
 *
 * A subfolder rather than the team dir itself, and that is the whole security shape of
 * a planner: its settings allow `Edit(//<teamDir>/plans/**)` and nothing else, so it
 * can write its plan and cannot touch `decisions.md`, `team.json` or the lead's own
 * settings file sitting one level up. Deny beats allow in Claude Code, so the allow had
 * to be narrower than the team dir rather than the team dir minus some carve-outs.
 */
export function plansDir(repo) {
  return path.join(teamDir(repo), 'plans');
}

/** The plan file for one task. Deterministic, so the path is known before it exists. */
export function planPath(repo, taskId) {
  return path.join(plansDir(repo), `${taskId}.md`);
}

const DEFAULTS = {
  maxWorkers: 3,
  // `setup` is deliberately absent: the worktree-prepare command is detected from the
  // repo's own files (setup-detect.js), not stored. A team.json written before that
  // change may still carry one and it is honoured — but nothing writes it any more.
  allow: [], // per-repo build/test permission entries, e.g. "Bash(npm test:*)"
  // What workers launch with when the lead names nothing — Opus 5.5, the maintainer's
  // ruling (2026-09-22, replacing the 2026-08-26 default of Opus 5). Seeded from
  // `DEFAULT_WORKER_MODEL` rather than spelled, so the two can never be different answers
  // to one question. The lead may name another per task; the room says which and why, and
  // a team.json already on disk keeps whatever default it was written with.
  defaultModel: DEFAULT_WORKER_MODEL,
  // The effort workers launch at when the lead names none — `high`, the maintainer's ruling
  // of 2026-11-10, seeded from `DEFAULT_WORKER_EFFORT` for the reason the model is. Being a
  // new key, it is also what every team.json already on disk reads as, through the merge
  // below — which is the point: before it every worker inherited the global xhigh, and a
  // team that never touches the picker must still stop doing that.
  defaultEffort: DEFAULT_WORKER_EFFORT,
  // Phrases an authenticated trigger may put into this team's lead, each
  // `{ id, match }` with `match` anchored `^...$` — see `server/trigger.js`, which
  // refuses the lot if one is not. **Empty is the default and empty means no**: a team
  // that has not opted in cannot be triggered, so adding a team never adds an attack
  // surface. Hand-edited, deliberately: `PATCH /api/team/config` whitelists key by key
  // and does not write this, and the merge below keeps a hand-added array through every
  // rewrite. The credential is *not* here — team.json is served to the browser by
  // `GET /api/team/config` and sits in a directory a planner may write to; the token is
  // an env var read once at boot.
  triggers: [],
  toggles: {
    // Wave C reads these. All answering starts off — autonomy is earned, not assumed.
    answerDesignQuestions: false,
    answerPermissionPrompts: false,
    approvePlans: false,
    openPRs: true,
    mergePRs: false, // exists so the answer to "can it?" is visibly no; endpoints refuse regardless
    // leadMerges is NOT mergePRs: it removes the harness permission prompt on the merge
    // tool its forge uses (`mergeRule`), it does not authorise a merge. What that costs
    // depends on the forge — on Gitea one tool covers open AND merge, so a rule cannot tell
    // them apart, and on means trusting the lead's discipline (merge only on the
    // maintainer's explicit per-PR word) instead of a prompt.
    leadMerges: false,
    // leadDecidesMerges is NOT mergePRs and NOT leadMerges, and the three are adjacent
    // enough that saying so here is cheaper than the hunt.
    //   mergePRs          the *panel* merges on a trigger — a timer, a webhook, checks
    //                     going green with nobody looking. Still refused at every
    //                     endpoint, still stripped out of every PATCH, and it stays that
    //                     way: this is the opposite of that.
    //   leadMerges        the harness *prompt* on the forge's merge tool, nothing more.
    //   leadDecidesMerges the **decision**: with it on, the lead may decide per PR that a
    //                     worker's PR is ready and merge it without waiting on the
    //                     maintainer's word — bounded by `humanReviewPaths` below and by
    //                     `mergeVerdict` (server/merge-check.js), which refuses on the
    //                     panel's own facts. Off by default; off is the ruled default and
    //                     nothing seeds it on. Nothing implies the other two, either way:
    //                     with this on and leadMerges off the lead decides and then still
    //                     stops on a permission prompt the maintainer answers.
    leadDecidesMerges: false,
    // Whether the lead may start workers without asking first (`web/lead-dispatch.js`). It
    // waives the *asking* and nothing else: it reaches no merge, no plan approval and no
    // pending task, and none of the three above implies it or is implied by it. The panel
    // still starts nothing itself — a worker exists because a lead called `task_dispatch`.
    // Unlike the merge pair it changes neither the brief nor the settings file, so it is
    // read per request and takes effect at once.
    [LEAD_DISPATCHES]: false,
    flagConflicts: true,
    stuckAfterMinutes: 20,
  },
  /**
   * Paths whose changes the maintainer always wants to look at themselves — the bound on
   * `leadDecidesMerges`. A PR touching anything under one of these is refused a self-merge,
   * with the offending files named. Empty is the default and empty means *nothing is
   * reserved*, which is only safe because the toggle above is off.
   *
   * **These are repo-relative path prefixes, not globs and not permission rules.** They are
   * compared as data against git's own output (`mergePaths`, `-z`, exact repo-relative
   * paths), never handed to Claude Code — so they must never go near `pathRule` below,
   * which builds `Edit(//abs/path/**)` rules and whose double-slash is a different fact
   * about a different system. A `*` in an entry is refused rather than quietly matched
   * literally: the repo carries no glob matcher, and an entry that silently matches nothing
   * is a hole in a safety list.
   *
   * Top-level rather than inside `toggles` for the same reason `triggers` is: `toggles` is
   * the autonomy dials — booleans and one number — and a path list in there reads as a
   * permission.
   */
  humanReviewPaths: [],
  /**
   * Which of the repo's own project MCP servers (its checked-in `.mcp.json`) this team's
   * lead and build workers carry — by name, ticked in the team panel. Empty is the default
   * and empty means none: `--strict-mcp-config` drops every project server, and only a
   * name on this list is put back.
   *
   * A name here is a request, not a grant. At each launch `resolveProjectMcp`
   * (`server/project-mcp.js`) copies a server only if the repo still declares it, the repo's
   * own Claude Code settings approve it, and its entry carries no credential — and says
   * which and why for every name it skipped. Planners never get them. Top-level for the
   * `humanReviewPaths` reason: `toggles` is the autonomy dials, and a list in there reads as
   * one. Written by `PATCH /api/team/config` through `normalizeProjectMcpServers` only.
   */
  projectMcpServers: [],
  /**
   * Where the team room's visible slate starts — the `seq` of the `event: 'clear'` divider
   * the maintainer last pressed, or `null` for "show all".
   *
   * **A pointer, never a deletion.** `room.jsonl` is append-only and stays that way: this
   * decides what the panel *draws*, and `show all` puts every line back. It is here rather
   * than in `localStorage` because the panel is used as an installed app on more than one
   * device and a slate cleared on one has to be cleared on the other — the maintainer's
   * ruling (2026-09-08). Nothing else reads it: the lead's `room_read`, `team_status`, the
   * unread counters and the transcript all see the whole log, which is the point.
   *
   * Deliberately top-level rather than inside `ui`, whose one key is a fold this browser
   * happens to be in. This is a fact about the room, written by two endpoints of its own,
   * and it survives a settings PATCH because that handler rebuilds `next` from `readTeam`.
   * Absent reads as `null` through the merge below, so a team.json written before this
   * existed shows its whole room.
   */
  slate: null,
  // Panel chrome, not policy. Nothing that dispatches, watches or scans reads this — it
  // lives here for the same reason a group's collapse lives in groups.json rather than
  // localStorage: two windows should agree, and a reload shouldn't reopen what you
  // tidied away. Deliberately outside `toggles`, which is the autonomy dials and is read
  // by the lead: a bit of browser furniture in there would read as a permission.
  ui: {
    settingsOpen: false, // the aside's SETTINGS block. Closed is the default — see docs.
  },
};

/**
 * Load a team's config, or seed the whole layout on first touch.
 *
 * `ensure` is idempotent and cheap; the lead launch calls it every time. Config merges
 * over defaults so a team.json written before a new toggle existed still has it, visibly
 * at its default, rather than `undefined` deciding something.
 */
/**
 * One spelling of "config, with the defaults filled in".
 *
 * Three callers want the identical merge — the seeding `ensureTeam` does, the read-only
 * `readTeam`, and `teamDefaults` for a repo that has no file at all — and a toggle added
 * to `DEFAULTS` has to appear in every one of them or the three disagree about what is on
 * by default. Which is the `isLeadName` lesson: a merge written out three times is three
 * answers waiting to drift.
 */
function withDefaults(repo, stored = {}) {
  return {
    repo,
    ...DEFAULTS,
    ...stored,
    toggles: { ...DEFAULTS.toggles, ...(stored.toggles || {}) },
    ui: { ...DEFAULTS.ui, ...(stored.ui || {}) },
  };
}

/**
 * The config a repo with **no** team.json would get — pure defaults, nothing read and
 * nothing written.
 *
 * For the read-only briefs modal, which renders a repo nobody has started a team on: it
 * must show what a lead launched there *would* read, and finding that out by calling
 * `ensureTeam` would seed a team directory for a repo whose only crime was being looked
 * at. `readTeam(repo) || teamDefaults(repo)` is the shape; `ensureTeam` stays the only
 * thing that creates anything.
 */
export function teamDefaults(repo) {
  return withDefaults(repo);
}

export function ensureTeam(repo) {
  const dir = teamDir(repo);
  fs.mkdirSync(dir, { recursive: true });
  // Made here, not at dispatch: a planner's allow rule names this path, and a rule
  // pointing at a folder that does not exist is a rule nobody can check.
  fs.mkdirSync(path.join(dir, 'plans'), { recursive: true });

  const configFile = path.join(dir, 'team.json');
  let stored = {};
  try {
    stored = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  } catch {
    /* first touch */
  }
  const config = withDefaults(repo, stored);
  fs.writeFileSync(configFile, JSON.stringify(config, null, 2));

  const decisions = path.join(dir, 'decisions.md');
  // Only ever written on a fresh team dir — an existing decisions.md is somebody's
  // record and is never rewritten, reformatted or re-headed.
  if (!fs.existsSync(decisions)) fs.writeFileSync(decisions, decisionsPreamble(repo));

  return { dir, config, configFile, decisionsFile: decisions };
}

/**
 * What a brand-new team's `decisions.md` starts as.
 *
 * A header, and **never a seeded rule** — that distinction is the whole design. A lead
 * reads this file as authority, so anything in it that parses as a ruling is obeyed as
 * though a human had decided it; pre-filled "sensible defaults" would be somebody else's
 * preferences wearing the new user's name. The value of the file is that a human decided
 * every line of it.
 *
 * So the test for anything written here is: could this sentence be mistaken for a ruling
 * if it were read aloud? If yes, it is wrong. What is allowed is prose *about* the file —
 * what it is, who writes it, who obeys it, and why it exists outside the conversation.
 *
 * It is second person, because it is addressed to someone who has never run this before
 * and would otherwise meet an empty file with no idea what fills it. The lead's brief
 * carries the other half: an empty file is normal, not a sign something is missing.
 */
export function decisionsPreamble(repo) {
  return `# Decisions — ${path.basename(repo)}

## About this file

This is the standing record of what **you** have decided about this repository — scope
calls, preferences, rules you want kept. You do not have to write it: when you settle
something in conversation, the team lead appends it here, dated, in your words as closely
as it can manage.

Why it exists at all: the lead is a chat session, and a long one fills up and has to be
cleared. Everything said in that conversation goes with it. This file does not — the lead
re-reads it before its first reply in every session, a cleared one included, so a decision
you took once does not have to be taken again.

Workers read it too. A worker dispatched on a task treats any ruling here that bears on
that task as binding, even where its own brief says nothing about it.

Every entry below is here because a person decided it. Nothing is seeded, suggested or
inherited from anyone else's setup — that is the whole value of the file: if it says
something, you said it.

**There are no rulings yet.** This section describes the file; it is not an entry in it.
An empty decisions file is the ordinary state of a new team and means nothing has been
decided so far, not that anything is missing. Entries go below, newest last.
`;
}

/** The most entries the list may hold, and the longest one entry may be. Both are here to
 *  stop a paste turning a safety list into something nobody reads back. */
export const MAX_REVIEW_PATHS = 50;
export const MAX_REVIEW_PATH_LENGTH = 200;

/**
 * The one place `humanReviewPaths`' shape is decided — so the PATCH validator and the
 * matcher (`reviewPathHits`, server/merge-check.js) cannot disagree about what an entry is.
 *
 * Returns the cleaned array, or **throws naming the offending entry**. It refuses the whole
 * list rather than dropping the bad entry, following `trigger.js`'s `compile()` — and here
 * the reasoning is sharper than trigger's: dropping an entry makes the safety list
 * *shorter*, which fails towards merging something the maintainer wanted to see. A list
 * that stops working gets looked at; one that silently narrowed does not.
 *
 * Per entry, in this order:
 *   - it must be a non-empty string once trimmed. (Trimming is the fail-closed direction:
 *     `server ` matches nothing, and an entry that matches nothing is a hole.)
 *   - `*` and NUL are refused. Prefixes, not globs — the repo has no glob matcher, and a
 *     `*` matched literally against git output would match nothing.
 *   - repeated slashes collapse, a leading `./` is stripped (repeatedly), one leading `/`
 *     is stripped, trailing slashes go. So `./server/`, `/server`, `server//` and `server`
 *     are all one entry.
 *   - what is left may not still be absolute, and no segment may be `.` or `..`. `..`
 *     leaves the repo; a `.` segment is inert in the match, which is the same hole an
 *     unmatched `*` would be.
 *
 * Then the list: at most `MAX_REVIEW_PATHS`, de-duplicated and sorted, so two spellings of
 * one folder are one entry and the panel shows it back in a stable order.
 *
 * `undefined` means the key is absent and reads as the empty list. Anything else that is
 * not an array throws — a `humanReviewPaths` that is a string or `null` in `team.json` is
 * somebody's typo, and reading it as "nothing is reserved" is exactly the fail-open this
 * function exists to prevent.
 */
export function normalizeReviewPaths(list) {
  if (list === undefined) return [];
  if (!Array.isArray(list)) {
    throw new Error(`humanReviewPaths must be a list of paths, not ${list === null ? 'null' : typeof list}.`);
  }
  if (list.length > MAX_REVIEW_PATHS) {
    throw new Error(`humanReviewPaths holds ${list.length} entries — at most ${MAX_REVIEW_PATHS}.`);
  }

  const clean = [];
  for (const raw of list) {
    const name = () => JSON.stringify(raw);
    if (typeof raw !== 'string') throw new Error(`humanReviewPaths: ${name()} is not a path — every entry is a string.`);
    let p = raw.trim();
    if (!p) throw new Error('humanReviewPaths: an entry is empty — remove the blank line or name a path.');
    if (p.includes('*')) {
      throw new Error(`humanReviewPaths: ${name()} contains "*" — these are path prefixes, not globs. Name the folder itself, e.g. "server".`);
    }
    if (p.includes('\0')) throw new Error(`humanReviewPaths: ${name()} contains a null byte.`);

    p = p.replace(/\/{2,}/g, '/');
    while (p.startsWith('./')) p = p.slice(2);
    if (p.startsWith('/')) p = p.slice(1);
    p = p.replace(/\/+$/, '');

    if (!p) throw new Error(`humanReviewPaths: ${name()} names no path once it is tidied.`);
    if (p.startsWith('/')) throw new Error(`humanReviewPaths: ${name()} is an absolute path — entries are relative to the repo.`);
    const segments = p.split('/');
    if (segments.includes('..')) {
      throw new Error(`humanReviewPaths: ${name()} contains a ".." segment — entries stay inside the repo.`);
    }
    if (segments.includes('.')) {
      throw new Error(`humanReviewPaths: ${name()} contains a "." segment — name the path itself, e.g. "server".`);
    }
    if (p.length > MAX_REVIEW_PATH_LENGTH) {
      throw new Error(`humanReviewPaths: ${name()} is ${p.length} characters — at most ${MAX_REVIEW_PATH_LENGTH}.`);
    }
    clean.push(p);
  }

  return [...new Set(clean)].sort();
}

/** `/abs/path` → the `//`-anchored glob permission rules need. A plain absolute path in
 *  an Edit rule silently matches nothing — measured, Wave B.0. And the tool is Edit,
 *  never Write: Claude Code stopped matching Write(path) rules (Wave E).
 *
 *  Not to be confused with `normalizeReviewPaths` above: that one cleans a *data* list
 *  compared against git output, this one builds a permission rule Claude Code reads. They
 *  are different systems with different escaping, and the day they are spelled alike is the
 *  day one of them silently stops working. */
export const pathRule = (tool, abs) => `${tool}(//${String(abs).replace(/^\/+/, '')}/**)`;

/** Where the Handover button's notes live: `<stateDir>/handovers/<session>/<stamp>.md`. */
export const handoversDir = (stateDir = STATE_DIR) => path.join(stateDir, 'handovers');

/**
 * Read and write on the handover folder — and nothing else — for every session the panel
 * launches: the lead, both kinds of worker, and a plain session. The Handover button asks a
 * session to write its note there and the fresh one after `/clear` to read it, and in default
 * mode both raise a box without this (measured, `docs/traps/sending.md`). `Edit` covers
 * every file-editing tool and `Write(path)` matches nothing (`pathRule`'s note); `Read` is
 * its own rule. A subfolder of the state dir, never the state dir: deny beats allow, and the
 * folder sits beside `teams/`, `worktrees/` and the settings files rather than above them,
 * so no existing deny covers it and it covers nothing anyone denies.
 *
 * Read at launch, like the rest of a role's settings: a session launched before this rule
 * existed does not have it until it is relaunched — a rewritten `--settings` file is not
 * re-read by a running session (measured on v2.1.337).
 */
export const handoverRules = (stateDir = STATE_DIR) => {
  const dir = handoversDir(stateDir);
  return [pathRule('Edit', dir), pathRule('Read', dir)];
};

/**
 * What `leadMerges` allows, per forge — and the three cases are not the same *kind* of
 * rule, which is the whole reason this is a function rather than a constant.
 *
 * **Gitea:** `pull_request_write` is one tool that both opens and merges PRs, so a
 * permission rule cannot allow one without the other. That asymmetry is a *Gitea fact*,
 * not a general one, and the panel's copy beside the toggle has to say so per forge.
 *
 * **GitHub via `gh`:** the merge is a shell call, so the rule is a Bash prefix and it is
 * genuinely narrow — `gh pr merge` cannot open a PR. Better than Gitea's, for once.
 *
 * **GitHub via an MCP server:** nothing. Nobody here has run the GitHub MCP server, so
 * its tool name is unverified — and an unverified name in an allow rule is a rule that
 * silently does nothing, which is exactly the failure this whole item exists to stop
 * shipping. Refusing to guess costs the lead a permission prompt it can answer; guessing
 * wrong costs a toggle that reads as on and isn't. The panel says which.
 *
 * `null` (push only, no remote) allows nothing: there is no PR to merge.
 */
export function mergeRule(forge) {
  const kind = typeof forge === 'string' ? { forge, via: forge === 'github' ? 'gh' : 'mcp' } : forge || {};
  if (kind.forge === 'gitea') return 'mcp__gitea__pull_request_write';
  if (kind.forge === 'github' && kind.via === 'gh') return 'Bash(gh pr merge:*)';
  return null;
}

/**
 * The lead's permission stance — the object `lead-settings.json` is written from at
 * every lead launch. **The lead never writes code**: only workers change code, and this
 * is enforced at launch rather than asked for in a brief. The reason is not tidiness —
 * every worker is isolated in its own worktree precisely so two Claude sessions never
 * edit the same file, and the lead lives in the *real* checkout, the folder your own
 * session is open in. A lead that wrote code would reintroduce the exact collision
 * worktrees exist to prevent, at the top of the system. No exception for one-liners; the
 * lead dispatches a worker. Reading is unrestricted and has to be — scoping a task,
 * citing grounds, reading a diff to summarise a PR — so read-only git stays allowed.
 *
 * `leadMerges` on adds the one allow rule its forge needs (`mergeRule` above). It removes
 * the harness prompt the maintainer otherwise resolves per call; it does NOT authorise a
 * merge. The standing rule (merge only on the maintainer's explicit per-PR word) is the
 * lead's brief and discipline, and with this on, discipline is the only guard. Off, the
 * rule is simply absent — the classifier prompts as before.
 *
 * `forge` is the detected pair (`forge.js`), not a setting. With no forge the toggle can
 * be on and still add nothing, because there is nothing to merge.
 *
 * `Bash(gh release create:*)` is unconditional, unlike `leadMerges` — a **plain allow rule**,
 * not a toggle. A release can only follow a version bump the maintainer already merged by
 * hand, so the decision it would gate was already made one step earlier; a merge has no
 * such earlier checkpoint, which is why that one stays a toggle. It silences the harness
 * prompt on that one verb; it does not touch the `git push` deny above (`gh release create
 * --target <sha>` tags on the forge without a push) and grants nothing else `gh release` can
 * do — not delete, not edit, no other `gh` or `git` surface.
 *
 * `mcp__foreman` is unconditional too, for a different reason: it names the panel's own
 * tool server, not a forge verb, so there is no "authorise a merge" question to gate it
 * behind. In auto mode, a tool call with no matching allow rule goes to Claude Code's own
 * classifier before it reaches this repo's guards (`assertNotBlocked`, `PaneLock`, the
 * merge-check wall) at all — and the classifier can itself fail transiently (a maintainer
 * report: "Stage 2 classifier error … usually transient"), denying a call those guards
 * never got a chance to see. The bare server form matches every tool the lead's `foreman`
 * server exposes and needs no update when `LEAD_TOOLS` gains one — confirmed against the
 * installed Claude Code's own docs (`### MCP` in the permissions page, v2.1.257):
 * "`mcp__puppeteer` matches any tool provided by the `puppeteer` server". This is an allow
 * rule, nothing more — every guard behind these tools still runs exactly as it did.
 *
 * `projectServers` is the names `resolveProjectMcp` actually copied into this lead's
 * `mcp.json` — each gets the same bare server rule, so a project tool the maintainer ticked
 * and the repo approved is not routed to the classifier on every call. Copied, never merely
 * listed: see the comment on the rule.
 */
export function leadSettings({ repo, dir, leadMerges = false, forge = null, projectServers = [] }) {
  const rule = leadMerges ? mergeRule(forge) : null;
  return {
    permissions: {
      deny: [
        pathRule('Edit', repo),
        'Bash(git commit:*)',
        'Bash(git push:*)',
      ],
      allow: [
        pathRule('Edit', dir),
        ...(rule ? [rule] : []),
        // `gh release create --target <sha>` mints the tag on the forge without a push, so
        // this needs no toggle the way leadMerges does: a release can only follow a version
        // bump the maintainer already merged by hand, so the decision was made one step
        // earlier. Publishes a release and its tag; does NOT lift the git push deny above,
        // and grants nothing else `gh release` can do — not delete, not edit.
        'Bash(gh release create:*)',
        // Skips the auto-mode classifier for every `foreman` tool call. See the doc comment.
        'mcp__foreman',
        // The Handover button's folder, read and write — `handoverRules` above.
        ...handoverRules(),
        // The repo's own project servers this lead was actually handed — never the team's
        // list as such: a name that was skipped at launch gets no rule, because a rule for a
        // server that is not there is a rule waiting for whatever later takes its name.
        ...projectServers.map(mcpServerRule),
      ],
    },
  };
}

/**
 * The planner's permission stance — the deny/allow pair a planning worker launches with.
 * A planner researches and writes one document, and cannot write code. Mechanically it is
 * a worker in every respect — its own worktree branched from the base, its own
 * `agent/<label>` branch, the same task record, the same room, the same slot against the
 * worker cap, the same two tools — and differs in exactly two things: the brief it
 * launches with, and this stance. Its branch ends with no commits on it, and that is the
 * correct outcome rather than a failure.
 *
 * Same shape as `leadSettings` and for the same reason: the rule is enforced at launch,
 * not asked for in a prompt. A planner that quietly started implementing is the exact
 * failure this exists to prevent, and a brief is a request while a deny is a wall.
 *
 * Three things it denies and one it allows:
 *   - its own worktree, which is where it would write if it forgot what it was;
 *   - the worktrees root, so it cannot reach into a build worker's checkout either;
 *   - the real repo, the same rule the lead carries;
 *   - and it may write in `<teamDir>/plans/` — the *subfolder*, never the team dir,
 *     because deny beats allow and `decisions.md` sits one level up.
 *
 * `git commit`/`git push` go too: a planner produces a document, not a branch. The
 * destructive-git floor (`GIT_DENY`) rides along from `writeWorkerSettings`, as for
 * every worker.
 *
 * The honest limit, the same one the lead has: these are file-tool rules. A shell
 * redirect (`echo x > file`) is a Bash call, and no path rule sees it. The stance
 * raises the cost of drifting into implementation from "nothing" to "deliberately
 * routing around the panel"; it is not a sandbox.
 */
export function plannerStance({ repo, worktree, plans, worktreesRoot = null }) {
  return {
    deny: [
      pathRule('Edit', repo),
      ...(worktree ? [pathRule('Edit', worktree)] : []),
      ...(worktreesRoot ? [pathRule('Edit', worktreesRoot)] : []),
      'Bash(git commit:*)',
      'Bash(git push:*)',
    ],
    allow: [pathRule('Edit', plans)],
  };
}

/**
 * Move the team room's slate, or clear it — the write half of `slate` above.
 *
 * A named helper rather than another `writeFile` beside the config PATCH, for the reason
 * that handler's own comment gives: `team.json` is rewritten wholesale from `readTeam`'s
 * merged answer, so every writer has to be one that keeps every other key. Two of them
 * spelled differently is how a key starts disappearing on one path and not the other.
 *
 * `seq` is a positive integer (the divider's own seq) or `null`/anything else, which is
 * `show all`. Returns what was stored, or `null` when the repo has no team at all —
 * there is nothing to clear in a room that does not exist.
 */
export function setSlate(repo, seq) {
  const team = readTeam(repo);
  if (!team) return null;
  const slate = Number.isInteger(seq) && seq > 0 ? seq : null;
  fs.writeFileSync(path.join(teamDir(repo), 'team.json'), JSON.stringify({ ...team, slate }, null, 2));
  return slate;
}

/** Read without seeding — null when the repo has no team. */
export function readTeam(repo) {
  try {
    const stored = JSON.parse(fs.readFileSync(path.join(teamDir(repo), 'team.json'), 'utf8'));
    const team = withDefaults(repo, stored);
    // A stored retired model reads as its successor (worker-models.js). On read only:
    // `ensureTeam` merges from the raw file and nothing here rewrites it.
    team.defaultModel = readStoredModel(team.defaultModel);
    return team;
  } catch {
    return null;
  }
}
