import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { cutDeadComposer } from '../server/box-over-composer.js';
import { parseEffortDialog } from '../server/effort.js';
import { parseModelConfirm, parseModelDialog } from '../server/model.js';
import { afterCommit, closeOwnBox, holdsOwnBox, inTurn, readOwnBox } from '../server/own-box.js';
import { parsePane } from '../server/tmux.js';

/*
 * A box the panel opened and cannot read is a box it must close — and an Escape into a pane
 * whose box has already gone interrupts the session. Both halves are tested here against
 * real captures and the real `parsePane`; only tmux is stubbed. The same paths were driven
 * end to end against live v2.1.350 sessions with the panel's parsers blinded.
 */

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const fixture = (name) => fs.readFileSync(path.join(FIXTURES, `${name}.txt`), 'utf8');
const names = fs.readdirSync(FIXTURES).filter((f) => f.endsWith('.txt')).map((f) => f.slice(0, -4));

const MODEL = names.filter((n) => /^dialog-model/.test(n));
const EFFORT = names.filter((n) => /^dialog-effort/.test(n));
const WORKING = names.filter((n) => /^dialog-(?:model|effort).*-working/.test(n));

const IDLE = fixture('pane-idle');
const PICKER = fixture('dialog-model-v350');
const CONFIRM = fixture('dialog-model-v350-confirm');
/** The picker the day both its heading and its footer have been reworded. */
const REWORDED = PICKER.replace('Select model', 'Pick your model').replace(/↑\/↓ to navigate.*/, 'press a key');

/**
 * A pane that goes from screen to screen: `screens[0]` now, and the next one on each Escape.
 * `lag` is how many reads a press takes to show.
 */
function pane(screens, { lag = 0 } = {}) {
  let at = 0;
  let due = null;
  const sent = [];
  return {
    sent,
    opts: {
      read: async () => {
        if (due !== null && due-- <= 0) {
          at = Math.min(at + 1, screens.length - 1);
          due = null;
        }
        return screens[at];
      },
      send: async (_pane, key) => {
        sent.push(key);
        due ??= lag;
      },
      sleep: async () => {},
    },
  };
}

/* ------------------------------------------------------------- the witness --- */

test('each command’s box is known by its heading, at every size and version captured', () => {
  for (const n of MODEL) {
    assert.equal(holdsOwnBox(fixture(n), 'model'), 'titled', n);
    assert.equal(holdsOwnBox(fixture(n), 'effort'), 'untitled', n);
  }
  for (const n of EFFORT) assert.equal(holdsOwnBox(fixture(n), 'effort'), 'titled', n);
});

test('a composer, a permission prompt, a question and a plan are never the panel’s own box', () => {
  const others = names.filter((n) => /^(?:pane-(?!trust)|prompt-|dialog-choice|dialog-plan)/.test(n));
  assert.ok(others.length > 20);
  for (const n of others) {
    for (const kind of ['model', 'effort']) assert.notEqual(holdsOwnBox(fixture(n), kind), 'titled', `${n} / ${kind}`);
    const s = parsePane(fixture(n));
    if (s.prompt || s.plan || s.question || !s.dialog) assert.equal(holdsOwnBox(fixture(n), 'model'), null, n);
  }
});

/* ------------------------------------------------------------- getting out --- */

test('a box nobody can read is still closed, by the caller that opened it', async () => {
  assert.equal(parseModelDialog(REWORDED), null, 'unreadable, by construction');
  const p = pane([REWORDED, IDLE]);
  assert.equal(await closeOwnBox('%1', 'model', { ...p.opts, untitled: true }), true);
  assert.deepEqual(p.sent, ['Escape']);
});

test('a box with a heading nobody knows is left alone by a caller that did not just open it', async () => {
  const p = pane([REWORDED, IDLE]);
  assert.equal(await closeOwnBox('%1', 'model', p.opts), true);
  assert.deepEqual(p.sent, []);
});

test('nothing is pressed once the box has gone', async () => {
  for (const n of ['pane-idle', 'pane-working', 'prompt-bash', 'dialog-choice-single', 'dialog-plan-approve']) {
    for (const untitled of [false, true]) {
      const p = pane([fixture(n)]);
      assert.equal(await closeOwnBox('%1', 'model', { ...p.opts, untitled }), true, n);
      assert.deepEqual(p.sent, [], n);
    }
  }
});

test('a slow redraw is waited for, not pressed at again', async () => {
  const p = pane([PICKER, fixture('pane-working')], { lag: 6 });
  assert.equal(await closeOwnBox('%1', 'model', p.opts), true);
  assert.deepEqual(p.sent, ['Escape'], 'the second would have interrupted the session');
});

test('the confirmation takes two, through the picker', async () => {
  const p = pane([CONFIRM, PICKER, IDLE]);
  assert.equal(await closeOwnBox('%1', 'model', p.opts), true);
  assert.deepEqual(p.sent, ['Escape', 'Escape']);
});

test('a box that will not close is reported, not claimed closed', async () => {
  const p = pane([PICKER]);
  assert.equal(await closeOwnBox('%1', 'model', p.opts), false);
  assert.ok(p.sent.every((k) => k === 'Escape'));
});

/* -------------------------------------------------------------- getting in --- */

const sequence = (...screens) => {
  const sent = [];
  let i = 0;
  let closed = false;
  return {
    sent,
    opts: {
      read: async () => (closed ? IDLE : screens[Math.min(i++, screens.length - 1)]),
      send: async (_p, key) => {
        sent.push(key);
        closed = true;
      },
      sleep: async () => {},
    },
  };
};

test('a box that takes its time is waited for', async () => {
  const s = sequence(...Array(12).fill(IDLE), PICKER);
  const got = await readOwnBox('%1', 'model', parseModelDialog, s.opts);
  assert.equal(got.dialog.options.length, 5);
  assert.deepEqual(s.sent, []);
});

test('a box that came up unreadable is closed, and said to be', async () => {
  for (const [screen, kind, parse] of [
    [REWORDED, 'model', parseModelDialog],
    [PICKER, 'model', () => null],
    [fixture('dialog-effort-v350'), 'effort', () => null],
  ]) {
    const s = sequence(IDLE, screen);
    assert.deepEqual(await readOwnBox('%1', kind, parse, s.opts), { dialog: null, came: true, closed: true });
    assert.deepEqual(s.sent, ['Escape']);
  }
});

test('a command that opened nothing presses nothing', async () => {
  const s = sequence(IDLE);
  assert.deepEqual(await readOwnBox('%1', 'model', parseModelDialog, s.opts), { dialog: null, came: false, closed: true });
  assert.deepEqual(s.sent, []);
});

/* -------------------------------------------------------------- committing --- */

test('a commit is over when the box is gone twice running, or the next screen is up', async () => {
  const gone = sequence(PICKER, IDLE, PICKER, IDLE, IDLE);
  assert.deepEqual(await afterCommit('%1', 'model', parseModelConfirm, gone.opts), { gone: true, next: null });

  const next = await afterCommit('%1', 'model', parseModelConfirm, sequence(PICKER, CONFIRM).opts);
  assert.equal(next.next.target, 'Sonnet 5.5');

  const stuck = await afterCommit('%1', 'model', parseModelConfirm, sequence(PICKER).opts);
  assert.deepEqual(stuck, { gone: false, next: null });
});

test('one thing at a time per pane, and a failure does not block the next', async () => {
  const order = [];
  const slow = inTurn('%1', async () => {
    order.push('open');
    await new Promise((r) => setTimeout(r, 20));
    order.push('opened');
    throw new Error('boom');
  });
  const cancel = inTurn('%1', async () => order.push('cancel'));
  const other = inTurn('%2', async () => order.push('other pane'));
  await assert.rejects(slow, /boom/);
  await Promise.all([cancel, other]);
  assert.deepEqual(order, ['open', 'other pane', 'opened', 'cancel']);
});

/* ------------------------------------------------- the box over a composer --- */

/*
 * Opened while the session works, the box is drawn above a composer that takes no keys. It
 * read as `idle`: free to be typed into, with the model picker underneath.
 */
test('a box drawn over a dead composer is a box, not an idle session', () => {
  assert.ok(WORKING.length >= 6, 'both boxes, at three sizes');
  for (const n of WORKING) {
    const text = fixture(n);
    assert.match(text, /^❯/m, `${n} — the composer is on screen`);
    const s = parsePane(text);
    assert.notEqual(s.state, 'idle', n);
    assert.notEqual(s.state, 'working', n);
    assert.match(s.dialog, /^(?:Select model|Switch model\?|Effort)$/, n);
    assert.equal(s.prompt, null, n);
    const read = /confirm/.test(n) ? parseModelConfirm : /effort/.test(n) ? parseEffortDialog : parseModelDialog;
    assert.ok(read(text), `${n} — and it reads`);
  }
});

test('every other capture is left exactly as it was', () => {
  for (const n of names) {
    if (WORKING.includes(n)) continue;
    assert.equal(cutDeadComposer(fixture(n)), fixture(n), n);
  }
});

test('a heading in the transcript does not take the composer away', () => {
  const rule = '─'.repeat(80);
  const composer = [rule, '❯ ', rule, '  alpha (main) | Opus 5.5 | ctx: 4%', '  ⏵⏵ auto mode on (shift+tab to cycle)'];
  for (const above of [
    ['⏺ The box looks like this:', '', '  Select model', '  ❯ 1. Default', ''],
    [rule, '  Select model', '    1. Default', '', '❯ /model', '  ⎿  Kept model as Opus 5.5', ''],
    [rule, '  Select model', '⏺ ok', ''],
  ]) {
    const text = [...above, ...composer].join('\n');
    assert.equal(cutDeadComposer(text), text);
    assert.equal(parsePane(text).state, 'idle');
  }
});
