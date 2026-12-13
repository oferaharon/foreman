import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { eventCounts, eventOutcome, eventType } from '../web/handover-events-view.js';
import { countRows, handoverEventsReply, pairHandoverEvents, readHandoverEvents } from '../server/handover-events.js';

const base = (session, sessionId, contextPct, ts, extra = {}) => ({
  ts,
  session,
  sessionId,
  role: 'worker',
  repo: 'alpha',
  task: 'fix-tests',
  model: 'opus',
  contextPct,
  ...extra,
});

test('fired → cleared → resumed is one done row with before and after', () => {
  const rows = pairHandoverEvents([
    base('foreman-alpha-a', 's1', 81, '2026-12-08T10:00:00Z', { event: 'armed', pct: 81 }),
    base('foreman-alpha-a', 's1', 82, '2026-12-08T10:01:00Z', { event: 'fired', waitedSeconds: 60 }),
    base('foreman-alpha-a', 's2', null, '2026-12-08T10:02:00Z', { event: 'cleared', trigger: 'auto', seconds: 60 }),
    base('foreman-alpha-a', 's2', 9, '2026-12-08T10:03:00Z', { event: 'resumed', trigger: 'auto', seconds: 120 }),
  ]);
  assert.equal(rows.length, 1);
  assert.deepEqual(
    { trigger: rows[0].trigger, before: rows[0].beforePct, after: rows[0].afterPct, outcome: rows[0].outcome, ts: rows[0].ts },
    { trigger: 'auto', before: 82, after: 9, outcome: 'done', ts: '2026-12-08T10:01:00Z' },
  );
  assert.equal(rows[0].newSessionId, 's2');
});

test('manual, failed, compacted-first and a start failure each pair as their own rows, newest first', () => {
  const rows = pairHandoverEvents([
    base('foreman-beta', 'b1', 50, '2026-12-08T09:00:00Z', { event: 'manual', role: 'lead' }),
    base('foreman-beta', 'b1', 50, '2026-12-08T09:01:00Z', { event: 'failed', trigger: 'manual', reason: 'stopped' }),
    base('foreman-gamma', 'g1', 85, '2026-12-08T09:02:00Z', { event: 'failed', trigger: 'auto', reason: 'pane busy' }),
    base('foreman-alpha-a', 'a1', 12, '2026-12-08T09:03:00Z', { event: 'compacted-first', pct: 12, peakPct: 88, armedSeconds: 40 }),
  ]);
  assert.deepEqual(
    rows.map((r) => [r.session, r.trigger, r.outcome, r.reason, r.beforePct, r.afterPct]),
    [
      ['foreman-alpha-a', null, 'compacted', null, 88, 12],
      ['foreman-gamma', 'auto', 'failed', 'pane busy', 85, null],
      ['foreman-beta', 'manual', 'failed', 'stopped', 50, null],
    ],
  );
  assert.deepEqual(countRows(rows), { handovers: 2, done: 0, failed: 2, compactions: 1, pending: 0, unknown: 0 });
});

test('a compaction is its own type with no trigger, once per uuid, and takes its After from the line that follows', () => {
  const ev = (event, extra) => base('foreman-alpha-a', 'a1', 91, '2026-12-13T09:00:00Z', { event, ...extra });
  const rows = pairHandoverEvents([
    ev('fired'),
    ev('compaction', { uuid: 'u1', off: true }),
    ev('compaction', { uuid: 'u1', off: true }),
    ev('compaction-after', { uuid: 'u1', contextPct: 6, pct: 6 }),
    ev('compaction', { uuid: 'u2', contextPct: null }),
    ev('compaction-after', { uuid: 'nobody', pct: 3 }),
    ev('resumed', { contextPct: 9 }),
  ]);
  assert.deepEqual(
    rows.map((r) => [r.type, r.trigger, r.outcome, r.beforePct, r.afterPct, r.off === true]),
    [
      ['compaction', null, 'compacted', null, null, false],
      ['compaction', null, 'compacted', 91, 6, true],
      // The handover around them still pairs.
      ['handover', 'auto', 'done', 91, 9, false],
    ],
  );
  assert.deepEqual(countRows(rows), { handovers: 1, done: 1, failed: 0, compactions: 2, pending: 0, unknown: 0 });
});

test('the words: type, an old line, handover off or on, and the count line', () => {
  const old = (extra) => pairHandoverEvents([base('foreman-alpha-a', 'a1', 12, '2026-12-08T09:03:00Z', { event: 'compacted-first', pct: 12, peakPct: 88, ...extra })])[0];
  assert.equal(eventType(old()), 'Compaction');
  assert.equal(old().trigger, null);
  assert.deepEqual(eventOutcome(old({ off: true })), ['Claude compacted (handover was off)', 'is-compacted']);
  assert.equal(eventOutcome(old())[0], 'Claude compacted before a pause');
  assert.equal(eventOutcome(old({ afterFailure: true }))[0], 'Claude compacted after a failed handover');
  assert.equal(eventOutcome({ type: 'compaction', during: true })[0], 'Claude compacted during a handover');
  assert.equal(eventType({ type: 'handover' }), 'Handover');
  assert.deepEqual(eventOutcome({ type: 'handover', outcome: 'done' }), ['done', 'is-done']);
  assert.equal(eventCounts({ handovers: 14, done: 13, failed: 1, compactions: 9 }), '14 handovers · 13 done · 1 failed · 9 compactions');
  assert.equal(eventCounts({ handovers: 1, done: 0, pending: 1, compactions: 1 }), '1 handover · 0 done · 0 failed · 1 in progress · 1 compaction');
});

test('a second start on the same session marks the first unknown; the last open one is pending', () => {
  const rows = pairHandoverEvents([
    base('foreman-alpha-a', 'a1', 80, '2026-12-08T09:00:00Z', { event: 'fired' }),
    base('foreman-alpha-a', 'a2', 81, '2026-12-08T09:30:00Z', { event: 'manual' }),
    // Another session interleaved does not touch either.
    base('foreman-beta', 'b1', 3, '2026-12-08T09:31:00Z', { event: 'resumed', trigger: 'auto' }),
  ]);
  assert.deepEqual(rows.map((r) => r.outcome), ['pending', 'unknown']);
});

test('the answer is a whitelist: nothing an event carries beyond the known fields reaches a row', () => {
  const [row] = pairHandoverEvents([
    base('foreman-alpha-a', 'a1', 80, '2026-12-08T09:00:00Z', { event: 'fired', text: 'secret message', model: 'x' }),
  ]);
  assert.equal(JSON.stringify(row).includes('secret'), false);
  assert.equal('model' in row, false);
});

test('a missing file is an empty list; malformed lines are skipped; the newest events are kept', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'handover-events-'));
  try {
    const file = path.join(dir, 'handover-events.jsonl');
    assert.deepEqual(handoverEventsReply(file), {
      rows: [],
      counts: { handovers: 0, done: 0, failed: 0, compactions: 0, pending: 0, unknown: 0 },
      events: 0,
    });

    const lines = [
      JSON.stringify(base('foreman-alpha-a', 'a1', 80, '2026-12-08T09:00:00Z', { event: 'fired' })),
      '{not json',
      '[1,2]',
      '',
      JSON.stringify(base('foreman-alpha-a', 'a2', 7, '2026-12-08T09:05:00Z', { event: 'resumed' })),
    ];
    fs.writeFileSync(file, `${lines.join('\n')}\n{"torn":`);
    const out = handoverEventsReply(file);
    assert.equal(out.events, 2);
    assert.equal(out.rows.length, 1);
    assert.equal(out.rows[0].outcome, 'done');
    assert.equal(out.counts.done, 1);

    assert.equal(readHandoverEvents(file, { limit: 1 })[0].event, 'resumed');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
