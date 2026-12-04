import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { STATE_DIR } from './config.js';

const FILE = path.join(STATE_DIR, 'queue.json');

/** Enough to type ahead of a long tool run; small enough that a runaway is visible. Also the
 *  cap on what `hibernate.js` holds for a sleeper, since those land in this queue on wake. */
export const MAX_PER_PANE = 20;

/** Where the frozen flags live inside `queue.json`, beside the per-pane lists. Not a pane id —
 *  tmux spells every one `%N` — and an older panel's loader skips it, because it skips any
 *  value that is not an array. So the file stays readable in both directions. */
const FROZEN_KEY = '$frozen';

/** Backoff after a failed delivery, so a stuck pane isn't retried every poll. */
const RETRY_MS = [2_000, 5_000, 15_000, 30_000];

/**
 * Messages waiting for a session to be ready to hear them.
 *
 * Keyed by **pane**, not by session id. A session id is the transcript's identity and it
 * rotates — `/clear` mints a new one, and a pane you haven't spoken to yet has none at
 * all. The pane is what you are actually typing into, and it survives all of that.
 *
 * On disk so it survives a browser tab closing, which is the whole point: v1 held the
 * held message in `state.queued` and lost it with the window.
 *
 * Surviving a *restart* is the same store's problem, and it needs a guard: tmux pane ids
 * restart at `%0` with a new server, so `%19` tomorrow is a different session's pane
 * entirely. Each item remembers the tmux session's creation time, and `prune` drops
 * anything whose pane has been replaced rather than delivering to a stranger.
 *
 * **A pane's queue can be frozen**, and an interrupt is what freezes it. Without that, the
 * Escape left a composer the flusher read as free and typed the *oldest* waiting message —
 * maybe forty minutes stale — into it, and the interrupt's own text went to the back of the
 * line: the worker started again on the stale message, and the urgent one waited behind
 * it. Frozen, `due` hands out nothing but **urgent** items — an interrupt's own text, which
 * `add` puts ahead of everything ordinary — until someone `release`s it. A frozen queue
 * that empties, or whose pane goes, is not frozen any more: the flag is about *these*
 * messages, never a standing state of the pane. The flag is on disk with the items, so a
 * restart does not quietly thaw a pile someone deliberately stopped.
 */
export class MessageQueue extends EventEmitter {
  /** @param {string} [file] override the store location (tests) */
  constructor(file = FILE) {
    super();
    this.file = file;
    this.byPane = new Map(); // paneId -> item[]
    this.frozenPanes = new Map(); // paneId -> {at}
    this.seq = 0;
    this.dirty = false;
    this.#load();

    this.timer = setInterval(() => this.#flush(), 2000);
    this.timer.unref?.();
  }

  #load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      for (const [paneId, items] of Object.entries(raw)) {
        if (!Array.isArray(items)) continue;
        const clean = items.filter((i) => i && typeof i.id === 'string' && typeof i.text === 'string');
        // The cap counts ordinary messages only — an interrupt's text is never refused for
        // a full queue, so it is never cut off a reloaded one either.
        let ordinary = 0;
        const kept = clean.filter((i) => i.urgent || (ordinary += 1) <= MAX_PER_PANE);
        if (kept.length) this.byPane.set(paneId, kept);
      }
      const frozen = raw[FROZEN_KEY];
      if (frozen && typeof frozen === 'object' && !Array.isArray(frozen)) {
        for (const [paneId, f] of Object.entries(frozen)) {
          // A flag with nothing under it froze nothing; it is dropped, not carried.
          if (this.byPane.has(paneId)) this.frozenPanes.set(paneId, { at: Number(f?.at) || 0 });
        }
      }
    } catch {
      /* first run, or hand-edited into nonsense — start clean */
    }
  }

  #flush() {
    if (!this.dirty) return;
    this.dirty = false;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const out = Object.fromEntries(this.byPane);
      if (this.frozenPanes.size) out[FROZEN_KEY] = Object.fromEntries(this.frozenPanes);
      fs.writeFileSync(this.file, JSON.stringify(out, null, 2));
    } catch {
      /* best-effort */
    }
  }

  /** Write now rather than waiting for the next tick (tests, shutdown). */
  flush() {
    this.#flush();
  }

  #touch() {
    this.dirty = true;
    this.emit('changed');
  }

  /** What's waiting for a pane, oldest first. Copies, so callers can't mutate the store. */
  list(paneId) {
    return (this.byPane.get(paneId) || []).map((i) => ({ ...i }));
  }

  size(paneId) {
    return this.byPane.get(paneId)?.length || 0;
  }

  /** `{at}` while this pane's queue is frozen, else null. */
  frozen(paneId) {
    const f = this.frozenPanes.get(paneId);
    return f ? { ...f } : null;
  }

  /**
   * Stop delivering this pane's waiting messages until someone says otherwise. Nothing
   * waiting means nothing to freeze, so an empty queue stays unfrozen — what arrives later
   * was sent after the interrupt, by someone who knew about it.
   *
   * @returns {boolean} whether this call froze it (false: empty, or already frozen)
   */
  freeze(paneId, now = Date.now()) {
    if (!this.size(paneId) || this.frozenPanes.has(paneId)) return false;
    this.frozenPanes.set(paneId, { at: now });
    this.#touch();
    return true;
  }

  /** Let ordinary one-per-idle delivery resume. False when it was not frozen. */
  release(paneId) {
    if (!this.frozenPanes.delete(paneId)) return false;
    this.#touch();
    return true;
  }

  /** Drop everything waiting for a pane. The count dropped. */
  clear(paneId) {
    const n = this.size(paneId);
    const wasFrozen = this.frozenPanes.delete(paneId);
    if (!n && !wasFrozen) return 0;
    this.byPane.delete(paneId);
    this.#touch();
    return n;
  }

  /**
   * @param {string} paneId
   * @param {string} text
   * @param {{paneCreatedMs?: number, now?: number, urgent?: boolean}} [ctx]
   *   `urgent` is an interrupt's own text: it goes ahead of every ordinary message (behind
   *   any earlier urgent one, so two interrupts keep the order they were sent in), a frozen
   *   queue still delivers it, and a full queue does not refuse it.
   */
  add(paneId, text, { paneCreatedMs = null, now = Date.now(), urgent = false } = {}) {
    const items = this.byPane.get(paneId) || [];
    if (!urgent && items.filter((i) => !i.urgent).length >= MAX_PER_PANE) {
      throw new Error(`This session already has ${MAX_PER_PANE} messages waiting.`);
    }
    this.seq += 1;
    const item = {
      id: `${now.toString(36)}-${this.seq.toString(36)}`,
      text,
      at: now,
      paneCreatedMs,
      attempts: 0,
      nextTryAt: 0,
      error: null,
      ...(urgent ? { urgent: true } : {}),
    };
    if (urgent) {
      const at = items.findIndex((i) => !i.urgent);
      items.splice(at < 0 ? items.length : at, 0, item);
    } else {
      items.push(item);
    }
    this.byPane.set(paneId, items);
    this.#touch();
    return { ...item };
  }

  remove(paneId, id) {
    const items = this.byPane.get(paneId);
    if (!items) return false;
    const at = items.findIndex((i) => i.id === id);
    if (at < 0) return false;
    items.splice(at, 1);
    if (!items.length) {
      this.byPane.delete(paneId);
      // Emptied — by delivery or by hand — is no longer frozen.
      this.frozenPanes.delete(paneId);
    }
    this.#touch();
    return true;
  }

  /**
   * The next message due for delivery, or null if the queue is empty, backing off, or
   * frozen with nothing urgent at its head. Urgent items sit at the front, so "the head is
   * urgent" and "something urgent is waiting" are the same question.
   */
  due(paneId, now = Date.now()) {
    const head = this.byPane.get(paneId)?.[0];
    if (!head) return null;
    if (this.frozenPanes.has(paneId) && !head.urgent) return null;
    return head.nextTryAt > now ? null : { ...head };
  }

  /** It went. Drop it. */
  settle(paneId, id) {
    return this.remove(paneId, id);
  }

  /**
   * It didn't go. Keep it — losing what someone typed is the thing this module exists to
   * prevent — but back off, so a pane that keeps refusing isn't hammered every poll.
   */
  fail(paneId, id, message, now = Date.now()) {
    const item = this.byPane.get(paneId)?.find((i) => i.id === id);
    if (!item) return;
    item.attempts += 1;
    item.error = message;
    item.nextTryAt = now + RETRY_MS[Math.min(item.attempts - 1, RETRY_MS.length - 1)];
    this.#touch();
  }

  /**
   * Forget panes that are gone, and panes that are only nominally the same.
   *
   * @param {Map<string, number|null>} livePanes paneId -> tmux session creation time
   */
  prune(livePanes) {
    let changed = false;
    for (const [paneId, items] of this.byPane) {
      const created = livePanes.get(paneId);
      const gone = !livePanes.has(paneId);
      // A pane id that came back with a different birthday belongs to a different
      // tmux server, and so to a different session.
      const replaced =
        !gone && items.some((i) => i.paneCreatedMs && created && i.paneCreatedMs !== created);
      if (gone || replaced) {
        this.byPane.delete(paneId);
        this.frozenPanes.delete(paneId);
        changed = true;
      }
    }
    for (const paneId of this.frozenPanes.keys()) {
      if (!this.byPane.has(paneId)) {
        this.frozenPanes.delete(paneId);
        changed = true;
      }
    }
    if (changed) this.#touch();
  }

  stop() {
    clearInterval(this.timer);
    this.#flush();
  }
}
