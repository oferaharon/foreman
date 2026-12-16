import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  BOX_KEYS, BOX_SETTLE_MS, MAX_BOX_LINES, leftToTheTerminal, parseBox, pressBoxKey, settledBox, stripStyles,
} from '../server/box.js';
import { PaneLock } from '../server/claim.js';
import { STALE_FRAME_MS, createBoxCard, enterNote } from '../web/box-card.js';

/*
 * The one card for every box the panel has no parser for.
 *
 * `box-*.txt` are `capture-pane -pe` captures, colours included, of Claude Code v2.1.350 in
 * the sandbox's alpha — except `box-computer-use-typed.txt`, which was **typed from a
 * screenshot**: raising that box for real puts macOS permission prompts on somebody's Mac.
 * `dialog-*`, `prompt-*` and `pane-*` are every other box this repo has ever captured, and
 * which side of the line each one falls on is most of what is tested here.
 */

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const fixture = (name) => fs.readFileSync(path.join(FIXTURES, `${name}.txt`), 'utf8');
const names = fs.readdirSync(FIXTURES).filter((f) => f.endsWith('.txt')).map((f) => f.slice(0, -4));

/* ───────────────────────────────────────────── which boxes get the card ─── */

/** Every capture in the repo that the generic card is for. Anything not named is refused. */
const SHOWN = new Set([
  'box-computer-use-typed', 'box-mcp', 'box-mcp-narrow', 'box-mcp-short', 'box-mcp-short-cursor2',
  'box-mcp-server', 'box-memory', 'box-memory-up', 'dialog-config', 'dialog-resume',
  'dialog-exit-background', 'dialog-exit-background-narrow', 'dialog-exit-background-cursor2',
]);

test('every captured screen falls on the right side of the line', () => {
  for (const name of SHOWN) assert.ok(names.includes(name), `${name} is missing`);
  const shown = names.filter((n) => parseBox(fixture(n)));
  // So a permission prompt, a question, a plan, the trust gate, /model, /effort, the
  // Switch model? confirm, the bypass warning and every ordinary composer are all refused.
  assert.deepEqual(shown.sort(), [...SHOWN].sort());
});

test('the model picker reached from /config is refused by its title, its footer being another one', () => {
  const text = fixture('dialog-config-model');
  assert.doesNotMatch(text, /s to use this session only/);
  assert.equal(leftToTheTerminal(text), true);
});

test('an excluded box stays excluded when a narrow pane wraps the words it is known by', () => {
  const box = (...lines) => ['─'.repeat(40), ...lines, '', '  ❯ No, exit', '    Go on'].join('\n');
  assert.equal(parseBox(box('  WARNING: Claude Code running in', '  Bypass Permissions mode')), null);
  assert.equal(parseBox(box('  Something new', '  Enter to set', '  as default')), null);
  assert.equal(parseBox(box('  Trust the whole repository:', '  alpha')), null);
  assert.ok(parseBox(box('  An ordinary box')), 'the shape itself is one the card takes');
});

test('the text is the box from its rule down, as drawn, with nothing of the terminal round it', () => {
  for (const name of ['box-mcp', 'box-mcp-narrow', 'box-mcp-short']) {
    const { lines, cursors, above } = parseBox(fixture(name));
    assert.deepEqual(lines, [
      'MCP servers',
      '5 servers',
      '',
      '  Other MCPs',
      '❯ ✔ alpha-tools        2 tools',
      '  ✔ beta-tools         2 tools',
      '  ✔ claude-in-chrome   20 tools',
      '  ◉ computer-use       on · connects when Claude needs it',
      '  ✘ gamma-broken',
      '',
      'Learn more: https://code.claude.com/docs/en/mcp',
      '',
      '↑/↓ to navigate · enter to view · esc to close',
    ], name);
    assert.equal(cursors, 1);
    assert.equal(above, 0);
  }
  const memory = parseBox(fixture('box-memory'));
  assert.equal(memory.lines.at(-1), '↑/↓ to navigate · enter to select · esc to close', "not the composer's rule below it");
  assert.equal(parseBox(fixture('box-computer-use-typed')).lines[0], 'Computer use needs macOS permissions');
});

test('no styling survives into the text', () => {
  for (const name of names.filter((n) => n.startsWith('box-'))) {
    // eslint-disable-next-line no-control-regex
    assert.doesNotMatch(stripStyles(fixture(name)), /[\u0000-\u0008\u000b-\u001f]/, name);
  }
});

test('a very long box keeps its end, and says how much is above', () => {
  const rows = Array.from({ length: 100 }, (_, i) => `  row ${i}`);
  const box = parseBox(['─'.repeat(60), '  Long', ...rows].join('\n'));
  assert.equal(box.lines.length, MAX_BOX_LINES);
  assert.equal(box.above, 101 - MAX_BOX_LINES);
  assert.equal(box.lines.at(-1), 'row 99');
});

test('a composer whose footer cannot be read is not a box — Esc there interrupts work', () => {
  const rule = '─'.repeat(80);
  const screen = (footer) => ['⏺ Working on it', '', rule, '❯ ', rule, footer].join('\n');
  assert.equal(parseBox(screen('  alpha (main) | Quokka 7 | ctx: 4%')), null, 'a model nobody has heard of');
  assert.equal(parseBox([`${'─'.repeat(60)} alpha-main ─`, '❯ half a', '  message', rule, '  alp…'].join('\n')), null);
  assert.equal(parseBox('\n\n  starting up…\n'), null, 'no rule, no box');
});

/* ─────────────────────────────────────────────────────── what it is ─── */

test('moving the cursor changes the screen and not the box; another box is another box', () => {
  const a = parseBox(fixture('box-mcp-short'));
  const b = parseBox(fixture('box-mcp-short-cursor2'));
  const server = parseBox(fixture('box-mcp-server'));
  assert.notEqual(a.id, b.id);
  assert.equal(a.key, b.key);
  assert.notEqual(b.key, server.key);
});

test('a heading that counts the cursor does not make a new box of every row', () => {
  const at = (n) => parseBox(`${'─'.repeat(60)}\n  Resume session (${n} of 25)\n  ❯ alpha-main\n    beta-main`);
  assert.equal(at(1).key, at(12).key);
  assert.notEqual(at(1).id, at(12).id);
});

test('a cursor that only moved in colour is still a different screen', () => {
  const draw = (one, two) =>
    `${'─'.repeat(60)}\n  Memory\n  \u001b[38;5;${one}m❯ Auto\u001b[39m\n  \u001b[38;5;${two}m❯ User\u001b[39m`;
  const a = parseBox(draw(153, 248));
  const b = parseBox(draw(248, 153));
  assert.deepEqual(a.lines, b.lines);
  assert.notEqual(a.id, b.id);
  assert.equal(parseBox(fixture('box-memory')).cursors, 2, 'and a real box does draw two');
});

test('one read is not enough: the box has to last, and one bad read starts it over', () => {
  const since = new Map();
  const box = { id: 'a' };
  assert.equal(settledBox(since, '%1', box, 1000), null);
  assert.equal(settledBox(since, '%1', box, 1000 + BOX_SETTLE_MS - 1), null);
  assert.equal(settledBox(since, '%1', { id: 'b' }, 1000 + BOX_SETTLE_MS).id, 'b', 'a box leading to a box stays up');
  assert.equal(settledBox(since, '%1', null, 5000), null);
  assert.equal(settledBox(since, '%1', box, 5100), null);
});

/* ─────────────────────────────────────────────────────── the guard ─── */

/** A pane that shows each screen in turn, staying on the last; `sent` is what was pressed. */
function pane(...screens) {
  const sent = [];
  const lock = new PaneLock(async () => ({ state: 'idle' }));
  let shown = 0;
  return {
    sent,
    lock,
    press: (key, looking, over = {}) =>
      pressBoxKey(
        { paneId: '%1', key, id: looking?.id, boxKey: looking?.key },
        {
          lock,
          read: async () => parseBox(fixture(screens[shown])),
          send: async (_, name) => {
            sent.push(name);
            shown = Math.min(shown + 1, screens.length - 1);
          },
          sleep: async () => {},
          ...over,
        },
      ),
  };
}
const boxOf = (name) => parseBox(fixture(name));

test('a press on the box being looked at goes, and answers with the screen it led to', async () => {
  for (const [key, name] of Object.entries(BOX_KEYS)) {
    const p = pane('box-mcp-short', 'box-mcp-short-cursor2');
    const res = await p.press(key, boxOf('box-mcp-short'));
    assert.equal(res.ok, true, key);
    assert.deepEqual(p.sent, [name]);
    assert.equal(res.box.id, boxOf('box-mcp-short-cursor2').id);
    assert.equal(p.lock.held('%1'), false, 'and the pane is given back');
  }
});

test('Enter is refused once the cursor has moved, and the answer carries the new screen', async () => {
  const p = pane('box-mcp-short-cursor2');
  const res = await p.press('enter', boxOf('box-mcp-short'));
  assert.equal(res.ok, false);
  assert.match(res.error, /changed — nothing was pressed/);
  assert.equal(res.box.id, boxOf('box-mcp-short-cursor2').id);
  assert.deepEqual(p.sent, []);
});

test('up, down and Esc survive a moved cursor', async () => {
  for (const key of ['up', 'down', 'esc']) {
    const p = pane('box-mcp-short-cursor2');
    assert.equal((await p.press(key, boxOf('box-mcp-short'))).ok, true, key);
  }
});

test('nothing is pressed into a different box', async () => {
  for (const key of Object.keys(BOX_KEYS)) {
    const p = pane('box-mcp-server');
    const res = await p.press(key, boxOf('box-mcp-short'));
    assert.match(res.error, /different box/, key);
    assert.deepEqual(p.sent, []);
  }
});

test('nothing is pressed once the box has closed, or into a box that is not this card’s', async () => {
  const gone = [
    'pane-working', 'pane-idle', 'dialog-model', 'dialog-model-confirm', 'dialog-config-model', 'dialog-effort-v296',
    'dialog-bypass-confirm', 'dialog-bypass-confirm-narrow', 'pane-trust-gate', 'pane-trust-gate-2.1.247',
    'prompt-bash', 'dialog-choice-single', 'dialog-plan-approve',
  ];
  for (const screen of gone) {
    for (const key of Object.keys(BOX_KEYS)) {
      const p = pane(screen);
      const res = await p.press(key, boxOf('box-mcp-short'));
      assert.equal(res.ok, false, `${key} on ${screen}`);
      assert.equal(res.box, null);
      assert.deepEqual(p.sent, [], `${key} on ${screen}`);
    }
  }
});

test('Enter is refused where two rows are marked; the arrows are not', async () => {
  const box = boxOf('box-memory');
  const p = pane('box-memory');
  assert.match((await p.press('enter', box)).error, /more than one row/);
  assert.equal((await p.press('down', box)).ok, true);
  assert.deepEqual(p.sent, ['Down']);
});

test('only the four keys exist', async () => {
  for (const key of ['1', 'y', 'Enter', 'tab', 'left', '', 'toString', '__proto__', undefined]) {
    const p = pane('box-mcp-short');
    assert.equal((await p.press(key, boxOf('box-mcp-short'))).ok, false, String(key));
    assert.deepEqual(p.sent, []);
  }
});

test('a pane being typed into refuses, and a press holds the pane against a message', async () => {
  const p = pane('box-mcp-short');
  assert.equal(p.lock.take('%1'), true);
  assert.match((await p.press('down', boxOf('box-mcp-short'))).error, /already typing/);
  assert.deepEqual(p.sent, []);
  assert.equal(p.lock.held('%1'), true, 'somebody else’s claim is not given back');
  p.lock.release('%1');

  let claimed;
  await p.press('down', boxOf('box-mcp-short'), {
    send: async () => {
      claimed = await p.lock.claim({ paneId: '%1' });
    },
  });
  assert.equal(claimed, false);
});

test('a key that fails to send gives the pane back', async () => {
  const p = pane('box-mcp-short');
  const boom = async () => {
    throw new Error('Refusing to send: not Claude.');
  };
  await assert.rejects(p.press('esc', boxOf('box-mcp-short'), { send: boom }), /not Claude/);
  assert.equal(p.lock.held('%1'), false);
});

test('no MCP tool reaches the endpoint', () => {
  const mcp = fs.readFileSync(path.join(FIXTURES, '..', '..', 'mcp', 'foreman.js'), 'utf8');
  assert.doesNotMatch(mcp, /\/box[`'"]/);
});

/* ──────────────────────────────────────────────────────── the card ─── */

/** Just enough DOM for the card: every node is a bag of children with a `textContent`. */
function withDom(run) {
  const real = globalThis.document;
  class Node {
    constructor() {
      this.children = [];
      this.text = '';
      this.hidden = false;
      this.disabled = false;
    }
    set textContent(v) { this.text = String(v); }
    get textContent() { return this.text + this.children.map((c) => c.textContent).join('\n'); }
    set innerHTML(_) { throw new Error('another program’s screen must never be parsed as HTML'); }
    setAttribute() {}
    append(...n) { this.children.push(...n); }
    replaceChildren(...n) { this.children = n; }
  }
  globalThis.document = { createElement: () => new Node() };
  return Promise.resolve(run()).finally(() => {
    globalThis.document = real;
  });
}
const parts = (card) => {
  const [head, above, screen, note, keys, error] = card.node.children;
  return { head, above, screen, note, keys: keys.children, error };
};

test('markup in a box is text', () =>
  withDom(() => {
    const card = createBoxCard(async () => ({}));
    card.update({ id: 'a', key: 'k', lines: ['<img src=x onerror=alert(1)>'], above: 0, cursors: 1 });
    assert.equal(parts(card).screen.textContent, '<img src=x onerror=alert(1)>');
  }));

test('the card sends what it was showing, moves at once, and ignores the frame from before', () =>
  withDom(async () => {
    const a = boxOf('box-mcp-short');
    const b = boxOf('box-mcp-short-cursor2');
    const sent = [];
    let clock = 0;
    const card = createBoxCard(async (key, box) => {
      sent.push([key, box.id]);
      return { ok: true, box: b };
    }, { now: () => clock });
    card.update(a);
    const [, down] = parts(card).keys;
    await down.onclick();
    assert.deepEqual(sent, [['down', a.id]]);
    assert.match(parts(card).screen.textContent, /❯ ✔ beta-tools/);
    assert.equal(parts(card).keys[1], down, 'the button is the same node');

    card.update(a);
    assert.match(parts(card).screen.textContent, /❯ ✔ beta-tools/, 'a poll that read the pane before the key');
    clock = STALE_FRAME_MS;
    card.update(a);
    assert.match(parts(card).screen.textContent, /❯ ✔ alpha-tools/, 'and later it is simply the screen');
  }));

test('a refusal says why and shows what is there now; a closed box takes the card away', () =>
  withDom(async () => {
    const a = boxOf('box-mcp-short');
    const answers = [{ ok: false, error: 'The box changed.', box: boxOf('box-mcp-short-cursor2') }, { ok: true, box: null }];
    const card = createBoxCard(async () => answers.shift());
    card.update(a);
    await parts(card).keys[2].onclick();
    assert.equal(parts(card).error.hidden, false);
    assert.equal(parts(card).error.textContent, 'The box changed.');
    assert.match(parts(card).screen.textContent, /❯ ✔ beta-tools/);
    await parts(card).keys[3].onclick();
    assert.equal(card.node.hidden, true);
  }));

test('Enter is off where two rows are marked, and the card says what Enter means where none is', () =>
  withDom(() => {
    const card = createBoxCard(async () => ({}));
    card.update(boxOf('box-memory'));
    assert.deepEqual(parts(card).keys.map((b) => b.disabled), [false, false, true, false]);
    assert.match(parts(card).note.textContent, /in the terminal/);
    assert.match(enterNote({ cursors: 0 }), /highlighted/);
    assert.equal(enterNote({ cursors: 1 }), '');
  }));
