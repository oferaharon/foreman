import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  CLEAR_TIMEOUT_MS,
  extractNote,
  FAILED_SHOW_MS,
  handoverRequest,
  handoverView,
  handoverWire,
  HANDOVER_WIDEST,
  HANDOVER_WORDS,
  NOTE_TIMEOUT_MS,
  noteEnd,
  noteStart,
  RESUME_SHOW_MS,
  resumeMessage,
  SETTLE_GRACE_MS,
  startHandover,
  stepHandover,
  clearedHandover,
  resumedHandover,
} from '../web/handover-phase.js';

const dir = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => fs.readFileSync(path.join(dir, '..', p), 'utf8');

const T0 = Date.parse('2026-12-06T10:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const row = (over = {}) => ({
  id: 'sess-a',
  paneId: '%7',
  tmuxSession: 'alpha',
  interactive: true,
  status: 'idle',
  prompt: null,
  question: null,
  plan: null,
  dialog: null,
  queued: [],
  ...over,
});
const NONCE = 'a1b2c3';
const noteReply = (body, at = T0 + 20_000) => ({
  kind: 'assistant',
  ts: iso(at),
  text: `Here it is.\n\n${noteStart(NONCE)}\n${body}\n${noteEnd(NONCE)}`,
});
const fresh = (over = {}) => startHandover(row(), { nonce: NONCE, file: '/s/handovers/alpha/x.md', now: T0, ...over });

test('the request carries both markers and is one line', () => {
  const text = handoverRequest(NONCE);
  assert.ok(text.includes(noteStart(NONCE)) && text.includes(noteEnd(NONCE)));
  assert.ok(!text.includes('\n'), 'one line, so the composer never folds it into a paste');
  assert.ok(!/[<>]/.test(noteStart(NONCE) + noteEnd(NONCE)), 'no angle brackets — the transcript renders raw HTML');
  const resume = resumeMessage('/s/handovers/alpha/x.md', '# Note\nnext\n');
  assert.match(resume, /\/s\/handovers\/alpha\/x\.md/);
  assert.ok(resume.endsWith('# Note\nnext'), 'the note itself, trimmed — no Read of a folder that prompts');
});

test('extractNote reads only between this nonce, from assistant text after the request', () => {
  const msgs = [
    { kind: 'user', ts: iso(T0), text: handoverRequest(NONCE) },
    noteReply('## Doing\nthe thing'),
  ];
  assert.equal(extractNote(msgs, NONCE, T0), '## Doing\nthe thing');
  assert.equal(extractNote(msgs, 'ffffff', T0), null, 'another handover’s markers do not count');
  // The request itself (a user record) holds the markers inline — never a note.
  assert.equal(extractNote([msgs[0]], NONCE, T0), null);
  // A reply older than the request is somebody else's.
  assert.equal(extractNote([noteReply('old', T0 - 60_000)], NONCE, T0), null);
  // Empty between the markers is no note.
  assert.equal(extractNote([noteReply('   \n  ')], NONCE, T0), null);
  // Markers mentioned inline in narration are not lines.
  assert.equal(
    extractNote([{ kind: 'assistant', ts: iso(T0 + 1), text: `I will use ${noteStart(NONCE)} … ${noteEnd(NONCE)}` }], NONCE, T0),
    null,
  );
  // Split across two text blocks still reads whole; the last pair wins.
  const split = [
    { kind: 'assistant', ts: iso(T0 + 1), text: `${noteStart(NONCE)}\nfirst draft\n${noteEnd(NONCE)}` },
    { kind: 'assistant', ts: iso(T0 + 2), text: `${noteStart(NONCE)}\npart one` },
    { kind: 'tool_use', ts: iso(T0 + 3) },
    { kind: 'assistant', ts: iso(T0 + 4), text: `part two\n${noteEnd(NONCE)}` },
  ];
  assert.equal(extractNote(split, NONCE, T0), 'part one\npart two');
});

test('a note that is only half-written is not a note', () => {
  const half = [{ kind: 'assistant', ts: iso(T0 + 1), text: `${noteStart(NONCE)}\nstill going` }];
  assert.equal(extractNote(half, NONCE, T0), null);
});

test('asking: the note and a settled pane ask for save, and nothing else does', () => {
  const rec = fresh();
  // A stale idle beat with no reply yet: nothing.
  assert.equal(stepHandover(rec, row(), { now: T0 + 2000 }).act, null);
  // The note is there but the turn is still running: wait.
  const msgs = [noteReply('the note')];
  assert.equal(stepHandover(rec, row({ status: 'working' }), { messages: msgs, now: T0 + 21_000 }).act, null);
  // Settled with the note: save.
  const { act } = stepHandover(rec, row(), { messages: msgs, now: T0 + 22_000 });
  assert.deepEqual(act, { type: 'save', note: 'the note' });
  // Something of ours still queued behind it is not settled.
  assert.equal(stepHandover(rec, row({ queued: [{ id: 'q' }] }), { messages: msgs, now: T0 + 22_000 }).act, null);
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
  // Delivered: the clock starts at the beat it left the queue.
  const after = stepHandover(rec, row({ status: 'working' }), { queuedIds: [], now: T0 + 50_000 }).rec;
  assert.equal(after.deliveredAt, T0 + 50_000);
  assert.equal(after.itemId, null);
});

for (const [box, value] of [
  ['prompt', { kind: 'bash' }],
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

test('asking: a box with the note already written still stops it — never /clear past a box', () => {
  const out = stepHandover(fresh(), row({ prompt: { kind: 'bash' } }), { messages: [noteReply('n')], now: T0 + 30_000 });
  assert.equal(out.rec.phase, 'failed');
});

test('asking: a turn that ends without a note fails only after the grace, never on a stale idle', () => {
  let rec = fresh();
  // Seen working.
  rec = stepHandover(rec, row({ status: 'working' }), { now: T0 + 2000 }).rec;
  assert.equal(rec.sawBusy, true);
  // First settled beat: starts the grace.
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
  assert.match(out.rec.error, /without writing a note — nothing was cleared/);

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
  const born = startHandover(row({ id: 'pane-7' }), { nonce: NONCE, file: 'f', now: T0 });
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
  assert.match(late.rec.error, /note is saved at/);
  // A queued /clear runs no clock.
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
  assert.deepEqual(handoverWire({ phase: 'asking', file: 'f', error: null, nonce: 'n' }), { phase: 'asking', file: 'f', error: null });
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
