import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { STATE_DIR } from './config.js';
import { eligible, knownPct } from './auto-handover.js';
import { readRange } from './transcript.js';

/*
 * Every automatic compaction of a lead or a worker, for the handover log.
 *
 * The signal is the transcript's own `compact_boundary` record, not a fall in the percentage:
 * it carries a `uuid` and a timestamp, says `auto` or `manual`, and is there whether or not the
 * session was ever armed — a worker that compacts inside its first long turn never is. A fall
 * in the percentage can also be a manual `/compact` or a rewind.
 * See docs/traps/transcript.md#a-compaction-is-a-transcript-record.
 *
 * - **Only what is appended.** A byte offset per session id; a beat reads from there to the end
 *   of the file, at most `MAX_READ`, and nothing when the file has not grown.
 * - **No backfill.** A session with no offset yet starts at the end of its file, and nothing
 *   dated before that moment counts — a duplicate is still copying its history in then.
 * - **Once each, across restarts.** Offsets are saved, so a compaction while the panel was down
 *   is found afterwards; they are saved only now and then, so the bytes a crash re-reads are
 *   checked against the `uuid`s already in the log (`seed`).
 * - **`auto` only.** A `/compact` somebody typed is a choice, not Claude getting there first.
 */

export const CURSORS_FILE_NAME = 'compaction-cursors.json';
/** Bytes read per session per beat, at most; a longer backlog is caught up over several. */
const MAX_READ = 4 * 1024 * 1024;
const SAVE_EVERY_MS = 30_000;
/** Offsets and uuids remembered; far above how many sessions are open or compact in a day. */
const MAX_CURSORS = 512;
const MAX_SEEN = 2000;
/** Changes of reading kept per session: enough to find the one from before a boundary. */
const MAX_READINGS = 8;
/** An older build's `compacted-first` line this soon after a boundary is the same compaction. */
const SAME_COMPACTION_MS = 10 * 60_000;

/** `{uuid, ts, at}` for an automatic compaction of the main conversation, else `null`. */
export function autoCompaction(r) {
  if (r?.type !== 'system' || r.subtype !== 'compact_boundary' || r.isSidechain) return null;
  if (r.compactMetadata?.trigger !== 'auto' || typeof r.uuid !== 'string' || !r.uuid) return null;
  const at = Date.parse(r.timestamp);
  return Number.isFinite(at) ? { uuid: r.uuid, ts: r.timestamp, at } : null;
}

export class CompactionWatch {
  /**
   * @param {object} deps
   * @param {string} [deps.file] where the offsets are kept
   * @param {(session: object, c: {uuid: string, ts: string, before: number|null}) => void} deps.onCompaction
   * @param {(session: object, c: {uuid: string, pct: number}) => void} deps.onAfter the first
   *   reading under the one before it
   * @param {() => number} [deps.now]
   */
  constructor({ file = path.join(STATE_DIR, CURSORS_FILE_NAME), onCompaction, onAfter, now = () => Date.now() }) {
    this.file = file;
    this.onCompaction = onCompaction;
    this.onAfter = onAfter;
    this.now = now;
    this.cursors = new Map(); // session id -> byte offset, least recently seen first
    this.floors = new Map(); // session id -> when it was first seen, if that was in this process
    this.seen = new Set();
    this.legacy = []; // {sessionId, at} of `compacted-first` lines
    this.readings = new Map(); // session id -> [{at, pct}], one per change
    this.waiting = new Map(); // session id -> {uuid, at, before}, until a reading follows it
    this.dirty = false;
    this.savedAt = now();
    this.ticking = false;
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const [id, offset] of Object.entries(raw?.offsets ?? {})) {
        if (Number.isSafeInteger(offset) && offset >= 0) this.cursors.set(id, offset);
      }
    } catch {
      /* first run, or unreadable: every session starts at the end of its file */
    }
  }

  /** Compactions the log already holds, so none is written twice. */
  seed(events) {
    for (const e of events || []) {
      if (e?.event === 'compaction' && typeof e.uuid === 'string') this.#remember(e.uuid);
      else if (e?.event === 'compacted-first') this.legacy.push({ sessionId: e.sessionId, at: Date.parse(e.ts) });
    }
  }

  #remember(uuid) {
    this.seen.add(uuid);
    if (this.seen.size > MAX_SEEN) this.seen.delete(this.seen.values().next().value);
  }

  /** One roster beat. */
  async tick(sessions) {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const now = this.now();
      const rows = (sessions || []).filter((s) => eligible(s) && s.transcriptPath);
      const live = new Set(rows.map((s) => s.id));
      for (const map of [this.readings, this.waiting, this.floors]) for (const id of map.keys()) if (!live.has(id)) map.delete(id);
      for (const s of rows) {
        this.#noteReading(s, now);
        for (const c of await this.#scan(s, now)) this.#found(s, c);
        this.#settle(s);
      }
      if (this.dirty && now - this.savedAt >= SAVE_EVERY_MS) this.flush();
    } finally {
      this.ticking = false;
    }
  }

  #noteReading(s, at) {
    const pct = knownPct(s);
    if (pct === null) return;
    const list = this.readings.get(s.id) ?? [];
    if (list.at(-1)?.pct === pct) return;
    list.push({ at, pct });
    this.readings.set(s.id, list.slice(-MAX_READINGS));
  }

  /** The automatic compactions appended to this session's transcript since the last look. */
  async #scan(s, now) {
    let size;
    try {
      ({ size } = await fsp.stat(s.transcriptPath));
    } catch {
      return [];
    }
    const from = this.cursors.get(s.id);
    // Never seen, or the file is shorter than it was: start at its end.
    if (from === undefined || size < from) {
      this.#move(s.id, size);
      this.floors.set(s.id, now);
      return [];
    }
    if (size === from) return [];
    const end = Math.min(size, from + MAX_READ);
    let read;
    try {
      read = await readRange(s.transcriptPath, from, end, { dropLeadingPartial: false });
    } catch {
      return [];
    }
    // A whole window inside one line is a pasted image, never a boundary: step over it.
    this.#move(s.id, read.nextOffset <= from && end - from === MAX_READ ? end : read.nextOffset);
    return read.records.map(autoCompaction).filter((c) => c && c.at >= (this.floors.get(s.id) ?? 0));
  }

  #move(id, offset) {
    if (this.cursors.get(id) !== offset) this.dirty = true;
    this.cursors.delete(id);
    this.cursors.set(id, offset);
    if (this.cursors.size > MAX_CURSORS) this.cursors.delete(this.cursors.keys().next().value);
  }

  #found(s, { uuid, ts, at }) {
    if (this.seen.has(uuid)) return;
    this.#remember(uuid);
    if (this.legacy.some((l) => l.sessionId === s.id && l.at >= at && l.at - at <= SAME_COMPACTION_MS)) return;
    const before = this.readings.get(s.id)?.findLast((r) => r.at <= at)?.pct ?? null;
    this.waiting.set(s.id, { uuid, at, before });
    this.onCompaction(s, { uuid, ts, before });
  }

  /** The first reading after a compaction, once there is one: a later, lower change. */
  #settle(s) {
    const w = this.waiting.get(s.id);
    if (!w) return;
    const next = this.readings.get(s.id)?.find((r) => r.at > w.at && (w.before === null || r.pct < w.before));
    if (!next) return;
    this.waiting.delete(s.id);
    this.onAfter(s, { uuid: w.uuid, pct: next.pct });
  }

  /** Write the offsets now (the throttle above, shutdown). */
  flush() {
    if (!this.dirty) return;
    this.dirty = false;
    this.savedAt = this.now();
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify({ offsets: Object.fromEntries(this.cursors) }));
    } catch {
      /* best-effort: the next save tries again */
    }
  }
}
