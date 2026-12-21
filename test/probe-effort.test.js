import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { EFFORT_LOOKBACK_BYTES, probe } from '../server/transcript.js';

/*
 * A busy session's row lost its effort: big tool results pushed the last reply out of the
 * 64 KB `probe` reads from the end. Every record here is synthetic.
 */

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foreman-effort-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const KB = 1024;
let n = 0;
const record = (type, extra) => {
  n += 1;
  return `${JSON.stringify({
    type,
    uuid: `r${n}`,
    sessionId: 'sandbox-alpha',
    cwd: '/sandbox/alpha',
    timestamp: new Date(1700000000000 + n * 1000).toISOString(),
    ...extra,
  })}\n`;
};
const reply = (effort, extra = {}) =>
  record('assistant', {
    message: { role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'text', text: 'ok' }] },
    ...(effort ? { effort } : {}),
    ...extra,
  });
const result = (bytes, fill = 'x') =>
  record('user', { message: { role: 'user', content: [{ type: 'tool_result', content: fill.repeat(bytes) }] } });

// Real files open on small records, so the head always has one to name the session by.
const opening = () => record('user', { message: { role: 'user', content: 'run the alpha tests' } });
let files = 0;
const write = (...lines) => {
  files += 1;
  const file = path.join(dir, `${files}.jsonl`);
  fs.writeFileSync(file, opening() + lines.join(''));
  return file;
};

/** Bytes read by `fn`, summed over every handle it opens. */
async function bytesRead(fn) {
  const { open } = fsp;
  let total = 0;
  fsp.open = async (...args) => {
    const fh = await open(...args);
    const read = fh.read.bind(fh);
    fh.read = (buf, off, len, pos) => {
      total += len;
      return read(buf, off, len, pos);
    };
    return fh;
  };
  try {
    const value = await fn();
    return { total, value };
  } finally {
    fsp.open = open;
  }
}

test('a tail with no reply in it still yields the effort, with nothing remembered', async () => {
  const file = write(result(20 * KB), reply('high'), result(54 * KB), result(15 * KB));
  assert.equal((await probe(file)).effort, 'high');
});

test('the newest effort wins, in the tail and further back', async () => {
  assert.equal((await probe(write(reply('low'), result(80 * KB), reply('max')))).effort, 'max');
  assert.equal((await probe(write(reply('low'), reply('max'), result(80 * KB)))).effort, 'max');
});

test('the effort a long session started on is not what it is on now', async () => {
  const file = write(reply('low'), result(EFFORT_LOOKBACK_BYTES + 100 * KB));
  assert.equal((await probe(file)).effort, null, 'too far back to know, so nothing');
});

test('no effort anywhere is null', async () => {
  assert.equal((await probe(write(result(10)))).effort, null);
  assert.equal((await probe(write(result(300 * KB), result(300 * KB)))).effort, null);
  assert.equal((await probe(write(reply(null), result(80 * KB)))).effort, null);
});

test('a model that records no effort does not inherit the one before it', async () => {
  assert.equal((await probe(write(reply('high'), reply(null)))).effort, null, 'in the tail');
  assert.equal((await probe(write(reply('high'), reply(null), result(80 * KB)))).effort, null, 'behind it');
});

test('an API error and a subagent are not the session’s reply', async () => {
  const synthetic = reply(null, { message: { role: 'assistant', model: '<synthetic>', content: [] } });
  const sidechain = reply('low', { isSidechain: true });
  assert.equal((await probe(write(reply('high'), synthetic, sidechain))).effort, 'high');
  assert.equal((await probe(write(reply('high'), synthetic, sidechain, result(80 * KB)))).effort, 'high');
});

test('a line across the tail’s edge, a chunk’s edge, or several chunks is still read', async () => {
  for (const bytes of [63 * KB, 64 * KB, 255 * KB, 256 * KB, 700 * KB]) {
    for (let pad = 0; pad < 400; pad += 37) {
      const file = write(result(30 * KB), reply('low'), reply('high'), result(bytes + pad, 'é'));
      assert.equal((await probe(file)).effort, 'high', `${bytes}+${pad}`);
    }
  }
});

test('a remembered probe reads only what was appended, and agrees with a fresh one', async () => {
  const file = write(reply('high'), result(3 * 1024 * KB));
  let meta = await probe(file);
  assert.equal(meta.effort, 'high');

  for (let i = 0; i < 5; i += 1) {
    fs.appendFileSync(file, result(90 * KB));
    const { total, value } = await bytesRead(() => probe(file, meta));
    assert.equal(value.effort, 'high');
    assert.ok(total < (16 + 64 + 92) * KB, `read ${total}`);
    meta = value;
  }

  // A reply that came and went between two polls is found, not skipped for the memory.
  fs.appendFileSync(file, reply('low') + result(90 * KB));
  meta = await probe(file, meta);
  assert.equal(meta.effort, 'low');
  assert.equal((await probe(file)).effort, 'low');
});

test('a reply half written at one poll is read whole at the next', async () => {
  const line = reply('max');
  for (const before of [[reply('high')], [reply('high'), result(80 * KB)]]) {
    const file = write(...before, line.slice(0, 60));
    const meta = await probe(file);
    assert.equal(meta.effort, 'high');
    fs.appendFileSync(file, line.slice(60) + result(80 * KB));
    assert.equal((await probe(file, meta)).effort, 'max');
  }
});

test('the first lookback is bounded', async () => {
  const file = write(reply('high'), result(EFFORT_LOOKBACK_BYTES * 2));
  const { total } = await bytesRead(() => probe(file));
  assert.ok(total <= EFFORT_LOOKBACK_BYTES + 80 * KB, `read ${total}`);
});

test('an unread hole wider than the lookback drops what was remembered', async () => {
  const file = write(reply('high'));
  const meta = await probe(file);
  fs.appendFileSync(file, reply('low') + result(EFFORT_LOOKBACK_BYTES + KB));
  assert.equal((await probe(file, meta)).effort, null);
});

test('nothing is carried to another transcript, or over a file that shrank', async () => {
  const meta = await probe(write(reply('high'), result(80 * KB)));
  assert.equal((await probe(write(result(90 * KB)), meta)).effort, null);

  fs.writeFileSync(meta.path, opening() + result(70 * KB));
  assert.equal((await probe(meta.path, meta)).effort, null);
});
