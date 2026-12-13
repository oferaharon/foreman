import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { ContextFigures, contextFigure, contextPctOf } from '../server/context-figures.js';
import { rememberFooter } from '../server/sessions.js';
import { parsePane } from '../server/tmux.js';

const fixture = (name) => fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
/** A real payload (Claude Code v2.1.331), with a context window of the test's choosing. */
const payload = (over = {}, win = {}) => {
  const p = JSON.parse(fixture('payload-statusline.json'));
  return { ...p, ...over, context_window: { ...p.context_window, ...win } };
};
const ID = payload().session_id;

/** What a row would wear: this pane's footer, as the registry remembers it, under the figures. */
const rowPct = (figures, pane, id = ID) => contextPctOf(figures, id, rememberFooter(new Map(), '%7', parsePane(pane)).contextPct);

// Capture-shaped rather than captured: the shape seen on a live 80x23 pane, spelled with a
// sandbox project.
const CUT = fixture('pane-footer-cut-narrow.txt');

test('a footer cut off mid-number is read as "don\'t know", never as its first digit', () => {
  assert.ok(CUT.split('\n').every((l) => l.length <= 80));
  const scrape = parsePane(CUT);
  assert.equal(scrape.state, 'idle');
  assert.equal(scrape.model, 'Opus 5.5');
  assert.equal(scrape.contextPct, null);
  for (const cut of ['ctx: 38…', 'ctx: …', 'ctx…', 'ctx: 38']) {
    assert.equal(parsePane(CUT.replace('ctx: 3…', cut)).contextPct, null, cut);
  }
});

test('the payload\'s figure reaches the row under a cut-off footer, and beats a readable one', () => {
  const figures = new ContextFigures();
  assert.equal(rowPct(figures, CUT), null);
  figures.ingest(payload({}, { used_percentage: 38 }));
  assert.equal(rowPct(figures, CUT), 38);
  assert.equal(rowPct(figures, CUT.replace('ctx: 3…', 'ctx: 37%')), 38);
  // Rounded the way the footer prints it.
  figures.ingest(payload({}, { used_percentage: 79.6 }));
  assert.equal(rowPct(figures, CUT), 80);
});

test('with no figure for the session the footer answers', () => {
  const readable = CUT.replace('ctx: 3…', 'ctx: 37%');
  assert.equal(rowPct(null, readable), 37);
  assert.equal(rowPct(new ContextFigures(), readable), 37);
  // A payload with no such field says nothing, and drops what was held.
  const figures = new ContextFigures();
  figures.ingest(payload());
  assert.equal(rowPct(figures, readable), 4);
  figures.ingest({ session_id: ID });
  assert.equal(rowPct(figures, readable), 37);
});

test('another session\'s figure never reaches the row — not even the one just cleared', () => {
  const figures = new ContextFigures();
  figures.ingest(payload({}, { used_percentage: 84 }));
  assert.equal(rowPct(figures, CUT, 'the-id-after-clear'), null);
  for (const session_id of [undefined, null, 7, '', 'x'.repeat(201)]) {
    figures.ingest(payload({ session_id }, { used_percentage: 61 }));
    assert.equal(figures.get(session_id), undefined);
  }
});

test('a null figure is "don\'t know", beats a stale footer, and is never 0', () => {
  const figures = new ContextFigures();
  for (const win of [
    { used_percentage: null, current_usage: null },
    { used_percentage: 0, current_usage: null },
    { used_percentage: 0, current_usage: { input_tokens: 0, output_tokens: 0 } },
    { used_percentage: '84' },
    { used_percentage: -1 },
  ]) {
    figures.ingest(payload({}, win));
    assert.equal(figures.get(ID), null, JSON.stringify(win));
    assert.equal(rowPct(figures, CUT.replace('ctx: 3…', 'ctx: 84%')), null);
  }
  // A zero with real usage behind it is a reading.
  assert.equal(contextFigure(payload({}, { used_percentage: 0 })), 0);
  for (const junk of [null, undefined, 'x', [], {}, { context_window: 3 }, { context_window: {} }]) {
    assert.equal(contextFigure(junk), undefined);
    assert.doesNotThrow(() => figures.ingest(junk));
  }
});

test('only the percentage is kept, and only so many sessions', () => {
  const figures = new ContextFigures();
  for (let i = 0; i < 300; i += 1) figures.ingest(payload({ session_id: `s${i}` }));
  assert.equal(figures.get('s299'), 4);
  assert.equal(figures.get('s0'), undefined);
});

test('the registry and the route are wired to it', () => {
  const index = fs.readFileSync(new URL('../server/index.js', import.meta.url), 'utf8');
  const sessions = fs.readFileSync(new URL('../server/sessions.js', import.meta.url), 'utf8');
  assert.match(index, /registry\.contextFigures = contextFigures;/);
  assert.match(index, /contextFigures\.ingest\(body\);/);
  assert.match(sessions, /contextPct: contextPctOf\(this\.contextFigures, meta\.sessionId, footer\.contextPct\)/);
});
