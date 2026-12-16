/*
 * box.js — any box the panel has no parser for, shown as the terminal draws it and answered
 * with four keys: up, down, Enter, Esc.
 *
 * The other screen modules each read one box and refuse the rest. This one reads none of
 * them. It finds the box's rule, takes everything below it as text, and hands that to a
 * person — the maintainer asked for one generic card rather than a parser per box, because
 * Claude Code keeps adding boxes (`/mcp`, computer use's macOS permissions, `/export`, …).
 *
 * So nothing here knows what a row means, and every rule below exists because of that:
 *
 *   - **It is the last resort.** A pane `parsePane` can read — a permission prompt, the
 *     trust gate, a plan, a question — never reaches this file's card.
 *   - **Some boxes are refused on purpose** (`leftToTheTerminal`): `/model`, `/effort` and
 *     `Switch model?`, where Enter writes a default for every session; the bypass-permissions
 *     startup warning, which by a standing ruling the panel never answers; and a trust gate
 *     drawn in a shape `parseTrustGate` cannot read.
 *   - **Every press re-reads the pane**, under the pane's lock (`pressBoxKey`). Enter goes
 *     only when the box is exactly the one the person was looking at; the other three need
 *     the same box to still be open.
 *
 * **Why the capture is `-pe` and not `-p`.** The cursor is not always in the text. Measured
 * on v2.1.350: `/memory` draws a `❯` on two rows at once and only the *colour* says which one
 * Enter takes, so plain text cannot be trusted to show that the cursor moved. The identity is
 * therefore taken over the styled bytes, and the plain text shown is stripped from that same
 * capture, so the two can never be about different moments.
 *
 * The box's text goes to a browser and nowhere else: never a log line, never a room.
 */

import { createHash } from 'node:crypto';
import { modelConfirmOpen, modelDialogOpen } from './model.js';
import { captureStyled, parsePane, pressKey } from './tmux.js';

/** The four keys, and the only four. No digits and no text, whatever a caller sends. */
export const BOX_KEYS = { up: 'Up', down: 'Down', enter: 'Enter', esc: 'Escape' };

/** How many of the box's lines are shown. The last ones: the rows and the key hints sit there. */
export const MAX_BOX_LINES = 60;

/** One line's length limit — a 220-column pane fits; anything past it is not prose. */
const MAX_LINE = 400;

/**
 * How long a pane must go on holding a box before the card is drawn.
 *
 * The roster polls every two seconds, so this asks for a second look: one bad read in the
 * middle of a resize or a startup never makes a card.
 */
export const BOX_SETTLE_MS = 1500;

// SGR and other CSI sequences, OSC ones (tmux emits OSC 8 for links), and shift-in/out.
const ANSI_RE = /\u001b\[[0-9;:?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[\u000e\u000f]/g;

/** The box's top rule: solid, nothing else on the line. Same shape as `tmux.js`'s. */
const RULE_RE = /^\s*─{6,}\s*$/;
/** A rule that may carry the session's name near its end — how the composer's top is drawn. */
const LABELLED_RULE_RE = /^\s*─{6,}(?:.*─)?\s*$/;
/** Lines that are never a box's heading: transcript rows and numbered options. */
const NOT_A_HEADING_RE = /^\s*(?:[⏺✻✳✽❯⎿⚠·]|\d{1,2}\.\s)/;
const CURSOR_RE = /^\s*❯/;

const hash = (s) => createHash('sha256').update(s).digest('hex').slice(0, 16);
const blank = (l) => !l.trim();

/** A styled capture as the plain text `capture-pane -p` would have given. */
export const stripStyles = (styled) => String(styled || '').replace(ANSI_RE, '');

/**
 * Is this a box the panel leaves to the terminal, however readable it looks?
 *
 * Asked of the whole capture rather than the box alone, and by loose witnesses rather than
 * the parsers: a picker redrawn in a shape its parser cannot read must still be refused. A
 * false match costs the card and nothing else — the composer's hint still names the box.
 * Whitespace is flattened first because a narrow pane wraps these sentences.
 *
 * @param {string} text plain text of the pane
 */
export function leftToTheTerminal(text) {
  if (modelDialogOpen(text) || modelConfirmOpen(text)) return true;
  if (/^\s*(?:Select model|Effort)\s*$/m.test(text)) return true;
  const flat = text.replace(/\s+/g, ' ');
  return (
    /Enter to set as default|s to use this session only|s for this session only|←\/→ to adjust/i.test(flat) ||
    /running in Bypass Permissions mode|you accept all responsibility|Yes, I accept/i.test(flat) ||
    /default for new sessions|becomes the default/i.test(flat) ||
    /Accessing workspace:|Yes, (?:I )?trust\b|Trust (?:the whole repository|repo and home folder):/i.test(flat)
  );
}

/** Whether `parsePane`'s answer is a box nothing else in the panel handles. */
export const unhandled = (state) =>
  Boolean(state) &&
  (state.state === 'dialog' || state.state === 'needs-decision') &&
  !state.prompt &&
  !state.plan &&
  !state.question;

/** Where the box's rule is, or -1. Walked up from the bottom, past a rule that fences a row. */
function ruleIndex(plain) {
  for (let i = plain.length - 1; i >= 0; i -= 1) {
    if (!RULE_RE.test(plain[i])) continue;
    const heading = plain.slice(i + 1).find((l) => !blank(l));
    if (heading && !NOT_A_HEADING_RE.test(heading) && !LABELLED_RULE_RE.test(heading)) return i;
  }
  return -1;
}

/**
 * Is a composer drawn anywhere on this pane, whatever `parsePane` made of it?
 *
 * `parsePane` knows the composer by its footer, so a footer it cannot read — a model it has
 * never heard of, a pane too narrow for either line — makes a working session look like a
 * box whose heading is the footer. Esc there would interrupt the work. The composer's other
 * mark is its shape: a rule, `❯` on the very next line, and a rule that closes it. (A
 * question box fences its last *numbered* row the same way, which is not a composer.)
 */
function composerDrawn(plain) {
  let open = false;
  for (let i = 0; i < plain.length; i += 1) {
    if (!LABELLED_RULE_RE.test(plain[i])) continue;
    if (open) return true;
    const next = plain[i + 1] || '';
    open = CURSOR_RE.test(next) && !/^\s*❯\s*\d{1,2}\.\s/.test(next);
  }
  return false;
}

/**
 * The box on this pane, or `null` when there is none this card may show.
 *
 * - `id` is the exact screen, colours and cursor included: what Enter is held to.
 * - `key` is *which box*: its heading with the digits blanked, because `/resume`'s heading
 *   counts the cursor's position (`Resume session (1 of 25)`) and moving must not read as
 *   another box. What the other three keys are held to.
 * - `cursors` is how many rows wear a `❯`. At two or more the text cannot say which one
 *   Enter would take, so Enter is refused.
 *
 * @param {string} styled raw `capture-pane -pe` output
 * @returns {null | {id: string, key: string, lines: string[], above: number, cursors: number}}
 */
export function parseBox(styled) {
  const text = stripStyles(styled);
  if (!unhandled(parsePane(text)) || leftToTheTerminal(text)) return null;

  const plain = text.split('\n').map((l) => l.replace(/\s+$/, ''));
  const at = ruleIndex(plain);
  if (at < 0 || composerDrawn(plain)) return null;

  // Below the rule, less what is not the box: blank rows, and the composer's own top rule,
  // which a short pane leaves drawn under it.
  let from = at + 1;
  let to = plain.length;
  while (from < to && blank(plain[from])) from += 1;
  while (to > from && (blank(plain[to - 1]) || LABELLED_RULE_RE.test(plain[to - 1]))) to -= 1;
  const body = plain.slice(from, to);
  if (!body.length) return null;

  const indent = Math.min(...body.filter((l) => !blank(l)).map((l) => l.length - l.trimStart().length));
  return {
    id: hash(String(styled).split('\n').slice(from, to).join('\n')),
    key: hash(body[0].trim().replace(/\d+/g, '#')),
    lines: body.slice(-MAX_BOX_LINES).map((l) => l.slice(indent, indent + MAX_LINE)),
    above: Math.max(0, body.length - MAX_BOX_LINES),
    cursors: body.filter((l) => CURSOR_RE.test(l)).length,
  };
}

/** The box on a live pane, or `null`. Throws only if tmux does. */
export async function readBox(paneId) {
  return parseBox(await captureStyled(paneId));
}

/**
 * The box to put on the roster: nothing until the pane has held one for `BOX_SETTLE_MS`.
 *
 * Timed from when the pane started holding *a* box, not this one, so a box that leads to
 * another box does not blink away between them.
 *
 * @param {Map<string, number>} since paneId -> when its box was first seen
 */
export function settledBox(since, paneId, box, now = Date.now()) {
  if (!box) {
    since.delete(paneId);
    return null;
  }
  if (!since.has(paneId)) since.set(paneId, now);
  return now - since.get(paneId) >= BOX_SETTLE_MS ? box : null;
}

/** A press that was not made, in words a card can print, and what is on screen instead. */
const refuse = (error, box = null) => ({ ok: false, error, box });

const STEP_MS = 100;
/** How long an unchanged screen is believed — `Down` on a one-row list changes nothing. */
const UNCHANGED_MS = 400;
const REDRAW_MS = 1500;

/** What is on screen once it has stopped moving: two reads the same, or time is up. */
async function afterPress(paneId, before, { read, sleep }) {
  let last;
  for (let waited = STEP_MS; ; waited += STEP_MS) {
    await sleep(STEP_MS);
    const box = await read(paneId).catch(() => null);
    const id = box?.id ?? null;
    if (waited >= REDRAW_MS) return box;
    if (id === last && (id !== before || waited >= UNCHANGED_MS)) return box;
    last = id;
  }
}

/**
 * Press one key on the box a person is looking at, or refuse and say why.
 *
 * Claim, re-read, then press — in that order, so nothing the panel types can land between
 * the read and the key. The lock is taken without asking for an idle pane (`PaneLock#take`):
 * a pane holding a box is never idle, and the box itself is what is checked here.
 *
 * Esc is held to the same box being open because of what it does otherwise: on a pane whose
 * box has just closed it interrupts the session.
 *
 * @param {{paneId: string, key: string, id: string, boxKey: string}} press `id` and `boxKey`
 *   are the `id` and `key` of the box the card was showing
 * @param {{lock: {take: Function, release: Function}, read?: Function, send?: Function,
 *          sleep?: Function}} deps
 * @returns {Promise<{ok: boolean, error?: string, box: object|null}>}
 */
export async function pressBoxKey({ paneId, key, id, boxKey }, deps) {
  const d = { read: readBox, send: pressKey, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), ...deps };
  const name = Object.hasOwn(BOX_KEYS, key) ? BOX_KEYS[key] : null;
  if (!name) return refuse('Only up, down, Enter and Esc can be pressed here.');
  if (!d.lock.take(paneId)) return refuse('The panel is already typing into this session — nothing was pressed. Try again.');

  try {
    const box = await d.read(paneId);
    if (!box) return refuse('That box is no longer open, or it is one to answer in the terminal — nothing was pressed.');
    if (box.key !== boxKey) return refuse('A different box is open now — nothing was pressed.', box);
    if (key === 'enter') {
      if (box.id !== id) return refuse('The box changed — nothing was pressed. Check it and press Enter again.', box);
      if (box.cursors > 1) return refuse('This box marks more than one row, so the panel cannot tell which one Enter would take — nothing was pressed.', box);
    }
    await d.send(paneId, name);
    return { ok: true, box: await afterPress(paneId, box.id, d) };
  } finally {
    d.lock.release(paneId);
  }
}
