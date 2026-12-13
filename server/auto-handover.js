import fs from 'node:fs';
import path from 'node:path';
import { settled } from '../web/clear-phase.js';
import { boxed } from '../web/handover-phase.js';
import { DEFAULT_HANDOVER_AT } from '../web/handover-at.js';

/*
 * Automatic handover: the panel presses the Handover button itself for a lead or a worker
 * whose `contextPct` has reached the threshold — `autoHandoverAt`, 80 unless set, 50–90
 * (`web/handover-at.js`), read every beat — before Claude Code's own auto-compact (about 92% on
 * the same scale since v2.1.336, when it began counting against the auto-compact window).
 *
 * It is **just another caller of `HandoverRunner#start`**: the prep, the wait for its answer,
 * `/clear` and "welcome back" are the button's own flow, through `sendOrHold`, unchanged.
 * What this file adds is *when*, and it is narrow on purpose, by the maintainer's rulings of
 * 2026-12-08:
 *
 * - **Never interrupt.** No Escape, nothing typed mid-turn. Once armed it waits for a true
 *   idle — the turn over (`settled`: idle, no prompt/question/plan, nothing queued), no box
 *   at all (`boxed` adds the dialog `settled` does not check), the queue not frozen, and the
 *   terminal's own input line empty (`composerEmpty`, hibernation's rule: the first send
 *   presses `C-u`). If compaction comes first, it comes first, and that is logged.
 * - **Leads and workers only.** A row whose `team.role` is neither is never touched; bots
 *   are not roster rows at all.
 * - **A missing `contextPct` is "don't know".** Never a number, never zero, and an unknown
 *   reading neither arms, disarms nor fires.
 * - **Not before its first turn.** The status-line payload's figure is the conversation's own
 *   (`context-figures.js`), but the footer it falls back to is remembered per pane, so after a
 *   `/clear` the new session id can still wear the old one's percentage. A session id
 *   neither arms nor fires until it has been seen `working` and then truly idle for
 *   `IDLE_SETTLE_MS`, the percentage read after that. It holds for every id the panel has not
 *   watched — after a handover, a typed `/clear`, a fresh launch, a panel restart.
 * - **Once per conversation.** Keyed by pane, remembered by session id. A fire — whatever its
 *   outcome — spends the conversation; it re-arms only after the reading has fallen below the
 *   threshold and crossed it again. A successful handover is a new session id anyway.
 * - **Moving the threshold is not a reading.** Raised past an armed conversation it disarms
 *   quietly. And it never un-spends one: that takes a reading under the *lowest* threshold in
 *   force since the fire (`line`), or raising the number and lowering it again would fire a
 *   second time.
 * - **A compaction is read off the transcript, never off a fall in the percentage**
 *   (`compactions.js`), and logged here (`compacted`), so one has exactly one line.
 * - **One fire per beat**, the fullest first, so several leads crossing together are spread
 *   over a few beats rather than started in one burst.
 *
 * The decision (`decide`) is pure and is what the tests hold; `AutoHandover` is the I/O.
 * Everything it does is one line in `<stateDir>/handover-events.jsonl` and one `handover:`
 * line in the panel log — never any message text.
 */

/** How long a true idle must hold before it counts — a turn's end, not a gap between hooks. */
export const IDLE_SETTLE_MS = 10_000;
/** How long after "welcome back" the fresh session may take to finish its first turn before
 *  `resumed` is logged without a percentage. */
export const RESUME_WAIT_MS = 30 * 60_000;

/** Where the event log lives, under the state dir. */
export const EVENTS_FILE_NAME = 'handover-events.jsonl';

/** A lead or a worker on a live pane. */
export const eligible = (s) => Boolean(s?.interactive && s.paneId && (s.team?.role === 'lead' || s.team?.role === 'worker'));

/** The row's percentage, or `null` for "don't know". */
export const knownPct = (s) => (typeof s?.contextPct === 'number' && Number.isFinite(s.contextPct) ? s.contextPct : null);

/** The turn is over, nothing is asking, nothing waits for the pane. */
export const trulyIdle = (s) => settled(s) && !boxed(s) && !s.queueFrozen;

/** A fresh per-conversation state. `line` is the threshold last seen, or while `spent` the
 *  lowest one since: what the reading must fall under to re-arm. */
export const freshState = (sessionId) => ({ sessionId, sawWorking: false, turnDone: false, armedAt: null, armedPct: null, spent: false, line: null, idleSince: null });

/**
 * Fold one beat for one eligible row into its state. Pure; never mutates `state`.
 *
 * @param {object|null} state this pane's state, or `null`
 * @param {object} session the roster row
 * @param {{now: number, threshold?: number, running?: boolean}} beat `threshold` — the
 *   percentage in force on this beat; `running` — a handover is in flight on this pane (any
 *   trigger)
 * @returns {{state: object, events: Array<object>, fire: boolean}}
 */
export function decide(state, session, { now, threshold = DEFAULT_HANDOVER_AT, running = false }) {
  const events = [];
  let next = state && state.sessionId === session.id ? { ...state } : freshState(session.id);

  // Before anything can return early, so a threshold moved behind an unknown reading counts.
  next.line = next.spent ? Math.min(next.line ?? threshold, threshold) : threshold;

  next.idleSince = trulyIdle(session) ? next.idleSince ?? now : null;

  if (session.status === 'working') next.sawWorking = true;
  if (next.sawWorking && next.idleSince !== null && now - next.idleSince >= IDLE_SETTLE_MS) next.turnDone = true;

  // Until then the reading may be the previous conversation's.
  const pct = knownPct(session);
  if (!next.turnDone || pct === null) return { state: next, events, fire: false };

  const rearmed = next.spent && pct < next.line;
  if (next.armedAt !== null) {
    if (pct < threshold) next = { ...next, armedAt: null, armedPct: null };
  } else if (pct >= threshold && !next.spent) {
    next = { ...next, armedAt: now, armedPct: pct };
    events.push({ event: 'armed', pct, threshold });
  }
  if (rearmed) next = { ...next, spent: false, line: threshold };

  const fire = Boolean(
    next.armedAt !== null &&
      !next.spent &&
      !running &&
      pct >= threshold &&
      next.idleSince !== null &&
      now - next.idleSince >= IDLE_SETTLE_MS,
  );
  return { state: next, events, fire };
}

/** The fields every event carries — who, never what was said. */
export function eventBase(session, now) {
  const team = session?.team || {};
  const repo = team.repo || session?.cwd || null;
  return {
    ts: new Date(now).toISOString(),
    session: session?.tmuxSession || null,
    sessionId: session?.id || null,
    role: team.role || null,
    repo: repo ? path.basename(repo) : null,
    ...(team.task ? { task: team.task } : {}),
    model: session?.model || null,
    contextPct: knownPct(session),
  };
}

/** The `handover:` line in the panel log, after the `pin:` lines' shape. */
export function eventLine(e) {
  const extra = Object.entries(e)
    .filter(([k]) => !['ts', 'event', 'session', 'sessionId', 'role', 'repo', 'task', 'model', 'contextPct', 'uuid'].includes(k))
    .map(([k, v]) => `${k}=${v}`)
    .join(' ');
  const pct = e.contextPct === null || e.contextPct === undefined ? '?' : `${e.contextPct}%`;
  return `handover: ${e.ts} ${e.event} ${e.session || '(name unknown)'} ${e.role || '-'} ctx=${pct}${extra ? ` ${extra}` : ''}`;
}

/** Append one event to the JSONL file; a failed write is a log line, never a throw. */
export function appendEvent(file, event) {
  try {
    fs.appendFileSync(file, `${JSON.stringify(event)}\n`);
  } catch (err) {
    console.error(`[handover] could not write ${file}: ${err.message}`);
  }
}

export class AutoHandover {
  /**
   * @param {object} deps
   * @param {{start: Function, get: Function}} deps.runner the `HandoverRunner`
   * @param {() => boolean} deps.enabled the setting, read every beat
   * @param {() => number} [deps.threshold] the percentage it starts at, read every beat
   * @param {(paneId: string) => Promise<boolean|null>} deps.composerEmpty
   * @param {(event: object) => void} deps.record the JSONL append
   * @param {(line: string) => void} [deps.log]
   * @param {() => boolean} [deps.busy] a relaunch or restore is running — fire nothing
   * @param {() => number} [deps.now]
   */
  constructor({ runner, enabled, threshold = () => DEFAULT_HANDOVER_AT, composerEmpty, record, log = () => {}, busy = () => false, now = () => Date.now() }) {
    this.runner = runner;
    this.enabled = enabled;
    this.threshold = threshold;
    this.composerEmpty = composerEmpty;
    this.record = record;
    this.log = log;
    this.busy = busy;
    this.now = now;
    this.states = new Map(); // paneId -> decide() state
    this.tracks = new Map(); // paneId -> one handover being followed to its end
    this.ticking = false;
  }

  #emit(session, e) {
    const event = { ...eventBase(session, this.now()), ...e };
    this.record(event);
    this.log(eventLine(event));
  }

  /** The button was pressed: logged for comparison, followed like ours, and it spends the
   *  conversation so the trigger does not fire a second one behind it. */
  manual(session) {
    if (!session?.paneId) return;
    this.#emit(session, { event: 'manual' });
    this.#follow(session, 'manual');
    const st = this.states.get(session.paneId);
    if (st && st.sessionId === session.id) this.states.set(session.paneId, { ...st, spent: true });
  }

  /** A handover is in flight on this pane, whoever pressed it. */
  #running(paneId) {
    const rec = this.runner.get(paneId);
    return Boolean((rec && rec.phase !== 'failed') || this.tracks.has(paneId));
  }

  /** Claude Code compacted this conversation by itself (`compactions.js`). `ts` is the
   *  compaction's own time and `before` the last reading known by then, `null` if none. */
  compacted(session, { uuid, ts, before }) {
    const held = this.states.get(session.paneId);
    const st = held?.sessionId === session.id ? held : null;
    const running = this.#running(session.paneId);
    const armed = st && st.armedAt !== null;
    this.#emit(session, {
      ts,
      event: 'compaction',
      uuid,
      contextPct: before,
      ...(armed ? { armedSeconds: Math.max(0, Math.round((Date.parse(ts) - st.armedAt) / 1000)) } : {}),
      ...(running ? { during: true } : st?.spent || this.runner.get(session.paneId)?.phase === 'failed' ? { afterFailure: true } : {}),
      ...(this.enabled() ? {} : { off: true }),
    });
  }

  /** The first reading after that compaction. */
  compactedTo(session, { uuid, pct }) {
    this.#emit(session, { event: 'compaction-after', uuid, pct });
  }

  #follow(session, trigger) {
    this.tracks.set(session.paneId, { trigger, fromId: session.id, at: this.now(), cleared: false, resumedAt: null, sawWorking: false });
  }

  /** Follow a handover to its end: `cleared`, `resumed`, or `failed` with the runner's reason. */
  #track(paneId, session) {
    const t = this.tracks.get(paneId);
    if (!t) return;
    const now = this.now();
    const rec = this.runner.get(paneId);
    const done = (e) => {
      this.#emit(session, { trigger: t.trigger, ...e });
      this.tracks.delete(paneId);
    };
    if (!session) return done({ event: 'failed', reason: 'the pane went away' });
    if (!t.cleared) {
      if (rec?.phase === 'failed') return done({ event: 'failed', reason: rec.error || 'stopped' });
      if (session.id !== t.fromId && rec?.phase !== 'asking') {
        t.cleared = true;
        t.resumedAt = rec?.phase === 'resuming' || !rec ? now : null;
        this.#emit(session, { trigger: t.trigger, event: 'cleared', seconds: Math.round((now - t.at) / 1000) });
        return;
      }
      if (!rec) return done({ event: 'failed', reason: 'cancelled' });
      return;
    }
    // Cleared: wait for "welcome back" to go out, then for the fresh session's first turn.
    if (t.resumedAt === null) {
      if (rec?.phase === 'failed') return done({ event: 'failed', reason: rec.error || 'stopped' });
      if (rec?.phase === 'resuming' || !rec) t.resumedAt = now;
      return;
    }
    if (session.status === 'working') t.sawWorking = true;
    if (t.sawWorking && trulyIdle(session) && knownPct(session) !== null) {
      return done({ event: 'resumed', seconds: Math.round((now - t.at) / 1000) });
    }
    if (now - t.resumedAt > RESUME_WAIT_MS) return done({ event: 'resumed', seconds: Math.round((now - t.at) / 1000), unsettled: true });
  }

  /** One roster beat. */
  async tick(sessions) {
    if (this.ticking) return;
    this.ticking = true;
    try {
      await this.#tick(sessions || []);
    } finally {
      this.ticking = false;
    }
  }

  async #tick(sessions) {
    const now = this.now();
    const byPane = new Map(sessions.filter((s) => s?.paneId).map((s) => [s.paneId, s]));
    for (const paneId of [...this.tracks.keys()]) this.#track(paneId, byPane.get(paneId) || null);
    for (const paneId of [...this.states.keys()]) if (!byPane.has(paneId)) this.states.delete(paneId);

    const on = Boolean(this.enabled());
    const threshold = this.threshold();
    const ready = [];
    for (const s of byPane.values()) {
      if (!eligible(s)) {
        this.states.delete(s.paneId);
        continue;
      }
      const prev = this.states.get(s.paneId) || null;
      const { state, events, fire } = decide(prev, s, {
        now,
        threshold,
        running: this.#running(s.paneId),
      });
      this.states.set(s.paneId, state);
      for (const e of events) this.#emit(s, on ? e : { ...e, off: true });
      if (fire && on) ready.push(s);
    }
    if (!ready.length || this.busy()) return;

    // The fullest first; at most one per beat.
    ready.sort((a, b) => knownPct(b) - knownPct(a));
    const s = ready[0];
    // The terminal's own input line: `true` only. `false` is somebody typing, `null` is
    // "could not read it" — both wait for the next beat.
    if ((await this.composerEmpty(s.paneId)) !== true) return;
    const st = this.states.get(s.paneId);
    if (!st || st.sessionId !== s.id) return;
    this.states.set(s.paneId, { ...st, spent: true });
    const waited = Math.round((now - st.armedAt) / 1000);
    try {
      await this.runner.start(s);
      this.#emit(s, { event: 'fired', waitedSeconds: waited });
      this.#follow(s, 'auto');
    } catch (err) {
      this.#emit(s, { event: 'failed', trigger: 'auto', reason: err.message, waitedSeconds: waited });
    }
  }
}
