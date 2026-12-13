import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AutoHandover,
  decide,
  eligible,
  eventLine,
  freshState,
  IDLE_SETTLE_MS,
  knownPct,
  trulyIdle,
} from '../server/auto-handover.js';
import { DEFAULT_HANDOVER_AT, HANDOVER_AT_MAX, HANDOVER_AT_MIN, HANDOVER_AT_RULE } from '../web/handover-at.js';
import { DEFAULT_AUTO_HANDOVER, resolveAutoHandover, resolveAutoHandoverAt, validateConfigPatch, WRITABLE_KEYS } from '../server/settings-file.js';
import { handoverPath, handoversDir } from '../server/team.js';
import { workerBrief, plannerBrief } from '../server/worker-brief.js';

const T0 = Date.parse('2026-12-08T10:00:00Z');
const row = (over = {}) => ({
  id: 'sess-a',
  paneId: '%7',
  tmuxSession: 'alpha-lead',
  cwd: '/Users/dev/Foreman/foreman-sandbox/alpha',
  interactive: true,
  status: 'idle',
  prompt: null,
  question: null,
  plan: null,
  dialog: null,
  queued: [],
  queueFrozen: false,
  model: 'claude-opus-5-5',
  contextPct: 50,
  team: { role: 'lead' },
  ...over,
});

/** A conversation that has already finished its first turn. */
const turned = (sessionId = 'sess-a') => ({ ...freshState(sessionId), sawWorking: true, turnDone: true });

/** Walk `decide` over a list of rows a beat apart; returns every beat's answer. */
function walk(rows, { start = T0, step = 2000, state = turned(), running = false } = {}) {
  const out = [];
  let st = state;
  rows.forEach((r, i) => {
    const res = decide(st, r, { now: start + i * step, running });
    st = res.state;
    out.push(res);
  });
  return out;
}

test('only leads and workers on a live pane are eligible; plain sessions never are', () => {
  assert.equal(eligible(row()), true);
  assert.equal(eligible(row({ team: { role: 'worker', repo: '/x/alpha', task: 't' } })), true);
  assert.equal(eligible(row({ team: null })), false);
  assert.equal(eligible(row({ interactive: false })), false);
  assert.equal(eligible(row({ paneId: null })), false);
});

test('a missing contextPct is "don\'t know", never a number', () => {
  for (const v of [null, undefined, NaN, '85', Infinity]) assert.equal(knownPct(row({ contextPct: v })), null);
  // Unknown neither arms nor fires, and does not disarm an armed conversation.
  const [, b] = walk([row({ contextPct: 85 }), row({ contextPct: null })]);
  assert.notEqual(b.state.armedAt, null);
  assert.deepEqual(b.events, []);
  const [x] = walk([row({ contextPct: null })]);
  assert.equal(x.state.armedAt, null);
});

test('arms at 80% once, and fires only after a true idle has held', () => {
  const beats = walk([row({ contextPct: 79, status: 'working' }), row({ contextPct: DEFAULT_HANDOVER_AT, status: 'working' }), row({ contextPct: 82, status: 'working' })]);
  assert.deepEqual(beats.map((b) => b.events.map((e) => e.event)), [[], ['armed'], []]);
  assert.ok(beats.every((b) => !b.fire), 'never while working');
  // Idle starts: not yet settled long enough.
  const st = beats[2].state;
  const first = decide(st, row({ contextPct: 82 }), { now: T0 + 10_000 });
  assert.equal(first.fire, false);
  const later = decide(first.state, row({ contextPct: 82 }), { now: T0 + 10_000 + IDLE_SETTLE_MS });
  assert.equal(later.fire, true);
});

test('never fires on a box, a dialog, a queue, a frozen queue, or a running handover', () => {
  const armedIdle = (over) => {
    const a = decide(turned(), row({ contextPct: 85, ...over }), { now: T0 });
    return decide(a.state, row({ contextPct: 85, ...over }), { now: T0 + IDLE_SETTLE_MS + 1 });
  };
  assert.equal(armedIdle({}).fire, true);
  for (const over of [
    { prompt: { q: 1 } },
    { question: { q: 1 } },
    { plan: { q: 1 } },
    { dialog: 'model' },
    { queued: [{ id: 'q1' }] },
    { queueFrozen: true },
    { status: 'needs-decision' },
  ]) {
    assert.equal(trulyIdle(row(over)), false, JSON.stringify(over));
    assert.equal(armedIdle(over).fire, false, JSON.stringify(over));
  }
  const a = decide(turned(), row({ contextPct: 85 }), { now: T0 });
  assert.equal(decide(a.state, row({ contextPct: 85 }), { now: T0 + IDLE_SETTLE_MS + 1, running: true }).fire, false);
});

test('a spent conversation does not re-fire until the reading drops under 80 and crosses again', () => {
  const a = decide(turned(), row({ contextPct: 85 }), { now: T0 });
  const spent = { ...a.state, spent: true };
  const still = decide(spent, row({ contextPct: 88 }), { now: T0 + 60_000 });
  assert.equal(still.fire, false);
  assert.deepEqual(still.events, []);
  const dipped = decide(still.state, row({ contextPct: 78 }), { now: T0 + 62_000 });
  assert.equal(dipped.state.spent, false);
  assert.equal(dipped.state.armedAt, null);
  const again = decide(dipped.state, row({ contextPct: 81 }), { now: T0 + 64_000 });
  assert.deepEqual(again.events.map((e) => e.event), ['armed']);
});

test('a fall under the threshold disarms without calling it a compaction; a new id starts fresh', () => {
  const beats = walk([row({ contextPct: 85, status: 'working' }), row({ contextPct: 91, status: 'working' }), row({ contextPct: 6, status: 'working' })]);
  assert.deepEqual(beats[2].events, [], 'the transcript says what a compaction is, not the percentage');
  assert.equal(beats[2].state.armedAt, null);
  // A /clear is a new conversation id: a fresh state, nothing carried.
  const n = decide(beats[1].state, row({ id: 'sess-b', contextPct: 4 }), { now: T0 + 9000 });
  assert.equal(n.state.sessionId, 'sess-b');
  assert.deepEqual(n.events, []);
});

/* ---------------------------------------------------------------- the I/O ---- */

function bench({ on = true, at = DEFAULT_HANDOVER_AT, composer = true, startThrows = null } = {}) {
  const recs = new Map();
  const started = [];
  const events = [];
  const lines = [];
  let clock = T0;
  const runner = {
    get: (paneId) => recs.get(paneId) || null,
    start: async (s) => {
      if (startThrows) throw new Error(startThrows);
      started.push(s.paneId);
      recs.set(s.paneId, { phase: 'asking' });
      return { phase: 'asking' };
    },
  };
  const auto = new AutoHandover({
    runner,
    enabled: () => on,
    threshold: () => at,
    composerEmpty: async () => composer,
    record: (e) => events.push(e),
    log: (l) => lines.push(l),
    now: () => clock,
  });
  const advance = (ms) => (clock += ms);
  /** Every row's first turn: seen working, then idle long enough, all under 80. */
  const warm = async (...rows) => {
    await auto.tick(rows.map((r) => ({ ...r, status: 'working', contextPct: 50 })));
    advance(2000);
    await auto.tick(rows.map((r) => ({ ...r, contextPct: 50 })));
    advance(IDLE_SETTLE_MS + 1);
    await auto.tick(rows.map((r) => ({ ...r, contextPct: 50 })));
  };
  const setAt = (v) => (at = v);
  return { auto, recs, started, events, lines, advance, warm, setAt };
}

test('the trigger presses the runner once, logs armed → fired → cleared → resumed, and no message text', async () => {
  const b = bench();
  const worker = (over) => row({ paneId: '%9', tmuxSession: 'alpha-w1', team: { role: 'worker', repo: '/x/alpha', task: 'task-1' }, ...over });
  await b.warm(worker());
  await b.auto.tick([worker({ contextPct: 84, status: 'working' })]);
  await b.auto.tick([worker({ contextPct: 84 })]);
  b.advance(IDLE_SETTLE_MS + 1);
  await b.auto.tick([worker({ contextPct: 84 })]);
  assert.deepEqual(b.started, ['%9']);
  b.advance(2000);
  await b.auto.tick([worker({ contextPct: 84 })]);
  assert.deepEqual(b.started, ['%9'], 'once');
  // Answered, cleared: the runner moves to resuming on the new id.
  b.recs.set('%9', { phase: 'resuming' });
  b.advance(30_000);
  await b.auto.tick([worker({ id: 'sess-new', contextPct: null })]);
  b.recs.delete('%9');
  b.advance(2000);
  await b.auto.tick([worker({ id: 'sess-new', contextPct: 3, status: 'working' })]);
  b.advance(20_000);
  await b.auto.tick([worker({ id: 'sess-new', contextPct: 7 })]);
  assert.deepEqual(b.events.map((e) => e.event), ['armed', 'fired', 'cleared', 'resumed']);
  const fired = b.events[1];
  assert.equal(fired.contextPct, 84);
  assert.equal(fired.waitedSeconds, Math.round((IDLE_SETTLE_MS + 1) / 1000));
  assert.equal(fired.role, 'worker');
  assert.equal(fired.repo, 'alpha');
  assert.equal(fired.task, 'task-1');
  assert.equal(fired.model, 'claude-opus-5-5');
  assert.equal(b.events[3].contextPct, 7);
  for (const e of b.events) assert.ok(!('text' in e) && !('message' in e));
  assert.match(b.lines[1], /^handover: \S+ fired alpha-w1 worker ctx=84%/);
});

test('switched off it observes and fires nothing; a plain session is never touched', async () => {
  const b = bench({ on: false });
  await b.warm(row(), row({ paneId: '%3', team: null }));
  await b.auto.tick([row({ contextPct: 90 }), row({ paneId: '%3', team: null, contextPct: 95 })]);
  b.advance(IDLE_SETTLE_MS + 1);
  await b.auto.tick([row({ contextPct: 90 }), row({ paneId: '%3', team: null, contextPct: 95 })]);
  assert.deepEqual(b.started, []);
  assert.deepEqual(b.events.map((e) => [e.event, e.off]), [['armed', true]]);
});

test('a half-typed terminal line or an unreadable one waits; a failed start is logged and spends the conversation', async () => {
  const typed = bench({ composer: false });
  await typed.warm(row());
  await typed.auto.tick([row({ contextPct: 90 })]);
  typed.advance(IDLE_SETTLE_MS + 1);
  await typed.auto.tick([row({ contextPct: 90 })]);
  assert.deepEqual(typed.started, []);

  const refused = bench({ startThrows: 'A handover is already running here.' });
  await refused.warm(row());
  await refused.auto.tick([row({ contextPct: 90 })]);
  refused.advance(IDLE_SETTLE_MS + 1);
  await refused.auto.tick([row({ contextPct: 90 })]);
  refused.advance(IDLE_SETTLE_MS + 1);
  await refused.auto.tick([row({ contextPct: 90 })]);
  assert.deepEqual(refused.events.map((e) => e.event), ['armed', 'failed']);
  assert.match(refused.events[1].reason, /already running/);
});

test('a runner failure is logged with its reason; a manual press is logged and followed', async () => {
  const b = bench();
  await b.warm(row());
  await b.auto.tick([row({ contextPct: 86 })]);
  b.advance(IDLE_SETTLE_MS + 1);
  await b.auto.tick([row({ contextPct: 86 })]);
  b.recs.set('%7', { phase: 'failed', error: 'The answer was an API error (overloaded). Nothing was cleared.' });
  b.advance(2000);
  await b.auto.tick([row({ contextPct: 86 })]);
  assert.deepEqual(b.events.map((e) => e.event), ['armed', 'fired', 'failed']);
  assert.match(b.events[2].reason, /Nothing was cleared/);

  const m = bench();
  m.auto.manual(row({ contextPct: 40 }));
  m.recs.set('%7', { phase: 'failed', error: 'Timed out waiting for the answer. Nothing was cleared.' });
  await m.auto.tick([row({ contextPct: 40 })]);
  assert.deepEqual(m.events.map((e) => [e.event, e.trigger]), [['manual', undefined], ['failed', 'manual']]);
});

test('a stale reading on a new session id does not arm or fire until its first turn is over', async () => {
  const b = bench();
  await b.warm(row());
  // `/clear`: a new id, still wearing the old conversation's footer, idle well past the settle.
  const fresh = (over) => row({ id: 'sess-b', contextPct: 84, ...over });
  await b.auto.tick([fresh()]);
  b.advance(IDLE_SETTLE_MS * 3);
  await b.auto.tick([fresh()]);
  // The first turn, then an idle that has not held yet.
  await b.auto.tick([fresh({ status: 'working' })]);
  b.advance(2000);
  await b.auto.tick([fresh()]);
  assert.deepEqual(b.events, []);
  assert.deepEqual(b.started, []);
  // Held, with a real reading that is still over: now it counts.
  b.advance(IDLE_SETTLE_MS + 1);
  await b.auto.tick([fresh({ contextPct: 82 })]);
  assert.deepEqual(b.events.map((e) => [e.event, e.contextPct]), [['armed', 82], ['fired', 82]]);
  assert.deepEqual(b.started, ['%7']);
});

test('eventLine is one short line, the pin: lines\' shape', () => {
  const line = eventLine({ ts: '2026-12-08T10:00:00.000Z', event: 'armed', session: 'alpha-lead', role: 'lead', contextPct: null });
  assert.equal(line, 'handover: 2026-12-08T10:00:00.000Z armed alpha-lead lead ctx=?');
});

test('the setting is on unless the file says false, and only a boolean is written', () => {
  assert.equal(DEFAULT_AUTO_HANDOVER, true);
  assert.equal(resolveAutoHandover({ config: {} }), true);
  assert.equal(resolveAutoHandover({ config: { autoHandover: 'false' } }), true);
  assert.equal(resolveAutoHandover({ config: { autoHandover: false } }), false);
  assert.ok(WRITABLE_KEYS.includes('autoHandover'));
  assert.deepEqual(validateConfigPatch({ autoHandover: false }, { normalizeOrigin: (o) => o }), { ok: true, patch: { autoHandover: false } });
  assert.equal(validateConfigPatch({ autoHandover: 'off' }, { normalizeOrigin: (o) => o }).ok, false);
});

test('the threshold is 80 unless the file holds a whole number from 50 to 90', () => {
  assert.deepEqual([DEFAULT_HANDOVER_AT, HANDOVER_AT_MIN, HANDOVER_AT_MAX], [80, 50, 90]);
  for (const v of [undefined, null, '70', 49, 91, 70.5, NaN, true, [70]]) {
    assert.equal(resolveAutoHandoverAt({ config: { autoHandoverAt: v } }), 80, String(v));
  }
  for (const v of [50, 65, 90]) assert.equal(resolveAutoHandoverAt({ config: { autoHandoverAt: v } }), v);
  const patch = (v) => validateConfigPatch({ autoHandoverAt: v }, { normalizeOrigin: (o) => o });
  for (const v of [50, 90]) assert.deepEqual(patch(v), { ok: true, patch: { autoHandoverAt: v } });
  for (const v of [49, 91, 70.5, '70', null, true]) {
    const out = patch(v);
    assert.equal(out.ok, false, String(v));
    assert.equal(out.status, 400);
    assert.ok(out.error.includes(HANDOVER_AT_RULE));
  }
  assert.ok(WRITABLE_KEYS.includes('autoHandoverAt'));
});

test('it arms at a custom threshold, and the armed event says which', () => {
  const at = (pct, threshold) => decide(turned(), row({ contextPct: pct }), { now: T0, threshold });
  assert.deepEqual(at(64, 65).events, []);
  assert.deepEqual(at(65, 65).events, [{ event: 'armed', pct: 65, threshold: 65 }]);
  assert.deepEqual(at(89, 90).events, []);
  assert.deepEqual(at(80).events, [{ event: 'armed', pct: 80, threshold: 80 }]);
});

test('a compaction is logged once with what it interrupted, and whether handover was off', async () => {
  const ts = new Date(T0 + 60_000).toISOString();
  const c = { uuid: 'u1', ts, before: 91 };

  // Never armed: inside its first long turn.
  const first = bench();
  first.auto.compacted(row({ contextPct: null }), { ...c, before: null });
  assert.deepEqual(
    first.events.map((e) => [e.event, e.ts, e.uuid, e.contextPct, 'off' in e, 'during' in e, 'afterFailure' in e, 'armedSeconds' in e]),
    [['compaction', ts, 'u1', null, false, false, false, false]],
  );

  const off = bench({ on: false });
  off.auto.compacted(row(), c);
  assert.equal(off.events[0].off, true);
  assert.equal(off.events[0].contextPct, 91);

  // Armed, then the percentage falls: one line for it, not two.
  const armed = bench();
  await armed.warm(row());
  await armed.auto.tick([row({ contextPct: 91, status: 'working' })]);
  armed.auto.compacted(row({ contextPct: 91, status: 'working' }), c);
  await armed.auto.tick([row({ contextPct: 6, status: 'working' })]);
  armed.auto.compactedTo(row({ contextPct: 6 }), { uuid: 'u1', pct: 6 });
  assert.deepEqual(armed.events.map((e) => e.event), ['armed', 'compaction', 'compaction-after']);
  assert.ok(armed.events[1].armedSeconds >= 0);

  const during = bench();
  during.recs.set('%7', { phase: 'asking' });
  during.auto.compacted(row(), c);
  assert.equal(during.events[0].during, true);
  const failed = bench();
  failed.recs.set('%7', { phase: 'failed', error: 'x' });
  failed.auto.compacted(row(), c);
  assert.equal(failed.events[0].afterFailure, true);
});

test('the threshold is read every beat: raised past an armed session it disarms quietly, lowered it arms', async () => {
  const c = bench();
  await c.warm(row());
  await c.auto.tick([row({ contextPct: 84, status: 'working' })]);
  c.setAt(90);
  await c.auto.tick([row({ contextPct: 84, status: 'working' })]);
  c.advance(IDLE_SETTLE_MS + 1);
  await c.auto.tick([row({ contextPct: 84 })]);
  c.advance(IDLE_SETTLE_MS + 1);
  await c.auto.tick([row({ contextPct: 84 })]);
  assert.deepEqual(c.events.map((e) => e.event), ['armed'], 'nothing else was logged');
  assert.deepEqual(c.started, [], 'under the new line, so it does not fire');
  c.setAt(70);
  await c.auto.tick([row({ contextPct: 84 })]);
  assert.deepEqual(c.events.map((e) => [e.event, e.threshold]), [['armed', 80], ['armed', 70], ['fired', undefined]]);
  assert.deepEqual(c.started, ['%7']);
});

test('raising the threshold and lowering it again does not fire a spent conversation twice', async () => {
  const b = bench();
  await b.warm(row());
  await b.auto.tick([row({ contextPct: 84 })]);
  b.advance(IDLE_SETTLE_MS + 1);
  await b.auto.tick([row({ contextPct: 84 })]);
  assert.deepEqual(b.started, ['%7']);
  // Moved before the next beat, and the handover then fails on the same conversation.
  b.setAt(90);
  b.recs.set('%7', { phase: 'failed', error: 'Timed out.' });
  for (const at of [90, 90, 80, 60, 90, 80]) {
    b.setAt(at);
    b.advance(IDLE_SETTLE_MS + 1);
    await b.auto.tick([row({ contextPct: 84 })]);
  }
  assert.deepEqual(b.started, ['%7'], 'once');
  assert.deepEqual(b.events.map((e) => e.event), ['armed', 'fired', 'failed']);
  // A real fall under every threshold it has seen re-arms it, as before.
  await b.auto.tick([row({ contextPct: 55 })]);
  await b.auto.tick([row({ contextPct: 81 })]);
  assert.equal(b.events.at(-2).event, 'armed');
  assert.equal(b.events.at(-1).event, 'fired');
});

test('a worker and a planner are told where their handover note goes — the team dir, not the repo', () => {
  const repo = '/Users/dev/Foreman/foreman-sandbox/alpha';
  const file = handoverPath(repo, 'task-1');
  assert.ok(file.startsWith(handoversDir(repo)));
  assert.ok(!file.startsWith(repo), 'never inside the repo');
  for (const brief of [
    workerBrief({ repo, taskId: 'task-1', handoverFile: file }),
    plannerBrief({ repo, taskId: 'task-1', planFile: '/s/plans/task-1.md', handoverFile: file }),
  ]) {
    assert.ok(brief.includes(file));
    assert.match(brief, /welcome back/);
    assert.match(brief, /never copy it into the\s+worktree or commit it/);
  }
  assert.ok(!workerBrief({ repo, taskId: 'task-1' }).includes('prepare to clear'), 'no path, no section');
});
