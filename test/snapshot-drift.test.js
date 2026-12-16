import assert from 'node:assert/strict';
import test from 'node:test';

import { ASLEEP_SKIP } from '../server/snapshot.js';
import { asleepNote, driftRows, restorePlan, snapshotPrimary, stepWord } from '../web/snapshot-drift.js';

/*
 * The snapshot box's drift lists, run in plain Node. The shapes are the ones the box really
 * has in hand: `drift` is `snapshot.drift()`'s `{missing, extra}` (tmux names), `saved` is
 * `GET /api/snapshot`'s `sessions` (`benchEntries` rows) and `live` is the roster.
 *
 * Only sandbox project names appear here (`alpha`, `beta`, `gamma`).
 */

const saved = [
  { folder: '/work/alpha', slug: 'main', tmuxSession: 'cc-alpha-main' },
  { folder: '/work/beta', slug: 'main', tmuxSession: 'cc-beta-main' },
];
const live = [
  { id: 's1', tmuxSession: 'cc-alpha-main', paneCwd: '/work/alpha', cwd: '/work/alpha' },
  { id: 's2', tmuxSession: 'cc-gamma-master', paneCwd: '/work/gamma', cwd: '/work/gamma/src' },
];

test('each side is named, with the folder from the right source', () => {
  const rows = driftRows({ missing: ['cc-beta-main'], extra: ['cc-gamma-master'] }, { saved, live });
  assert.deepEqual(rows, {
    extra: [{ name: 'cc-gamma-master', folder: '/work/gamma' }],
    missing: [{ name: 'cc-beta-main', folder: '/work/beta' }],
  });
});

test('a running row is placed by paneCwd, the field a save records, before the transcript cwd', () => {
  const rows = driftRows({ extra: ['cc-gamma-master'] }, { live });
  assert.equal(rows.extra[0].folder, '/work/gamma');
  const noPane = driftRows({ extra: ['x'] }, { live: [{ tmuxSession: 'x', cwd: '/work/beta' }] });
  assert.equal(noPane.extra[0].folder, '/work/beta');
});

test('a name found in neither source keeps its row, with no folder', () => {
  // Dropping it would make the list disagree with the count drawn above it.
  const rows = driftRows({ missing: ['cc-gone'], extra: ['cc-new'] }, { saved, live });
  assert.deepEqual(rows.missing, [{ name: 'cc-gone', folder: null }]);
  assert.deepEqual(rows.extra, [{ name: 'cc-new', folder: null }]);
});

test('a saved name is not looked up in the roster, nor a running one in the saved list', () => {
  // `cc-alpha-main` is in both sources; only its own side's folder may be used.
  const rows = driftRows(
    { missing: ['cc-alpha-main'], extra: ['cc-alpha-main'] },
    {
      saved: [{ tmuxSession: 'cc-alpha-main', folder: '/saved/alpha' }],
      live: [{ tmuxSession: 'cc-alpha-main', paneCwd: '/live/alpha' }],
    },
  );
  assert.equal(rows.missing[0].folder, '/saved/alpha');
  assert.equal(rows.extra[0].folder, '/live/alpha');
});

test('order is the server’s, and junk is ignored rather than drawn', () => {
  const rows = driftRows({ missing: ['b', '', null, 'a'], extra: 'nope' }, { saved: [null, {}], live: undefined });
  assert.deepEqual(rows.missing.map((r) => r.name), ['b', 'a']);
  assert.deepEqual(rows.extra, []);
});

test('no drift, or no drift object at all, is two empty lists', () => {
  assert.deepEqual(driftRows({ missing: [], extra: [] }), { extra: [], missing: [] });
  assert.deepEqual(driftRows(undefined), { extra: [], missing: [] });
});

/* ---- which bench button is primary ---- */

const two = [{ tmuxSession: 'cc-alpha-main' }, { tmuxSession: 'cc-beta-main' }];
const box = (over) => ({ savedAt: 1, sessions: two, live: ['cc-alpha-main', 'cc-beta-main'], drift: { missing: [], extra: [] }, ...over });

test('nothing saved yet: save is primary, restore has nothing to offer', () => {
  assert.equal(snapshotPrimary({ savedAt: null, sessions: [], live: ['cc-alpha-main'], drift: { missing: [], extra: [] } }), 'save');
  assert.equal(snapshotPrimary({ savedAt: null, sessions: [], live: [] }), 'save');
});

test('saved and matching: neither is primary', () => {
  assert.equal(snapshotPrimary(box()), null);
});

test('running sessions the save lacks: save is primary', () => {
  assert.equal(
    snapshotPrimary(box({ live: ['cc-alpha-main', 'cc-beta-main', 'cc-gamma-master'], drift: { missing: [], extra: ['cc-gamma-master'] } })),
    'save',
  );
});

test('a saved session not running: restore is primary, even with extra drift beside it', () => {
  assert.equal(snapshotPrimary(box({ live: ['cc-alpha-main'], drift: { missing: ['cc-beta-main'], extra: [] } })), 'restore');
  assert.equal(
    snapshotPrimary(box({ live: ['cc-alpha-main', 'cc-gamma-master'], drift: { missing: ['cc-beta-main'], extra: ['cc-gamma-master'] } })),
    'restore',
  );
});

test('nothing running after a reboot: restore, never save — a save there would record an empty bench', () => {
  assert.equal(snapshotPrimary(box({ live: [], drift: { missing: ['cc-alpha-main', 'cc-beta-main'], extra: [] } })), 'restore');
  // Saved entries with no recorded name can't show up as missing; an empty roster still decides it.
  assert.equal(snapshotPrimary(box({ sessions: [{ tmuxSession: null }], live: [], drift: { missing: [], extra: [] } })), 'restore');
});

test('a save holding no sessions never makes restore primary', () => {
  assert.equal(snapshotPrimary(box({ sessions: [], live: [] })), null);
  assert.equal(snapshotPrimary(box({ sessions: [], live: ['cc-gamma-master'], drift: { missing: [], extra: ['cc-gamma-master'] } })), 'save');
});

test('a malformed answer is read as nothing saved', () => {
  assert.equal(snapshotPrimary(undefined), 'save');
  assert.equal(snapshotPrimary({ savedAt: 1, sessions: 'nope', live: null, drift: null }), null);
});

/* ---- the `restore…` view: what a press would really do ---- */

test('a sleeper is not offered as a session to start', () => {
  const entries = [...saved, { folder: '/work/gamma', slug: 'master', tmuxSession: 'cc-gamma-master' }];
  const plan = restorePlan(entries, { live: ['cc-alpha-main'], asleep: [{ name: 'cc-beta-main' }] });
  assert.deepEqual(plan.rows.map((r) => r.state), ['live', 'asleep', 'start']);
  assert.equal(plan.start, 1);
  assert.equal(plan.asleep, 1);
});

test('after a reboot with the whole bench asleep or up, there is nothing to start', () => {
  const plan = restorePlan(saved, { live: ['cc-alpha-main'], asleep: [{ name: 'cc-beta-main' }] });
  assert.equal(plan.start, 0);
});

test('running beats asleep, the server’s own precedence, and an unnamed entry is started', () => {
  const plan = restorePlan([saved[0], { folder: '/work/beta', tmuxSession: null }], {
    live: ['cc-alpha-main'],
    asleep: [{ name: 'cc-alpha-main' }, { name: null }, null],
  });
  assert.deepEqual(plan.rows.map((r) => r.state), ['live', 'start']);
  assert.deepEqual(restorePlan(undefined, { live: null, asleep: null }), { rows: [], start: 0, asleep: 0 });
});

test('the sleepers’ line: silent at none, and names the toggle only while it hides them', () => {
  assert.equal(asleepNote(0, true), '');
  assert.match(asleepNote(1), /^1 is asleep/);
  assert.match(asleepNote(27), /^27 are asleep/);
  assert.doesNotMatch(asleepNote(27), /hiding/);
  assert.match(asleepNote(27, true), /hiding sleeping sessions/);
});

test('a skipped step says which skip it was', () => {
  assert.equal(stepWord({ state: 'skipped', reason: ASLEEP_SKIP }), 'asleep');
  assert.equal(stepWord({ state: 'skipped' }), 'already running');
  assert.equal(stepWord({ state: 'started' }), 'started');
  assert.equal(stepWord({ state: 'failed', error: 'x' }), 'failed');
});
