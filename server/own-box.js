/*
 * own-box.js — getting in and out of the two boxes the panel opens itself: `/model` and
 * `/effort`.
 *
 * The rule is in `docs/traps/pane-parsers.md`: **a box the panel opened and cannot read is a
 * box it must close.** It was broken twice, the same way both times. The close asked "is the
 * box up?" of something that had to understand the box — first the parser, then a witness
 * that needed the footer's exact words — so a box in a new wording was a box that was not
 * there: nothing was pressed, and the session sat blocked until somebody pressed Esc in the
 * terminal. (The second time was Claude Code v2.1.350, which reworded both footers.)
 *
 * So here the question is asked of the **composer**, not of the box. The panel types its
 * command only into a pane that is showing one; if the composer is then gone, what replaced
 * it is the panel's own box, whatever it says. One screen draws both at once, the box on top
 * and a composer that takes no keys beneath it; `box-over-composer.js` takes that composer off
 * before anybody here looks.
 *
 * The other half is that Escape is not free. On a pane whose box has already closed it
 * interrupts the session, so every press here is made on a capture taken just before it that
 * still shows the box, and the next one waits for the screen to answer the last.
 */

import { cutDeadComposer } from './box-over-composer.js';
import { capturePane, parsePane, sendKeys } from './tmux.js';

/** The headings each command is known to draw. `Switch model?` is the second screen of one. */
const TITLES = {
  model: /^(?:Select model|Switch model\?)$/i,
  effort: /^Effort$/i,
};

const RULE_RE = /^\s*─{6,}\s*$/;

/**
 * The live box's heading: the first line under the last rule that has anything under it.
 *
 * Bounded like that so a heading in the scrollback never counts. With no rule on screen the
 * top line is the candidate, because a short pane scrolls the rule away (80×12 does).
 */
function heading(text) {
  const rows = cutDeadComposer(text).split('\n').filter((l) => l.trim());
  for (let i = rows.length - 2; i >= 0; i -= 1) {
    if (RULE_RE.test(rows[i])) return rows[i + 1].trim();
  }
  return rows[0]?.trim() ?? '';
}

/**
 * Is this command's box what owns the pane right now?
 *
 * `'titled'` when its heading says so. `'untitled'` when something owns the pane that no
 * reader here recognises — which is the panel's own box only to a caller that has just typed
 * the command, so only `readOwnBox` may act on it. A permission prompt, a plan or a question
 * is never either: Escape rejects those.
 *
 * @param {string} text plain `capture-pane` output
 * @param {'model' | 'effort'} kind
 * @returns {'titled' | 'untitled' | null}
 */
export function holdsOwnBox(text, kind) {
  const pane = parsePane(text);
  if (!pane.dialog || pane.plan || pane.question) return null; // a composer, or somebody's box
  return TITLES[kind].test(heading(text)) ? 'titled' : 'untitled';
}

const DEPS = {
  read: (paneId) => capturePane(paneId, 40),
  send: sendKeys,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

const POLL_MS = 150;
/** How long one Escape is given to show on screen before it is pressed again. */
const ESCAPE_MS = 1500;
/** `Switch model?` → the picker → the composer is two. */
const ESCAPES = 4;
/** How long the command is given to draw its box. A loaded Mac takes seconds, not 450 ms. */
const OPEN_MS = 5000;
/** How long a box may be up and unreadable before it counts as unreadable, not half drawn. */
const UNREADABLE_MS = 1200;
/** How long a commit is given to take the box away. */
const COMMIT_MS = 3000;

/**
 * Escape out of this command's box, and check it worked.
 *
 * @param {string} paneId
 * @param {'model' | 'effort'} kind
 * @param {{untitled?: boolean, read?: Function, send?: Function, sleep?: Function}} [opts]
 *   `untitled`: the caller has just opened this box, so one with an unknown heading is it too
 * @returns {Promise<boolean>} whether the pane is free of it
 */
export async function closeOwnBox(paneId, kind, { untitled = false, ...opts } = {}) {
  const { read, send, sleep } = { ...DEPS, ...opts };
  const look = async () => {
    const text = await read(paneId);
    const held = holdsOwnBox(text, kind);
    return held === 'titled' || (held && untitled) ? { held, heading: heading(text) } : null;
  };

  for (let press = 0; press < ESCAPES; press += 1) {
    let box = await look();
    if (box?.held === 'untitled') {
      // A frame caught between a box and the composer looks like this as well. Once more.
      await sleep(POLL_MS);
      box = await look();
    }
    if (!box) return true;

    await send(paneId, 'Escape');
    // Pressing again before the screen has answered would put the second one on whatever
    // the first uncovered.
    for (let waited = 0; waited < ESCAPE_MS; waited += POLL_MS) {
      await sleep(POLL_MS);
      const now = await look();
      if (!now) return true;
      if (now.heading !== box.heading) break;
    }
  }
  return !(await look());
}

/**
 * Wait for the box a command has just been typed for, and read it — or close it.
 *
 * Returned only once two reads agree, so a list caught half drawn is not taken for the list.
 *
 * @param {string} paneId
 * @param {'model' | 'effort'} kind
 * @param {(text: string) => object | null} parse
 * @param {object} [opts] the same dependencies `closeOwnBox` takes
 * @returns {Promise<{dialog: object} | {dialog: null, came: boolean, closed: boolean}>}
 *   `came`: something did come up. `closed`: nothing the panel opened is left on the pane.
 */
export async function readOwnBox(paneId, kind, parse, opts = {}) {
  const { read, sleep } = { ...DEPS, ...opts };
  let last = null;
  let came = false;
  let unreadable = 0;

  for (let waited = 0; waited < OPEN_MS && unreadable < UNREADABLE_MS; waited += POLL_MS) {
    await sleep(POLL_MS);
    const text = await read(paneId);
    const dialog = parse(text);
    const seen = dialog && JSON.stringify(dialog);
    if (seen && seen === last) return { dialog };
    last = seen;
    if (dialog || holdsOwnBox(text, kind)) came = true;
    if (!dialog && holdsOwnBox(text, kind)) unreadable += POLL_MS;
  }

  const closed = await closeOwnBox(paneId, kind, { ...opts, untitled: true });
  return { dialog: null, came, closed };
}

/**
 * Wait for the box to answer a key that commits: gone, or on to its next screen.
 *
 * Gone is two reads running, because the frame between one screen and the next can have
 * neither on it. Never closes anything — the caller knows what it was in the middle of.
 *
 * @param {string} paneId
 * @param {'model' | 'effort'} kind
 * @param {(text: string) => object | null} [next] reads the screen that may come after
 * @returns {Promise<{gone: boolean, next: object | null}>} neither, when time ran out
 */
export async function afterCommit(paneId, kind, next = () => null, opts = {}) {
  const { read, sleep } = { ...DEPS, ...opts };
  let away = 0;
  for (let waited = 0; waited < COMMIT_MS; waited += POLL_MS) {
    await sleep(POLL_MS);
    const text = await read(paneId);
    const screen = next(text);
    if (screen) return { gone: false, next: screen };
    away = holdsOwnBox(text, kind) ? 0 : away + 1;
    if (away === 2) return { gone: true, next: null };
  }
  return { gone: false, next: null };
}

const turns = new Map(); // paneId -> the last thing asked of its box

/**
 * One thing at a time per pane: two browsers opening the menu would type the command twice,
 * and a cancel arriving mid-walk would Escape a box somebody is stepping through. Waits its
 * turn rather than refusing, because a cancel that is refused leaves the box up.
 */
export async function inTurn(paneId, work) {
  const turn = (turns.get(paneId) ?? Promise.resolve()).catch(() => {}).then(work);
  turns.set(paneId, turn);
  try {
    return await turn;
  } finally {
    if (turns.get(paneId) === turn) turns.delete(paneId);
  }
}
