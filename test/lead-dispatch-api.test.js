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
 * The dispatch switch, end to end: `POST /api/team/dispatch` with `unasked`, the toggle it
 * needs, and `GET /api/team/dispatch`, against a real scratch panel.
 *
 * `test/team-api.test.js` stops every dispatch at a failing setup command, because past it
 * is a session launch. What is under test here is on the far side — a worker that really
 * started, and the line the room gets for it — so this is the bench
 * `test/room-wake-api.test.js` builds: a scratch tmux server, a panel on a scratch port and
 * state dir, and a fake `claude` on the shell's `PATH` that parks on an idle screen. The
 * worktree, the branch, the tmux session, the task record and the room are all real.
 *
 * Nothing here touches the machine's real tmux server, the real state directory or port
 * 48770, and no pane in it is a real Claude session.
 */

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = path.join(ROOT, 'test', 'fixtures');

let child;
let port;
let stateDir;
let tmuxDir;
let repo;
let bench = false;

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
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

function tmuxEnv() {
  const env = { ...process.env, TMUX_TMPDIR: tmuxDir, ZDOTDIR: path.join(tmuxDir, 'zdot') };
  delete env.TMUX;
  delete env.TMUX_PANE;
  return env;
}

const tmux = (...args) =>
  execFileSync('tmux', ['-f', '/dev/null', ...args], { env: tmuxEnv(), encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });

const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });

function buildFakeClaude() {
  try {
    const node = fs.realpathSync(process.execPath);
    for (const d of ['bin', 'fake', 'zdot']) fs.mkdirSync(path.join(tmuxDir, d), { recursive: true });
    fs.symlinkSync(path.join(path.dirname(path.dirname(node)), 'lib'), path.join(tmuxDir, 'lib'));
    fs.copyFileSync(node, path.join(tmuxDir, 'bin', 'claude'));
    fs.chmodSync(path.join(tmuxDir, 'bin', 'claude'), 0o755);
    fs.writeFileSync(
      path.join(tmuxDir, 'screen.mjs'),
      "import fs from 'node:fs';\nprocess.stdout.write(fs.readFileSync(process.argv[2], 'utf8'));\nprocess.stdin.resume();\n",
    );
    fs.writeFileSync(
      path.join(tmuxDir, 'fake', 'claude'),
      `#!/bin/sh\nexec '${path.join(tmuxDir, 'bin', 'claude')}' '${path.join(tmuxDir, 'screen.mjs')}' '${path.join(FIXTURES, 'pane-idle.txt')}'\n`,
    );
    fs.chmodSync(path.join(tmuxDir, 'fake', 'claude'), 0o755);
    fs.writeFileSync(path.join(tmuxDir, 'zdot', '.zshrc'), `export PATH='${path.join(tmuxDir, 'fake')}':"$PATH"\nunfunction claude 2>/dev/null\n`);
    execFileSync(path.join(tmuxDir, 'bin', 'claude'), ['-e', 'process.exit(0)']);
    return true;
  } catch {
    return false;
  }
}

const teamFile = () =>
  path.join(stateDir, 'teams', repo.replace(/\/+$/, '').replace(/\//g, '-').replace(/^-/, ''), 'team.json');
const stored = () => JSON.parse(fs.readFileSync(teamFile(), 'utf8'));
const flip = (value) => api('PATCH', '/api/team/config', { folder: repo, toggles: { leadDispatches: value } });
const capacity = async () => (await api('GET', `/api/team/dispatch?folder=${encodeURIComponent(repo)}`)).body;
const dispatch = (body) => api('POST', '/api/team/dispatch', { folder: repo, body: 'the brief', ...body });
const room = async () => (await api('GET', `/api/team/room?folder=${encodeURIComponent(repo)}&since=0`)).body.entries;

/** Everything a dispatch could have made: records, worktrees, branches, sessions, room lines. */
async function everything() {
  const sessions = (() => {
    try {
      return tmux('list-sessions', '-F', '#{session_name}').split('\n').filter(Boolean).sort();
    } catch {
      return []; // no server: nothing was ever launched on it
    }
  })();
  const worktrees = path.join(stateDir, 'worktrees');
  return {
    tasks: (await api('GET', '/api/team/tasks')).body.tasks.map((t) => `${t.id}:${t.state}`).sort(),
    checkouts: git('worktree', 'list', '--porcelain'),
    branches: git('branch', '--list'),
    folders: fs.existsSync(worktrees) ? fs.readdirSync(worktrees).sort() : [],
    sessions,
    room: (await room()).length,
  };
}

/** Run `fn`, and prove it left all of the above exactly as it found it. */
async function createsNothing(fn) {
  const before = await everything();
  const res = await fn();
  assert.deepEqual(await everything(), before, 'a refusal left something behind');
  return res;
}

test.before(async () => {
  stateDir = fs.realpathSync(await fsp.mkdtemp(path.join(os.tmpdir(), 'foreman-ld-')));
  tmuxDir = await fsp.mkdtemp('/tmp/foreman-ld-');
  repo = path.join(stateDir, 'alpha');
  fs.mkdirSync(repo);
  git('init', '-b', 'main');
  git('config', 'user.email', 'test@test');
  git('config', 'user.name', 'zzq-testname');
  fs.writeFileSync(path.join(repo, 'README.md'), 'hello\n');
  git('add', '.');
  git('commit', '-m', 'first');
  // A team.json from before the switch: no such key in it.
  fs.mkdirSync(path.dirname(teamFile()), { recursive: true });
  fs.writeFileSync(teamFile(), JSON.stringify({ repo, toggles: { openPRs: true } }));

  bench = buildFakeClaude();
  port = await freePort();
  child = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
    cwd: ROOT,
    env: { ...tmuxEnv(), FOREMAN_PORT: String(port), FOREMAN_HOST: '127.0.0.1', FOREMAN_STATE_DIR: stateDir },
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  process.on('exit', () => child?.kill());
  const deadline = Date.now() + 20_000;
  for (;;) {
    try {
      await fetch(`http://127.0.0.1:${port}/api/team/tasks`);
      break;
    } catch {
      if (Date.now() > deadline) throw new Error('the scratch panel never came up');
      await new Promise((r) => setTimeout(r, 100));
    }
  }
});

test.after(async () => {
  await stop(child);
  try {
    tmux('kill-server');
  } catch {
    /* never started */
  }
  await fsp.rm(stateDir, { recursive: true, force: true });
  await fsp.rm(tmuxDir, { recursive: true, force: true });
});

test('a team.json from before the switch reads as off, with the cap beside it', async () => {
  assert.equal(stored().toggles.leadDispatches, undefined, 'absent on disk');
  assert.deepEqual(await capacity(), { leadDispatches: false, maxWorkers: 3, activeWorkers: 0 });
  const config = await api('GET', `/api/team/config?folder=${encodeURIComponent(repo)}`);
  assert.equal(config.body.toggles.leadDispatches, false);

  // No team is off too, and asking makes nothing.
  const bare = path.join(stateDir, 'beta');
  const res = await api('GET', `/api/team/dispatch?folder=${encodeURIComponent(bare)}`);
  assert.equal(res.body.leadDispatches, false);
  assert.deepEqual(fs.readdirSync(path.join(stateDir, 'teams')).length, 1, 'a read seeds no team');
  assert.equal((await api('GET', '/api/team/dispatch')).status, 400);
});

test('off: an unasked dispatch is refused in plain words, and nothing is created', async () => {
  const res = await createsNothing(() => dispatch({ label: 'too-soon', unasked: true, unaskedReason: 'they mentioned it' }));
  assert.equal(res.status, 409);
  assert.match(res.body.error, /"Lead starts workers without asking" is off for this team — nothing was started/);
  assert.match(res.body.error, /Ask zzq-testname/);
});

test('the switch is a boolean or a 400, and it moves nothing beside it', async () => {
  const on = await api('PATCH', '/api/team/config', { folder: repo, toggles: { leadDispatches: true, mergePRs: true } });
  assert.equal(on.status, 200);
  assert.equal(on.body.toggles.leadDispatches, true);
  assert.equal(on.body.toggles.mergePRs, false, 'still stripped');
  assert.equal(on.body.toggles.leadMerges, false);
  assert.equal(on.body.toggles.leadDecidesMerges, false);
  assert.equal((await capacity()).leadDispatches, true, 'read off the file, at the call');

  for (const junk of ['false', 'true', 1, 0, null]) {
    const res = await flip(junk);
    assert.equal(res.status, 400, JSON.stringify(junk));
    assert.equal(res.body.error, 'leadDispatches is true or false.');
    assert.equal(stored().toggles.leadDispatches, true, 'and the stored value was not touched');
  }

  // Off again, live, and a hand-edited string is off rather than truthy.
  await flip(false);
  assert.equal((await capacity()).leadDispatches, false);
  fs.writeFileSync(teamFile(), JSON.stringify({ ...stored(), toggles: { ...stored().toggles, leadDispatches: 'false' } }));
  assert.equal((await capacity()).leadDispatches, false);
  const res = await createsNothing(() => dispatch({ label: 'hand-edited', unasked: true, unaskedReason: 'r' }));
  assert.equal(res.status, 409);
});

test('on: no reason, a malformed flag, or a reason with no flag is refused, and nothing is created', async () => {
  await flip(true);
  for (const unaskedReason of [undefined, '', '   \n ']) {
    const res = await createsNothing(() => dispatch({ label: 'no-why', unasked: true, unaskedReason }));
    assert.equal(res.status, 400);
    assert.match(res.body.error, /needs a one-line unaskedReason/);
  }
  for (const unasked of ['true', 'false', 1]) {
    const res = await createsNothing(() => dispatch({ label: 'stringly', unasked, unaskedReason: 'r' }));
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'unasked is true or false.');
  }
  const stray = await createsNothing(() => dispatch({ label: 'forgot', unaskedReason: 'r' }));
  assert.equal(stray.status, 400);
  assert.match(stray.body.error, /goes with unasked: true/);
});

test('on: a pending task still cannot be started unasked', async () => {
  await api('POST', '/api/team/tasks', { folder: repo, label: 'on-the-backlog', body: 'later' });
  const res = await createsNothing(() =>
    api('POST', '/api/team/dispatch', { folder: repo, id: 'on-the-backlog', unasked: true, unaskedReason: 'obvious' }));
  assert.equal(res.status, 400);
  assert.match(res.body.error, /needs a fresh yes from zzq-testname whatever the team's switch says/);
  // Nor by its label, through the same door every other dispatch uses.
  const dodge = await createsNothing(() => dispatch({ label: 'on-the-backlog', unasked: true, unaskedReason: 'obvious' }));
  assert.equal(dodge.status, 409);
  assert.match(dodge.body.error, /already called/);
});

test('on: an unasked dispatch starts a real worker, and the room says so with the reason', async (t) => {
  if (!bench) return t.skip('no fake claude on this machine');
  const res = await dispatch({ label: 'went-ahead', unasked: true, unaskedReason: 'the crash they\n  reported  today' });
  assert.equal(res.status, 200, res.body.error);
  assert.equal(res.body.task.state, 'dispatched');
  assert.ok(fs.existsSync(res.body.task.worktree));
  assert.ok(tmux('list-sessions', '-F', '#{session_name}').includes('foreman-alpha-went-ahead'));

  const lines = (await room()).filter((e) => e.about === 'went-ahead');
  const line = lines.find((e) => e.event === 'unasked');
  assert.equal(line.kind, 'system');
  assert.equal(line.from, 'panel');
  assert.equal(line.text, 'Worker went-ahead was started without asking — the crash they reported today');
  assert.ok(lines.some((e) => e.event === 'dispatch'), 'beside the ordinary dispatch line, not instead of it');
  assert.deepEqual(await capacity(), { leadDispatches: true, maxWorkers: 3, activeWorkers: 1 });
});

test('a confirmed dispatch is what it always was, switch on or off', async (t) => {
  if (!bench) return t.skip('no fake claude on this machine');
  const recordKeys = async (id) =>
    Object.keys((await api('GET', `/api/team/tasks/${id}`)).body.task).sort();
  const asked = await dispatch({ label: 'said-yes-on' });
  assert.equal(asked.status, 200, asked.body.error);
  await flip(false);
  const off = await dispatch({ label: 'said-yes-off' });
  assert.equal(off.status, 200, off.body.error);

  for (const id of ['said-yes-on', 'said-yes-off']) {
    const lines = (await room()).filter((e) => e.about === id);
    // The watcher's own lines may follow; what the *dispatch* posted is one line.
    assert.deepEqual(lines.filter((e) => ['dispatch', 'unasked', 'model', 'effort', 'account'].includes(e.event)).map((e) => e.event), ['dispatch']);
    assert.ok(lines[0].text.startsWith(`Worker ${id} dispatched on agent/${id}`), lines[0].text);
  }
  assert.deepEqual(await recordKeys('said-yes-off'), await recordKeys('went-ahead'), 'the record gained no field either way');
});

test('max workers holds for an unasked dispatch, and points nowhere near the backlog', async (t) => {
  if (!bench) return t.skip('no fake claude on this machine');
  await flip(true);
  const res = await createsNothing(() => dispatch({ label: 'fourth', unasked: true, unaskedReason: 'r' }));
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'Already 3 active workers on this repo — hold fourth and start it when a slot frees.');
});

test('several unasked at once stop at max workers, though none has a record yet', async (t) => {
  if (!bench) return t.skip('no fake claude on this machine');
  // Two slots left, four asked for in the same instant. The cap counts task records, and a
  // record is only written after the worktree is cut, so without counting what is already
  // on its way all four would pass the check.
  await api('PATCH', '/api/team/config', { folder: repo, maxWorkers: 5 });
  const all = await Promise.all(
    ['one', 'two', 'three', 'four'].map((n) => dispatch({ label: `burst-${n}`, unasked: true, unaskedReason: 'r' })),
  );
  const statuses = all.map((r) => r.status).sort();
  assert.deepEqual(statuses, [200, 200, 409, 409], JSON.stringify(all.map((r) => r.body.error)));
  assert.equal((await capacity()).activeWorkers, 5, 'and nothing is left held');
});
