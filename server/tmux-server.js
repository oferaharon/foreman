/**
 * Who starts the tmux server — and why it must not be the panel.
 *
 * **macOS grants Local Network access per *responsible process*, and a tmux server started
 * by the panel is the panel's responsibility for as long as it lives — MEASURED 2026-12-05,
 * macOS 27.2, tmux 3.8.** The first `tmux new-session` the panel runs forks the server, and
 * the server (and every pane it ever forks) inherits the panel's node process as the one
 * macOS asks about. When that node exits — `npm run restart-panel`, a reinstall, a crash —
 * the server carries on (it daemonized to ppid 1, `docs/traps/platform-launchd.md`), but its
 * responsible process is now a pid that no longer exists, and every connection to the
 * local network from every session on it fails at once: `git` to a LAN host reports
 * `Failed to connect … after 0 ms`, while `/usr/bin/curl` (exempt) and anything on the
 * internet still work. A *new* panel does not repair it; the server is still attributed to
 * the dead one. Benched with a scratch panel run as a throwaway LaunchAgent on its own tmux
 * socket: git to the LAN git host REACHABLE with the panel up, BLOCKED two seconds after
 * `bootout`, still BLOCKED with a fresh panel booted on the same server.
 *
 * The fix is that the server gets a lifetime of its own: a second LaunchAgent
 * (`TMUX_AGENT_LABEL`, installed beside the panel's by `install-agent.js`) whose process
 * **is** the tmux server — `tmux -D`, foreground, so launchd spawned it and it is its own
 * responsible process. Same bench, server under that job: REACHABLE with the panel up and
 * still REACHABLE after the panel's job was booted out. It costs one Local Network "Allow"
 * for `tmux`, asked once by macOS the first time a pane reaches the LAN — see
 * `docs/running.md`.
 *
 * From then on the panel **never starts a server itself while that job exists**: when none
 * answers it kicks the job and waits (`ensureTmuxServer`), because a server it spawned
 * would bring the inheritance straight back.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { AGENT_LABEL, TMUX_AGENT_LABEL, TMUX_LOG } from './logs.js';
import { tmuxServerPid } from './tmux.js';

const run = promisify(execFile);
const LAUNCHCTL = '/bin/launchctl';

/**
 * Whether this process is the panel's own LaunchAgent job — the only panel that may kick
 * the tmux job.
 *
 * Anything else falls back to starting the server itself, as every panel did before: `npm
 * start`, a Homebrew service (whose plist has no tmux job beside it), and every API test,
 * which boots a real panel on a **scratch** tmux socket. Kicking the real tmux job from one
 * of those would start (or poke) the machine's real server and then wait for one to appear
 * on a socket it was never going to appear on. launchd sets `XPC_SERVICE_NAME` to the job's
 * label and spawns the job with ppid 1; both together, because a variable alone can be
 * inherited by anything a pane runs.
 */
export function underOwnJob({ env = process.env, ppid = process.ppid, platform = process.platform, label = AGENT_LABEL } = {}) {
  return platform === 'darwin' && ppid === 1 && env.XPC_SERVICE_NAME === label;
}

/** `{loaded, pid}` for a launchd job in this user's GUI domain. Never throws. */
export async function agentState(label = TMUX_AGENT_LABEL) {
  try {
    const { stdout } = await run(LAUNCHCTL, ['list', label]);
    const m = stdout.match(/"PID"\s*=\s*(\d+)/);
    return { loaded: true, pid: m ? Number(m[1]) : null };
  } catch {
    return { loaded: false, pid: null };
  }
}

/** Start the job if it is not running. Never `-k`: a running tmux server is every session. */
export async function kickAgent(label = TMUX_AGENT_LABEL) {
  await run(LAUNCHCTL, ['kickstart', `gui/${process.getuid()}/${label}`]);
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
let warnedSelf = false;

/**
 * Make sure a tmux server is answering before the panel runs `new-session`, without the
 * panel being the one that starts it.
 *
 *   - a server answers → nothing to do (`running`);
 *   - this panel is not its own LaunchAgent job, or the tmux job is not loaded → today's
 *     behaviour, `new-session` starts it (`self`);
 *   - otherwise kick the job and wait for the server (`kicked`) — and if none appears,
 *     **throw rather than fall back**. Measured: `launchctl kickstart` to a server answering
 *     took about 0.2 s, so five seconds is a job that is broken, and the log says why.
 *
 * Everything it touches is injectable so `test/tmux-server.test.js` can drive each branch.
 */
export async function ensureTmuxServer({
  serverPid = tmuxServerPid,
  ownJob = underOwnJob,
  agent = () => agentState(TMUX_AGENT_LABEL),
  kick = () => kickAgent(TMUX_AGENT_LABEL),
  timeoutMs = 5000,
  stepMs = 100,
  sleep = pause,
  warn = (line) => console.warn(line),
} = {}) {
  if (await serverPid()) return { how: 'running' };

  const self = (why) => {
    if (!warnedSelf && ownJob()) {
      warnedSelf = true;
      warn(`[tmux] ${why} — this panel is starting the tmux server itself, and its sessions will lose Local Network access when the panel next restarts. Run \`npm run install-agent\`.`);
    }
    return { how: 'self' };
  };
  if (!ownJob()) return { how: 'self' };
  const state = await agent();
  if (!state.loaded) return self(`${TMUX_AGENT_LABEL} is not loaded`);

  await kick();
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await serverPid()) return { how: 'kicked' };
    if (Date.now() >= deadline) break;
    await sleep(stepMs);
  }
  throw new Error(
    `Not started: kicked ${TMUX_AGENT_LABEL} but no tmux server answered within ${Math.round(timeoutMs / 1000)}s. ` +
      `The panel will not start one itself (a server it starts loses Local Network access when the panel restarts) — see ${TMUX_LOG}.`,
  );
}

/**
 * One boot line saying who owns the tmux server, or `null` when there is nothing worth
 * saying (not the installed panel, and no job to talk about). Pure; `tmuxServerLine` feeds it.
 *
 * The case that matters is a server that is **not** the job's while the job is installed:
 * that is a machine still on a server some earlier panel started — the state this whole
 * file exists to end — and the line says so, because it looks exactly like a healthy one
 * from everywhere else until somebody's `git` fails.
 */
export function describeTmuxServer({ serverPid, agentLoaded, agentPid, ownJob, label = TMUX_AGENT_LABEL }) {
  if (!agentLoaded) {
    return ownJob
      ? { warn: true, line: `tmux: ${label} is not installed — a tmux server this panel starts loses Local Network access when the panel restarts (npm run install-agent)` }
      : null;
  }
  if (!serverPid) return { warn: false, line: `tmux: no server yet — ${label} starts one on the first launch` };
  if (serverPid === agentPid) return { warn: false, line: `tmux: server ${serverPid}, run by ${label}` };
  return {
    warn: true,
    line:
      `tmux: server ${serverPid} is not ${label}'s — its sessions lose Local Network access once whatever ` +
      'started it exits; docs/running.md, "Moving onto the tmux agent"',
  };
}

export async function tmuxServerLine() {
  const [serverPid, state] = await Promise.all([tmuxServerPid(), agentState(TMUX_AGENT_LABEL)]);
  return describeTmuxServer({ serverPid, agentLoaded: state.loaded, agentPid: state.pid, ownJob: underOwnJob() });
}

/**
 * The tmux job's `ProgramArguments`: a two-line `sh` wrapper that **stands down** beside a
 * server it does not own, then `exec`s `tmux -D`.
 *
 * Why the wrapper. `tmux -D` with a server already answering on its socket does not start a
 * second one — it becomes a *client* of the first, fails `open terminal failed: not a
 * terminal` and exits 1 (MEASURED); under `KeepAlive` that is a crash loop every
 * `ThrottleInterval`, for as long as that server lives. That is exactly the state of a
 * machine being moved onto this job (its sessions are on a server an older panel started),
 * so it is the normal case on install day, not an edge. Exiting **0** there tells launchd
 * this was deliberate (`SuccessfulExit: false` restarts only failures), and the panel kicks
 * the job again the first time it finds no server at all.
 *
 * Why `exec`. The job's own pid has to *become* the server — launchd spawned that pid, so it
 * is its own responsible process. A wrapper that forked tmux would hand the server the
 * wrapper's identity, and the wrapper exits. `test/tmux-server.test.js` spawns these exact
 * arguments and checks the server's `#{pid}` is the pid that was spawned.
 *
 * `display-message -p` and not `has-session`/`ls`: a `-D` server holding no sessions is a
 * live server, and both of those fail on it.
 */
export const TMUX_JOB_SCRIPT =
  'if "$1" display-message -p "#{pid}" >/dev/null 2>&1; then ' +
  'echo "a tmux server already answers on this socket; standing down" >&2; exit 0; fi; ' +
  'exec "$1" -D';

export function tmuxJobProgram(tmuxBinary) {
  return ['/bin/sh', '-c', TMUX_JOB_SCRIPT, 'foreman-tmux', tmuxBinary];
}
