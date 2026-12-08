/*
 * The Handover button beside Clear: Clear's own two-step flow in one press, plus one line
 * after. Pure — no DOM, no fs, no `window` — and imported by both halves: the server's
 * runner (`server/handover.js`) drives it, the composer paints from it.
 *
 *   asking    → Clear's prep message is out (the same `clearPrep` text, default
 *               `DEFAULT_CLEAR_PREP`). Waits for the answer exactly as Clear's `clear now`
 *               does: a reply in the transcript or the session seen working, then settled.
 *   clearing  → answered and settled; `/clear` was typed.
 *   resuming  → the pane shows a new session id; `WELCOME_BACK` was typed.
 *
 * Where the session keeps its own handover is its business — the panel reads no file.
 * Never `/clear` before the prep is answered, and an API error is not an answer; a box
 * (permission, question, plan, dialog), an error turn or a timeout stops it plainly; a press
 * while it runs cancels.
 */

import { endedInError, isPaneOnlyId, stepClear, settled } from './clear-phase.js';

/** The button's words, lower case — `.ghost-btn` uppercases them. `.handover-btn::before`
 *  reads the widest from `data-widest`, so it is spelled only here. */
export const HANDOVER_WORDS = {
  idle: 'handover',
  asking: 'preparing…',
  clearing: 'clearing…',
  resuming: 'resuming…',
  failed: 'stopped',
};
export const HANDOVER_WIDEST = HANDOVER_WORDS.asking;

/** What the fresh session is told. */
export const WELCOME_BACK = 'welcome back';

/** After the prep is delivered, how long the answer may take. */
export const PREP_TIMEOUT_MS = 15 * 60_000;
/** After `/clear` is delivered, how long the pane may take to show a new session id. */
export const CLEAR_TIMEOUT_MS = 90_000;
/** How long `resuming…` stays up once the welcome line is delivered. */
export const RESUME_SHOW_MS = 4_000;
/** A failure says so on the button for this long, or until the next press. */
export const FAILED_SHOW_MS = 10 * 60_000;

/** Something on the pane that only a human may answer. */
export const boxed = (s) => Boolean(s?.prompt || s?.question || s?.plan || s?.dialog);

/** Whether a press may start one now. A busy session is fine — the prep queues. */
export const canStart = (s) => Boolean(s?.interactive && s.paneId && !boxed(s));

/** A fresh record for a press. `itemId` is the queue item when the prep was held. */
export function startHandover(session, { text, now, itemId = null }) {
  return {
    phase: 'asking',
    paneId: session.paneId,
    sessionId: session.id,
    text,
    sentAt: now,
    sawBusy: false,
    replied: false,
    phaseAt: now,
    itemId,
    deliveredAt: itemId ? null : now,
    clearedFrom: null,
    error: null,
  };
}

export const failHandover = (rec, error, now) => ({ ...rec, phase: 'failed', error, phaseAt: now, itemId: null });

const moved = (rec, phase, { now, itemId = null }) => ({ ...rec, phase, phaseAt: now, itemId, deliveredAt: itemId ? null : now });
/** `/clear` is out (or queued); wait for the pane's id to move. */
export const clearedHandover = (rec, opts) => ({ ...moved(rec, 'clearing', opts), clearedFrom: rec.sessionId });
/** The welcome line is out (or queued). */
export const resumedHandover = (rec, opts) => moved(rec, 'resuming', opts);

/**
 * Fold one beat into the record. Never mutates `rec`. Returns `{ rec, act }`, `act` being
 * `null`, `{type: 'drop'}`, `{type: 'clear'}` or `{type: 'resume'}`; a failure is a `failed`
 * record with no act.
 * @param {{messages?: Array, queuedIds?: Iterable<string>, now: number}} beat
 */
export function stepHandover(rec, session, { messages = [], queuedIds = [], now }) {
  if (!rec) return { rec: null, act: null };
  if (rec.phase === 'failed') return { rec, act: now - rec.phaseAt > FAILED_SHOW_MS ? { type: 'drop' } : null };
  if (!session) return { rec, act: { type: 'drop' } };

  let next = rec;
  // Our own item still queued: nothing to judge, no clock — the cancel is the way out.
  if (next.itemId && new Set(queuedIds).has(next.itemId)) return { rec: next, act: null };
  if (!next.deliveredAt) next = { ...next, deliveredAt: now, itemId: null };

  if (next.phase === 'asking') {
    if (session.id !== next.sessionId && !isPaneOnlyId(next.sessionId)) {
      return { rec: failHandover(next, 'The conversation was cleared elsewhere first.', now), act: null };
    }
    if (boxed(session)) {
      return { rec: failHandover(next, 'Stopped: the session is asking you something. Nothing was cleared.', now), act: null };
    }
    // Clear's own witnesses — a reply to the prep, or seen working — and Clear's own `settled`.
    const seen = stepClear(next, session, messages);
    if (seen) next = { ...next, sessionId: seen.sessionId, sawBusy: seen.sawBusy, replied: seen.replied };
    // The turn the prep started ended on an API error (overloaded, 5xx, a cap): no note was
    // written, so `/clear` now would throw the conversation away. Neither witness may clear
    // past it — an error turn sets `sawBusy` too, because the session worked while it retried.
    const error = endedInError(messages, next.text, next.sentAt);
    if (error) {
      return { rec: failHandover(next, `The answer was an API error (${error}). Nothing was cleared.`, now), act: null };
    }
    if ((next.replied || next.sawBusy) && settled(session)) return { rec: next, act: { type: 'clear' } };
    if (now - next.deliveredAt > PREP_TIMEOUT_MS) {
      return { rec: failHandover(next, 'Timed out waiting for the answer. Nothing was cleared.', now), act: null };
    }
    return { rec: next, act: null };
  }

  if (next.phase === 'clearing') {
    if (session.id !== next.clearedFrom) return { rec: next, act: { type: 'resume' } };
    if (now - next.deliveredAt > CLEAR_TIMEOUT_MS) {
      return { rec: failHandover(next, 'Sent /clear but no fresh session appeared.', now), act: null };
    }
    return { rec: next, act: null };
  }

  if (next.phase === 'resuming' && now - next.deliveredAt >= RESUME_SHOW_MS) return { rec: next, act: { type: 'drop' } };
  return { rec: next, act: null };
}

/** The slice of a record the roster frame carries. */
export const handoverWire = (rec) => (rec ? { phase: rec.phase, error: rec.error } : null);

/** What the button shows for the frame's record and the session. */
export function handoverView(wire, session) {
  const phase = wire?.phase || 'idle';
  const titles = {
    idle: 'Handover: Clear\'s prep message, /clear once it has answered, then "welcome back" — one press',
    asking: 'Waiting for the session to answer — press to cancel (nothing is cleared)',
    clearing: '/clear sent — press to skip the welcome line',
    resuming: 'The fresh session was told "welcome back"',
    failed: `${wire?.error || 'The handover stopped.'} Press to try again.`,
  };
  const known = titles[phase] ? phase : 'idle';
  const running = known === 'asking' || known === 'clearing' || known === 'resuming';
  return { phase: known, word: HANDOVER_WORDS[known], disabled: running ? false : !canStart(session), title: titles[known] };
}
