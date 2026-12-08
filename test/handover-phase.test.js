import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEFAULT_CLEAR_PREP } from '../web/clear-phase.js';
import {
  CLEAR_TIMEOUT_MS,
  clearedHandover,
  FAILED_SHOW_MS,
  handoverView,
  handoverWire,
  HANDOVER_WIDEST,
  HANDOVER_WORDS,
  PREP_TIMEOUT_MS,
  RESUME_SHOW_MS,
  resumedHandover,
  startHandover,
  stepHandover,
} from '../web/handover-phase.js';

const dir = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => fs.readFileSync(path.join(dir, '..', p), 'utf8');

const T0 = Date.parse('2026-12-06T10:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const row = (over = {}) => ({
  id: 'sess-a',
  paneId: '%7',
  interactive: true,
  status: 'idle',
  prompt: null,
  question: null,
  plan: null,
  dialog: null,
  queued: [],
  ...over,
});
const fresh = (over = {}) => startHandover(row(), { text: DEFAULT_CLEAR_PREP, now: T0, ...over });
const answered = [
  { kind: 'user', ts: iso(T0 + 500), text: DEFAULT_CLEAR_PREP },
  { kind: 'assistant', ts: iso(T0 + 4000), text: 'Ready — handover is in notes.md.' },
];

test('asking: /clear only once the prep is answered and the pane settled — Clear\'s own readiness', () => {
  const rec = fresh();
  // The stale idle beat right after the send: no witness yet.
  assert.equal(stepHandover(rec, row(), { now: T0 + 1000 }).act, null);
  // Answered, but still working.
  assert.equal(stepHandover(rec, row({ status: 'working' }), { messages: answered, now: T0 + 5000 }).act, null);
  // Answered and settled.
  assert.deepEqual(stepHandover(rec, row(), { messages: answered, now: T0 + 6000 }).act, { type: 'clear' });
  // Seen working, then settled, is the other witness.
  const busy = stepHandover(rec, row({ status: 'working' }), { now: T0 + 2000 }).rec;
  assert.deepEqual(stepHandover(busy, row(), { now: T0 + 8000 }).act, { type: 'clear' });
  // Something still queued is not settled.
  assert.equal(stepHandover(rec, row({ queued: [{ id: 'q' }] }), { messages: answered, now: T0 + 6000 }).act, null);
  // A reply to some earlier message is not an answer to this one.
  const old = [{ kind: 'user', ts: iso(T0 - 60_000), text: DEFAULT_CLEAR_PREP }, answered[1]];
  assert.equal(stepHandover(rec, row(), { messages: old, now: T0 + 6000 }).act, null);
});

test('asking: the prep still queued runs no clock and judges nothing', () => {
  const rec = fresh({ itemId: 'item-1' });
  const out = stepHandover(rec, row({ status: 'working', prompt: { k: 1 } }), { queuedIds: ['item-1'], now: T0 + PREP_TIMEOUT_MS * 2 });
  assert.equal(out.rec.phase, 'asking');
  assert.equal(stepHandover(rec, row({ status: 'working' }), { now: T0 + 50_000 }).rec.deliveredAt, T0 + 50_000);
});

for (const [box, value] of [['prompt', { k: 1 }], ['question', { q: 1 }], ['plan', { o: [] }], ['dialog', 'model']]) {
  test(`asking: a ${box} box stops it plainly, even after an answer`, () => {
    const out = stepHandover(fresh(), row({ status: 'needs-decision', [box]: value }), { messages: answered, now: T0 + 6000 });
    assert.equal(out.rec.phase, 'failed');
    assert.equal(out.act, null);
    assert.match(out.rec.error, /asking you something\. Nothing was cleared/);
  });
}

test('asking: times out; a /clear typed elsewhere fails it; a pane-only id earning a real one does not', () => {
  assert.match(stepHandover(fresh(), row({ status: 'working' }), { now: T0 + PREP_TIMEOUT_MS + 1 }).rec.error, /Timed out/);
  assert.equal(stepHandover(fresh(), row({ id: 'sess-b' }), { now: T0 + 1000 }).rec.phase, 'failed');
  const born = startHandover(row({ id: 'pane-7' }), { text: 'x', now: T0 });
  const next = stepHandover(born, row({ id: 'sess-new', status: 'working' }), { now: T0 + 1000 }).rec;
  assert.equal(next.phase, 'asking');
  assert.equal(next.sessionId, 'sess-new');
});

test('clearing → resume on a new id, or time out; resuming drops after a beat; failed expires', () => {
  const rec = clearedHandover(fresh(), { now: T0 });
  assert.equal(stepHandover(rec, row(), { now: T0 + 1000 }).act, null);
  assert.deepEqual(stepHandover(rec, row({ id: 'fresh' }), { now: T0 + 2000 }).act, { type: 'resume' });
  assert.equal(stepHandover(rec, row(), { now: T0 + CLEAR_TIMEOUT_MS + 1 }).rec.phase, 'failed');
  const res = resumedHandover(rec, { now: T0 });
  assert.equal(stepHandover(res, row({ id: 'fresh' }), { now: T0 + RESUME_SHOW_MS - 1 }).act, null);
  assert.deepEqual(stepHandover(res, row({ id: 'fresh' }), { now: T0 + RESUME_SHOW_MS }).act, { type: 'drop' });
  const failed = stepHandover(fresh(), row({ prompt: { k: 1 } }), { now: T0 }).rec;
  assert.deepEqual(stepHandover(failed, row(), { now: T0 + FAILED_SHOW_MS + 1 }).act, { type: 'drop' });
  assert.deepEqual(stepHandover(fresh(), null, { now: T0 }).act, { type: 'drop' });
});

test('stepHandover never mutates the record it was given', () => {
  const rec = Object.freeze(fresh());
  stepHandover(rec, row({ status: 'working' }), { messages: answered, now: T0 + 1000 });
});

test('the view: words per phase, press cancels while running, idle needs a pane with no box', () => {
  assert.equal(handoverView(null, row()).word, HANDOVER_WORDS.idle);
  assert.equal(handoverView(null, row()).disabled, false);
  assert.equal(handoverView(null, row({ question: { q: 1 } })).disabled, true);
  assert.equal(handoverView(null, row({ status: 'working' })).disabled, false, 'a busy session queues the prep');
  for (const phase of ['asking', 'clearing', 'resuming']) {
    const v = handoverView({ phase }, row({ status: 'working' }));
    assert.equal(v.word, HANDOVER_WORDS[phase]);
    assert.equal(v.disabled, false);
  }
  assert.match(handoverView({ phase: 'failed', error: 'Stopped: x.' }, row()).title, /Stopped: x\. Press to try again\./);
  assert.deepEqual(handoverWire({ phase: 'asking', error: null, text: 't' }), { phase: 'asking', error: null });
});

test('the widest word is the one held in the box, and CSS reads it rather than spelling it', () => {
  for (const w of Object.values(HANDOVER_WORDS)) assert.ok(w.length <= HANDOVER_WIDEST.length, w);
  const css = read('web/styles.css');
  assert.match(css, /\.composer-above > \.ghost-btn\.handover-btn::before \{ content: attr\(data-widest\); \}/);
});

test('nothing in the module sends: no timer, no fetch, no DOM, no fs', () => {
  const src = read('web/handover-phase.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  for (const word of ['setTimeout', 'setInterval', 'fetch(', 'document', 'window', 'localStorage', 'node:fs']) {
    assert.ok(!src.includes(word), `handover-phase.js mentions ${word}`);
  }
});

test('Clear is off by one flag, and its code stays', () => {
  const app = read('web/app.js');
  assert.match(app, /const SHOW_CLEAR_BUTTON = false;/);
  assert.match(app, /if \(SHOW_CLEAR_BUTTON\) \{\n\s+clearBtn = document\.createElement/);
  assert.ok(app.includes('async function pressClear()') && app.includes('function paintClearButton()'));
});

test('the composer puts Handover left of Clear, outside composerSig, and sends Clear\'s own prep pref', () => {
  const app = read('web/app.js');
  const build = app.slice(app.indexOf('  function buildComposer(s) {'), app.indexOf('  function mountComposerGrips('));
  const handAt = build.indexOf('above.append(handoverBtn)');
  const clearAt = build.indexOf('above.append(clearBtn)');
  const stopAt = build.indexOf('above.append(stop)');
  assert.ok(handAt > 0 && clearAt > handAt && stopAt > clearAt, 'order is handover · clear · interrupt');
  const sig = app.slice(app.indexOf('  const composerSig = (s) =>'), app.indexOf('  let lastComposerSig = null;'));
  assert.ok(!/handover/i.test(sig), 'the handover phase must never join composerSig');
  const press = app.slice(app.indexOf('  async function pressHandover()'), app.indexOf('  /** The composer\'s Terminal button'));
  assert.match(press, /clearPrep\.value/, 'the same prep text Clear sends');
  assert.ok(!/CLEAR_COMMAND|deliver\(/.test(press), 'the browser never types /clear for a handover');
});

/*
 * An API error is written as an assistant record (shape measured on v2.1.322: `type:
 * 'assistant'`, `isApiErrorMessage: true`, model `<synthetic>`, one text block, the class in
 * `error`). Before the guard, it read as the answer and the session was cleared with no note.
 * The fixture is that shape with sandbox content and the `overloaded` class from the binary's
 * own `StopFailure` list.
 */
test('asking: an API error after the prep is not an answer — it fails, and nothing is cleared', async () => {
  const { normalizeRecord, stitch } = await import('../server/normalize.js');
  const records = read('test/fixtures/api-error-after-prep.jsonl').trim().split('\n').map((l) => JSON.parse(l));
  const messages = stitch(records.flatMap(normalizeRecord));
  const err = messages.find((m) => m.kind === 'assistant');
  assert.equal(err.apiError, 'overloaded', 'normalize marks the error record');
  assert.equal(err.model, '<synthetic>');

  const sent = Date.parse('2026-12-08T09:00:00Z');
  const rec = startHandover(row(), { text: DEFAULT_CLEAR_PREP, now: sent });
  // Seen working while it retried — the witness that used to clear past an error.
  const busy = stepHandover(rec, row({ status: 'working' }), { messages: messages.slice(0, 1), now: sent + 1000 }).rec;
  assert.equal(busy.sawBusy, true);
  const out = stepHandover(busy, row(), { messages, now: sent + 230_000 });
  assert.equal(out.act, null, 'never a /clear');
  assert.equal(out.rec.phase, 'failed');
  assert.match(out.rec.error, /API error \(overloaded\)\. Nothing was cleared\./);
});

test('asking: an error, then a real reply after a retry by hand, is answered; an error with no prep record found still stops it', () => {
  const sent = T0;
  const rec = fresh();
  const errored = [
    { kind: 'user', ts: iso(sent + 500), text: DEFAULT_CLEAR_PREP },
    { kind: 'assistant', ts: iso(sent + 3000), text: 'API Error: 500', model: '<synthetic>', apiError: 'server_error' },
  ];
  const thenReal = [...errored, { kind: 'user', ts: iso(sent + 9000), text: 'try again' }, answered[1]];
  // Someone typed a retry and the session then answered: the newest word is a real reply.
  assert.deepEqual(stepHandover(rec, row(), { messages: thenReal, now: sent + 10_000 }).act, { type: 'clear' });
  // The prep spelled some way `same` cannot match: the press time bounds it instead.
  const unmatched = [{ kind: 'user', ts: iso(sent + 500), text: 'something else' }, errored[1]];
  const busy = stepHandover(rec, row({ status: 'working' }), { now: sent + 1000 }).rec;
  const out = stepHandover(busy, row(), { messages: unmatched, now: sent + 5000 });
  assert.equal(out.act, null);
  assert.equal(out.rec.phase, 'failed');
  // A synthetic record is never the reply that clears.
  const synthOnly = [errored[0], { kind: 'assistant', ts: iso(sent + 3000), text: 'No response requested.', model: '<synthetic>' }];
  assert.equal(stepHandover(rec, row(), { messages: synthOnly, now: sent + 5000 }).act, null);
});
