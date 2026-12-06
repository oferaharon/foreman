import assert from 'node:assert/strict';
import test from 'node:test';
import { HandoverRunner } from '../server/handover.js';
import { DEFAULT_CLEAR_PREP } from '../web/clear-phase.js';
import { WELCOME_BACK } from '../web/handover-phase.js';

/* The runner with a fake `send` that records what would have been typed. */

const T0 = Date.parse('2026-12-06T10:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const row = (over = {}) => ({ id: 'sess-a', paneId: '%7', interactive: true, status: 'idle', queued: [], transcriptPath: '/t', ...over });

function rig({ queueOn = () => false } = {}) {
  const sent = [];
  const queue = new Map();
  let clock = T0;
  let messages = [];
  let seq = 0;
  const runner = new HandoverRunner({
    send: async (session, text) => {
      sent.push(text);
      if (!queueOn(text)) return { queued: false };
      const item = { id: `q${++seq}`, text };
      queue.set(session.paneId, [...(queue.get(session.paneId) || []), item]);
      return { queued: true, item };
    },
    queued: (paneId) => queue.get(paneId) || [],
    unqueue: (paneId, id) => queue.set(paneId, (queue.get(paneId) || []).filter((i) => i.id !== id)),
    readMessages: async () => messages,
    now: () => clock,
  });
  return { runner, sent, queue, at: (ms) => (clock = ms), say: (m) => (messages = m) };
}

test('one press: Clear\'s prep → /clear once answered → "welcome back"', async () => {
  const r = rig();
  await r.runner.start(row(), '  ');
  assert.deepEqual(r.sent, [DEFAULT_CLEAR_PREP], 'blank pref means Clear\'s default');
  r.at(T0 + 1000);
  await r.runner.tick([row()]);
  assert.equal(r.sent.length, 1, 'a stale idle beat is no answer');
  r.say([
    { kind: 'user', ts: iso(T0 + 200), text: DEFAULT_CLEAR_PREP },
    { kind: 'assistant', ts: iso(T0 + 3000), text: 'Ready.' },
  ]);
  r.at(T0 + 4000);
  await r.runner.tick([row()]);
  assert.deepEqual(r.sent.slice(1), ['/clear']);
  await r.runner.tick([row()]);
  assert.equal(r.sent.length, 2);
  r.at(T0 + 6000);
  await r.runner.tick([row({ id: 'sess-fresh' })]);
  assert.deepEqual(r.sent.slice(2), [WELCOME_BACK]);
  r.at(T0 + 60_000);
  await r.runner.tick([row({ id: 'sess-fresh' })]);
  assert.equal(r.runner.get('%7'), null);
});

test('the browser\'s own prep text is what goes', async () => {
  const r = rig();
  await r.runner.start(row(), 'wrap up, then I will clear');
  assert.deepEqual(r.sent, ['wrap up, then I will clear']);
});

test('a box stops it and /clear is never typed', async () => {
  const r = rig();
  await r.runner.start(row(), '');
  r.at(T0 + 2000);
  await r.runner.tick([row({ status: 'needs-decision', prompt: { title: 'Bash command' } })]);
  assert.equal(r.runner.get('%7').phase, 'failed');
  assert.ok(!r.sent.includes('/clear'));
});

test('cancel takes back a queued prep, and a queued /clear', async () => {
  const a = rig({ queueOn: (t) => t === DEFAULT_CLEAR_PREP });
  await a.runner.start(row({ status: 'working' }), '');
  assert.equal(a.queue.get('%7').length, 1);
  a.runner.cancel('%7');
  assert.equal(a.queue.get('%7').length, 0);

  const b = rig({ queueOn: (t) => t === '/clear' });
  await b.runner.start(row(), '');
  b.at(T0 + 2000);
  await b.runner.tick([row({ status: 'working' })]);
  b.at(T0 + 4000);
  await b.runner.tick([row()]);
  assert.equal(b.queue.get('%7').length, 1);
  b.runner.cancel('%7');
  assert.equal(b.queue.get('%7').length, 0);
});

test('a second press while one runs is refused; a box blocks a start; a failed one retries', async () => {
  const r = rig();
  await assert.rejects(r.runner.start(row({ question: { q: 1 } }), ''), (e) => e.status === 409);
  await r.runner.start(row(), '');
  await assert.rejects(r.runner.start(row(), ''), /already running/);
  await r.runner.tick([row({ prompt: { k: 1 } })]);
  await r.runner.start(row(), '');
  assert.equal(r.runner.get('%7').phase, 'asking');
});
