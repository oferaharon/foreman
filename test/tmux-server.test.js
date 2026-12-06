import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  ensureTmuxServer,
  underOwnJob,
  describeTmuxServer,
  tmuxJobProgram,
} from '../server/tmux-server.js';
import { tmuxJob, tmuxJobEnvironment, stableTmuxBinary, legacyJobs } from '../server/install-agent.js';
import { AGENT_LABEL, DEFAULT_AGENT_LABEL, TMUX_AGENT_LABEL } from '../server/logs.js';
import { TMUX_CANDIDATES } from '../server/tmux.js';

/*
 * The tmux server gets a lifetime of its own (`server/tmux-server.js` has the measurement:
 * a server the panel forks loses macOS Local Network access when the panel's node exits).
 *
 * What is real here: tmux, on its own scratch socket, running the tmux job's exact
 * `ProgramArguments`. What is not: launchd — no test bootstraps a job, because a test that
 * does can hijack the real one. The launchd half was benched on scratch labels and is
 * reported with the change.
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ------------------------------------------------------------------ ensureTmuxServer ---

function fakes({ serverAfterKick = 1, loaded = true, ownJob = true } = {}) {
  const calls = { kick: 0, probes: 0 };
  let up = false;
  return {
    calls,
    opts: {
      serverPid: async () => {
        calls.probes++;
        if (calls.kick && calls.probes > serverAfterKick) up = true;
        return up ? 4242 : null;
      },
      ownJob: () => ownJob,
      agent: async () => ({ loaded, pid: null }),
      kick: async () => { calls.kick++; },
      sleep: async () => {},
      warn: () => {},
      stepMs: 1,
    },
  };
}

test('a server already answering: nothing is kicked', async () => {
  const calls = { kick: 0 };
  const r = await ensureTmuxServer({ serverPid: async () => 99, kick: async () => { calls.kick++; }, ownJob: () => true });
  assert.deepEqual(r, { how: 'running' });
  assert.equal(calls.kick, 0);
});

test('no server, tmux job loaded: the job is kicked and the panel waits for its server', async () => {
  const { calls, opts } = fakes({ serverAfterKick: 3 });
  assert.deepEqual(await ensureTmuxServer(opts), { how: 'kicked' });
  assert.equal(calls.kick, 1);
});

test('no server and the job never brings one up: it throws, never falls back to starting one itself', async () => {
  const { opts } = fakes({ serverAfterKick: Infinity });
  await assert.rejects(ensureTmuxServer({ ...opts, timeoutMs: 20 }), /will not start one itself/);
});

test('no tmux job, or not the installed panel: today\'s behaviour — new-session starts it', async () => {
  for (const o of [{ loaded: false }, { ownJob: false }]) {
    const { calls, opts } = fakes(o);
    assert.deepEqual(await ensureTmuxServer(opts), { how: 'self' });
    assert.equal(calls.kick, 0);
  }
});

test('only the panel\'s own LaunchAgent job counts as the installed panel', () => {
  const job = { env: { XPC_SERVICE_NAME: AGENT_LABEL }, ppid: 1, platform: 'darwin', label: AGENT_LABEL };
  assert.equal(underOwnJob(job), true);
  // A pane inherits whatever the server had; a test runner or `npm start` is not ppid 1.
  assert.equal(underOwnJob({ ...job, ppid: 4321 }), false);
  assert.equal(underOwnJob({ ...job, env: { XPC_SERVICE_NAME: '0' } }), false);
  assert.equal(underOwnJob({ ...job, platform: 'linux' }), false);
});

test('the boot line warns about a server the job does not own', () => {
  const base = { agentLoaded: true, agentPid: 10, ownJob: true, label: 'x.tmux' };
  assert.equal(describeTmuxServer({ ...base, serverPid: 10 }).warn, false);
  assert.match(describeTmuxServer({ ...base, serverPid: 11 }).line, /is not x\.tmux's.*Local Network/);
  assert.equal(describeTmuxServer({ ...base, serverPid: 11 }).warn, true);
  assert.equal(describeTmuxServer({ ...base, serverPid: null }).warn, false);
  assert.equal(describeTmuxServer({ ...base, agentLoaded: false, serverPid: 11 }).warn, true);
  assert.equal(describeTmuxServer({ ...base, agentLoaded: false, ownJob: false, serverPid: 11 }), null);
});

// ------------------------------------------------------------------------ the job ---

test('the tmux label is derived from the panel\'s, so a scratch panel label never names the real tmux job', () => {
  assert.equal(TMUX_AGENT_LABEL, `${AGENT_LABEL}.tmux`);
  assert.notEqual(DEFAULT_AGENT_LABEL, TMUX_AGENT_LABEL);
});

test('restart-panel, stop-panel and the backup script never name the tmux job', () => {
  // restart-panel touching it would end every session on the machine.
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  for (const name of ['restart-panel', 'stop-panel']) {
    assert.ok(!/\.tmux\b/.test(pkg.scripts[name]), `${name}: ${pkg.scripts[name]}`);
  }
  assert.ok(!/panel\.tmux/.test(fs.readFileSync(path.join(ROOT, 'scripts', 'backup-state.sh'), 'utf8')));
});

test('the tmux plist runs an absolute tmux with -D behind the wrapper, and legacyJobs leaves it alone', () => {
  const job = tmuxJob({ tmuxBinary: '/opt/homebrew/bin/tmux', label: 'dev.foreman.panel.tmux', log: '/tmp/x.log', env: { PATH: '/usr/bin' } });
  assert.equal(job.ProgramArguments[0], '/bin/sh');
  assert.ok(job.ProgramArguments.at(-1).startsWith('/'));
  assert.match(job.ProgramArguments[2], /exec "\$1" -D$/);
  assert.deepEqual(job.KeepAlive, { SuccessfulExit: false });
  assert.ok(!job.ProgramArguments.some((a) => a.endsWith('server/index.js')));

  // A tmux plist sitting in LaunchAgents is not an orphaned panel. Booting it out would
  // end every session, so the sweep must not see it at all.
  const found = legacyJobs({
    dir: '/x',
    readPlist: () => job,
    exists: () => true,
    realpath: (p) => p,
    entry: '/repo/server/index.js',
  });
  assert.deepEqual(found, []);
});

test('the tmux job carries a UTF-8 locale and the scratch socket dir when there is one', () => {
  assert.equal(tmuxJobEnvironment({ tmuxTmpdir: '' }).LC_ALL, 'en_US.UTF-8');
  assert.ok(!('TMUX_TMPDIR' in tmuxJobEnvironment({ tmuxTmpdir: '' })));
  assert.equal(tmuxJobEnvironment({ tmuxTmpdir: '/tmp/fr-x' }).TMUX_TMPDIR, '/tmp/fr-x');
  assert.ok(!Object.keys(tmuxJobEnvironment({ tmuxTmpdir: '' })).some((k) => k.startsWith('FOREMAN_')));
});

test('stableTmuxBinary keeps Homebrew\'s link spelling rather than the Cellar path', () => {
  assert.equal(stableTmuxBinary({ exists: (p) => p === TMUX_CANDIDATES[0] }), TMUX_CANDIDATES[0]);
  assert.equal(stableTmuxBinary({ exists: () => false }), null);
});

// ---------------------------------------------------------------- the one choke point ---

test('only launch.js runs new-session, and it asks ensureTmuxServer first', () => {
  const hits = [];
  for (const dir of ['server', 'mcp']) {
    for (const f of fs.readdirSync(path.join(ROOT, dir))) {
      if (!f.endsWith('.js')) continue;
      const src = fs.readFileSync(path.join(ROOT, dir, f), 'utf8');
      if (/'new-session'|'start-server'|"new-session"|"start-server"/.test(src)) hits.push(`${dir}/${f}`);
    }
  }
  assert.deepEqual(hits, ['server/launch.js']);
  const launch = fs.readFileSync(path.join(ROOT, 'server', 'launch.js'), 'utf8');
  const ensure = launch.indexOf('await ensureTmuxServer()');
  assert.ok(ensure > 0 && ensure < launch.indexOf("'new-session'"));
});

// --------------------------------------------------------------- real tmux, scratch ---

const TMUX = TMUX_CANDIDATES.find((p) => fs.existsSync(p));

function scratch() {
  const dir = fs.mkdtempSync('/tmp/foreman-tj-');
  const env = { ...process.env, TMUX_TMPDIR: dir };
  delete env.TMUX;
  delete env.TMUX_PANE;
  const t = (...args) => {
    try {
      return execFileSync(TMUX, args, { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    } catch {
      return null;
    }
  };
  const cleanup = () => {
    t('kill-server');
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { dir, env, t, cleanup };
}

const until = async (fn, ms = 5000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  return null;
};

const exited = (child) => new Promise((resolve) => child.once('exit', (code) => resolve(code)));

test('the job\'s own pid becomes the tmux server (exec, not fork) — so launchd spawned the server', { skip: !TMUX }, async () => {
  const { env, t, cleanup } = scratch();
  try {
    const [cmd, ...args] = tmuxJobProgram(TMUX);
    const child = spawn(cmd, args, { env, stdio: 'ignore' });
    const done = exited(child);
    const pid = await until(() => Number(t('display-message', '-p', '#{pid}')) || null);
    assert.equal(pid, child.pid);
    // A -D server stays up with no sessions; the panel kicks it before its first launch.
    assert.ok(!t('list-sessions'));
    // `kill-server` is a deliberate stop and exits 0, which KeepAlive {SuccessfulExit:false}
    // leaves alone.
    t('kill-server');
    assert.equal(await done, 0);
  } finally {
    cleanup();
  }
});

test('beside a server it does not own, the job stands down with exit 0 and touches nothing', { skip: !TMUX }, async () => {
  const { env, t, cleanup } = scratch();
  try {
    t('new-session', '-d', '-s', 'keep', 'sleep 600');
    const before = Number(t('display-message', '-p', '#{pid}'));
    assert.ok(before);
    const [cmd, ...args] = tmuxJobProgram(TMUX);
    const child = spawn(cmd, args, { env, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    child.stderr.on('data', (d) => { err += d; });
    assert.equal(await exited(child), 0);
    assert.match(err, /standing down/);
    assert.equal(Number(t('display-message', '-p', '#{pid}')), before);
    assert.match(t('list-sessions', '-F', '#{session_name}'), /^keep$/);
  } finally {
    cleanup();
  }
});
