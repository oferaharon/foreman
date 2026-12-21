import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { BACKFILL_BYTES } from './config.js';
import { normalizeRecord, stitch } from './normalize.js';
import { unwrapPasted } from './pasted-content.js';
import { configDirOfTranscript } from './account.js';

/**
 * Read a byte range and return whole JSON lines, dropping any leading partial.
 *
 * Exported for `observe.js`, which reads its own byte windows out of the same transcripts
 * this file tails. It is exported rather than reimplemented there deliberately: two byte-
 * window readers that could disagree about where a line ends is the `imageBlocks` lesson —
 * one walk, two callers, or the day a record straddles a window boundary they hand back
 * different records and nothing says so.
 */
export async function readRange(file, start, end, { dropLeadingPartial }) {
  if (end <= start) return { records: [], nextOffset: end };
  const fh = await fsp.open(file, 'r');
  try {
    const len = end - start;
    const buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, start);
    let text = buf.toString('utf8');

    if (dropLeadingPartial) {
      const nl = text.indexOf('\n');
      text = nl === -1 ? '' : text.slice(nl + 1);
    }

    // Anything after the final newline is a half-written line; leave it for next time.
    const lastNl = text.lastIndexOf('\n');
    const consumed = lastNl === -1 ? '' : text.slice(0, lastNl);
    const heldBack = lastNl === -1 ? text : text.slice(lastNl + 1);

    const records = [];
    for (const line of consumed.split('\n')) {
      if (!line.trim()) continue;
      try {
        records.push(JSON.parse(line));
      } catch {
        /* torn write — skip it */
      }
    }
    return { records, nextOffset: end - Buffer.byteLength(heldBack, 'utf8') };
  } finally {
    await fh.close();
  }
}

const HEAD_BYTES = 16 * 1024;
const TAIL_BYTES = 64 * 1024;

/**
 * How far back from the end `probe` will look for an effort its tail does not hold.
 *
 * MEASURED over 250 recent transcripts, ~29,800 gaps between one effort-bearing record and
 * the next: 1,793 were wider than the 64 KB tail, 45 wider than 1 MB, 9 wider than 2 MB, and
 * the widest was 3.8 MB.
 */
export const EFFORT_LOOKBACK_BYTES = 4 * 1024 * 1024;
const LOOKBACK_CHUNK = 256 * 1024;

/**
 * What this record says the session's effort is: a level, `null` for a reply that records
 * none (Haiku 4.5 — `MODELS_WITHOUT_EFFORT`), or `undefined` when it is not a reply and so
 * says nothing either way. The newest record that says anything wins, `null` included, or a
 * session switched to Haiku would go on wearing the level of the model before it.
 *
 * `<synthetic>` is Claude Code's own API-error text, which no model wrote and which never
 * carries an effort; a sidechain is a subagent's.
 */
function effortSaid(r) {
  if (r?.type !== 'assistant' || r.isSidechain || r.message?.model === '<synthetic>') return undefined;
  return r.effort || null;
}

/**
 * Walk back from `size` to `floor`, newest line first, to the first record that says an
 * effort. `floorIsLine` is whether `floor` is known to be the start of a line; if not, the
 * line it lands in is a fragment and is left out.
 *
 * `upTo` is the end of the last complete line, i.e. how far the answer covers — `null` when
 * no line boundary was found at all.
 */
async function effortBefore(file, size, floor, floorIsLine) {
  let upTo = null;
  let rest = Buffer.alloc(0); // the tail end of a line whose start is further back
  const fh = await fsp.open(file, 'r');
  try {
    for (let end = size; end > floor; ) {
      const start = Math.max(floor, end - LOOKBACK_CHUNK);
      const chunk = Buffer.alloc(end - start);
      await fh.read(chunk, 0, chunk.length, start);
      let buf = Buffer.concat([chunk, rest]);
      end = start;

      if (upTo === null) {
        const nl = buf.lastIndexOf(10);
        if (nl === -1) {
          rest = buf;
          continue;
        }
        upTo = start + nl + 1;
        buf = buf.subarray(0, nl + 1); // beyond it is a half-written line
      }

      const first = start === floor && floorIsLine ? 0 : buf.indexOf(10) + 1;
      const lines = buf.subarray(first).toString('utf8').split('\n');
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        // Most of what is walked over is megabytes of tool result; parse only candidates.
        if (!lines[i].includes('"assistant"')) continue;
        let said;
        try {
          said = effortSaid(JSON.parse(lines[i]));
        } catch {
          continue;
        }
        if (said !== undefined) return { effort: said, upTo };
      }
      rest = buf.subarray(0, first);
    }
    return { effort: undefined, upTo };
  } finally {
    await fh.close();
  }
}

/**
 * The session's effort, for a file whose tail holds no reply.
 *
 * `prev` is this file's last probe. Everything up to its `effortUpTo` has been answered for,
 * so only what was appended since is read; the full lookback happens once per file, on the
 * first probe after the panel starts. If more than the lookback was appended in between, the
 * bytes in the middle are unread and could hold a newer effort, so `prev` is not believed.
 */
async function lookBackForEffort(file, size, prev) {
  const known = prev?.path === file && prev.effortUpTo != null && prev.effortUpTo <= size ? prev : null;
  const floor = Math.max(0, size - EFFORT_LOOKBACK_BYTES, known?.effortUpTo ?? 0);
  const joins = floor === known?.effortUpTo;
  const { effort, upTo } = await effortBefore(file, size, floor, floor === 0 || joins);
  return {
    effort: effort !== undefined ? effort : joins ? known.effort : null,
    effortUpTo: upTo ?? (joins ? floor : null),
  };
}

/**
 * Cheap metadata probe: head for identity, tail for recency and title.
 * Never reads the middle — these files reach megabytes and the roster touches many. The one
 * exception is effort, when the tail holds no reply to read it from: `lookBackForEffort`,
 * bounded, and incremental when handed `prev`, the meta this returned for the file last time.
 */
export async function probe(file, prev = null) {
  let stat;
  try {
    stat = await fsp.stat(file);
  } catch {
    return null;
  }

  const headEnd = Math.min(stat.size, HEAD_BYTES);
  const { records: head } = await readRange(file, 0, headEnd, { dropLeadingPartial: false });

  const tailStart = Math.max(0, stat.size - TAIL_BYTES);
  const { records: tail, nextOffset: tailEnd } = await readRange(file, tailStart, stat.size, {
    dropLeadingPartial: tailStart > 0,
  });

  const all = head.concat(tail);
  if (!all.length) return null;

  const meta = {
    path: file,
    size: stat.size,
    mtime: stat.mtimeMs,
    sessionId: null,
    // Where the session *is*, which is not necessarily where it started: Claude Code
    // records the working directory on every record, and it moves when the session
    // changes directory. `projectDir` below is the one that doesn't move.
    cwd: null,
    // The folder Claude Code filed this transcript under — `~/.claude/projects/<cwd with
    // every slash as a dash>`, stamped at launch and never rewritten. That makes it the
    // only stable answer to "which pane could this be", which is what binding needs.
    projectDir: path.basename(path.dirname(file)),
    // Which account's config dir this transcript lives under — the root above `/projects/`.
    // The binding fence's input (`binding.js`): a second account's session writes only under
    // its own root, so a pane binds only files from the root its own process runs with.
    configDir: configDirOfTranscript(file),
    gitBranch: null,
    version: null,
    title: null,
    firstTs: null,
    lastTs: null,
    // Effort is recorded on every assistant turn. The pane footer also shows it, but
    // only sometimes — that right-hand slot rotates through hints — so the transcript
    // is the only place it can be read reliably.
    effort: null,
    // The byte `effort` is good up to, always the start of a line — what lets the next
    // probe of this file read only what was appended.
    effortUpTo: null,
    // Timestamps of assistant *replies* only. Unread counts what Claude said to you,
    // not the hundreds of tool calls it made getting there.
    replyTimes: [],
  };

  for (const r of head) {
    meta.sessionId ||= r.sessionId || r.session_id || null;
    meta.cwd ||= r.cwd || null;
    meta.gitBranch ||= r.gitBranch || null;
    meta.version ||= r.version || null;
    if (r.timestamp && !meta.firstTs) meta.firstTs = r.timestamp;
  }

  const seen = new Set(); // head and tail overlap on small files
  for (const r of all) {
    if (r.uuid) {
      if (seen.has(r.uuid)) continue;
      seen.add(r.uuid);
    }
    if (r.type === 'custom-title' && r.customTitle) meta.title = r.customTitle;
    if (r.timestamp && (!meta.lastTs || r.timestamp > meta.lastTs)) meta.lastTs = r.timestamp;
    meta.sessionId ||= r.sessionId || r.session_id || null;
    meta.cwd ||= r.cwd || null;

    if (
      r.type === 'assistant' &&
      r.timestamp &&
      !r.isSidechain &&
      Array.isArray(r.message?.content) &&
      r.message.content.some((b) => b?.type === 'text' && b.text?.trim())
    ) {
      meta.replyTimes.push(r.timestamp);
    }
  }
  meta.replyTimes.sort();

  // Off the tail alone, never the head: on a file longer than both windows the head's effort
  // is the one the session *started* on.
  const said = tail.map(effortSaid).findLast((e) => e !== undefined);
  if (said !== undefined || tailStart === 0) {
    meta.effort = said ?? null;
    meta.effortUpTo = tailEnd;
  } else {
    Object.assign(meta, await lookBackForEffort(file, stat.size, prev));
  }

  // The first user turn makes a better label than a bare directory name. A first turn the
  // panel pasted (a dispatch brief, say) is read inside its `<pasted_content>` wrapper —
  // otherwise its first line is the tag, and the `<` test below skips the whole turn.
  if (!meta.title) {
    for (const r of head) {
      if (r.type === 'user' && !r.isMeta && typeof r.message?.content === 'string') {
        const said = unwrapPasted(r.message.content) ?? r.message.content;
        const line = said.trim().split('\n')[0];
        if (line && !line.startsWith('<')) {
          meta.title = line.length > 60 ? `${line.slice(0, 57)}…` : line;
          break;
        }
      }
    }
  }

  return meta;
}

/**
 * The last `count` normalized messages of a transcript, one bounded read — no watcher,
 * no offset held, nothing to clean up. Built for the team lead's `worker_read`, where
 * *bounded* is the point: the lead triages tails, it never follows along.
 *
 * Reads a fixed byte window from the end and keeps the newest `count` messages of it. A
 * conversation whose recent messages are enormous may return fewer than asked — honest,
 * and better than an unbounded read growing with the file.
 */
export async function readTail(file, count = 30, { windowBytes = BACKFILL_BYTES } = {}) {
  const stat = await fsp.stat(file);
  const start = Math.max(0, stat.size - windowBytes);
  const { records } = await readRange(file, start, stat.size, {
    dropLeadingPartial: start > 0,
  });
  const messages = stitch(records.flatMap(normalizeRecord));
  return {
    messages: messages.slice(-count),
    truncated: start > 0 || messages.length > count,
  };
}

/**
 * Follows one transcript file, emitting normalized messages as they land.
 * Emits: 'messages' (array), 'error'.
 */
export class Tailer extends EventEmitter {
  constructor(file) {
    super();
    this.file = file;
    this.offset = 0;
    this.watcher = null;
    this.reading = false;
    this.pending = false;
    this.earliestOffset = 0;
  }

  /** Backfill the tail of the file, then follow it. */
  async start() {
    const stat = await fsp.stat(this.file);
    const start = Math.max(0, stat.size - BACKFILL_BYTES);
    const { records, nextOffset } = await readRange(this.file, start, stat.size, {
      dropLeadingPartial: start > 0,
    });
    this.offset = nextOffset;
    this.earliestOffset = start;

    this.#watch();
    return {
      messages: stitch(records.flatMap(normalizeRecord)),
      hasEarlier: start > 0,
    };
  }

  /** Walk further back for "load earlier". */
  async loadEarlier(bytes = BACKFILL_BYTES) {
    if (this.earliestOffset === 0) return { messages: [], hasEarlier: false };
    const start = Math.max(0, this.earliestOffset - bytes);
    const { records } = await readRange(this.file, start, this.earliestOffset, {
      dropLeadingPartial: start > 0,
    });
    this.earliestOffset = start;
    return {
      messages: stitch(records.flatMap(normalizeRecord)),
      hasEarlier: start > 0,
    };
  }

  #watch() {
    try {
      this.watcher = fs.watch(this.file, { persistent: false }, () => this.#drain());
    } catch (err) {
      this.emit('error', err);
    }
    // fs.watch misses some appends on network and synced volumes; poll as a floor.
    this.poller = setInterval(() => this.#drain(), 1500);
    this.poller.unref?.();
  }

  async #drain() {
    if (this.reading) {
      this.pending = true;
      return;
    }
    this.reading = true;
    try {
      const stat = await fsp.stat(this.file);
      if (stat.size < this.offset) {
        // Truncated or replaced — start over from here rather than misparse.
        this.offset = 0;
        this.earliestOffset = 0;
      }
      if (stat.size > this.offset) {
        const { records, nextOffset } = await readRange(this.file, this.offset, stat.size, {
          dropLeadingPartial: false,
        });
        this.offset = nextOffset;
        const messages = stitch(records.flatMap(normalizeRecord));
        if (messages.length) this.emit('messages', messages);
      }
    } catch (err) {
      this.emit('error', err);
    } finally {
      this.reading = false;
      if (this.pending) {
        this.pending = false;
        this.#drain();
      }
    }
  }

  stop() {
    this.watcher?.close();
    this.watcher = null;
    clearInterval(this.poller);
    this.removeAllListeners();
  }
}
