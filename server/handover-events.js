import fs from 'node:fs';

/*
 * The handover log, read back: `<stateDir>/handover-events.jsonl` (written by
 * `auto-handover.js`) folded into one row per handover attempt and one per compaction, for the
 * Events table beside the "Automatic handover" toggle in Settings. `type` says which a row is.
 *
 * Read-only, and it never writes settings. What it returns is a whitelist of fields — names,
 * roles, percentages, outcomes — so nothing a future event happens to carry can reach the
 * browser by accident; the log holds no message text, and neither does the answer.
 *
 * Pairing, on the log's own order (append order is time order):
 * - `fired` (the trigger, `auto`) or `manual` (the button) opens a row for that pane's tmux
 *   session. `cleared` marks it, `resumed` closes it done, `failed` closes it failed.
 * - A `failed` with no open row is its own row: the trigger's `runner.start` threw before
 *   anything was fired.
 * - `compaction` is its own row, once per `uuid`; `compaction-after` fills in its After. It has
 *   no trigger: nobody handed anything over.
 * - `compacted-first` is what builds before 2026-12-13 wrote, for an armed session only. The
 *   same kind of row.
 * - `armed` makes no row.
 * - A row still open when the same session opens another never logged its end (a panel
 *   restart mid-handover drops the follower): `unknown`. One still open at the end of the log
 *   is `pending` — in flight, or the same lost end; the table cannot tell them apart and says so.
 */

/** Events read from the end of the file, at most. */
export const EVENTS_LIMIT = 1000;
/** Bytes read from the end of the file, at most — a line is a few hundred bytes. */
const TAIL_BYTES = 1024 * 1024;

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v) => (typeof v === 'string' && v ? v : null);

/** The pane's key: the tmux session survives `/clear`; the session id does not. */
const keyOf = (e) => str(e.session) || str(e.sessionId);

function rowFrom(e, trigger, type = 'handover') {
  return {
    type,
    ts: str(e.ts),
    session: str(e.session),
    sessionId: str(e.sessionId),
    role: str(e.role),
    repo: str(e.repo),
    task: str(e.task),
    trigger,
    beforePct: num(e.contextPct),
    afterPct: null,
    outcome: 'pending',
    reason: null,
    newSessionId: null,
  };
}

/**
 * Fold events (oldest first) into rows (newest first). Pure.
 * @param {Array<object>} events
 * @returns {Array<object>}
 */
export function pairHandoverEvents(events) {
  const rows = [];
  const open = new Map(); // key -> row
  const compactions = new Map(); // uuid -> row
  for (const e of events || []) {
    if (!e || typeof e !== 'object' || typeof e.event !== 'string') continue;
    const key = keyOf(e);
    if (!key) continue;
    switch (e.event) {
      case 'fired':
      case 'manual': {
        const prev = open.get(key);
        if (prev) prev.outcome = 'unknown';
        const row = rowFrom(e, e.event === 'manual' ? 'manual' : 'auto');
        rows.push(row);
        open.set(key, row);
        break;
      }
      case 'cleared': {
        const row = open.get(key);
        if (row) row.newSessionId = str(e.sessionId);
        break;
      }
      case 'resumed': {
        const row = open.get(key);
        if (!row) break;
        row.outcome = 'done';
        row.afterPct = num(e.contextPct);
        if (e.unsettled === true) row.unsettled = true;
        if (num(e.seconds) !== null) row.seconds = e.seconds;
        open.delete(key);
        break;
      }
      case 'failed': {
        let row = open.get(key);
        if (!row) {
          row = rowFrom(e, e.trigger === 'manual' ? 'manual' : 'auto');
          rows.push(row);
        }
        row.outcome = 'failed';
        row.reason = str(e.reason);
        open.delete(key);
        break;
      }
      case 'compaction':
      case 'compacted-first': {
        const uuid = str(e.uuid);
        if (uuid && compactions.has(uuid)) break;
        const row = rowFrom(e, null, 'compaction');
        row.outcome = 'compacted';
        if (e.event === 'compacted-first') {
          row.beforePct = num(e.peakPct);
          row.afterPct = num(e.pct) ?? num(e.contextPct);
        }
        for (const flag of ['afterFailure', 'during', 'off']) if (e[flag] === true) row[flag] = true;
        if (uuid) compactions.set(uuid, row);
        rows.push(row);
        break;
      }
      case 'compaction-after': {
        const row = compactions.get(str(e.uuid));
        if (row) row.afterPct = num(e.pct);
        break;
      }
      default:
        break;
    }
  }
  return rows.reverse();
}

/** The count line's numbers. `handovers` is every attempt; compactions are counted apart. */
export function countRows(rows) {
  const c = { handovers: 0, done: 0, failed: 0, compactions: 0, pending: 0, unknown: 0 };
  for (const r of rows) {
    if (r.type === 'compaction') {
      c.compactions += 1;
      continue;
    }
    c.handovers += 1;
    if (r.outcome === 'done') c.done += 1;
    else if (r.outcome === 'failed') c.failed += 1;
    else if (r.outcome === 'pending') c.pending += 1;
    else c.unknown += 1;
  }
  return c;
}

/**
 * The newest `limit` events in the file. A missing or unreadable file is no events; a
 * malformed line is skipped.
 */
export function readHandoverEvents(file, { limit = EVENTS_LIMIT } = {}) {
  let text;
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const { size } = fs.fstatSync(fd);
      const len = Math.min(size, TAIL_BYTES);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      text = buf.toString('utf8');
      // Started mid-line: the first piece is a fragment.
      if (len < size) text = text.slice(text.indexOf('\n') + 1);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return [];
  }
  const events = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      if (e && typeof e === 'object' && !Array.isArray(e)) events.push(e);
    } catch {
      // A torn or hand-edited line: skipped, never fatal.
    }
  }
  return events.slice(-limit);
}

/** The endpoint's whole answer. */
export function handoverEventsReply(file, opts) {
  const events = readHandoverEvents(file, opts);
  const rows = pairHandoverEvents(events);
  return { rows, counts: countRows(rows), events: events.length };
}
