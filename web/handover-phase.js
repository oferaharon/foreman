/*
 * The one-press Handover button beside Clear: what it asks, how it knows the note is done,
 * and what it shows. Pure — no DOM, no fs, no `window` — and imported by both halves: the
 * server's runner (`server/handover.js`) drives the sequence, the composer paints from it.
 * Every word and every message the two halves share is spelled here once.
 *
 * One press, three steps, nobody else's input:
 *
 *   asking    → the request is out (or queued): write your note to
 *               `<stateDir>/handovers/<name>/<stamp>.md`.
 *   clearing  → the file exists with bytes in it and the turn is over; the panel typed `/clear`.
 *   resuming  → the pane's session id changed (`/clear` mints a new one), and the panel typed
 *               one short line pointing the fresh session at the file. Never the note itself.
 *
 * **The session writes the file and the fresh one reads it, on a grant the panel hands out
 * at launch.** In default mode a `Write` *or* a `Read` outside a session's own folder raises
 * a box (measured, `docs/traps/sending.md`), so every role the panel launches carries
 * `handoverRules` (`server/team.js`) — read and write on that folder, nothing else. A session
 * launched before the grant, or started outside the panel, does not have it, and a running
 * session never re-reads its settings: it stops on the box asking to create the note, and
 * `stepHandover` names that box for what it is (`noteBoxed`) instead of a generic stop.
 *
 * Four rules, and each one is the point.
 *
 * **Never `/clear` without a written note.** `stepHandover` only asks for `clear` when the
 * beat says the file holds bytes, and the runner stats it again right before typing.
 *
 * **"Done" needs the file *and* a settled pane.** The roster is a poll behind the send, and a
 * modal makes a session look idle, so a beat that says `idle` proves nothing alone: the file
 * must be there and the session idle with no box and nothing queued. A turn that ends without
 * a file is a failure only once the turn is witnessed (seen working, or a reply after the
 * request) and the pane has stayed settled for `SETTLE_GRACE_MS`, which covers the ~1.8 s
 * spinner frame `parsePane` reads as idle.
 *
 * **A box stops it.** A permission, question, plan or dialog box after the request was
 * delivered is something the maintainer has to answer, so the handover gives up and says so
 * instead of guessing; a press afterwards starts a fresh one. Nothing here answers a box.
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
/** How long `resuming…` stays up once the resume line is delivered. */
export const RESUME_SHOW_MS = 4_000;
/** A failure says so on the button for this long, or until the next press. */
export const FAILED_SHOW_MS = 10 * 60_000;
/** Transcript stamps and the panel's clock are the same Mac's, but not the same read. */
const TS_SLACK_MS = 5_000;

/** What the press types. One line, so the composer never folds it into a paste. */
export const handoverRequest = (file) =>
  `Handover before a /clear: use the Write tool to write a handover note to ${file} for whoever picks this pane up next — ` +
  'what you were doing, decisions made, open items and asks, the next step, and where your durable files are. ' +
  'Then stop: the panel clears this session and points the fresh one at the note.';

/** What the fresh session is told — one line, never the note. */
export const resumeMessage = (file) => `Welcome back — read your handover note at ${file} first, then continue.`;

const baseName = (file) => String(file || '').split('/').pop();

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

/**
 * Is the box on screen the one asking to create *this* note — a session without the
 * handover grant? Read off the parsed permission box: its question says `Do you want to
 * create <stamp>.md?` and its subject is the (relative) path. The stamp is unique per press,
 * so nothing else on the Mac asks about that name.
 */
export function noteBoxed(session, file) {
  const p = session?.prompt;
  const name = baseName(file);
  if (!p || !name) return false;
  return [p.question, p.subject, p.title].some((t) => typeof t === 'string' && t.includes(name));
}

/** Idle, no box, nothing waiting. */
export const settled = (s) => Boolean(s?.interactive && s.status === 'idle' && !boxed(s) && !s.queued?.length);

/** Whether a press may start one now. A busy session is fine — the request queues. */
export function canStart(session) {
  return Boolean(session?.interactive && session.paneId && !boxed(session));
}

/** A fresh record for a press. `itemId` is the queue item when the request was held. */
export function startHandover(session, { file, now, itemId = null }) {
  return {
    phase: 'asking',
    paneId: session.paneId,
    sessionId: session.id,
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

/** The resume line is out (or queued). */
export const resumedHandover = (rec, { now, itemId = null }) => ({
  ...rec,
  phase: 'resuming',
  phaseAt: now,
  itemId,
  deliveredAt: itemId ? null : now,
});

/** What a stop on the note's own box says. */
export const NO_GRANT =
  'Stopped: this session asked permission to write the note, so it has no handover grant — it was launched before ' +
  'handover existed, or outside the panel. Answer or dismiss its box; relaunch it to use handover.';

/**
 * Fold one beat into the record. Never mutates `rec`.
 *
 * Returns `{ rec, act }`, where `act` is what the runner must do now:
 *   `null`              nothing;
 *   `{type: 'drop'}`    forget the record (pane gone, or the run is over);
 *   `{type: 'clear'}`   the note is on disk and the turn is over — stat again, then `/clear`;
 *   `{type: 'resume'}`  type the resume line into the fresh session.
 * A failure comes back as a `failed` record with no act.
 *
 * @param {object} rec
 * @param {object|null} session the roster row on this pane, or null if the pane is gone
 * @param {{noteBytes?: number, messages?: Array, queuedIds?: Iterable<string>, now: number}} beat
 *   `noteBytes` is the note file's size this beat — 0 when it does not exist
 */
export function stepHandover(rec, session, { noteBytes = 0, messages = [], queuedIds = [], now }) {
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
    if (noteBoxed(session, next.file)) return { rec: failHandover(next, NO_GRANT, now), act: null };
    if (boxed(session)) {
      return {
        rec: failHandover(next, 'Stopped: the session is asking you something. Answer it, then press handover again.', now),
        act: null,
      };
    }
    const written = noteBytes > 0;
    if (written && settled(session)) return { rec: next, act: { type: 'clear' } };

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
    if (turnDone && !written) {
      return { rec: failHandover(next, 'The session finished its turn without writing the note — nothing was cleared.', now), act: null };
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
        rec: failHandover(next, `Sent /clear but no fresh session appeared. The note is at ${next.file}.`, now),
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
        title: `Note written to ${wire.file} — /clear sent. Press to skip pointing the fresh session at it`,
      };
    case 'resuming':
      return { phase, word, disabled: false, title: `The fresh session was told to read ${wire.file}` };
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
        title: 'Handover: the session writes a note, then /clear, then the fresh session is told to read it — one press',
      };
  }
}
