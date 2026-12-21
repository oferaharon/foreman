import path from 'node:path';
import fsp from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { RECENT_WINDOW_MS, ROSTER_POLL_MS, SESSION_PREFIX } from './config.js';
import { listPanes, readGhost, readPaneState, runsClaude } from './tmux.js';
import { bindPanes, unboundReason } from './binding.js';
import { defaultSessionTitle } from './git.js';
import { shellConfigMtime } from './wrapper.js';
import { probe } from './transcript.js';
import { labelTakesEffort } from './worker-models.js';
import { slugFor, isLeadName } from './launch.js';
import { OPEN_STATES } from './tasks.js';
import { rememberGhost } from './ghost.js';
import { readBox, settledBox, unhandled } from './box.js';
import { contextPctOf } from './context-figures.js';
import { forgeSummary } from './forge.js';
import { DEFAULT_CONFIG_DIR, projectsDirOf, withNickname } from './account.js';

/*
 * A lead is recognised by the naming contract, not by a stored flag — `isLeadName` in
 * `launch.js`, which is where the contract itself lives. It is the same function the
 * snapshot restores through, on purpose: two spellings of "is this a lead" could disagree,
 * and a row badged `lead` here but started as an ordinary session there is exactly the
 * shape of lie this panel exists to not tell.
 */

/**
 * The open task a tmux session is working, or `null`.
 *
 * The join is the task record's `tmuxSession`, which dispatch stamps on it — there is no
 * flag on the session itself, and there must not be one: a worker is a worker because a
 * ticket says so, and the ticket is the thing that closes.
 *
 * `OPEN_STATES` is the whole point. A session whose task is `done`, `failed` or
 * `abandoned` is an ordinary session again — it may still be sitting there with a
 * transcript worth reading, but the branch it once had is merged or swept and a row that
 * kept naming it would be pointing at nothing. In practice a closed task's session is
 * usually gone too; this is what makes the one that isn't behave.
 *
 * @param {Array<{tmuxSession?: string|null, state: string}>} tasks every task record
 * @param {string|null|undefined} tmuxSession the row's tmux session name
 */
export function openTaskFor(tasks, tmuxSession) {
  if (!tmuxSession) return null;
  for (const t of tasks || []) {
    if (t?.tmuxSession === tmuxSession && OPEN_STATES.has(t.state)) return t;
  }
  return null;
}

/**
 * The roster's `team` object for a worker row — the task record, shaped for the rail.
 *
 * It is here rather than inlined in `#team` for one reason: `#team` is private and reachable
 * only through a poll that needs tmux, so nothing could pin what a worker row actually says.
 * The *join* is still `openTaskFor` and nothing else — this shapes the answer, it does not
 * find it, and there is deliberately no second way in here to decide which task a row owns.
 *
 * `stuck` is the watcher's, not the store's — elapsed time since the task last changed
 * state — and it rides here rather than in a field of its own for the reason the lead's
 * counts do: the rail must not be able to be told a row is a worker in one place and
 * something else in another. `team` is already in `#diff`, so a worker going stuck repaints
 * its row and its lead's on the next poll and nothing else.
 *
 * **`since` is when the worker was dispatched, and it is the one field here that never
 * moves.** The rail sorts a lead's nested workers on it and then leaves them alone, which
 * is the whole point — every other order in the rail is recency, and a team read top to
 * bottom should not rearrange itself because somebody spoke to the middle one. So it is
 * stamped once (`dispatchedAt`, written at the transition to `dispatched` and never again)
 * and it costs no repaints: `team` goes through `#diff` as a whole via `JSON.stringify`, and
 * a field that cannot change cannot make that string differ. `createdAt` is the fallback for
 * a record that somehow reached a live session without a dispatch stamp; `null` if it has
 * neither, which the client sorts last rather than guessing at.
 *
 * @param {object} task the open task record this row is working
 * @param {boolean} stuck the watcher's verdict, already computed
 */
export function workerTeam(task, stuck = false) {
  return {
    role: 'worker',
    repo: task.repo,
    task: task.id,
    branch: task.branch || null,
    state: task.state,
    stuck: Boolean(stuck),
    since: task.dispatchedAt ?? task.createdAt ?? null,
  };
}

/** Queue identity for change detection — which items, and whether any failed. */
const queueSig = (items = []) => items.map((i) => `${i.id}:${i.error ? 1 : 0}`).join(',');

/**
 * Which forge each of these folders is on — `{reading, webUrl}` per folder, for the mark
 * in a pane's header.
 *
 * **Per distinct folder, never per pane.** The roster poll runs every tick over every
 * Claude pane on the machine, and a folder held by three panes — a lead and its two
 * workers, a split, a duplicate — is one repository with one `origin`. `resolveForge`'s
 * own minute-long cache is what makes the repeat calls cheap *between* polls; deduping
 * here is what makes them cheap *within* one, before the cache is even asked.
 *
 * The resolver is a parameter for the usual reason — the real one shells out and reads
 * the user's `~/.claude.json`, and a test wants neither — and `forgeSummary` is the whole
 * of what a header needs: the reading names the mark, `webUrl` is the link, and the
 * server has already applied the maintainer's ruling that `push only` and `no remote`
 * carry no link at all.
 *
 * **Nothing throws out of here.** A folder that is not a git repo is the ordinary case on
 * this machine, not an error: `git remote get-url origin` fails, `readRemote` answers
 * null, and the reading is `no remote` with a null url — a row that draws nothing. A
 * resolver that throws anyway yields `null` for *that* folder and leaves the rest alone;
 * the roster must not fail to build over a header decoration.
 *
 * @param {Array<string|null|undefined>} dirs each pane's launch folder, duplicates and all
 * @param {(dir: string) => Promise<{reading: string, webUrl: string|null}|null>} resolve
 */
export async function forgesFor(dirs, resolve = forgeSummary) {
  const out = new Map();
  await Promise.all(
    [...new Set((dirs || []).filter(Boolean))].map(async (dir) => {
      try {
        out.set(dir, (await resolve(dir)) ?? null);
      } catch {
        out.set(dir, null);
      }
    }),
  );
  return out;
}

/**
 * The model and context percentage this pane last showed, remembered across the polls where
 * it shows neither.
 *
 * Both are scraped off the composer footer, and a session holding a question box, a
 * permission prompt or a picker has no composer footer to scrape — the same shape as
 * `bypass`, and the same rule: nothing on screen is not the same as nothing. Effort escapes
 * this by living on every assistant record in the transcript; the model has nowhere else to
 * come from, and the percentage only the status-line payload, which the row prefers when one
 * has arrived (`contextPctOf`).
 *
 * They move together because they share one line, so a footer drawn *without* a `ctx:` —
 * a session that has spent no context yet — clears the remembered percentage rather than
 * leaving a stale number beside a live model.
 *
 * Found the hard way: a session sat on an `AskUserQuestion` box for three hours and
 * reported no model for three hours, and the client's `shortModel` threw on it, unwinding
 * the composer build and taking the question card with it. The one session you could not
 * answer was the one asking you something. The guard there is the fix for the crash; this
 * is the fix for the emptiness.
 *
 * @param {Map<string, {model: string|null, contextPct: number|null}>} store per-pane memory
 */
export function rememberFooter(store, paneId, scrape) {
  if (scrape?.model) {
    store.set(paneId, { model: scrape.model, contextPct: scrape.contextPct ?? null });
  }
  return store.get(paneId) ?? { model: null, contextPct: null };
}

/**
 * The effort a row shows. The transcript goes on naming the last reply's level until the next
 * reply lands, so between a `/model` switch to one that takes no effort and its first answer
 * that level belongs to the model before it.
 *
 * @param {string|null} model the footer's name for the model, `Haiku 4.5`
 * @param {string|null|undefined} effort
 */
export function rowEffort(model, effort) {
  return (labelTakesEffort(model) && effort) || null;
}

/**
 * Forget the queued messages and pins of panes that no longer exist.
 *
 * Judged against **every** pane tmux lists, never the Claude-filtered roster: a pane whose
 * foreground command does not read as `claude` for one poll is still there, and what was
 * pinned or typed ahead for it cannot be got back once dropped.
 *
 * Never on an empty list. `tmux` returns nothing at all when its server is down or hiccups,
 * and reading that as "every pane closed" would throw away everything typed ahead.
 *
 * @param {Array<{paneId: string, tmuxSession?: string, createdMs?: number}>} allPanes
 * @param {{queue?: object|null, pins?: object|null, readAt?: number|null}} stores
 */
export function pruneToPanes(allPanes, { queue = null, pins = null, readAt = null }) {
  if (!allPanes.length) return;
  const existing = new Map(allPanes.map((p) => [p.paneId, p.createdMs || null]));
  queue?.prune(existing);
  pins?.prune(existing, { panes: allPanes, readAt });
}

/**
 * The roster: every Claude Code session currently running in a tmux pane.
 *
 * Only running ones. A transcript whose terminal has closed is history, and the panel
 * is not a history browser — it showed those for a while behind a "show finished"
 * toggle, and all that produced was an inbox full of unread badges for conversations
 * nobody could reply to.
 */
export class SessionRegistry extends EventEmitter {
  constructor(statusEngine, readState, queue, pins, tasks = null) {
    super();
    this.status = statusEngine;
    this.read = readState;
    this.queue = queue;
    this.pins = pins;
    // The task store, for one decoration: a row whose tmux session belongs to a task is
    // a *worker*, and `workerOf` carries its repo so the rail can nest it under the
    // lead. The mapping comes from the store, never from paths — a worktree's cwd tells
    // you nothing reliable about who dispatched it.
    this.tasks = tasks;
    this.probeCache = new Map(); // path -> { mtime, meta }
    this.replyLog = new Map(); // sessionId -> sorted reply timestamps
    this.sessions = new Map(); // sessionId -> session
    this.lastBinding = new Map(); // paneId -> {sessionId, confidence}, so a binding survives a sibling
    // The hibernation store's records, set by `index.js` once the store exists. Every sleeper's
    // transcript is claimed from inference (`binding.js`); nothing asleep is ever a roster row.
    this.sleepers = () => [];
    // paneId -> whether permission prompts are off. Remembered rather than recomputed
    // because the mode line it is read from is not on screen while a permission box or a
    // dialog owns the footer, and a session must not stop looking dangerous for the
    // handful of polls it spends asking you something.
    this.bypassing = new Map();
    // paneId -> the last footer this pane actually drew, for the same reason and with the
    // same rule: model and `ctx:` are scraped off the composer footer, and a session
    // holding a question box has no footer to scrape. Effort escapes this by living in
    // the transcript; the percentage here is only the fallback for `contextFigures` below.
    this.footers = new Map();
    // paneId -> the suggestion Claude Code is currently offering in that pane's composer.
    // Same memory shape as `footers`, one rule stricter: it is dropped the moment the pane
    // stops being `idle`, because a stale suggestion is a stale *button*. `ghost.js` owns
    // both the parse and that rule.
    this.ghosts = new Map();
    // paneId -> when this pane was first seen holding a box nothing else reads. The card waits
    // for that to last (`settledBox`, `box.js`), so one bad read never draws one.
    this.boxSince = new Map();
    // sessionId -> the agent panel's rows *with* their ticking numbers (`agentRows` on the
    // scrape), replaced whole every poll. Deliberately not on the roster: the roster is
    // broadcast on a diff, and an elapsed time and a token count move every poll, so they
    // would rebroadcast every busy session every two seconds. The roster carries the
    // names (`background.running`); these reach a browser only through
    // `GET /api/sessions/:id/agents`, which the background line asks while it is unfolded.
    this.agentRows = new Map();
    // Set by index.js once the team watcher exists — the watcher takes the registry, so
    // it cannot be handed over at construction. Null until then, and a null reads as
    // "not stuck", which is the safe direction: a row nobody has judged yet is quiet.
    this.stuckFor = null;
    // Which Claude account each pane runs on (`server/account.js`), and the nicknames to
    // label them with — both set by index.js. Without a reader every row's `account` is
    // `null`, which draws no tag.
    this.accounts = null;
    // Each conversation's own percentage off the status-line payload (`context-figures.js`),
    // set by index.js. It beats the footer, which a narrow pane cuts off; without it every
    // row's `contextPct` is the footer's, as before.
    this.contextFigures = null;
    this.nicknames = () => ({});
    // The known config dirs (`KnownConfigDirs`, `account.js`), set by index.js: every root
    // whose `projects/` is scanned. Without it only the default root is, as before.
    this.configDirs = null;
    this.timer = null;
  }

  start() {
    const tick = async () => {
      try {
        await this.refresh();
      } catch (err) {
        this.emit('error', err);
      }
    };
    tick();
    this.timer = setInterval(tick, ROSTER_POLL_MS);
    this.timer.unref?.();
  }

  stop() {
    clearInterval(this.timer);
  }

  list() {
    return [...this.sessions.values()].sort((a, b) => {
      // Pinned rows come first and stay in the order the maintainer put them in (`PinStore`
      // keeps it: new pins at the bottom, the rail's grip to rearrange), because a pin is a
      // request for a fixed place to look — one that re-sorted itself every time the
      // session went quiet would be no better than the rail underneath it.
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (a.pinned && b.pinned) return (a.pinOrder ?? Infinity) - (b.pinOrder ?? Infinity) || 0;

      // Blocked first, then replied-and-unread, then everything else by recency.
      const rank = (s) => {
        // An open question is as blocking as a permission box — Claude has stopped and
        // is waiting on you. It only reads as `dialog` because that's about whether the
        // pane can be *typed into*, which is a different question from whether it wants
        // something from you.
        if (s.status === 'needs-decision' || s.question || s.box) return 0;
        if (s.needsYou) return 1;
        return 2;
      };
      const r = rank(a) - rank(b);
      if (r !== 0) return r;
      return (b.lastActivity || 0) - (a.lastActivity || 0);
    });
  }

  get(sessionId) {
    return this.sessions.get(sessionId) || null;
  }

  /**
   * The agent panel as the last poll read it — `{rows, more}` with each row's elapsed time
   * and tokens — or `null` when there was none on screen, or a box hid it.
   */
  agentPanel(sessionId) {
    return this.agentRows.get(sessionId) || null;
  }

  /** Find the session currently occupying a pane. */
  byPane(paneId) {
    for (const s of this.sessions.values()) if (s.paneId === paneId) return s;
    return null;
  }

  /**
   * What part this row plays on a team, or `null` for the ordinary sessions that are most
   * of the rail.
   *
   * Lead first, deliberately: the naming contract is the lead's identity and no task
   * record should ever be able to argue with it. `isLead` and `workerOf` are both read
   * back off this one answer, so the rail cannot be told a row is a worker in one field
   * and something else in another.
   */
  #team(tmuxSession, cwd) {
    const all = this.tasks ? this.tasks.list() : [];
    if (isLeadName(tmuxSession, cwd)) {
      const teamTasks = all.filter((t) => t.repo === cwd);
      return {
        role: 'lead',
        tasks: teamTasks.filter((t) => OPEN_STATES.has(t.state)).length,
        // A task in `review` is business for the maintainer — the lead still has to open
        // the PR, or it has and the PR is waiting on their merge word — and nothing in the
        // rail said so before this: `needsYou` measures the panel viewer's own read state,
        // not whether the team has anything for them. This is the fact that does.
        review: teamTasks.filter((t) => t.state === 'review').length,
      };
    }
    const task = openTaskFor(all, tmuxSession);
    if (!task) return null;
    return workerTeam(task, this.stuckFor ? Boolean(this.stuckFor(task.id)) : false);
  }

  /**
   * Every recent transcript under every known config dir's `projects/` — the default root
   * and each second account's (`account.js`). Which root a file came from rides on its meta
   * as `configDir`, and `binding.js` fences on it, so scanning a second root never hands its
   * files to a pane on another account.
   */
  async #scanTranscripts() {
    const roots = this.configDirs ? this.configDirs.list() : [DEFAULT_CONFIG_DIR];
    const projectDirs = [];
    await Promise.all(
      roots.map(async (root) => {
        const projects = projectsDirOf(root);
        try {
          for (const d of await fsp.readdir(projects, { withFileTypes: true })) {
            if (d.isDirectory()) projectDirs.push(path.join(projects, d.name));
          }
        } catch {
          /* a root with no projects yet, or gone — nothing to scan there */
        }
      }),
    );

    const cutoff = Date.now() - RECENT_WINDOW_MS;
    const candidates = [];

    await Promise.all(
      projectDirs
        .map(async (dir) => {
          let entries;
          try {
            entries = await fsp.readdir(dir);
          } catch {
            return;
          }
          for (const name of entries) {
            if (!name.endsWith('.jsonl')) continue;
            const file = path.join(dir, name);
            let stat;
            try {
              stat = await fsp.stat(file);
            } catch {
              continue;
            }
            if (stat.mtimeMs < cutoff) continue;
            if (stat.size === 0) continue;
            candidates.push({ file, mtime: stat.mtimeMs });
          }
        }),
    );

    const metas = await Promise.all(
      candidates.map(async ({ file, mtime }) => {
        const cached = this.probeCache.get(file);
        if (cached && cached.mtime === mtime) return cached.meta;
        const meta = await probe(file, cached?.meta);
        if (meta) this.probeCache.set(file, { mtime, meta });
        return meta;
      }),
    );

    // Drop cache entries for files that aged out of the window.
    const live = new Set(candidates.map((c) => c.file));
    for (const key of this.probeCache.keys()) if (!live.has(key)) this.probeCache.delete(key);

    return metas.filter((m) => m && m.sessionId);
  }

  /**
   * Remember every reply we've seen, rather than trusting one probe.
   *
   * `probe` only samples the file's head and tail. A session that runs a long burst of
   * tool calls pushes its earlier text replies out of that window, and recomputing from
   * the window alone would silently drop unread back to zero. Polling is frequent enough
   * to catch each reply as it lands, so accumulating is both cheap and accurate.
   */
  #mergeReplies(sessionId, times) {
    const prev = this.replyLog.get(sessionId) || [];
    if (!times.length) return prev;

    const merged = prev.length ? [...new Set([...prev, ...times])].sort() : times.slice();
    // Bounded: nobody needs a count past a few hundred unread.
    const capped = merged.length > 300 ? merged.slice(-300) : merged;
    this.replyLog.set(sessionId, capped);
    return capped;
  }

  /** What's waiting to be typed into a pane. Rides along on the session so the panel
   *  learns about it from the same broadcast that carries status. */
  #queued(paneId) {
    if (!paneId || !this.queue) return [];
    return this.queue.list(paneId);
  }

  /**
   * Whether this pane is running with permission prompts off.
   *
   * `seen` is `null` on the polls where the mode line isn't drawn — a permission box or a
   * dialog has the footer — so the last real answer stands. Unknown reads as `false`:
   * a session is not called dangerous until the pane has said so.
   */
  #bypass(paneId, seen) {
    if (seen != null) this.bypassing.set(paneId, seen);
    return this.bypassing.get(paneId) ?? false;
  }

  /**
   * Record a model this panel has just set, ahead of the terminal redrawing the line it
   * would otherwise be read off.
   *
   * The model in the roster is scraped from the composer footer, and a session that has
   * been sitting in the `/model` picker has had no footer to scrape — so `rememberFooter`
   * is holding the model it was on *before* the switch, and hands that back on the very
   * next poll. The panel is the one party that knows better: it pressed the key. Seeding
   * here is what makes the frame that lands a moment later name the model that was picked
   * instead of the one that was replaced.
   *
   * It is a seed, not an assertion: the next poll that actually reads a footer overwrites
   * it, so a switch that silently failed corrects itself rather than being remembered
   * forever. `contextPct` is carried over untouched — the two move together because they
   * are one line, and nothing here has read that line.
   */
  noteModel(paneId, model) {
    if (!paneId || !model) return;
    const prev = this.footers.get(paneId);
    this.footers.set(paneId, { model, contextPct: prev?.contextPct ?? null });
  }


  async refresh() {
    // Both lists off one read: the roster is the Claude panes, but whether a pane still
    // *exists* is judged against all of them (`pruneToPanes`).
    const readAt = Date.now();
    const allPanes = await listPanes();
    const panes = allPanes.filter((p) => runsClaude(p.command));

    // Which account each pane runs on, read *before* the scan: a config dir seen here for the
    // first time joins the known list now, so this very poll scans its root rather than the
    // next one. Per pane, cached per process inside the reader — a quiet poll runs no
    // subprocess here.
    const accountOf = this.accounts ? await this.accounts.forPanes(panes).catch(() => new Map()) : new Map();
    for (const p of panes) p.configDir = this.accounts?.configDirOf?.(p.paneId) ?? null;
    this.configDirs?.note(this.accounts?.explicitDirs?.() ?? []);
    const nicknames = this.nicknames() || {};

    const metas = await this.#scanTranscripts();

    // Drop queues and pins for panes that are gone, before anything reads one.
    pruneToPanes(allPanes, { queue: this.queue, pins: this.pins, readAt });

    // These are only what was last read off a screen, so they follow the roster.
    if (panes.length) {
      const live = new Set(panes.map((p) => p.paneId));
      for (const paneId of this.bypassing.keys()) {
        if (!live.has(paneId)) this.bypassing.delete(paneId);
      }
      for (const paneId of this.footers.keys()) {
        if (!live.has(paneId)) this.footers.delete(paneId);
      }
      for (const paneId of this.ghosts.keys()) {
        if (!live.has(paneId)) this.ghosts.delete(paneId);
      }
      for (const paneId of this.boxSince.keys()) {
        if (!live.has(paneId)) this.boxSince.delete(paneId);
      }
    }

    // Latest file wins if a session id appears twice. With more than one root scanned this
    // has one legitimate case: a conversation moved to another account is a copy of the same
    // file under the other root, same session id, and the copy is the one still being written.
    const bySession = new Map();
    for (const m of metas) {
      const prev = bySession.get(m.sessionId);
      if (!prev || m.mtime > prev.mtime) bySession.set(m.sessionId, m);
    }

    // What the shell wrapper would have named each of these by default. A title equal
    // to it carries no ownership information — see binding.js.
    const wrapperAt = await shellConfigMtime();
    // …and which forge each launch folder is on, alongside it rather than after it: both
    // walks are per pane, neither needs the other's answer, and serialising them would put
    // a second round of subprocesses in front of every poll for nothing.
    const [, forges] = await Promise.all([
      Promise.all(
        panes.map(async (p) => {
          p.defaultTitle = await defaultSessionTitle(p.cwd);
          // Launched after the shell last changed, so it stamps its own label.
          p.modernNamer = Boolean(p.createdMs && wrapperAt && p.createdMs > wrapperAt);
        }),
      ),
      forgesFor(panes.map((p) => p.cwd)),
    ]);

    const sleeping = this.sleepers() || [];
    const { bound: paneOf, unbound: unboundPanes } = bindPanes({
      panes,
      metas: [...bySession.values()],
      hookBindingFor: (paneId) => this.status.paneReceipt(paneId),
      rememberedFor: (paneId) => this.lastBinding.get(paneId) || null,
      sleeping,
    });

    this.lastBinding = new Map(
      [...paneOf].map(([sid, b]) => [b.pane.paneId, { sessionId: sid, confidence: b.confidence }]),
    );

    // Every pane gets read, not just the hook-less ones. Hooks can report a session
    // as "working" while a permission box is actually up — PreToolUse fires, then the
    // tool blocks — and only the pane carries the box and its options.
    const scraped = new Map();
    const ghosted = new Map();
    const boxes = new Map();
    await Promise.all(
      [...paneOf.entries()].map(async ([sid, bind]) => {
        const state = await readPaneState(bind.pane.paneId);
        scraped.set(sid, state);
        boxes.set(sid, await this.#box(bind.pane.paneId, state));
        // The composer's ghost text, and only for a pane that is plainly idle. It is a
        // second `capture-pane`, with `-e` this time, so it rides inside this same
        // `Promise.all` rather than costing the poll another round trip — and it is skipped
        // outright for a session that is working, blocked or holding a picker, which is
        // most of the ones you are watching when it matters.
        const eligible = state.state === 'idle';
        ghosted.set(
          sid,
          rememberGhost(this.ghosts, bind.pane.paneId, {
            eligible,
            ghost: eligible ? await readGhost(bind.pane.paneId) : undefined,
          }),
        );
      }),
    );

    const next = new Map();
    for (const meta of bySession.values()) {
      const bind = paneOf.get(meta.sessionId);

      // No pane, no session. A transcript whose terminal is gone is a file, not something
      // you can read status from or reply to — and it used to arrive in the inbox with an
      // unread badge you could do nothing about. The panel is for sessions that are still
      // running; finished ones are `claude --resume`'s business.
      if (!bind) continue;

      // Grouped by where the session was *launched*, not where it has wandered to. A
      // session that changes directory mid-conversation would otherwise hop out of the
      // rail heading — and out of whatever group you filed that heading under — while you
      // were reading it. `cwd` below still reports where it actually is, which is what
      // `@` completion and the command list need.
      const project = path.basename(bind.pane.cwd || meta.cwd || '') || 'unknown';

      // Sessions minted here are named `<prefix><folder>-<label>`, and that label is the
      // name you actually gave the session. It beats the transcript's own title, which is
      // `<repo>-<branch>` and so reads identically for two sessions working the same
      // branch. The prefix is `SESSION_PREFIX` — the configured one, and the only one:
      // a session named under any other prefix has no label here and falls back to the
      // title, which is the honest answer for a session this panel did not name.
      const tmuxName = bind.pane.tmuxSession || '';
      const label = tmuxName.startsWith(SESSION_PREFIX) ? tmuxName.slice(SESSION_PREFIX.length) : null;
      const hooked = this.status.stateOf(meta.sessionId);
      const scrape = scraped.get(meta.sessionId);

      // Precedence: what is on screen right now is ground truth, then the hook, then
      // whatever else the pane looked like.
      //
      // A permission box and a `/model`-style dialog both outrank the hook, and for the
      // same reason: the hook happily says `idle` while one is open — nothing is running,
      // after all — and a message sent on that word lands in the box.
      // A plan approval is the same case again, and the sharpest of the three: the run has
      // genuinely stopped, so `Stop` has fired and the hook is honestly reporting `idle`
      // while the terminal holds a box whose first option can turn permission prompts off.
      let status;
      if (scrape?.prompt || scrape?.plan) status = 'needs-decision';
      else if (scrape?.state === 'dialog') status = 'dialog';
      else status = hooked === 'unknown' ? (scrape?.state ?? 'unknown') : hooked;

      const footer = rememberFooter(this.footers, bind.pane.paneId, scrape);

      // Anything already on disk the first time we meet a session counts as read.
      this.read.ensureBaseline(meta.sessionId, meta.lastTs || new Date().toISOString());
      const watermark = this.read.get(meta.sessionId);
      const replies = this.#mergeReplies(meta.sessionId, meta.replyTimes);
      const unread = replies.filter((t) => t > watermark).length;
      const lastReply = replies.at(-1) || null;
      const team = this.#team(bind.pane.tmuxSession, bind.pane.cwd);

      next.set(meta.sessionId, {
        id: meta.sessionId,
        title: label || meta.title || project,
        label,
        project,
        cwd: meta.cwd,
        // Where the *pane* is, which is where the session was launched. `cwd` above is the
        // transcript's, and Claude Code rewrites that when a session changes directory
        // mid-conversation — so it is the wrong thing to relaunch into. `project` is this
        // one's basename, and the snapshot wants the whole path.
        paneCwd: bind.pane.cwd || null,
        // Which forge this session's repository is on, for the mark in its header. Keyed
        // on the *pane's* folder and never on `cwd` above: a session that `cd`s into a
        // subfolder mid-conversation rewrites the transcript's `cwd`, and its repository
        // has not moved. `null` for a pane with no folder at all.
        forge: forges.get(bind.pane.cwd) ?? null,
        gitBranch: meta.gitBranch,
        transcriptPath: meta.path,
        size: meta.size,
        paneId: bind.pane.paneId,
        tmuxSession: bind.pane.tmuxSession,
        // Whether a Terminal window is attached *now*. A session started without one — or
        // one whose window you have since closed — is invisible on the desktop, so the
        // header offers to open one. Read live off tmux, never inferred from the launch.
        attached: Boolean(bind.pane.attached),
        binding: bind.confidence,
        interactive: true,
        status,
        statusSource: scrape?.prompt
          ? 'prompt'
          : scrape?.plan
            ? 'plan'
            : scrape?.state === 'dialog'
            ? 'dialog'
            : hooked === 'unknown' && scrape
              ? 'pane'
              : 'hook',
        prompt: scrape?.prompt || null,
        dialog: scrape?.dialog || null,
        plan: scrape?.plan || null,
        question: scrape?.question || null,
        // A box nothing above can read, as text, for the one generic card (`box.js`).
        box: boxes.get(meta.sessionId) ?? null,
        model: footer.model,
        contextPct: contextPctOf(this.contextFigures, meta.sessionId, footer.contextPct),
        // Claude Code's own guess at the next prompt, offered as dim text in its composer.
        // An offer, never history — it is drawn above the panel's composer and never in the
        // transcript, for the same reason ghost text is not typed text.
        ghost: ghosted.get(meta.sessionId) ?? null,
        effort: rowEffort(footer.model, meta.effort || scrape?.effort),
        activity: scrape?.state === 'working' ? scrape.activity : null,
        activitySeconds: scrape?.state === 'working' ? scrape.activitySeconds ?? null : null,
        mode: scrape?.mode || null,
        bypass: this.#bypass(bind.pane.paneId, scrape?.bypass ?? null),
        // What is still running behind the composer — subagents, background shells,
        // monitors — or `null` while a box hides the line it is read from.
        //
        // **Dropped, not remembered**, and that is the opposite of `bypass` one line up on
        // purpose. A session's permission mode cannot change while a box is up, so the last
        // real `bypass` is still true behind it. Background work *does* end behind a box — a
        // monitor fires, an agent finishes — so a remembered count is a claim that goes stale
        // on its own, and what it costs is a row that pulses forever behind a permission
        // prompt. The dot has no work to do there anyway: a session holding a box does not
        // look idle, and looking idle while busy is the whole thing the dot exists to
        // correct. `ghost` is the precedent — dropped for the same reason, one rule stricter
        // than `footer`.
        background: scrape?.background ?? null,
        unread,
        lastReply,
        queued: this.#queued(bind.pane.paneId),
        queueFrozen: Boolean(this.queue?.frozen?.(bind.pane.paneId)),
        pinned: Boolean(this.pins?.has(bind.pane.paneId)),
        pinOrder: this.pins?.rank(bind.pane.paneId) ?? null,
        // One answer, three fields: `isLead` and `workerOf` are what the rail already
        // nests and badges by, `team` is what the row's third line reads.
        isLead: team?.role === 'lead',
        workerOf: team?.role === 'worker' ? team.repo : null,
        team,
        // Which Claude account it runs on, for the tag in its header and rail row — `null`
        // when that could not be read, which draws nothing.
        account: withNickname(accountOf.get(bind.pane.paneId), nicknames),
        // The inbox: blocked on you, or it replied and you haven't looked. A question
        // Claude is asking counts as blocked — it cannot go on without an answer.
        needsYou:
          status === 'needs-decision' ||
          Boolean(scrape?.plan) ||
          Boolean(scrape?.question) ||
          Boolean(boxes.get(meta.sessionId)) ||
          (unread > 0 && status !== 'working'),
        lastActivity: meta.lastTs ? Date.parse(meta.lastTs) : meta.mtime,
      });
    }

    // A pane with no transcript is a session you just opened and haven't spoken to.
    // It belongs in the rail — it's the one you're about to type into — but it must
    // not borrow someone else's history to get there.
    const unboundScrapes = new Map();
    for (const pane of unboundPanes) {
      // tmux pane ids look like `%19`, and a `%` in a URL path is read as a
      // percent-escape, so the id has to survive routing without it.
      const id = `pane-${pane.paneId.replace('%', '')}`;
      const project = pane.cwd ? path.basename(pane.cwd) : 'unknown';
      const scrape = await readPaneState(pane.paneId);
      unboundScrapes.set(id, scrape);
      const reason = unboundReason(pane, [...bySession.values()], sleeping);
      const box = await this.#box(pane.paneId, scrape);
      const footer = rememberFooter(this.footers, pane.paneId, scrape);
      const ghostEligible = scrape.state === 'idle';
      const ghost = rememberGhost(this.ghosts, pane.paneId, {
        eligible: ghostEligible,
        ghost: ghostEligible ? await readGhost(pane.paneId) : undefined,
      });
      const team = this.#team(pane.tmuxSession, pane.cwd);

      next.set(id, {
        id,
        title: pane.label || project,
        label: pane.label,
        project,
        cwd: pane.cwd,
        paneCwd: pane.cwd || null,
        forge: forges.get(pane.cwd) ?? null,
        gitBranch: null,
        transcriptPath: null,
        size: 0,
        paneId: pane.paneId,
        tmuxSession: pane.tmuxSession,
        attached: Boolean(pane.attached),
        binding: 'pane-only',
        paneOnlyReason: reason,
        interactive: true,
        status: scrape.prompt || scrape.plan ? 'needs-decision' : scrape.state,
        statusSource: 'pane',
        prompt: scrape.prompt || null,
        dialog: scrape.dialog || null,
        plan: scrape.plan || null,
        question: scrape.question || null,
        box,
        model: footer.model,
        contextPct: footer.contextPct,
        ghost,
        effort: scrape.effort || null,
        activity: scrape.state === 'working' ? scrape.activity : null,
        activitySeconds: scrape.state === 'working' ? scrape.activitySeconds ?? null : null,
        mode: scrape.mode || null,
        bypass: this.#bypass(pane.paneId, scrape.bypass ?? null),
        // Dropped rather than remembered, as in the bound loop above — see there.
        background: scrape.background ?? null,
        unread: 0,
        lastReply: null,
        queued: this.#queued(pane.paneId),
        queueFrozen: Boolean(this.queue?.frozen?.(pane.paneId)),
        pinned: Boolean(this.pins?.has(pane.paneId)),
        pinOrder: this.pins?.rank(pane.paneId) ?? null,
        isLead: team?.role === 'lead',
        workerOf: team?.role === 'worker' ? team.repo : null,
        team,
        account: withNickname(accountOf.get(pane.paneId), nicknames),
        needsYou: Boolean(scrape.prompt || scrape.plan || scrape.question || box),
        lastActivity: pane.createdMs || Date.now(),
      });
    }

    const liveIds = new Set(next.keys());
    this.read.prune(liveIds);
    for (const id of this.replyLog.keys()) if (!liveIds.has(id)) this.replyLog.delete(id);

    // The rows behind `background.running`, held off the roster; see the constructor. Read
    // only while `background` is — a box hides the panel too, and a stale list of rows is
    // the same stale claim the roster refuses to make.
    const agentRows = new Map();
    for (const [sid, sc] of scraped) if (sc?.background && sc.agentRows) agentRows.set(sid, sc.agentRows);
    for (const [id, sc] of unboundScrapes) if (sc?.background && sc.agentRows) agentRows.set(id, sc.agentRows);
    this.agentRows = agentRows;

    const changed = this.#diff(next);
    this.sessions = next;
    if (changed) this.emit('update', this.list());
    // Every poll, changed or not: the queue flusher needs a heartbeat, not an edge —
    // a message in backoff has to be retried while nothing else about the roster moves.
    this.emit('tick', this.list());
  }

  /** The unreadable box on this pane once it has lasted, or `null`. A second capture, taken
   *  only for a pane already read as holding a box no parser knows. */
  async #box(paneId, state) {
    const box = unhandled(state) ? await readBox(paneId).catch(() => null) : null;
    return settledBox(this.boxSince, paneId, box);
  }

  #diff(next) {
    if (next.size !== this.sessions.size) return true;
    for (const [id, s] of next) {
      const prev = this.sessions.get(id);
      if (!prev) return true;
      if (
        prev.status !== s.status ||
        prev.paneId !== s.paneId ||
        prev.title !== s.title ||
        prev.binding !== s.binding ||
        prev.activity !== s.activity ||
        prev.activitySeconds !== s.activitySeconds ||
        prev.mode !== s.mode ||
        prev.unread !== s.unread ||
        prev.needsYou !== s.needsYou ||
        prev.pinned !== s.pinned ||
        // A drag that rearranged the pinned group changes this and nothing else on any row,
        // so without it the new order never reaches a second window.
        prev.pinOrder !== s.pinOrder ||
        prev.dialog !== s.dialog ||
        JSON.stringify(prev.question) !== JSON.stringify(s.question) ||
        prev.box?.id !== s.box?.id ||
        queueSig(prev.queued) !== queueSig(s.queued) ||
        // An interrupt freezes the queue without changing a single item in it, and a release
        // thaws it the same way — so the flag has to be in the diff on its own.
        prev.queueFrozen !== s.queueFrozen ||
        JSON.stringify(prev.prompt) !== JSON.stringify(s.prompt) ||
        // Without this a model that changed and nothing else never reaches a browser: the
        // roster goes on saying what the session used to be running until some unrelated
        // field happens to move. It is the same reasoning as `effort` and `contextPct`
        // directly below, and it was missing.
        prev.model !== s.model ||
        prev.contextPct !== s.contextPct ||
        // Without this a suggestion that appeared, changed or went away never reaches a
        // browser until some unrelated field happens to move — and the line above the
        // composer would go on offering a prompt the session has stopped suggesting.
        prev.ghost !== s.ghost ||
        // An idle session whose only moving part is its background count — a monitor
        // firing, an agent finishing — changes nothing else on the row. Without this the
        // rail's second dot would appear and vanish whenever some unrelated field moved.
        JSON.stringify(prev.background) !== JSON.stringify(s.background) ||
        prev.effort !== s.effort ||
        prev.lastActivity !== s.lastActivity ||
        // A task closing, or a lead's count moving, changes the row's third line and
        // nothing else on it — without this the rail would go on naming a dead ticket
        // until some unrelated field happened to move.
        JSON.stringify(prev.team) !== JSON.stringify(s.team) ||
        // A `git remote add` under a running session, or a `gh` installed while the panel
        // is up, changes the header's mark and nothing else on the row — and the roster is
        // only broadcast on a diff, so without this the answer would land in the map and
        // never reach a browser. `resolveForge` caches for a minute, so this is what the
        // poll after that minute is for.
        JSON.stringify(prev.forge) !== JSON.stringify(s.forge) ||
        // A Terminal window opened or closed changes this and nothing else on the row — and
        // the header's open-a-Terminal button and the composer's copy beside interrupt are
        // both drawn from it, so without this neither noticed until something else moved.
        prev.attached !== s.attached ||
        // A nickname set from the settings box, or a session re-logged into another account,
        // changes the tag and nothing else on the row.
        JSON.stringify(prev.account) !== JSON.stringify(s.account) ||
        prev.transcriptPath !== s.transcriptPath
      ) {
        return true;
      }
    }
    return false;
  }
}
