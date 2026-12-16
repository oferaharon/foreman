/**
 * The card for a box the panel has no parser for: its text as the terminal draws it, and
 * four keys. One copy, used by the desktop composer and the phone's `cards.js`, because what
 * a press carries is the safety here and two spellings of it would drift.
 *
 * Each press sends back the `id` and `key` of the box that was on this card when it was
 * made, and `pressBoxKey` (`server/box.js`) refuses it if the terminal has moved on. The
 * answer carries the box as it is now, so the cursor moves at once instead of at the next
 * roster poll.
 *
 * **The card patches itself and is never rebuilt for a change of text.** It is not part of
 * the desktop's `composerSig`, where a moved cursor would tear down the textarea, and a
 * button replaced under a thumb loses the tap.
 *
 * The text is another program's screen, so it goes in by `textContent` only.
 */

/** The four keys, in the order they are drawn. The names are the endpoint's. */
export const BOX_BUTTONS = [
  ['up', '↑ up'],
  ['down', '↓ down'],
  ['enter', 'Enter'],
  ['esc', 'Esc'],
];

/**
 * How long a roster frame showing the screen from *before* a press is ignored. A poll that
 * read the pane just before the key landed arrives just after it, and would move the cursor
 * back on screen.
 */
export const STALE_FRAME_MS = 2500;

/** A line that is only drawing — a rule, a frame's edge. Kept on one row, never wrapped. */
const DRAWN_RE = /^[\s─━╌┄╭╮╰╯├┤┬┴│]+$/;

/** What to say under the text about Enter, or `''`. */
export function enterNote(box) {
  if (box.cursors > 1) return 'More than one row is marked here, so Enter has to be pressed in the terminal.';
  if (!box.cursors) return 'No row is marked with ❯ — Enter takes whatever the terminal has highlighted.';
  return '';
}

const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};

/**
 * @param {(key: string, box: object) => Promise<{ok?: boolean, error?: string, box?: object|null}>} press
 * @param {{now?: () => number}} [opts]
 * @returns {{node: HTMLElement, update: (box: object) => void}}
 */
export function createBoxCard(press, { now = Date.now } = {}) {
  const node = el('div', 'termbox');
  const above = el('div', 'termbox-note');
  const screen = el('div', 'termbox-screen');
  const note = el('div', 'termbox-note');
  const keys = el('div', 'termbox-keys');
  const error = el('div', 'termbox-err');
  error.setAttribute('role', 'alert');
  node.append(el('div', 'termbox-head', 'open in the terminal'), above, screen, note, keys, error);
  error.hidden = true;

  let box = null;
  let busy = false;
  let stale = null; // { id, until }: the screen before the last press

  const buttons = BOX_BUTTONS.map(([key, label]) => {
    const b = el('button', 'termbox-key', label);
    b.type = 'button';
    b.onclick = () => send(key);
    keys.append(b);
    return [key, b];
  });

  const syncButtons = () => {
    for (const [key, b] of buttons) b.disabled = busy || (key === 'enter' && box?.cursors > 1);
  };

  function paint(next) {
    const same = box?.id === next?.id;
    box = next;
    node.hidden = !next;
    syncButtons();
    if (!next || same) return;

    let cursor = null;
    screen.replaceChildren(
      ...next.lines.map((line) => {
        const row = el('div', line && DRAWN_RE.test(line) ? 'termbox-line is-drawn' : 'termbox-line', line || ' ');
        if (/^\s*❯/.test(line)) cursor = row;
        return row;
      }),
    );
    above.textContent = next.above ? `… ${next.above} more line${next.above === 1 ? '' : 's'} above` : '';
    above.hidden = !next.above;
    note.textContent = enterNote(next);
    note.hidden = !note.textContent;

    // Keep the marked row in view inside the card. Never `scrollIntoView`: that moves the page.
    if (cursor && screen.scrollHeight > screen.clientHeight) {
      const top = cursor.offsetTop - screen.offsetTop;
      if (top < screen.scrollTop) screen.scrollTop = top;
      else if (top + cursor.offsetHeight > screen.scrollTop + screen.clientHeight) {
        screen.scrollTop = top + cursor.offsetHeight - screen.clientHeight;
      }
    }
  }

  async function send(key) {
    if (busy || !box) return;
    const pressed = box;
    busy = true;
    error.hidden = true;
    syncButtons();
    let result;
    try {
      result = await press(key, pressed);
    } catch (err) {
      result = { error: err.message };
    }
    busy = false;
    if (result?.error) {
      error.textContent = result.error;
      error.hidden = false;
    }
    if (result && 'box' in result && (result.ok || result.box)) {
      if (result.box?.id !== pressed.id) stale = { id: pressed.id, until: now() + STALE_FRAME_MS };
      paint(result.box);
    }
    syncButtons();
  }

  return {
    node,
    /** A roster frame's box. */
    update(next) {
      if (stale && next.id === stale.id && now() < stale.until) return;
      stale = null;
      paint(next);
    },
  };
}

/** The press itself: one endpoint, a refusal returned rather than thrown so its box survives. */
export async function postBoxKey(sessionId, key, box) {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/box`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key, id: box.id, box: box.key }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok && !data.error) data.error = `That didn't take (${res.status}).`;
  return data;
}
