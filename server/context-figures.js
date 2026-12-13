/**
 * How full each conversation's context is, off the status-line payload.
 *
 * The footer's `ctx: N%` is drawn *from* `context_window.used_percentage`, by whatever script
 * the status line runs, and then cut to the pane's width: an 80-column pane with a long
 * branch name ends `| ctx: 3…`, which could be 3% or 38%. The wrapper already posts the
 * payload itself to `POST /status`, so this keeps the one number from it and the scrape
 * becomes the fallback (`contextPctOf`). See docs/traps/pane-parsers.md#a-cut-off-footer.
 *
 * - **Keyed by `session_id`, and asked for by it.** `/clear` mints a new id in the same pane,
 *   so a pane key would hand the new conversation the old one's figure.
 * - **A null figure is an answer: "don't know".** Claude Code sends one before a conversation's
 *   first reply. It is kept as `null` and it beats the footer, which may still be showing the
 *   conversation before. So is a `0` beside an empty `current_usage`, which is what the docs
 *   say a just-compacted session reports until its next reply.
 * - **No `context_window` figure at all says nothing** (a Claude Code too old to send one):
 *   whatever was held is dropped and the footer answers.
 * - **Nothing else leaves the payload** — no cost, no tokens, no path. In memory only: a
 *   restarted panel reads the footer until each session's next render.
 *
 * Since Claude Code 2.1.336 the percentage counts against the auto-compact window, not the
 * model's full one; it is the same number the footer shows either way.
 */

/** Sessions remembered at once; far above how many are ever open. */
const MAX_SESSIONS = 256;
/** A `session_id` is a uuid; anything this long is not one and is not kept. */
const MAX_ID = 200;

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** `null`, or every count in it zero: no reply has been counted yet. */
const emptyUsage = (u) => u === null || (isObject(u) && Object.values(u).every((n) => n === 0 || n === null));

/**
 * The percentage a payload carries: a whole number as the footer rounds it, `null` for
 * "don't know", `undefined` when the payload has no such figure.
 */
export function contextFigure(payload) {
  const win = isObject(payload) ? payload.context_window : null;
  if (!isObject(win) || win.used_percentage === undefined) return undefined;
  const pct = win.used_percentage;
  if (typeof pct !== 'number' || !Number.isFinite(pct) || pct < 0) return null;
  if (pct === 0 && emptyUsage(win.current_usage)) return null;
  return Math.round(pct);
}

export class ContextFigures {
  #figures = new Map(); // session id -> number | null, least recently posted first

  /** Take a status-line payload; keeps its percentage and nothing else. */
  ingest(payload) {
    const id = isObject(payload) ? payload.session_id : null;
    if (typeof id !== 'string' || !id || id.length > MAX_ID) return;
    const pct = contextFigure(payload);
    this.#figures.delete(id);
    if (pct === undefined) return;
    this.#figures.set(id, pct);
    if (this.#figures.size > MAX_SESSIONS) this.#figures.delete(this.#figures.keys().next().value);
  }

  /** This conversation's last figure; `null` for "don't know", `undefined` if none arrived. */
  get(sessionId) {
    return this.#figures.get(sessionId);
  }
}

/**
 * The `contextPct` a roster row wears: the payload's figure for *this* session id, else what
 * the footer scrape remembers.
 *
 * @param {{get: (id: string) => number|null|undefined}|null} figures
 * @param {string} sessionId the row's current session id
 * @param {number|null} footerPct `rememberFooter`'s `contextPct`
 */
export function contextPctOf(figures, sessionId, footerPct) {
  const pct = figures?.get(sessionId);
  return pct === undefined ? footerPct ?? null : pct;
}
