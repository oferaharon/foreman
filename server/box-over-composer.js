/*
 * box-over-composer.js — the one time a composer on screen does not mean the keys go to it.
 *
 * `/model` and `/effort` open at once even while the session is working, and then Claude Code
 * v2.1.350 draws the box **above** the composer instead of in its place:
 *
 *     ────────────────────────────────────────
 *       Select model
 *       …
 *       ❯ 4.  Sonnet 5.5 ✔           Most efficient for simpler tasks
 *       …
 *       ↑/↓ to navigate · s to use this session only · enter to save · esc to cancel
 *
 *     ────────────────────────────────────────
 *     ❯
 *     ────────────────────────────────────────
 *       alpha (main) | Sonnet 5.5 | ctx: 12%
 *       ⏵⏵ auto mode on
 *
 * The box has the keys; the composer is a picture. It stays like that after the work ends,
 * until somebody answers the box. Every reader here takes a composer to mean "nothing is
 * open", so the session read `idle` — which left the panel unable to see a box it had opened,
 * and left its own queue free to type a waiting message into the model picker, where a digit
 * or the Enter at the end of it sets the default model of every future session.
 *
 * So the dead composer is cut off before anything reads the screen, and the box is then an
 * ordinary box. Only for the headings below, and only where the box runs unbroken from its
 * rule down to the composer's: a session that has these words in its transcript must go on
 * reading as a session with a composer.
 *
 * Pure, with no imports, so every parser can use it without a cycle through `tmux.js`.
 */

const HEADING_RE = /^ {2}(?:Select model|Switch model\?|Effort)$/;
const RULE_RE = /^─{6,}$/;
/** The composer's own rules can carry the session's name near the end. */
const COMPOSER_RULE_RE = /^─{6,}(?:.*─)?$/;
/** A transcript row. One of these between the two rules means the heading is scrollback. */
const TRANSCRIPT_RE = /^(?:[⏺✻✳✽✶✢·❯⚠]|\s*⎿)/;

/**
 * The capture with a dead composer taken off, or exactly as given when there is none.
 *
 * @param {string} text plain `capture-pane` output
 * @returns {string}
 */
export function cutDeadComposer(text) {
  const lines = text.split('\n').map((l) => l.replace(/\s+$/, ''));

  let closed = false; // the composer's bottom rule, met on the way up
  let top = -1;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!COMPOSER_RULE_RE.test(lines[i])) continue;
    if (closed && lines[i + 1]?.startsWith('❯')) {
      top = i;
      break;
    }
    closed = true;
  }
  if (top < 0) return text;

  for (let i = top - 1; i >= 0; i -= 1) {
    if (TRANSCRIPT_RE.test(lines[i]) || RULE_RE.test(lines[i])) return text;
    if (!HEADING_RE.test(lines[i])) continue;
    // Directly under the box's own rule, or at the top of a pane too short to show it.
    const headed = i > 0 ? RULE_RE.test(lines[i - 1]) : true;
    return headed ? text.split('\n').slice(0, top).join('\n') : text;
  }
  return text;
}
