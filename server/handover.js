/**
 * The Handover button's driver: one press asks a session for a handover note, saves it,
 * `/clear`s the session and tells the fresh one to read the note. The decisions are
 * `web/handover-phase.js` (pure, shared with the button); this file is the I/O around them.
 *
 * **On the server, not in the browser**, for the reason `POST /send` gives about v1's queue:
 * a sequence the browser drove would die with the tab, and this one has a `/clear` in the
 * middle of it — a tab closed between the `/clear` and the resume message leaves a fresh
 * session that never hears about its note. Here it runs off the roster's own `tick`, every
 * client sees the same phase (a `handovers` sibling on the roster frame, never a field on a
 * row), and a press on one device can be cancelled from another. In memory only: a panel
 * restart forgets a handover in flight, and the worst that leaves is a saved note nobody
 * was told about.
 *
 * Everything it types goes through `send` — `sendOrHold` in `index.js` — so it claims the
 * pane first and queues when the pane cannot hear it, exactly as anything typed does.
 */

import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  canStart,
  clearedHandover,
  failHandover,
  handoverRequest,
  handoverWire,
  resumedHandover,
  resumeMessage,
  startHandover,
  stepHandover,
} from '../web/handover-phase.js';
import { CLEAR_COMMAND } from '../web/clear-phase.js';

/** Where notes live, under the state dir — never in a repo. */
export const HANDOVERS_DIR = 'handovers';

/** A tmux session name as one safe path segment. */
export const safeSegment = (name) => String(name || 'session').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+/, '') || 'session';

/** `2026-12-06T02-35-21-123Z` — sortable, and no `:` for Finder to choke on. */
export const stamp = (now) => new Date(now).toISOString().replace(/[:.]/g, '-');

/** `<stateDir>/handovers/<name>/<stamp>.md` */
export const notePath = (stateDir, name, now) => path.join(stateDir, HANDOVERS_DIR, safeSegment(name), `${stamp(now)}.md`);

export class HandoverRunner {
  /**
   * @param {object} deps
   * @param {string} deps.stateDir
   * @param {(session: object, text: string) => Promise<{queued?: boolean, item?: {id: string}}>} deps.send
   * @param {(paneId: string) => Array<{id: string}>} deps.queued what waits for a pane
   * @param {(paneId: string, itemId: string) => void} deps.unqueue
   * @param {(session: object) => Promise<Array>} deps.readMessages the session's recent transcript
   * @param {() => void} [deps.onChange] a phase moved — rebroadcast the roster
   * @param {() => number} [deps.now]
   */
  constructor({ stateDir, send, queued, unqueue, readMessages, onChange = () => {}, now = () => Date.now() }) {
    this.stateDir = stateDir;
    this.send = send;
    this.queued = queued;
    this.unqueue = unqueue;
    this.readMessages = readMessages;
    this.onChange = onChange;
    this.now = now;
    this.recs = new Map(); // paneId -> record
    this.busy = new Set(); // paneIds with I/O in flight — one step at a time per pane
  }

  /** `{paneId: wire}` for the roster frame. */
  views() {
    const out = {};
    for (const [paneId, rec] of this.recs) out[paneId] = handoverWire(rec);
    return out;
  }

  get(paneId) {
    return this.recs.get(paneId) || null;
  }

  #set(paneId, rec) {
    const before = JSON.stringify(handoverWire(this.recs.get(paneId) || null));
    if (rec) this.recs.set(paneId, rec);
    else this.recs.delete(paneId);
    if (JSON.stringify(handoverWire(rec)) !== before) this.onChange();
  }

  /** A press. A failed record is replaced; a running one is refused (the press is a cancel). */
  async start(session) {
    if (!canStart(session)) {
      const err = new Error('This session cannot take a handover right now — it has no pane, or it is asking you something.');
      err.status = 409;
      throw err;
    }
    const paneId = session.paneId;
    const live = this.recs.get(paneId);
    if ((live && live.phase !== 'failed') || this.busy.has(paneId)) {
      const err = new Error('A handover is already running here.');
      err.status = 409;
      throw err;
    }
    const now = this.now();
    const nonce = crypto.randomBytes(3).toString('hex');
    const file = notePath(this.stateDir, session.tmuxSession, now);
    this.busy.add(paneId);
    try {
      const result = await this.send(session, handoverRequest(nonce));
      const rec = startHandover(session, { nonce, file, now, itemId: result?.queued ? result.item?.id ?? null : null });
      this.#set(paneId, rec);
      return handoverWire(rec);
    } finally {
      this.busy.delete(paneId);
    }
  }

  /**
   * A press while one runs. Takes back anything of ours still queued — above all a queued
   * `/clear` — and forgets the record. A request already typed cannot be un-typed: the
   * session will still answer it, and nothing more happens.
   */
  cancel(paneId) {
    const rec = this.recs.get(paneId);
    if (!rec) return false;
    if (rec.itemId) {
      try {
        this.unqueue(paneId, rec.itemId);
      } catch {
        /* already gone */
      }
    }
    this.#set(paneId, null);
    return true;
  }

  /** One roster beat. */
  async tick(sessions) {
    const byPane = new Map((sessions || []).filter((s) => s?.paneId).map((s) => [s.paneId, s]));
    await Promise.all([...this.recs.keys()].map((paneId) => this.#step(paneId, byPane.get(paneId) || null)));
  }

  async #step(paneId, session) {
    if (this.busy.has(paneId)) return;
    const rec = this.recs.get(paneId);
    if (!rec) return;
    this.busy.add(paneId);
    try {
      const now = this.now();
      const messages = rec.phase === 'asking' && session ? await this.readMessages(session).catch(() => []) : [];
      const queuedIds = (this.queued(paneId) || []).map((i) => i.id);
      const { rec: next, act } = stepHandover(rec, session, { messages, queuedIds, now });
      // A cancel landed while the transcript was being read: it wins.
      if (this.recs.get(paneId) !== rec) return;
      if (act?.type === 'drop') return this.#set(paneId, null);
      let after = next;
      if (act?.type === 'save') after = await this.#saveAndClear(next, session, act.note, rec);
      else if (act?.type === 'resume') after = await this.#resume(next, session);
      // Cancelled while that was in flight: the cancel already took back what it could.
      if (this.recs.get(paneId) !== rec) return;
      this.#set(paneId, after);
    } catch (err) {
      const cur = this.recs.get(paneId);
      if (cur) this.#set(paneId, failHandover(cur, `Stopped: ${err.message}`, this.now()));
    } finally {
      this.busy.delete(paneId);
    }
  }

  /** The one door to `/clear`: a note on disk with bytes in it, or no `/clear`. */
  async #saveAndClear(rec, session, note, held) {
    const now = this.now();
    try {
      await fsp.mkdir(path.dirname(rec.file), { recursive: true });
      await fsp.writeFile(rec.file, `${note}\n`, { flag: 'wx' });
      const { size } = await fsp.stat(rec.file);
      if (!(size > 0)) throw new Error('the saved note is empty');
    } catch (err) {
      return failHandover(rec, `Could not save the note (${err.message}) — nothing was cleared.`, now);
    }
    if (this.recs.get(rec.paneId) !== held) return null; // cancelled mid-write: no /clear
    const result = await this.send(session, CLEAR_COMMAND);
    return clearedHandover(rec, { now: this.now(), itemId: result?.queued ? result.item?.id ?? null : null });
  }

  /** What the fresh session gets is what is on disk, read back now. */
  async #resume(rec, session) {
    const note = await fsp.readFile(rec.file, 'utf8');
    const result = await this.send(session, resumeMessage(rec.file, note));
    return resumedHandover(rec, { now: this.now(), itemId: result?.queued ? result.item?.id ?? null : null });
  }
}
