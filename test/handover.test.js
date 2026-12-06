import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { HandoverRunner, notePath, safeSegment } from '../server/handover.js';
import { handoversDir } from '../server/team.js';
import { NO_GRANT, resumeMessage, SETTLE_GRACE_MS } from '../web/handover-phase.js';

/*
 * The runner against a real temp state dir — "never /clear without a written note" is a
 * claim about the disk, so the note is a real file the test writes the way the session
 * would — and a fake `send` that records what would have been typed.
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

test('one press: request naming the file → note written → /clear → one short resume line', async () => {
  const r = rig();
  try {
    await r.runner.start(row());
    const rec = r.runner.get('%7');
    assert.equal(rec.phase, 'asking');
    assert.ok(rec.file.startsWith(path.join(handoversDir(r.stateDir), 'foreman-alpha') + path.sep));
    assert.ok(fs.statSync(path.dirname(rec.file)).isDirectory(), 'the folder exists before the request goes');
    assert.equal(r.sent.length, 1);
    assert.ok(r.sent[0].includes(rec.file), 'the request names the file');

    // Working, no file: nothing typed.
    r.at(T0 + 4000);
    await r.runner.tick([row({ status: 'working' })]);
    assert.equal(r.sent.length, 1);

    // Written mid-turn: still nothing until the turn is over.
    fs.writeFileSync(rec.file, '# Note\nnext: ship\n');
    r.at(T0 + 6000);
    await r.runner.tick([row({ status: 'working' })]);
    assert.equal(r.sent.length, 1);

    r.at(T0 + 10_000);
    await r.runner.tick([row()]);
    assert.deepEqual(r.sent.slice(1), ['/clear']);
    assert.equal(r.runner.get('%7').phase, 'clearing');

    // Same id: still waiting. New id: resume.
    r.at(T0 + 11_000);
    await r.runner.tick([row()]);
    assert.equal(r.sent.length, 2);
    r.at(T0 + 12_000);
    await r.runner.tick([row({ id: 'sess-fresh' })]);
    assert.deepEqual(r.sent.slice(2), [resumeMessage(rec.file)]);
    assert.ok(!r.sent[2].includes('next: ship'), 'never the note itself');
    assert.equal(r.runner.get('%7').phase, 'resuming');

    r.at(T0 + 60_000);
    await r.runner.tick([row({ id: 'sess-fresh' })]);
    assert.equal(r.runner.get('%7'), null);
    assert.ok(r.changes >= 4);
    assert.equal(fs.readFileSync(rec.file, 'utf8'), '# Note\nnext: ship\n', 'the panel never touches the note');
  } finally {
    r.cleanup();
  }
});

test('no file after the turn: fails, and /clear is never typed', async () => {
  const r = rig();
  try {
    await r.runner.start(row());
    r.at(T0 + 2000);
    await r.runner.tick([row({ status: 'working' })]);
    r.say([{ kind: 'assistant', ts: iso(T0 + 3000), text: 'Here is a summary instead of a file.' }]);
    r.at(T0 + 5000);
    await r.runner.tick([row()]);
    r.at(T0 + 5000 + SETTLE_GRACE_MS);
    await r.runner.tick([row()]);
    assert.equal(r.runner.get('%7').phase, 'failed');
    assert.ok(!r.sent.includes('/clear'));
  } finally {
    r.cleanup();
  }
});

test('an empty file is no note: no /clear', async () => {
  const r = rig();
  try {
    await r.runner.start(row());
    const { file } = r.runner.get('%7');
    fs.writeFileSync(file, '');
    r.at(T0 + 2000);
    await r.runner.tick([row({ status: 'working' })]);
    for (let t = T0 + 4000; t <= T0 + 4000 + SETTLE_GRACE_MS; t += 2000) {
      r.at(t);
      await r.runner.tick([row()]);
    }
    assert.equal(r.runner.get('%7').phase, 'failed');
    assert.ok(!r.sent.includes('/clear'));
  } finally {
    r.cleanup();
  }
});

test('a session with no grant stops on its own note box, with the reason, and nothing is answered', async () => {
  const r = rig();
  try {
    await r.runner.start(row());
    const name = path.basename(r.runner.get('%7').file);
    r.at(T0 + 3000);
    await r.runner.tick([
      row({ status: 'needs-decision', prompt: { title: 'Create file', question: `Do you want to create ${name}?` } }),
    ]);
    const rec = r.runner.get('%7');
    assert.equal(rec.phase, 'failed');
    assert.equal(rec.error, NO_GRANT);
    assert.equal(r.sent.length, 1, 'nothing typed into the box');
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
    fs.writeFileSync(r.runner.get('%7').file, 'n\n');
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
    await r.runner.tick([row({ prompt: { title: 'Bash command' } })]);
    assert.equal(r.runner.get('%7').phase, 'failed');
    r.at(T0 + 2000);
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

test('paths: one segment per session name, sortable stamp, under the handover folder', () => {
  assert.equal(safeSegment('foreman-alpha'), 'foreman-alpha');
  assert.equal(safeSegment('../../etc'), 'etc');
  assert.equal(safeSegment('a b/c'), 'a-b-c');
  assert.equal(safeSegment(''), 'session');
  assert.equal(notePath('/s', 'x', T0), path.join('/s', 'handovers', 'x', '2026-12-06T10-00-00-000Z.md'));
});
