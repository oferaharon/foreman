/**
 * The Handover button's driver: Clear's prep message, `/clear` once the session has answered,
 * then "welcome back" — one press. The decisions are `web/handover-phase.js` (pure, shared
 * with the button); this file is the I/O around them.
 *
 * On the server, not in the browser, so a tab closed between the `/clear` and the welcome
 * line does not strand it, and every window shows the same phase (a `handovers` sibling on
 * the roster frame). In memory only: a panel restart forgets one in flight. Everything it
 * types goes through `send` — `sendOrHold` in `index.js` — so it claims the pane first and
 * queues when the pane cannot hear it, exactly as anything typed does.
 */

import {
  canStart,
  clearedHandover,
  failHandover,
  handoverWire,
  resumedHandover,
  startHandover,
  stepHandover,
  WELCOME_BACK,
} from '../web/handover-phase.js';
import { CLEAR_COMMAND, DEFAULT_CLEAR_PREP } from '../web/clear-phase.js';

const itemOf = (result) => (result?.queued ? result.item?.id ?? null : null);

export class HandoverRunner {
  /**
   * @param {object} deps
   * @param {(session: object, text: string) => Promise<{queued?: boolean, item?: {id: string}}>} deps.send
   * @param {(paneId: string) => Array<{id: string}>} deps.queued what waits for a pane
   * @param {(paneId: string, itemId: string) => void} deps.unqueue
   * @param {(session: object) => Promise<Array>} deps.readMessages the session's recent transcript
   * @param {() => void} [deps.onChange] a phase moved — rebroadcast the roster
   * @param {() => number} [deps.now]
   */
  constructor({ send, queued, unqueue, readMessages, onChange = () => {}, now = () => Date.now() }) {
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

  /**
   * A press. `prep` is the browser's `clearPrep` — Clear's own text, a per-browser pref the
   * server cannot read — and blank means Clear's default. A failed record is replaced; a
   * running one is refused (the press is a cancel).
   */
  async start(session, prep) {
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
    const text = String(prep ?? '').trim() || DEFAULT_CLEAR_PREP;
    const now = this.now();
    this.busy.add(paneId);
    try {
      const result = await this.send(session, text);
      const rec = startHandover(session, { text, now, itemId: itemOf(result) });
      this.#set(paneId, rec);
      return handoverWire(rec);
    } finally {
      this.busy.delete(paneId);
    }
  }

  /** A press while one runs: take back anything of ours still queued (a `/clear` above all). */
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
      if (this.recs.get(paneId) !== rec) return; // cancelled while reading
      if (act?.type === 'drop') return this.#set(paneId, null);
      let after = next;
      if (act?.type === 'clear') {
        after = clearedHandover(next, { now: this.now(), itemId: itemOf(await this.send(session, CLEAR_COMMAND)) });
      } else if (act?.type === 'resume') {
        after = resumedHandover(next, { now: this.now(), itemId: itemOf(await this.send(session, WELCOME_BACK)) });
      }
      if (this.recs.get(paneId) !== rec) return; // cancelled while sending
      this.#set(paneId, after);
    } catch (err) {
      const cur = this.recs.get(paneId);
      if (cur) this.#set(paneId, failHandover(cur, `Stopped: ${err.message}`, this.now()));
    } finally {
      this.busy.delete(paneId);
    }
  }
}
