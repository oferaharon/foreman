import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { HandoverRunner, notePath, safeSegment, HANDOVERS_DIR } from '../server/handover.js';
import { noteEnd, noteStart, resumeMessage, SETTLE_GRACE_MS } from '../web/handover-phase.js';

/*
 * The runner against a real temp state dir — the note is a real file, because "never /clear
 * without a written note" is a claim about the disk — and a fake `send` that records what
 * would have been typed.
 */

const T0 = Date.parse('2026-12-06T10:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const row = (over = {}) => ({
  id: 'sess-a',
  paneId: '%7',
  tmuxSession: 'foreman-alpha',
  interactive: true,
  status: 'idle',
  queued: [],
  transcriptPath: '/t.jsonl',
  ...over,
});

function rig({ queueOn = () => false } = {}) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'foreman-handover-'));
  const sent = [];
  const queue = new Map(); // paneId -> items
  let clock = T0;
  let messages = [];
  let changes = 0;
  let seq = 0;
  const runner = new HandoverRunner({
    stateDir,
    send: async (session, text) => {
      sent.push(text);
      if (queueOn(text)) {
        const item = { id: `q${++seq}`, text };
        queue.set(session.paneId, [...(queue.get(session.paneId) || []), item]);
        return { queued: true, item };
      }
      return { queued: false };
    },
    queued: (paneId) => queue.get(paneId) || [],
    unqueue: (paneId, id) => queue.set(paneId, (queue.get(paneId) || []).filter((i) => i.id !== id)),
    readMessages: async () => messages,
    onChange: () => changes++,
    now: () => clock,
  });
  return {
    runner,
    stateDir,
    sent,
    queue,
    get changes() {
      return changes;
    },
    at: (ms) => (clock = ms),
    say: (m) => (messages = m),
    cleanup: () => fs.rmSync(stateDir, { recursive: true, force: true }),
  };
}

const nonceOf = (text) => /=== HANDOVER ([0-9a-f]+) ===/.exec(text)[1];

test('one press: request → note saved → /clear → resume message, in that order', async () => {
  const r = rig();
  try {
    await r.runner.start(row());
    assert.equal(r.sent.length, 1);
    const nonce = nonceOf(r.sent[0]);
    const rec = r.runner.get('%7');
    assert.equal(rec.phase, 'asking');
    assert.ok(rec.file.startsWith(path.join(r.stateDir, HANDOVERS_DIR, 'foreman-alpha') + path.sep));
    assert.ok(rec.file.endsWith('.md'));

    // Working, no note: nothing typed.
    r.at(T0 + 4000);
    await r.runner.tick([row({ status: 'working' })]);
    assert.equal(r.sent.length, 1);

    // Note written and the turn over.
    r.say([{ kind: 'assistant', ts: iso(T0 + 9000), text: `${noteStart(nonce)}\n# Note\nnext: ship\n${noteEnd(nonce)}` }]);
    r.at(T0 + 10_000);
    await r.runner.tick([row()]);
    assert.equal(fs.readFileSync(rec.file, 'utf8'), '# Note\nnext: ship\n');
    assert.deepEqual(r.sent.slice(1), ['/clear']);
    assert.equal(r.runner.get('%7').phase, 'clearing');

    // Same id: still waiting. New id: resume.
    r.at(T0 + 11_000);
    await r.runner.tick([row()]);
    assert.equal(r.sent.length, 2);
    r.at(T0 + 12_000);
    await r.runner.tick([row({ id: 'sess-fresh' })]);
    assert.deepEqual(r.sent.slice(2), [resumeMessage(rec.file, '# Note\nnext: ship\n')]);
    assert.match(r.sent[2], /next: ship$/);
    assert.equal(r.runner.get('%7').phase, 'resuming');

    r.at(T0 + 60_000);
    await r.runner.tick([row({ id: 'sess-fresh' })]);
    assert.equal(r.runner.get('%7'), null);
    assert.ok(r.changes >= 4);
  } finally {
    r.cleanup();
  }
});

test('no note after the turn: fails, and /clear is never typed', async () => {
  const r = rig();
  try {
    await r.runner.start(row());
    r.at(T0 + 2000);
    await r.runner.tick([row({ status: 'working' })]);
    r.say([{ kind: 'assistant', ts: iso(T0 + 3000), text: 'Sure, here is a summary (no markers).' }]);
    r.at(T0 + 5000);
    await r.runner.tick([row()]);
    r.at(T0 + 5000 + SETTLE_GRACE_MS);
    await r.runner.tick([row()]);
    assert.equal(r.runner.get('%7').phase, 'failed');
    assert.ok(!r.sent.includes('/clear'));
    assert.ok(!fs.existsSync(path.join(r.stateDir, HANDOVERS_DIR)), 'nothing written');
  } finally {
    r.cleanup();
  }
});

test('a note file that cannot be written means no /clear', async () => {
  const r = rig();
  try {
    await r.runner.start(row());
    const nonce = nonceOf(r.sent[0]);
    // A file where the session's folder should be: mkdir fails.
    fs.mkdirSync(path.join(r.stateDir, HANDOVERS_DIR), { recursive: true });
    fs.writeFileSync(path.join(r.stateDir, HANDOVERS_DIR, 'foreman-alpha'), 'in the way');
    r.say([{ kind: 'assistant', ts: iso(T0 + 1000), text: `${noteStart(nonce)}\nn\n${noteEnd(nonce)}` }]);
    r.at(T0 + 2000);
    await r.runner.tick([row()]);
    const rec = r.runner.get('%7');
    assert.equal(rec.phase, 'failed');
    assert.match(rec.error, /Could not save the note .* nothing was cleared/);
    assert.ok(!r.sent.includes('/clear'));
  } finally {
    r.cleanup();
  }
});

test('cancel while the request is queued takes it back out of the queue', async () => {
  const r = rig({ queueOn: (t) => t.startsWith('Handover') });
  try {
    await r.runner.start(row({ status: 'working' }));
    assert.equal(r.queue.get('%7').length, 1);
    assert.equal(r.runner.cancel('%7'), true);
    assert.equal(r.queue.get('%7').length, 0);
    assert.equal(r.runner.get('%7'), null);
  } finally {
    r.cleanup();
  }
});

test('cancel while /clear is queued takes the /clear back', async () => {
  const r = rig({ queueOn: (t) => t === '/clear' });
  try {
    await r.runner.start(row());
    const nonce = nonceOf(r.sent[0]);
    r.say([{ kind: 'assistant', ts: iso(T0 + 1000), text: `${noteStart(nonce)}\nn\n${noteEnd(nonce)}` }]);
    r.at(T0 + 2000);
    await r.runner.tick([row()]);
    assert.equal(r.queue.get('%7').length, 1);
    r.runner.cancel('%7');
    assert.equal(r.queue.get('%7').length, 0);
  } finally {
    r.cleanup();
  }
});

test('a second press while one runs is refused; a press on a failed one retries', async () => {
  const r = rig();
  try {
    await r.runner.start(row());
    await assert.rejects(r.runner.start(row()), /already running/);
    r.at(T0 + 1000);
    await r.runner.tick([row({ prompt: { kind: 'bash' } })]);
    assert.equal(r.runner.get('%7').phase, 'failed');
    await r.runner.start(row());
    assert.equal(r.runner.get('%7').phase, 'asking');
    assert.equal(r.sent.length, 2);
  } finally {
    r.cleanup();
  }
});

test('a session showing a box cannot start one', async () => {
  const r = rig();
  try {
    await assert.rejects(r.runner.start(row({ question: { q: 1 } })), (err) => err.status === 409);
    assert.equal(r.sent.length, 0);
  } finally {
    r.cleanup();
  }
});

test('paths: one segment per session name, sortable stamp, under the state dir', () => {
  assert.equal(safeSegment('foreman-alpha'), 'foreman-alpha');
  assert.equal(safeSegment('../../etc'), 'etc');
  assert.equal(safeSegment('a b/c'), 'a-b-c');
  assert.equal(safeSegment(''), 'session');
  assert.equal(notePath('/s', 'x', T0), path.join('/s', 'handovers', 'x', '2026-12-06T10-00-00-000Z.md'));
});
