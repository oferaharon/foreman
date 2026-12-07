import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIR } from './config.js';

const FILE = path.join(STATE_DIR, 'pins.json');

/**
 * The sessions you want to keep hold of.
 *
 * The rail sorts itself: whatever is blocked or unread climbs, everything else falls by
 * recency. That is right for triage and wrong for the one session you are actually
 * working in, which slides down the moment two others so much as blink. A pin nails a
 * row to the top and leaves it there.
 *
 * Keyed by **pane**, for the same reasons as `queue.js`: a session id rotates with every
 * `/clear`, and a pane you haven't spoken to yet has none at all. Pinning follows the
 * terminal, so clearing a conversation doesn't quietly unpin it.
 *
 * On disk so two browser windows agree and a reload doesn't forget — and with the same
 * birthday guard the queue carries, because tmux hands out `%0`, `%1`, … afresh with each
 * new server, and an inherited pin would sit a stranger at the top of your rail.
 *
 * **The order is the Map's own order**, and it is the maintainer's: a new pin goes to the
 * bottom, the rail's grip rearranges them (`reorder`), and unpinning takes a pin out of the
 * order with it. On disk each pin carries its position as `order`; `at` is still written
 * beside it although nothing here sorts by it any more, because a build from before the
 * order existed drops any pin without a numeric `at` — and sorts by it. That rollback keeps
 * every pin and loses only the arrangement (`#load` copies named fields, so `order` is
 * dropped on that build's first flush): back up `pins.json` before rolling back past it.
 */
/**
 * One line of the pin trail. Every change to who is pinned, or in what order, is written to
 * the panel's own log under the fixed prefix `pin:` — `grep 'pin:' foreman.log`. A sleeper has
 * no pane, so its pane id is `-`.
 */
export function pinLine(action, paneId, name, why, now = Date.now()) {
  return `pin: ${new Date(now).toISOString()} ${action} ${paneId || '-'} ${name || '(name unknown)'} — ${why}`;
}

export class PinStore {
  /**
   * @param {string} [file] override the store location (tests)
   * @param {{log?: (line: string) => void}} [opts] where the pin trail goes; silent without one
   */
  constructor(file = FILE, { log = () => {} } = {}) {
    this.file = file;
    this.log = log;
    // paneId -> { at, paneCreatedMs, name }, in the pinned group's order. `name` is the tmux
    // session, kept only so the trail can still name a pane that is gone.
    this.pins = new Map();
    this.dirty = false;
    this.#load();

    this.timer = setInterval(() => this.#flush(), 2000);
    this.timer.unref?.();
  }

  /** Write one line of the trail. */
  note(action, paneId, name, why) {
    this.log(pinLine(action, paneId, name, why));
  }

  #load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const kept = [];
      for (const [paneId, v] of Object.entries(raw)) {
        if (!v || typeof v.at !== 'number') {
          this.note('dropped', paneId, v?.name, 'load: skipped an entry in pins.json with no numeric `at`');
          continue;
        }
        const name = typeof v.name === 'string' ? v.name : null;
        kept.push({ paneId, at: v.at, paneCreatedMs: v.paneCreatedMs ?? null, name, order: v.order });
      }
      // By the stored position; a file written before there was one sorts by pin time,
      // which is the order the rail used to draw it in. `NaN || …` falls through to `at`.
      const pos = (v) => (Number.isFinite(v.order) ? v.order : Infinity);
      kept.sort((a, b) => pos(a) - pos(b) || a.at - b.at);
      for (const v of kept) this.pins.set(v.paneId, { at: v.at, paneCreatedMs: v.paneCreatedMs, name: v.name });
    } catch (err) {
      /* first run, or hand-edited into nonsense — start clean */
      if (err.code !== 'ENOENT') this.note('dropped', null, 'every pin', `load: pins.json could not be read (${err.message})`);
    }
  }

  #flush() {
    if (!this.dirty) return;
    this.dirty = false;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const out = {};
      let order = 0;
      for (const [paneId, v] of this.pins) out[paneId] = { ...v, order: order++ };
      fs.writeFileSync(this.file, JSON.stringify(out, null, 2));
    } catch {
      /* best-effort */
    }
  }

  /** Write now rather than waiting for the next tick (tests, shutdown). */
  flush() {
    this.#flush();
  }

  has(paneId) {
    return Boolean(paneId) && this.pins.has(paneId);
  }

  /** Every pinned pane, top of the pinned group first. */
  order() {
    return [...this.pins.keys()];
  }

  /** Where this pane sits in the pinned group (0 is the top), or null when it isn't pinned. */
  rank(paneId) {
    const i = this.order().indexOf(paneId);
    return i < 0 ? null : i;
  }

  /**
   * Put the pinned group in this order — the drag's write.
   *
   * It may only *rearrange*: the list must name every pin exactly once and nothing else, so
   * a client working from a roster a beat old can neither pin nor unpin by accident.
   *
   * @param {unknown} paneIds the whole pinned group, top first
   * @param {{why?: string}} [ctx] who asked, for the trail
   * @returns {{changed: boolean} | {refused: 'malformed'|'stale', error: string}}
   */
  reorder(paneIds, { why = 'unspecified' } = {}) {
    const problem = pinOrderProblem(this.order(), paneIds);
    if (problem) return problem;
    const now = this.order();
    if (paneIds.every((id, i) => id === now[i])) return { changed: false };
    this.pins = new Map(paneIds.map((id) => [id, this.pins.get(id)]));
    this.dirty = true;
    // One line for the whole move: every pin, top first.
    const rest = paneIds.slice(1).map((id) => `, ${id} ${this.pins.get(id).name || '(name unknown)'}`);
    this.note('reordered', paneIds[0], `${this.pins.get(paneIds[0]).name || '(name unknown)'}${rest.join('')}`, why);
    return { changed: true };
  }

  /**
   * @param {string} paneId
   * @param {boolean} pinned
   * @param {{paneCreatedMs?: number|null, now?: number, name?: string|null, why?: string}} [ctx]
   *   `name` and `why` are for the trail
   * @returns {boolean} whether it changed anything
   */
  set(paneId, pinned, { paneCreatedMs = null, now = Date.now(), name = null, why = 'unspecified' } = {}) {
    if (!paneId) return false;
    if (pinned) {
      // Already pinned: don't reshuffle the order — unless the pin on file is for an earlier
      // pane that held this id. `prune` drops those, but only on the next roster poll, and a
      // relaunch that takes the tmux server down and back inside one poll gets `%0` again
      // straight away: the stale pin made this a no-op, `prune` then saw the birthday change
      // and dropped it, and the relaunched session came back unpinned. Same birthday rule as
      // `prune`, applied at the moment it matters.
      //
      // A new pin goes to the bottom of the group, and so does that replacement: the dead
      // pane's place is not this one's to inherit. Deleting first is what moves it — a Map
      // keeps an existing key where it was. The re-pin paths put it back where its *name*
      // was afterwards (`carryPinOrder`).
      const had = this.pins.get(paneId);
      const stale = had && paneCreatedMs && had.paneCreatedMs && had.paneCreatedMs !== paneCreatedMs;
      if (had && !stale) return false;
      this.pins.delete(paneId);
      this.pins.set(paneId, { at: now, paneCreatedMs, name });
      if (stale) {
        this.note('replaced-stale', paneId, name, `${why}; the pin on file was ${had.name || '(name unknown)'}, born ${had.paneCreatedMs}, this pane born ${paneCreatedMs}`);
      } else {
        this.note('pinned', paneId, name, why);
      }
    } else {
      const had = this.pins.get(paneId);
      if (!this.pins.delete(paneId)) return false;
      this.note('unpinned', paneId, name || had.name, why);
    }
    this.dirty = true;
    return true;
  }

  /**
   * Forget panes that are gone, and panes that are only nominally the same.
   *
   * @param {Map<string, number|null>} livePanes paneId -> tmux session creation time
   * @param {{panes?: Array<{paneId: string, tmuxSession?: string, command?: string}>,
   *          readAt?: number|null}} [ctx] for the trail only, and nothing here decides on it:
   *   every pane tmux listed (Claude or not), and when it was asked
   */
  prune(livePanes, { panes = [], readAt = null } = {}) {
    const seen = new Map(panes.map((p) => [p.paneId, p]));
    let changed = false;
    for (const [paneId, pin] of this.pins) {
      const created = livePanes.get(paneId);
      const gone = !livePanes.has(paneId);
      // A pane id that came back with a different birthday belongs to a different tmux
      // server, and so to a different session.
      const replaced = !gone && pin.paneCreatedMs && created && pin.paneCreatedMs !== created;
      const now = seen.get(paneId);
      if (gone || replaced) {
        this.pins.delete(paneId);
        changed = true;
        this.note('dropped', paneId, pin.name || now?.tmuxSession, dropReason(pin, { replaced, created, now, readAt }));
      } else if (now?.tmuxSession && now.tmuxSession !== pin.name) {
        pin.name = now.tmuxSession; // remembered while it can still be read
        changed = true;
      }
    }
    if (changed) this.dirty = true;
  }

  stop() {
    clearInterval(this.timer);
    this.#flush();
  }
}

/** What `prune` saw when it dropped a pin, in words. */
function dropReason(pin, { replaced, created, now, readAt }) {
  const age = `pinned ${Math.round((Date.now() - pin.at) / 1000)}s ago`;
  if (replaced) {
    return `prune: birthday mismatch (pin born ${pin.paneCreatedMs}, pane now born ${created}${now?.tmuxSession ? ` as ${now.tmuxSession}` : ''}); ${age}`;
  }
  let where = 'pane not in tmux';
  if (now && now.command === undefined) where = "tmux's line for the pane was cut short, so its command could not be read";
  else if (now) where = `pane still there running \`${now.command}\`, not claude`;
  // A pin made after the poll asked tmux is being judged against a list that could not hold it.
  const late = readAt != null && pin.at >= readAt ? '; pinned AFTER this poll read tmux' : '';
  return `prune: gone (${where}); ${age}${late}`;
}

/**
 * Why `proposed` is not a rearrangement of `current`, or null when it is.
 *
 * `malformed` is a body no client of this panel would send; `stale` is one that was right a
 * moment ago — a pin made or dropped between the roster frame the drag was read off and the
 * write — and the answer to it is a fresh roster, not an error the reader can act on.
 *
 * @param {string[]} current the store's order now
 * @param {unknown} proposed
 * @returns {{refused: 'malformed'|'stale', error: string} | null}
 */
export function pinOrderProblem(current, proposed) {
  if (!Array.isArray(proposed) || proposed.some((id) => typeof id !== 'string' || !id)) {
    return { refused: 'malformed', error: 'The order has to be a list of pane ids.' };
  }
  if (new Set(proposed).size !== proposed.length) {
    return { refused: 'malformed', error: 'That order names one session twice.' };
  }
  const have = new Set(current);
  if (proposed.some((id) => !have.has(id)) || proposed.length !== current.length) {
    return {
      refused: 'stale',
      error: 'The pinned sessions changed while you were moving one — nothing was reordered.',
    };
  }
  return null;
}

/**
 * The pinned group's order after a relaunch or a restore, carried over **by session name**.
 *
 * Every re-pin path launches new panes, and a relaunch that takes the tmux server down
 * numbers them from `%0` again, so a pane id says nothing about where a pin used to be. The
 * session name is the contract that survives (launch#relaunching-the-whole-bench), so the
 * caller says which names were pinned in what order, and which panes it has just pinned
 * again (`moved`, each with the name it was *saved* under, since a relaunch can mint a new
 * one). Those go back where their name was; every other pin is an anchor and does not move.
 *
 * A moved pin lands just below the last anchor whose name came before its own, or — when no
 * anchor did — just above the first whose name came after. That reproduces `wanted` exactly
 * whenever the anchors were in that order to begin with (a relaunch: `wanted` is the group
 * as it stood a minute ago), and when they are not — a restore of an old save into a bench
 * rearranged since — it still never moves a pin this restore did not make. A moved pin whose
 * name was not in `wanted` (a lead pinned from birth that had been unpinned) stays at the
 * bottom. Pure, and it never drops or duplicates a pin.
 *
 * @param {Array<string|null>} wanted session names, top of the pinned group first
 * @param {Array<{paneId: string, name?: string|null}>} current the store's pins, in order
 * @param {Set<string>} moved pane ids this caller has just pinned again
 * @returns {string[]} every current pane id, once
 */
export function carryPinOrder(wanted, current, moved) {
  const rank = new Map();
  wanted.forEach((name, i) => {
    if (name && !rank.has(name)) rank.set(name, i);
  });
  const rankOf = (c) => (c.name && rank.has(c.name) ? rank.get(c.name) : null);

  const out = current.filter((c) => !moved.has(c.paneId));
  const placing = current.filter((c) => moved.has(c.paneId) && rankOf(c) != null);
  const unplaced = current.filter((c) => moved.has(c.paneId) && rankOf(c) == null);
  placing.sort((a, b) => rankOf(a) - rankOf(b));

  for (const c of placing) {
    const r = rankOf(c);
    let at = -1;
    out.forEach((o, i) => {
      if (rankOf(o) != null && rankOf(o) < r) at = i;
    });
    if (at >= 0) out.splice(at + 1, 0, c);
    else {
      const above = out.findIndex((o) => rankOf(o) != null && rankOf(o) > r);
      if (above >= 0) out.splice(above, 0, c);
      else out.push(c);
    }
  }
  return [...out, ...unplaced].map((c) => c.paneId);
}

/**
 * The pinned group as a drop sends it — live rows and sleepers interleaved, top first — split
 * into what each store holds, or the reason it is not a rearrangement.
 *
 * A live row is its **pane id**, as it always was, and a sleeper is `{asleep: <name>}`,
 * because a sleeper has no pane and its pin lives on its sleep record by name. The rule is
 * `pinOrderProblem`'s, extended rather than loosened: the list must name every live pin by
 * pane and every pinned sleeper by name, each exactly once and nothing else — so an order
 * that pins, unpins or wakes anything by accident is still refused, and a drop across
 * sleepers is not.
 *
 * @param {unknown} proposed
 * @param {string[]} current the pin store's order now
 * @param {Iterable<string>} sleeping the names of the pinned sleepers now
 * @returns {{panes: string[], entries: Array<{pane: string}|{asleep: string}>} |
 *   {refused: 'malformed'|'stale', error: string}}
 */
export function splitPinOrder(proposed, current, sleeping) {
  const asleepOf = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? x.asleep : undefined);
  if (
    !Array.isArray(proposed) ||
    proposed.some((x) => !(typeof x === 'string' && x) && !(typeof asleepOf(x) === 'string' && asleepOf(x)))
  ) {
    return { refused: 'malformed', error: 'The order has to be a list of pane ids and sleeping session names.' };
  }
  const panes = proposed.filter((x) => typeof x === 'string');
  const names = proposed.filter((x) => typeof x !== 'string').map(asleepOf);
  if (new Set(names).size !== names.length) {
    return { refused: 'malformed', error: 'That order names one session twice.' };
  }
  const problem = pinOrderProblem(current, panes);
  if (problem) return problem;
  const want = new Set(sleeping);
  if (names.length !== want.size || names.some((n) => !want.has(n))) {
    return {
      refused: 'stale',
      error: 'The pinned sessions changed while you were moving one — nothing was reordered.',
    };
  }
  return {
    panes,
    entries: proposed.map((x) => (typeof x === 'string' ? { pane: x } : { asleep: asleepOf(x) })),
  };
}
