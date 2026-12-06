import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  CLEAR_TIMEOUT_MS,
  clearedHandover,
  FAILED_SHOW_MS,
  handoverRequest,
  handoverView,
  handoverWire,
  HANDOVER_WIDEST,
  HANDOVER_WORDS,
  NO_GRANT,
  NOTE_TIMEOUT_MS,
  noteBoxed,
  RESUME_SHOW_MS,
  resumedHandover,
  resumeMessage,
  SETTLE_GRACE_MS,
  startHandover,
  stepHandover,
} from '../web/handover-phase.js';

const dir = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => fs.readFileSync(path.join(dir, '..', p), 'utf8');

const T0 = Date.parse('2026-12-06T10:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const FILE = '/s/handovers/foreman-alpha/2026-12-06T10-00-00-000Z.md';
const row = (over = {}) => ({
  id: 'sess-a',
  paneId: '%7',
  tmuxSession: 'foreman-alpha',
  interactive: true,
  status: 'idle',
  prompt: null,
  question: null,
  plan: null,
  dialog: null,
  queued: [],
  ...over,
});
const fresh = (over = {}) => startHandover(row(), { file: FILE, now: T0, ...over });

test('the request names the file, asks for the Write tool, and is one line', () => {
  const text = handoverRequest(FILE);
  assert.ok(text.includes(FILE));
  assert.match(text, /Write tool/);
  assert.ok(!text.includes('\n'), 'one line, so the composer never folds it into a paste');
});

test('the resume line points at the file and carries nothing of the note', () => {
  const line = resumeMessage(FILE);
  assert.ok(line.includes(FILE));
  assert.ok(!line.includes('\n'));
  assert.ok(line.length < FILE.length + 80, 'one short line');
});

test('noteBoxed knows the box asking to create this note, and only that one', () => {
  // Shape from a real parse of the box (sandbox alpha, v2.1.337).
  const box = {
    title: 'Create file',
    subject: '../../../../s/handovers/foreman-alpha/2026-12-06T10-00-00-000Z.md',
    question: 'Do you want to create 2026-12-06T10-00-00-000Z.md?',
  };
  assert.equal(noteBoxed(row({ prompt: box }), FILE), true);
  // The question alone is enough — a narrow pane can cut the subject.
  assert.equal(noteBoxed(row({ prompt: { ...box, subject: '…' } }), FILE), true);
  assert.equal(noteBoxed(row({ prompt: { title: 'Bash command', subject: 'npm test', question: 'Do you want to proceed?' } }), FILE), false);
  assert.equal(noteBoxed(row(), FILE), false);
});

test('asking: a written file and a settled pane ask for clear, and nothing else does', () => {
  const rec = fresh();
  // A stale idle beat with no file yet: nothing.
  assert.equal(stepHandover(rec, row(), { now: T0 + 2000 }).act, null);
  // Written, but the turn is still running: wait.
  assert.equal(stepHandover(rec, row({ status: 'working' }), { noteBytes: 900, now: T0 + 21_000 }).act, null);
  // Settled with the file: clear.
  assert.deepEqual(stepHandover(rec, row(), { noteBytes: 900, now: T0 + 22_000 }).act, { type: 'clear' });
  // An empty file is no note.
  assert.equal(stepHandover(rec, row(), { noteBytes: 0, now: T0 + 22_000 }).act, null);
  // Something of ours still queued behind it is not settled.
  assert.equal(stepHandover(rec, row({ queued: [{ id: 'q' }] }), { noteBytes: 900, now: T0 + 22_000 }).act, null);
});

test('asking: our request still queued runs no clock and judges nothing', () => {
  const rec = fresh({ itemId: 'item-1' });
  assert.equal(rec.deliveredAt, null);
  const out = stepHandover(rec, row({ status: 'working', prompt: { kind: 'x' } }), {
    queuedIds: ['item-1'],
    now: T0 + NOTE_TIMEOUT_MS * 2,
  });
  assert.equal(out.rec.phase, 'asking');
  assert.equal(out.act, null);
  const after = stepHandover(rec, row({ status: 'working' }), { queuedIds: [], now: T0 + 50_000 }).rec;
  assert.equal(after.deliveredAt, T0 + 50_000);
  assert.equal(after.itemId, null);
});

for (const [box, value] of [
  ['prompt', { title: 'Bash command', question: 'Do you want to proceed?' }],
  ['question', { question: 'which?' }],
  ['plan', { options: [] }],
  ['dialog', 'model'],
]) {
  test(`asking: a ${box} box stops it, and says so`, () => {
    const out = stepHandover(fresh(), row({ status: 'needs-decision', [box]: value }), { now: T0 + 5000 });
    assert.equal(out.rec.phase, 'failed');
    assert.equal(out.act, null);
    assert.match(out.rec.error, /asking you something/);
  });
}

test('asking: the box asking to write the note itself stops it with the no-grant reason', () => {
  const box = { title: 'Create file', question: 'Do you want to create 2026-12-06T10-00-00-000Z.md?' };
  const out = stepHandover(fresh(), row({ status: 'needs-decision', prompt: box }), { now: T0 + 5000 });
  assert.equal(out.rec.phase, 'failed');
  assert.equal(out.rec.error, NO_GRANT);
  assert.match(NO_GRANT, /relaunch/);
});

test('asking: a box with the note already written still stops it — never /clear past a box', () => {
  const out = stepHandover(fresh(), row({ prompt: { title: 'Bash command' } }), { noteBytes: 900, now: T0 + 30_000 });
  assert.equal(out.rec.phase, 'failed');
});

test('asking: a turn that ends without a note fails only after the grace, never on a stale idle', () => {
  let rec = fresh();
  rec = stepHandover(rec, row({ status: 'working' }), { now: T0 + 2000 }).rec;
  assert.equal(rec.sawBusy, true);
  rec = stepHandover(rec, row(), { now: T0 + 10_000 }).rec;
  assert.equal(rec.phase, 'asking');
  assert.equal(rec.settledSince, T0 + 10_000);
  // A blip of working resets it (the spinner window reads idle while working).
  rec = stepHandover(rec, row({ status: 'working' }), { now: T0 + 12_000 }).rec;
  assert.equal(rec.settledSince, null);
  rec = stepHandover(rec, row(), { now: T0 + 14_000 }).rec;
  rec = stepHandover(rec, row(), { now: T0 + 14_000 + SETTLE_GRACE_MS - 1 }).rec;
  assert.equal(rec.phase, 'asking');
  const out = stepHandover(rec, row(), { now: T0 + 14_000 + SETTLE_GRACE_MS });
  assert.equal(out.rec.phase, 'failed');
  assert.match(out.rec.error, /without writing the note — nothing was cleared/);

  // Never witnessed working and no reply: idle forever is not "finished" — only the timeout ends it.
  let idle = fresh();
  for (let t = T0; t < T0 + 60_000; t += 2000) idle = stepHandover(idle, row(), { now: t }).rec;
  assert.equal(idle.phase, 'asking');
});

test('asking: a reply after the request is the other witness', () => {
  let rec = fresh();
  const msgs = [{ kind: 'assistant', ts: iso(T0 + 3000), text: 'I would rather not.' }];
  rec = stepHandover(rec, row(), { messages: msgs, now: T0 + 4000 }).rec;
  const out = stepHandover(rec, row(), { messages: msgs, now: T0 + 4000 + SETTLE_GRACE_MS });
  assert.equal(out.rec.phase, 'failed');
});

test('asking: times out after delivery', () => {
  const out = stepHandover(fresh(), row({ status: 'working' }), { now: T0 + NOTE_TIMEOUT_MS + 1 });
  assert.equal(out.rec.phase, 'failed');
  assert.match(out.rec.error, /Timed out/);
});

test('asking: a /clear typed elsewhere fails it; a pane-only id earning a real one does not', () => {
  const out = stepHandover(fresh(), row({ id: 'sess-b' }), { now: T0 + 2000 });
  assert.equal(out.rec.phase, 'failed');
  const born = startHandover(row({ id: 'pane-7' }), { file: FILE, now: T0 });
  const next = stepHandover(born, row({ id: 'sess-new', status: 'working' }), { now: T0 + 2000 }).rec;
  assert.equal(next.phase, 'asking');
  assert.equal(next.sessionId, 'sess-new');
});

test('the pane going away drops it', () => {
  assert.deepEqual(stepHandover(fresh(), null, { now: T0 }).act, { type: 'drop' });
});

test('clearing: a new id on the pane asks for resume; the old one waits, then times out', () => {
  const rec = clearedHandover(fresh(), { now: T0 + 30_000 });
  assert.equal(rec.clearedFrom, 'sess-a');
  assert.equal(stepHandover(rec, row(), { now: T0 + 31_000 }).act, null);
  assert.deepEqual(stepHandover(rec, row({ id: 'sess-fresh' }), { now: T0 + 32_000 }).act, { type: 'resume' });
  const late = stepHandover(rec, row(), { now: T0 + 30_000 + CLEAR_TIMEOUT_MS + 1 });
  assert.equal(late.rec.phase, 'failed');
  assert.match(late.rec.error, /note is at/);
  const queued = clearedHandover(fresh(), { now: T0, itemId: 'clr' });
  assert.equal(stepHandover(queued, row(), { queuedIds: ['clr'], now: T0 + CLEAR_TIMEOUT_MS * 3 }).rec.phase, 'clearing');
});

test('resuming: shows for a beat once delivered, then drops', () => {
  const rec = resumedHandover(clearedHandover(fresh(), { now: T0 }), { now: T0 + 1000 });
  assert.equal(stepHandover(rec, row({ id: 'n' }), { now: T0 + 1000 + RESUME_SHOW_MS - 1 }).act, null);
  assert.deepEqual(stepHandover(rec, row({ id: 'n' }), { now: T0 + 1000 + RESUME_SHOW_MS }).act, { type: 'drop' });
});

test('failed: stays up until it expires', () => {
  const failed = stepHandover(fresh(), row({ prompt: { k: 1 } }), { now: T0 }).rec;
  assert.equal(stepHandover(failed, row(), { now: T0 + 1000 }).act, null);
  assert.deepEqual(stepHandover(failed, row(), { now: T0 + FAILED_SHOW_MS + 1 }).act, { type: 'drop' });
});

test('stepHandover never mutates the record it was given', () => {
  const rec = Object.freeze(fresh());
  stepHandover(rec, row({ status: 'working' }), { now: T0 + 1000 });
  stepHandover(rec, row({ prompt: { k: 1 } }), { now: T0 + 1000 });
});

test('the view: words per phase, press is a cancel while running, idle needs a pane with no box', () => {
  const idle = handoverView(null, row());
  assert.equal(idle.word, HANDOVER_WORDS.idle);
  assert.equal(idle.disabled, false);
  assert.equal(handoverView(null, row({ question: { q: 1 } })).disabled, true);
  assert.equal(handoverView(null, row({ interactive: false })).disabled, true);
  assert.equal(handoverView(null, row({ status: 'working' })).disabled, false, 'a busy session queues the request');
  for (const phase of ['asking', 'clearing', 'resuming']) {
    const v = handoverView({ phase, file: '/f.md' }, row({ status: 'working' }));
    assert.equal(v.word, HANDOVER_WORDS[phase]);
    assert.equal(v.disabled, false);
  }
  const failed = handoverView({ phase: 'failed', error: 'Stopped: x.' }, row());
  assert.match(failed.title, /Stopped: x\. Press to try again\./);
  assert.deepEqual(handoverWire({ phase: 'asking', file: 'f', error: null, sawBusy: true }), { phase: 'asking', file: 'f', error: null });
});

test('the widest word is the one held in the box', () => {
  for (const w of Object.values(HANDOVER_WORDS)) assert.ok(w.length <= HANDOVER_WIDEST.length, w);
});

test('nothing in the module sends: no timer, no fetch, no DOM, no fs', () => {
  const src = read('web/handover-phase.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  for (const word of ['setTimeout', 'setInterval', 'fetch(', 'document', 'window', 'localStorage', 'node:fs']) {
    assert.ok(!src.includes(word), `handover-phase.js mentions ${word}`);
  }
});

test('the composer puts Handover immediately left of Clear, outside composerSig', () => {
  const app = read('web/app.js');
  const build = app.slice(app.indexOf('  function buildComposer(s) {'), app.indexOf('  function mountComposerGrips('));
  const handAt = build.indexOf('above.append(handoverBtn)');
  const clearAt = build.indexOf('above.append(clearBtn)');
  const stopAt = build.indexOf('above.append(stop)');
  assert.ok(handAt > 0 && clearAt > handAt && stopAt > clearAt, 'order is handover · clear · interrupt');
  const sig = app.slice(app.indexOf('  const composerSig = (s) =>'), app.indexOf('  let lastComposerSig = null;'));
  assert.ok(!/handover/i.test(sig), 'the handover phase must never join composerSig');
  // The browser never types /clear for a handover — the server's runner does, behind a saved note.
  const press = app.slice(app.indexOf('  async function pressHandover()'), app.indexOf('  /** The composer\'s Terminal button'));
  assert.ok(!/CLEAR_COMMAND|deliver\(/.test(press));
});

test('the widest word is read from data-widest, not spelled again in CSS', () => {
  const css = read('web/styles.css');
  assert.match(css, /\.composer-above > \.ghost-btn\.handover-btn::before \{ content: attr\(data-widest\); \}/);
  assert.ok(!css.includes(HANDOVER_WIDEST), 'the word lives in handover-phase.js only');
});
