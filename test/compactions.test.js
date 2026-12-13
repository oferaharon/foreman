import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { autoCompaction, CompactionWatch } from '../server/compactions.js';

const T0 = Date.parse('2026-12-13T10:00:00Z');

/** The shape of a real record (v2.1.346), with the fields nothing here reads left out. */
const boundary = (uuid, at, over = {}) => ({
  parentUuid: null,
  isSidechain: false,
  type: 'system',
  subtype: 'compact_boundary',
  content: 'Conversation compacted',
  compactMetadata: { trigger: 'auto', preTokens: 367402, postTokens: 46758 },
  uuid,
  timestamp: new Date(at).toISOString(),
  sessionId: 'sess-a',
  ...over,
});
const chatter = (text) => ({ type: 'assistant', uuid: `c-${text}`, message: { content: [{ type: 'text', text }] } });

/** One transcript, one state dir, and as many panels over them as a test wants. */
function bench(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compactions-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const transcript = path.join(dir, 'sess-a.jsonl');
  const b = { clock: T0, log: [], transcript };
  b.append = (...records) => fs.appendFileSync(transcript, records.map((r) => `${JSON.stringify(r)}\n`).join(''));
  b.row = (contextPct, over = {}) => ({ id: 'sess-a', paneId: '%7', interactive: true, team: { role: 'worker' }, transcriptPath: transcript, contextPct, ...over });
  b.panel = () => {
    const watch = new CompactionWatch({
      file: path.join(dir, 'cursors.json'),
      onCompaction: (s, c) => b.log.push({ event: 'compaction', sessionId: s.id, ...c }),
      onAfter: (s, c) => b.log.push({ event: 'compaction-after', ...c }),
      now: () => b.clock,
    });
    watch.seed(b.log);
    return watch;
  };
  b.beat = async (watch, ...rows) => {
    b.clock += 2000;
    await watch.tick(rows);
  };
  b.seen = () => b.log.map((e) => [e.event, e.uuid, e.event === 'compaction' ? e.before : e.pct]);
  b.append(chatter('start'));
  return b;
}

test('only an automatic compaction of the main conversation counts', () => {
  assert.deepEqual(autoCompaction(boundary('u', T0)), { uuid: 'u', ts: '2026-12-13T10:00:00.000Z', at: T0 });
  for (const over of [
    { compactMetadata: { trigger: 'manual' } },
    { compactMetadata: {} },
    { compactMetadata: undefined },
    { isSidechain: true },
    { subtype: 'away_summary' },
    { type: 'user' },
    { uuid: undefined },
    { timestamp: 'soon' },
  ]) {
    assert.equal(autoCompaction(boundary('u', T0, over)), null, JSON.stringify(over));
  }
  assert.equal(autoCompaction(null), null);
});

test('a worker that never armed is logged once, with the reading before and the first one after', async (t) => {
  const b = bench(t);
  const p = b.panel();
  await b.beat(p, b.row(88));
  await b.beat(p, b.row(91));
  b.append(chatter('more'), boundary('u1', b.clock + 500), chatter('after'));
  await b.beat(p, b.row(null)); // nothing known until the next reply
  await b.beat(p, b.row(null));
  await b.beat(p, b.row(12));
  await b.beat(p, b.row(13));
  assert.deepEqual(b.seen(), [['compaction', 'u1', 91], ['compaction-after', 'u1', 12]]);
});

test('an unknown reading stays null, never 0, and one taken after the compaction is not its before', async (t) => {
  const b = bench(t);
  const p = b.panel();
  await b.beat(p, b.row(null));
  b.append(boundary('u1', b.clock + 500));
  await b.beat(p, b.row(7));
  assert.deepEqual(b.seen(), [['compaction', 'u1', null], ['compaction-after', 'u1', 7]]);
});

test('no backfill: what is already in the file, or is copied in late by a duplicate, is not logged', async (t) => {
  const b = bench(t);
  b.append(boundary('old-1', T0 - 60_000));
  const p = b.panel();
  await b.beat(p, b.row(50));
  b.append(boundary('old-2', T0 - 30_000));
  await b.beat(p, b.row(50));
  assert.deepEqual(b.log, []);
});

test('a restart neither repeats a compaction nor loses one that happened meanwhile', async (t) => {
  const b = bench(t);
  const one = b.panel();
  await b.beat(one, b.row(90));
  one.flush();
  b.append(boundary('u1', b.clock + 500));
  await b.beat(one, b.row(90));
  // Killed: the offset on disk is still from before u1. And u2 lands while nothing runs.
  b.append(boundary('u2', b.clock + 500));
  b.clock += 60_000;
  const two = b.panel();
  await b.beat(two, b.row(null));
  await b.beat(two, b.row(null));
  assert.deepEqual(b.seen(), [['compaction', 'u1', 90], ['compaction', 'u2', null]]);
  // Stopped cleanly: nothing is read twice.
  two.flush();
  await b.beat(b.panel(), b.row(null));
  assert.equal(b.log.length, 2);
});

test('one an older build already logged as compacted-first is not logged again', async (t) => {
  const b = bench(t);
  const one = b.panel();
  await b.beat(one, b.row(90));
  one.flush();
  b.append(boundary('u1', b.clock + 500));
  b.log.push({ event: 'compacted-first', sessionId: 'sess-a', ts: new Date(b.clock + 8000).toISOString() });
  const two = b.panel();
  await b.beat(two, b.row(6));
  assert.deepEqual(b.log.map((e) => e.event), ['compacted-first']);
});

test('only what was appended is read, a half-written line waits, and plain sessions are not read at all', async (t) => {
  const b = bench(t);
  const p = b.panel();
  await b.beat(p, b.row(90));
  const line = JSON.stringify(boundary('u1', b.clock + 500));
  fs.appendFileSync(b.transcript, line.slice(0, 80));
  await b.beat(p, b.row(90));
  assert.deepEqual(b.log, []);
  fs.appendFileSync(b.transcript, `${line.slice(80)}\n`);
  await b.beat(p, b.row(90));
  assert.deepEqual(b.seen(), [['compaction', 'u1', 90]]);
  assert.equal(p.cursors.get('sess-a'), fs.statSync(b.transcript).size);

  const plain = b.panel();
  plain.cursors.clear();
  await b.beat(plain, b.row(90, { team: null }));
  assert.equal(plain.cursors.size, 0);
});
