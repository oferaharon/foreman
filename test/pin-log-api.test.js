import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * The pin trail, live: a real scratch panel on throwaway state and its own tmux server, with
 * fake `claude` panes (`test/asleep-pin-api.test.js`'s harness), reading the `pin:` lines off
 * the panel's stdout — the stream launchd writes to the log.
 */

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = path.join(ROOT, 'test', 'fixtures');
const PREFIX = 'foreman-';
const DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)';

let child;
let port;
let stateDir;
let tmuxDir;
let bench = false;
let argsFile;
let out = '';

function stop(proc) {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    proc.once('exit', resolve);
    proc.kill();
  });
}

async function freePort() {
  const probe = net.createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const { port: p } = probe.address();
  await new Promise((r) => probe.close(r));
  return p;
}

async function api(method, route, body) {
  const res = await fetch(`http://127.0.0.1:${port}${route}`, {
    method,
    headers: { 'User-Agent': DESKTOP, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

/** The scratch tmux server — and, through `ZDOTDIR`, the fake `claude` every pane's shell finds. */
function tmuxEnv() {
  const env = { ...process.env, TMUX_TMPDIR: tmuxDir, ZDOTDIR: path.join(tmuxDir, 'zdot') };
  delete env.TMUX;
  delete env.TMUX_PANE;
  return env;
}

const tmux = (...args) =>
  execFileSync('tmux', ['-f', '/dev/null', ...args], { env: tmuxEnv(), encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });

function buildFakeClaude() {
  try {
    const node = fs.realpathSync(process.execPath);
    fs.mkdirSync(path.join(tmuxDir, 'bin'), { recursive: true });
    fs.mkdirSync(path.join(tmuxDir, 'fake'), { recursive: true });
    fs.mkdirSync(path.join(tmuxDir, 'zdot'), { recursive: true });
    fs.symlinkSync(path.join(path.dirname(path.dirname(node)), 'lib'), path.join(tmuxDir, 'lib'));
    fs.copyFileSync(node, path.join(tmuxDir, 'bin', 'claude'));
    fs.chmodSync(path.join(tmuxDir, 'bin', 'claude'), 0o755);
    fs.writeFileSync(
      path.join(tmuxDir, 'screen.mjs'),
      "import fs from 'node:fs';\n" +
        "process.stdout.write(fs.readFileSync(process.argv[2], 'utf8'));\n" +
        'process.stdin.resume();\n',
    );
    // What the panel's own launch runs, by the bare word `claude`: note the arguments, then
    // become the parked node copy (so the pane's foreground command reads `claude`).
    argsFile = path.join(tmuxDir, 'args.log');
    fs.writeFileSync(
      path.join(tmuxDir, 'fake', 'claude'),
      '#!/bin/sh\n' +
        `printf '%s\\n' "$*" >> '${argsFile}'\n` +
        `exec '${path.join(tmuxDir, 'bin', 'claude')}' '${path.join(tmuxDir, 'screen.mjs')}' '${path.join(FIXTURES, 'pane-idle.txt')}'\n`,
    );
    fs.chmodSync(path.join(tmuxDir, 'fake', 'claude'), 0o755);
    fs.writeFileSync(path.join(tmuxDir, 'zdot', '.zshrc'), `export PATH='${path.join(tmuxDir, 'fake')}':"$PATH"\nunfunction claude 2>/dev/null\n`);
    execFileSync(path.join(tmuxDir, 'bin', 'claude'), ['-e', 'process.exit(0)']);
    return true;
  } catch {
    return false;
  }
}

function fakeSession(name, cwd) {
  fs.mkdirSync(cwd, { recursive: true });
  tmux(
    'new-session', '-d', '-s', name, '-c', cwd, '-x', '120', '-y', '40',
    path.join(tmuxDir, 'bin', 'claude'), path.join(tmuxDir, 'screen.mjs'), path.join(FIXTURES, 'pane-idle.txt'),
  );
}

async function until(fn, ms = 20_000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) return null;
    await new Promise((r) => setTimeout(r, 200));
  }
}

const roster = async () => (await api('GET', '/api/sessions')).body.sessions;
const pinLines = () => out.split('\n').filter((l) => l.startsWith('pin: '));
const settle = () => new Promise((r) => setTimeout(r, 4500)); // a couple of roster polls

const OTHER = `${PREFIX}beta-main`;
const LEAD = `${PREFIX}alpha-lead`;

test.before(async () => {
  stateDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'foreman-pin-log-'));
  tmuxDir = await fsp.mkdtemp('/tmp/foreman-pl-');
  port = await freePort();
  const alpha = path.join(stateDir, 'alpha');
  fs.mkdirSync(alpha, { recursive: true });
  const git = (...args) => execFileSync('git', ['-C', alpha, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'ignore' });
  git('init', '-b', 'main');
  git('commit', '--allow-empty', '-m', 'first');

  bench = buildFakeClaude();
  if (bench) {
    try {
      fakeSession(OTHER, path.join(stateDir, 'beta'));
    } catch {
      bench = false;
    }
  }

  child = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
    cwd: ROOT,
    env: { ...tmuxEnv(), FOREMAN_PORT: String(port), FOREMAN_HOST: '127.0.0.1', FOREMAN_STATE_DIR: stateDir },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  child.stdout.on('data', (d) => (out += d));
  process.on('exit', () => child?.kill());

  const up = await until(() => fetch(`http://127.0.0.1:${port}/api/asleep`).then(() => true, () => false));
  if (!up) throw new Error('the scratch panel never came up');
  if (bench) bench = Boolean(await until(async () => (await roster()).some((s) => s.tmuxSession === OTHER)));
});

test.after(async () => {
  await stop(child);
  try {
    tmux('kill-server');
  } catch {
    /* already gone */
  }
  if (stateDir) await fsp.rm(stateDir, { recursive: true, force: true });
  if (tmuxDir) await fsp.rm(tmuxDir, { recursive: true, force: true });
});

test('a lead launch writes one line, naming the lead launch', async (t) => {
  if (!bench) return t.skip('no scratch tmux bench on this machine');
  const res = await api('POST', '/api/launch', { folder: path.join(stateDir, 'alpha'), lead: true, terminal: false });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  await settle();
  const lines = pinLines();
  assert.equal(lines.length, 1, lines.join('\n'));
  assert.match(lines[0], new RegExp(`^pin: \\S+Z pinned %\\d+ ${LEAD} — lead launch \\(new lead\\)$`));
});

test('a UI unpin writes one line, and asking again writes nothing', async (t) => {
  if (!bench) return t.skip('no scratch tmux bench on this machine');
  const lead = await until(async () => (await roster()).find((s) => s.tmuxSession === LEAD && s.pinned));
  assert.ok(lead, 'the lead is on the roster, pinned');
  const before = pinLines().length;
  await api('POST', `/api/sessions/${lead.id}/pin`, { pinned: false });
  await api('POST', `/api/sessions/${lead.id}/pin`, { pinned: false });
  const lines = pinLines().slice(before);
  assert.equal(lines.length, 1, lines.join('\n'));
  assert.match(lines[0], new RegExp(` unpinned %\\d+ ${LEAD} — UI unpin \\(desktop\\)$`));
});

test('a pinned session that closes is dropped by one prune line, saying it is gone', async (t) => {
  if (!bench) return t.skip('no scratch tmux bench on this machine');
  const row = (await roster()).find((s) => s.tmuxSession === OTHER);
  await api('POST', `/api/sessions/${row.id}/pin`, { pinned: true });
  await settle();
  const before = pinLines().length;
  tmux('kill-session', '-t', `=${OTHER}`);
  assert.ok(await until(() => pinLines().length > before), 'a line appeared');
  await settle();
  const lines = pinLines().slice(before);
  assert.equal(lines.length, 1, lines.join('\n'));
  assert.match(lines[0], new RegExp(` dropped %\\d+ ${OTHER} — prune: gone \\(pane not in tmux\\); pinned \\d+s ago$`));
});
