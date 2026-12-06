/*
 * The one-press Handover button beside Clear: what it asks, how it knows the note is done,
 * and what it shows. Pure — no DOM, no fs, no `window` — and imported by both halves: the
 * server's runner (`server/handover.js`) drives the sequence, the composer paints from it.
 * Every word and every message the two halves share is spelled here once.
 *
 * One press, three steps, nobody else's input:
 *
 *   asking    → the request is out (or queued). The session writes its note **as its final
 *               reply**, between two marker lines carrying a nonce.
 *   clearing  → the reply carried a non-empty note, the panel saved it to
 *               `<stateDir>/handovers/<name>/<stamp>.md`, checked the file, and typed `/clear`.
 *   resuming  → the pane's session id changed (`/clear` mints a new one), and the panel typed
 *               the saved note, with its path, into the fresh session.
 *
 * **The panel writes the file, not the session — measured.** A `Write` outside the session's
 * own folder raises a permission box in default mode (v2.1.337, sandbox `alpha`: "Do you want
 * to create new.md?"), so a note the session wrote under `~/.foreman/` would stop every
 * non-auto session on a box; a lead's settings only allow its team dir and a worker's allow
 * nothing outside its worktree. A `Read` of that folder prompts too, so the fresh session is
 * handed the note's text rather than asked to open the file (`resumeMessage`).
 *
 * Four rules, and each one is the point.
 *
 * **Never `/clear` without a written note.** `stepHandover` only ever asks for `save`, and
 * only with a non-empty note read between this handover's own nonce markers; the runner
 * writes it, re-reads the file's size, and only a non-empty file earns `/clear`.
 *
 * **"Done" needs the note *and* a settled pane.** The roster is a poll behind the send, and
 * a modal makes a session look idle, so a beat that says `idle` proves nothing alone: the
 * END marker has to be in the transcript, and the session idle with no box and nothing
 * queued. A turn that ends without a note is a failure only once the turn is witnessed
 * (seen working, or a reply after the request) and the pane has stayed settled for
 * `SETTLE_GRACE_MS`, which covers the ~1.8 s spinner frame `parsePane` reads as idle.
 *
 * **A box stops it.** A permission, question, plan or dialog box after the request was
 * delivered is something the maintainer has to answer, so the handover gives up and says so
 * instead of guessing; a press afterwards starts a fresh one.
 *
 * **A new session id is the clear.** `/clear` mints a new id and transcript in the same
 * pane, so the record is keyed by pane and remembers the id it cleared from. During
 * `asking` a change of id is someone else's `/clear` — a failure — except a pane-only
 * `pane-N` earning its first real id, which is the request writing the first transcript.
 */

import { isPaneOnlyId } from './clear-phase.js';

/** The button's words, lower case — `.ghost-btn` uppercases them. `writing note…` is the
 *  widest; `.handover-btn::before` reads it from `data-widest`, so it is spelled only here. */
export const HANDOVER_WORDS = {
  idle: 'handover',
  asking: 'writing note…',
  clearing: 'clearing…',
  resuming: 'resuming…',
  failed: 'handover ✕',
};
export const HANDOVER_WIDEST = HANDOVER_WORDS.asking;

/** After the request is delivered, how long the note may take before the handover gives up. */
export const NOTE_TIMEOUT_MS = 15 * 60_000;
/** After `/clear` is delivered, how long the pane may take to show a new session id. */
export const CLEAR_TIMEOUT_MS = 90_000;
/** How long a finished-looking pane must stay settled before "no note" is a failure. */
export const SETTLE_GRACE_MS = 6_000;
/** How long `resuming…` stays up once the resume message is delivered. */
export const RESUME_SHOW_MS = 4_000;
/** A failure says so on the button for this long, or until the next press. */
export const FAILED_SHOW_MS = 10 * 60_000;
/** Transcript stamps and the panel's clock are the same Mac's, but not the same read. */
const TS_SLACK_MS = 5_000;

/** Marker lines. Plain `===` lines: anything in angle brackets would be eaten as raw HTML
 *  by the transcript's markdown renderer. */
export const noteStart = (nonce) => `=== HANDOVER ${nonce} ===`;
export const noteEnd = (nonce) => `=== END HANDOVER ${nonce} ===`;

/** What the press types. One line, so the composer never folds it into a paste. */
export function handoverRequest(nonce) {
  return (
    'Handover before a /clear: write a handover note for whoever picks this pane up next — what you were doing, ' +
    'decisions made, open items and asks, the next step, and where your durable files are. ' +
    `Do not save it to a file: put the whole note, in markdown, in your final reply between a line "${noteStart(nonce)}" ` +
    `and a line "${noteEnd(nonce)}". The panel saves it, clears this session and hands the note to the fresh one.`
  );
}

/**
 * What the fresh session is told: the note itself, with the path for the record. The note
 * goes in the message rather than as "read <path>" because a `Read` outside the session's
 * folder raises a permission box in default mode too (measured on the same bench), and a
 * handover that ends on a box the maintainer has to answer is not one press.
 */
export const resumeMessage = (file, note) =>
  `Your handover note from before the /clear is below (saved at ${file}). Continue from it.\n\n${String(note ?? '').trim()}`;

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The note between this handover's markers, from assistant text stamped no earlier than the
 * request — the last complete pair, trimmed, or `null`. Several text records (one per
 * content block) are joined, so a note split across blocks still reads whole.
 * @param {Array<{kind: string, text?: string, ts?: string}>} messages
 */
export function extractNote(messages, nonce, since = 0) {
  if (!Array.isArray(messages) || !nonce) return null;
  const text = messages
    .filter((m) => m?.kind === 'assistant' && typeof m.text === 'string')
    .filter((m) => {
      const ts = Date.parse(m.ts);
      return !Number.isFinite(ts) || ts >= since - TS_SLACK_MS;
    })
    .map((m) => m.text)
    .join('\n');
  const re = new RegExp(`^[ \\t]*${escapeRe(noteStart(nonce))}[ \\t]*$([\\s\\S]*?)^[ \\t]*${escapeRe(noteEnd(nonce))}[ \\t]*$`, 'gm');
  let last = null;
  for (const m of text.matchAll(re)) last = m[1];
  const note = last?.trim();
  return note ? note : null;
}

/** An assistant record after the request — the turn's other witness. */
function replied(messages, since) {
  if (!Array.isArray(messages)) return false;
  return messages.some((m) => {
    if (m?.kind !== 'assistant') return false;
    const ts = Date.parse(m.ts);
    return Number.isFinite(ts) && ts >= since - TS_SLACK_MS;
  });
}

/** Something on the pane that only a human may answer. */
export const boxed = (s) => Boolean(s?.prompt || s?.question || s?.plan || s?.dialog);

/** Idle, no box, nothing waiting. */
export const settled = (s) => Boolean(s?.interactive && s.status === 'idle' && !boxed(s) && !s.queued?.length);

/** Whether a press may start one now. A busy session is fine — the request queues. */
export function canStart(session) {
  return Boolean(session?.interactive && session.paneId && !boxed(session));
}

/** A fresh record for a press. `itemId` is the queue item when the request was held. */
export function startHandover(session, { nonce, file, now, itemId = null }) {
  return {
    phase: 'asking',
    paneId: session.paneId,
    sessionId: session.id,
    nonce,
    file,
    startedAt: now,
    phaseAt: now,
    itemId,
    deliveredAt: itemId ? null : now,
    sawBusy: false,
    settledSince: null,
    clearedFrom: null,
    error: null,
  };
}

export const failHandover = (rec, error, now) => ({ ...rec, phase: 'failed', error, phaseAt: now, itemId: null });

/** `/clear` is out (or queued); wait for the pane's id to move. */
export const clearedHandover = (rec, { now, itemId = null }) => ({
  ...rec,
  phase: 'clearing',
  phaseAt: now,
  clearedFrom: rec.sessionId,
  itemId,
  deliveredAt: itemId ? null : now,
});

/** The resume message is out (or queued). */
export const resumedHandover = (rec, { now, itemId = null }) => ({
  ...rec,
  phase: 'resuming',
  phaseAt: now,
  itemId,
  deliveredAt: itemId ? null : now,
});

/**
 * Fold one beat into the record. Never mutates `rec`.
 *
 * Returns `{ rec, act }`, where `act` is what the runner must do now:
 *   `null`                     nothing;
 *   `{type: 'drop'}`           forget the record (pane gone, or the run is over);
 *   `{type: 'save', note}`     save the note, then — only on a non-empty file — `/clear`;
 *   `{type: 'resume'}`         type the resume message into the fresh session.
 * A failure comes back as a `failed` record with no act.
 *
 * @param {object} rec
 * @param {object|null} session the roster row on this pane, or null if the pane is gone
 * @param {{messages?: Array, queuedIds?: Set<string>|string[], now: number}} beat
 */
export function stepHandover(rec, session, { messages = [], queuedIds = [], now }) {
  if (!rec) return { rec: null, act: null };
  if (rec.phase === 'failed') {
    return now - rec.phaseAt > FAILED_SHOW_MS ? { rec, act: { type: 'drop' } } : { rec, act: null };
  }
  if (!session) return { rec, act: { type: 'drop' } };

  const waiting = new Set(queuedIds);
  let next = rec;
  // Our own item still in the queue: nothing to judge yet, and no clock runs — the cancel is
  // the way out of a queue that never drains.
  if (next.itemId && waiting.has(next.itemId)) return { rec: next, act: null };
  if (!next.deliveredAt) next = { ...next, deliveredAt: now, itemId: null };

  if (next.phase === 'asking') {
    if (session.id !== next.sessionId) {
      if (!isPaneOnlyId(next.sessionId)) {
        return { rec: failHandover(next, 'The conversation was cleared elsewhere before the note was written.', now), act: null };
      }
      next = { ...next, sessionId: session.id };
    }
    if (boxed(session)) {
      return {
        rec: failHandover(next, 'Stopped: the session is asking you something. Answer it, then press handover again.', now),
        act: null,
      };
    }
    const note = extractNote(messages, next.nonce, next.deliveredAt);
    if (note && settled(session)) return { rec: next, act: { type: 'save', note } };

    if (!next.sawBusy && session.status === 'working' && !session.queued?.length) next = { ...next, sawBusy: true };
    if (settled(session)) {
      if (next.settledSince == null) next = { ...next, settledSince: now };
    } else if (next.settledSince != null) {
      next = { ...next, settledSince: null };
    }
    const turnDone =
      (next.sawBusy || replied(messages, next.deliveredAt)) &&
      next.settledSince != null &&
      now - next.settledSince >= SETTLE_GRACE_MS;
    if (turnDone && !note) {
      return { rec: failHandover(next, 'The session finished its turn without writing a note — nothing was cleared.', now), act: null };
    }
    if (now - next.deliveredAt > NOTE_TIMEOUT_MS) {
      return { rec: failHandover(next, 'Timed out waiting for the note — nothing was cleared.', now), act: null };
    }
    return { rec: next, act: null };
  }

  if (next.phase === 'clearing') {
    if (session.id !== next.clearedFrom) return { rec: next, act: { type: 'resume' } };
    if (now - next.deliveredAt > CLEAR_TIMEOUT_MS) {
      return {
        rec: failHandover(next, `Sent /clear but no fresh session appeared. The note is saved at ${next.file}.`, now),
        act: null,
      };
    }
    return { rec: next, act: null };
  }

  if (next.phase === 'resuming') {
    return now - next.deliveredAt >= RESUME_SHOW_MS ? { rec: next, act: { type: 'drop' } } : { rec: next, act: null };
  }
  return { rec: next, act: null };
}

/** The slice of a record the roster frame carries — nothing the button does not draw. */
export const handoverWire = (rec) => (rec ? { phase: rec.phase, file: rec.file, error: rec.error } : null);

/**
 * What the button shows.
 * @param {{phase: string, file?: string, error?: string}|null} wire the frame's record for this pane
 * @param {object|null} session
 * @returns {{phase: string, word: string, disabled: boolean, title: string}}
 */
export function handoverView(wire, session) {
  const phase = wire?.phase || 'idle';
  const word = HANDOVER_WORDS[phase] || HANDOVER_WORDS.idle;
  switch (phase) {
    case 'asking':
      return { phase, word, disabled: false, title: 'Waiting for the handover note — press to cancel (nothing is cleared)' };
    case 'clearing':
      return {
        phase,
        word,
        disabled: false,
        title: `Note saved at ${wire.file} — /clear sent. Press to skip telling the fresh session about it`,
      };
    case 'resuming':
      return { phase, word, disabled: false, title: `The fresh session was handed the note saved at ${wire.file}` };
    case 'failed':
      return {
        phase,
        word,
        disabled: !canStart(session),
        title: `${wire.error || 'The handover stopped.'} Press to try again.`,
      };
    default:
      return {
        phase: 'idle',
        word,
        disabled: !canStart(session),
        title: 'Handover: ask for a note, save it, /clear, then hand the note to the fresh session — one press',
      };
  }
}
