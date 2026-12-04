import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { MessageQueue } from '../server/queue.js';
import { PaneLock } from '../server/claim.js';
import { flushQueues, interruptPane } from '../server/queue-flush.js';

/*
 * The ordering an interrupt promises, through the real `MessageQueue` and the real
 * `PaneLock`. Only the pane is a stand-in: a state that a delivery turns to `working` (the
 * worker starts on what it was handed) and an Escape turns to `idle`, and a log of what was
 * typed into it, in order.
 *
 * The bug it pins: three messages waiting behind a busy worker, an interrupt with text, and
 * the flusher — which runs every tick — typed the OLDEST waiting message into the composer
 * the Escape left, so the worker went back to work on something forty minutes stale and the
 * interrupt's own text went to the back of the line.
 */

const PANE = '%7';

function rig({ escapeLeaves = 'idle' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foreman-qflush-'));
  const queue = new MessageQueue(path.join(dir, 'queue.json'));
  const pane = { state: 'working', typed: [] };
  const lock = new PaneLock(async () => ({ state: pane.state }), { cooloffMs: 1 });
  const claim = (session) => lock.claim(session);
  const deliver = async (paneId, text) => {
    try {
      pane.typed.push(text);
      pane.state = 'working';
    } finally {
      lock.hold(paneId);
    }
  };
  const session = { paneId: PANE, interactive: true };
  const flush = async () => Promise.all(await flushQueues([session], { queue, claim, deliver }));
  const deps = {
    queue,
    claim,
    deliver,
    settleMs: 5,
    retryGapMs: 5,
    sendKeys: async () => {
      pane.state = escapeLeaves;
      // The worst case, made certain: the flusher's tick lands in the gap between the Escape
      // and the interrupt's own text, on a composer that reads as free.
      await flush();
    },
  };
  const tick = () => new Promise((r) => setTimeout(r, 5));
  return { queue, pane, session, flush, deps, tick, done: () => queue.stop() };
}

test('an interrupt\'s text is typed before anything that was already waiting', async () => {
  const r = rig();
  r.queue.add(PANE, 'stale one');
  r.queue.add(PANE, 'stale two');
  r.queue.add(PANE, 'stale three');

  const out = await interruptPane(r.session, 'drop that, fix the login test first', r.deps);

  assert.deepEqual(r.pane.typed, ['drop that, fix the login test first'], 'the interrupt, and only the interrupt');
  assert.equal(out.delivered, true);
  assert.equal(out.queued, false);
  assert.equal(out.frozen, true);
  assert.equal(out.waiting, 3);

  // The worker finishes that and goes idle. The flusher has three messages — and types none.
  await r.tick();
  r.pane.state = 'idle';
  await r.flush();
  await r.flush();
  assert.deepEqual(r.pane.typed, ['drop that, fix the login test first'], 'it sits idle with three frozen');
  assert.equal(r.queue.size(PANE), 3);
  r.done();
});

test('when the pane cannot take it yet, the text waits at the front and still goes first', async () => {
  // The Escape left something up — a box, or a redraw slower than the settle window.
  const r = rig({ escapeLeaves: 'dialog' });
  r.queue.add(PANE, 'stale one');
  r.queue.add(PANE, 'stale two');

  const out = await interruptPane(r.session, 'stop and read this', r.deps);
  assert.equal(out.delivered, false);
  assert.equal(out.queued, true);
  assert.deepEqual(r.queue.list(PANE).map((i) => i.text), ['stop and read this', 'stale one', 'stale two']);
  assert.deepEqual(r.pane.typed, [], 'nothing typed over a box');

  r.pane.state = 'idle';
  await r.flush();
  assert.deepEqual(r.pane.typed, ['stop and read this'], 'the frozen queue still hands out the interrupt');

  await r.tick();
  r.pane.state = 'idle';
  await r.flush();
  assert.deepEqual(r.pane.typed, ['stop and read this'], 'and then nothing else');
  assert.equal(r.queue.size(PANE), 2);
  assert.ok(r.queue.frozen(PANE));
  r.done();
});

test('release resumes ordinary delivery, one per idle turn, oldest first', async () => {
  const r = rig();
  r.queue.add(PANE, 'stale one');
  r.queue.add(PANE, 'stale two');
  await interruptPane(r.session, 'urgent', r.deps);

  r.queue.release(PANE);
  await r.tick();
  r.pane.state = 'idle';
  await r.flush();
  await r.flush(); // the pane is working again — this one must type nothing
  assert.deepEqual(r.pane.typed, ['urgent', 'stale one']);

  await r.tick();
  r.pane.state = 'idle';
  await r.flush();
  assert.deepEqual(r.pane.typed, ['urgent', 'stale one', 'stale two']);
  assert.equal(r.queue.frozen(PANE), null, 'emptied, so no longer frozen');
  r.done();
});

test('a deleted message is never typed; the rest go after release', async () => {
  const r = rig();
  const stale = r.queue.add(PANE, 'stale');
  r.queue.add(PANE, 'still wanted');
  await interruptPane(r.session, '', r.deps);
  assert.deepEqual(r.pane.typed, [], 'an interrupt with no text types nothing');

  r.queue.remove(PANE, stale.id);
  r.queue.release(PANE);
  r.pane.state = 'idle';
  await r.flush();
  assert.deepEqual(r.pane.typed, ['still wanted']);
  r.done();
});

test('an interrupt with nothing waiting freezes nothing', async () => {
  const r = rig();
  const out = await interruptPane(r.session, 'hello', r.deps);
  assert.equal(out.frozen, false);
  assert.equal(out.waiting, 0);
  assert.deepEqual(r.pane.typed, ['hello']);
  r.done();
});

test('a key that never reached the pane gives back the freeze it took', async () => {
  const r = rig();
  r.queue.add(PANE, 'waiting');
  const deps = { ...r.deps, sendKeys: async () => { throw new Error('tmux said no'); } };
  await assert.rejects(interruptPane(r.session, 'x', deps), /tmux said no/);
  assert.equal(r.queue.frozen(PANE), null);

  // …but a freeze that was already there is not this call's to give back.
  r.queue.freeze(PANE);
  await assert.rejects(interruptPane(r.session, 'x', deps), /tmux said no/);
  assert.ok(r.queue.frozen(PANE));
  r.done();
});
