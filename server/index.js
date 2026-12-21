import http from 'node:http';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import path from 'node:path';
import fsp from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocketServer } from 'ws';

import { PORT, HOST, HOST_SOURCE, SESSION_PREFIX, SESSION_PREFIX_SOURCE, STATE_DIR, STATE_DIR_SOURCE, HOME, CONFIG_FILE, CONFIG_NOTES, ALLOWED_ORIGINS, TRIGGER_TOKEN, TRIGGER_SOURCE, TRIGGER_NOTES, TRIGGER_DEDUPE_MS, VERSION, REPO_URL } from './config.js';
import { StatusEngine } from './status.js';
import { SessionRegistry } from './sessions.js';
import { ReadState } from './read-state.js';
import { Tailer } from './transcript.js';
import {
  sendText,
  sendKeys,
  isAvailable,
  readPaneState,
  capturePane,
  changeMode,
  sendLiteral,
  listPanes,
  PaneBlockedError,
  MODES,
  confirmGateOption,
  readComposerEmpty,
} from './tmux.js';
import { keyForOption } from './permission.js';
// One of two imports in this directory that reach outside it, and deliberately (the other
// is `server/tmux.js`'s, which needs the same file to read the gate off the pane at all).
// The browser needs this witness at a path that resolves both as a static file and in node,
// so it has to live under `web/` — and one measured fact with five readers must not become
// five facts. See the file's header.
import { isTrustGate } from '../web/trust-gate.js';
import { parseQuestion, planAnswer, planChat, planFreeText } from './question.js';
import { parsePlanPrompt, approvalKeys } from './plan.js';
import {
  parseModelDialog,
  parseModelConfirm,
  confirmNames,
  stepToward,
  footerModelName,
} from './model.js';
import { parseEffortDialog, nudgeToward, commitKey } from './effort.js';
import { afterCommit, closeOwnBox, holdsOwnBox, inTurn, readOwnBox } from './own-box.js';
import { MessageQueue } from './queue.js';
import { flushQueues as flushQueuesWith, interruptPane } from './queue-flush.js';
import { PaneLock } from './claim.js';
import { pressBoxKey } from './box.js';
import { PinStore, carryPinOrder, splitPinOrder } from './pins.js';
import { RateLimitStore } from './rate-limits.js';
import { ContextFigures } from './context-figures.js';
import { GroupStore } from './groups.js';
import {
  SnapshotStore,
  benchEntries,
  sleeperEntries,
  restoreSessions,
  relaunchEntries,
  relaunchOne,
  heldBy,
  isLeadEntry,
  liveWorkers,
} from './snapshot.js';
import { TaskStore, TASK_KINDS } from './tasks.js';
import { EXIT_GONE_TIMEOUT_MS, STILL_UP, exitAndWait, waitNamesGone } from './exit-session.js';
import { parseTags } from '../web/task-tags.js';
import { LEAD_DISPATCHES, leadMayDispatch } from '../web/lead-dispatch.js';
import { createWorktree, removeWorktree, pruneWorktrees, runSetup, tidyLabel, WORKTREES_DIR } from './worktree.js';
import {
  writeWorkerSettings,
  answerTrustGate,
  resolveWorkerModel,
  resolveWorkerEffort,
  resolveWorkerAccount,
  leadRowsFor,
  WORKER_MODELS,
  WORKER_EFFORTS,
  workerModelNames,
} from './dispatch.js';
import { ensureTeam, readTeam, setSlate, teamDir, teamKey, leadSettings, normalizeReviewPaths, plannerStance, plansDir, planPath, handoversDir, handoverPath, pathRule, TEAMS_DIR } from './team.js';
import { assembleLead, briefsFor, foremanEntry, mcpFilePath } from './briefs.js';
import { workerProjectMcp, projectMcpCatalogue, normalizeProjectMcpServers } from './project-mcp.js';
import { matchTrigger, findLead, MAX_TRIGGER_TEXT } from './trigger.js';
import { collectQueue, composition, mergeLine, prName, prNumber } from './merge-queue.js';
import { mergeVerdict } from './merge-check.js';
import { resolveSetup } from './setup-detect.js';
import { resolveForge, forgeSummary } from './forge.js';
import { resolveBaseBranch, bareBase } from './base-branch.js';
import { createTeamWatch } from './watch.js';
import { createConflictScanner } from './conflicts.js';
import { pruneAllWorktrees, gcFailedWorktrees, gcGroupFilings } from './gc.js';
import { branchFacts, createDeployTracker, mergedInto } from './deployed.js';
import { originGuard, verifyOrigin, originBootLines, normalizeOrigin } from './origin.js';
import {
  seedConfigFile,
  readConfigFile,
  isLoopbackRemote,
  remoteAddressOf,
  touchesExposure,
  validateConfigPatch,
  writeConfigFile,
  allowedOriginsFrom,
  DEFAULT_BIND_HOST,
  DEFAULT_SESSION_PREFIX,
  BIND_HOST_RULE,
  EXPOSURE_KEYS,
  BOOT_READ_KEYS,
  resolveLaunchModel,
  resolveHibernateAfter,
  resolveAutoHandover,
  resolveAutoHandoverAt,
  HIBERNATE_RULE,
  readNicknames,
  NICKNAME_MAX,
  NICKNAME_RULE,
} from './settings-file.js';
import {
  AccountReader,
  KnownConfigDirs,
  accountOfPayload,
  launchAccountChoices,
  peersDirOf,
  recordConfigDir,
  rowConfigDir,
  shortPath,
} from './account.js';
import { installAccount, installRows, installStatus, installTarget, resolveInstallKey } from './account-install.js';
import { moveSession, moveTargets, planMove } from './move-session.js';
import { humanName } from './human-name.js';
import { workerBrief, plannerBrief } from './worker-brief.js';
import { RoomStore } from './room.js';
// The envelope primitives, from the module they were lifted into — the lift happened while
// `links.js` still existed and re-exported them, precisely so nothing would be importing it
// on the day it went. Every message the panel types goes through the same refusal — see
// `envelope.js`'s header for why a carriage return is refused rather than stripped.
// (`assertClean` and `quoteBody` left this list with the peer-message composer; the group
// rooms reach them through `rooms-line.js` instead.)
import { assertSendableBody, MAX_MESSAGE_TEXT } from './envelope.js';
import { SharedRoomStore } from './shared-room.js';
import { GroupRoomStore, memberKey, MAX_MEMBERS } from './rooms.js';
import { BotStore, CHUNK_MAX as BOT_CHUNK_MAX, isBotId } from './bots.js';
import { BotSubs } from './bot-subs.js';
import {
  callerMember,
  memberFor,
  deliveryFor,
  memberLabel,
  resolveMembers,
  roomHumanLine,
  roomPeerLine,
  rowName,
  UNKNOWN,
} from './rooms-line.js';
import { Observer, isPeerPrompt, participant } from './observe.js';
import { readTail } from './transcript.js';
import { HandoverRunner } from './handover.js';
import { AutoHandover, appendEvent, EVENTS_FILE_NAME } from './auto-handover.js';
import { handoverEventsReply, readHandoverEvents } from './handover-events.js';
import { CompactionWatch } from './compactions.js';
import { HibernateStore, HIBERNATE_CHOICES } from './hibernate.js';
import { Hibernator } from './hibernate-loop.js';
import { asleepItems, drawnPinnedNames, sleeperAnchors } from '../web/asleep.js';
import {
  attachTerminal,
  chooseFolder,
  createSession,
  liveSessionNames,
  revealFile,
  revealInFinder,
  slugFor,
  uniqueSessionName,
} from './launch.js';
import { DEFAULT_LAUNCH_MODEL, readStoredModel } from './worker-models.js';
import {
  launchModelArgs,
  standaloneArgs,
  writeSessionFiles,
  SESSION_BRIEF_FILE,
  SESSION_MCP_FILE,
  SESSION_SETTINGS_FILE,
} from './session-launch.js';
import { saveUpload, resolveImage, pruneImages } from './uploads.js';
import { rotateLogs, rotationLines, LOG_OUT, LOG_ERR } from './logs.js';
import { tmuxServerLine } from './tmux-server.js';
import { FORMULA, panelIsHomebrew } from './homebrew.js';
import { listCommands } from './commands.js';
import { readPlanFile } from './plan-file.js';
import { findFiles } from './files.js';
import { scanImages, readImage } from './images.js';
import { scanAgents, agentList } from './agents.js';
import { scanOutputs, readOutput, revealablePath, revealableFolder, OUTPUT_MEDIA } from './outputs.js';
import { IMAGE_MEDIA } from './normalize.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.join(__dirname, '..', 'web');

const status = new StatusEngine();
const readState = new ReadState();
const queue = new MessageQueue();
const pins = new PinStore(undefined, { log: (line) => console.log(line) });

/** Which client pressed, for the pin trail. */
const uiFrom = (req) => {
  const ua = req.get('user-agent') || '';
  if (!ua.startsWith('Mozilla/')) return 'not a browser';
  return /iPhone|iPad|Android|Mobile/.test(ua) ? 'phone' : 'desktop';
};
const rateLimits = new RateLimitStore();
const groups = new GroupStore();
const snapshot = new SnapshotStore();
const tasks = new TaskStore();
const room = new RoomStore();

/*
 * The shared room — `peer messages` in the panel, `shared` in every identifier here — one
 * machine-wide log of what the sessions on this Mac say to each other, and the observer
 * that fills it. The section further down says why the two names differ.
 *
 * A sibling of `room` rather than a second copy of it — that one is per repo and belongs
 * to a team, this one has no project at all. Constructed here with the other stores so the
 * rotation it may do at boot happens once, before anything reads it.
 *
 * `setMaxListeners(0)` because a shared-room subscription is per **socket**, not per repo
 * the way `room`'s is: every open panel tab holds one, and eleven tabs would otherwise
 * print a listener-leak warning into a log nothing rotates.
 */
const sharedRoom = new SharedRoomStore();
sharedRoom.setMaxListeners(0);

/*
 * The group rooms, beside the shared room and the team rooms and confusable with
 * neither. `room` is one repo’s team log; `sharedRoom` is one machine-wide observation
 * log with no writer; this is a handful of named rooms a person makes, each with a
 * membership and a fan-out. Constructed here with the other stores so the log rotation it
 * may do at boot happens once, before anything reads it.
 *
 * `setMaxListeners(0)` for `sharedRoom`’s reason: a subscription is per **socket**, so
 * eleven open tabs would otherwise print a listener-leak warning into a log nothing
 * rotates.
 */
const rooms = new GroupRoomStore();
const bots = new BotStore({ timers: false });
rooms.setMaxListeners(0);

// A worker whose tmux session vanished has crashed — the spec's failure table says mark
// it `failed` and keep the worktree as evidence. Cheap: one `list-sessions` every 30s,
// and only tasks holding a session name are ever eligible.
setInterval(async () => {
  const failed = tasks.prune(new Set(await liveSessionNames()));
  for (const id of failed) {
    const t = tasks.get(id);
    if (t) watch.postSystem(t.repo, id, `Worker ${id} crashed — its session is gone. Worktree kept at ${t.worktree}.`);
  }
  if (failed.length) broadcastRoster();
}, 30_000).unref?.();

const registry = new SessionRegistry(status, readState, queue, pins, tasks);
// Fed by `POST /status`, read by every row's `contextPct`.
const contextFigures = new ContextFigures();
registry.contextFigures = contextFigures;

/*
 * Hibernation (`hibernate.js` decides, `hibernate-loop.js` acts, this file wires). Sleepers
 * are **not** roster rows and never become ones: they ride the frame as a sibling `asleep`
 * field, the `rooms`/`bots` precedent, so nothing that reads `sessions` — the inbox,
 * notifications, the queue, pins, snapshot, relaunch, `/exit`, read state — is ever handed
 * one. Everything is keyed by tmux session name, because pane ids reset.
 */
const hibernation = new HibernateStore();
// Every sleeper's transcript is claimed from inference — a receipt-less sibling was handed one
// after a restart (binding.md). Read per poll, so wake and forget release it at once.
registry.sleepers = () => hibernation.asleep();

/*
 * Which Claude account each pane runs on (`account.js`), and the nicknames the tag reads.
 * The nicknames are read at boot and replaced by the settings write, the `hibernateAfter`
 * shape — never per roster poll, which would put a file read in every poll forever.
 */
const accountReader = new AccountReader();
let accountNicknames = readNicknames(readConfigFile(CONFIG_FILE).config);
registry.accounts = accountReader;
registry.nicknames = () => accountNicknames;
// The config dirs whose transcripts the roster scans: the default, plus every explicit one
// seen on a live pane, persisted in `STATE_DIR/accounts.json`. Detected, never typed in.
registry.configDirs = new KnownConfigDirs();

/** The sleepers' names — what every launch passes as `reserved`, except a wake. */
const asleepNames = () => hibernation.names();

/**
 * `hibernateAfter`, cached: read off `config.json` at each pass (a minute apart) and on every
 * settings write, never per roster frame — a file read in the frame is a file read forever.
 */
let hibernateAfter = resolveHibernateAfter({ config: readConfigFile(CONFIG_FILE).config });
const readHibernateAfter = () => {
  hibernateAfter = resolveHibernateAfter({ config: readConfigFile(CONFIG_FILE).config });
  return hibernateAfter;
};

/** Session ids open in any connected browser pane — those stay awake (the plan's Q2). */
function watchedSessionIds() {
  const ids = new Set();
  for (const ws of wss.clients) for (const sub of subs.get(ws)?.values() || []) if (sub?.sessionId) ids.add(sub.sessionId);
  return ids;
}

const hibernator = new Hibernator({
  store: hibernation,
  deps: {
    sessions: () => registry.list(),
    refresh: () => registry.refresh(),
    listPanes,
    readPaneState,
    composerEmpty: readComposerEmpty,
    sendText,
    sendKeys,
    liveSessionNames,
    setting: readHibernateAfter,
    busy: () => relaunching || restoring,
    watched: watchedSessionIds,
    // The group as drawn, sleepers included, so a session going to sleep records the row
    // directly above it — live or asleep — and keeps its place among sleepers too.
    pinnedNames: drawnNames,
    log: (line) => console.log(line),
    onSlept: (record) => {
      // A lead's sleep is said in its team's room — through `room.post`, never
      // `watch.postSystem`, which would queue a `[room]` nudge for the lead that just slept.
      if (record.lead && record.folder) {
        const idle = Math.max(1, Math.round((record.sleptAt - (record.idleSince ?? record.sleptAt)) / 60_000));
        room.post(record.folder, {
          from: 'panel',
          to: 'lead',
          kind: 'system',
          event: 'asleep',
          text: `The lead was put to sleep after ${idle} min idle. Wake it from its row; anything sent to it waits.`,
        });
      }
      registry.refresh().catch(() => {});
    },
  },
});
hibernation.on('changed', () => broadcastRoster());

/*
 * The collector. After the registry, because it reads the roster and nothing else — the
 * hook path and the sweep both join a message's two ends to rows, and a message whose
 * sender joins to no row is refused rather than guessed at (`observe.js`'s `resolveSender`).
 *
 * It is handed `registry.list` rather than a snapshot: the sweep runs a minute apart and a
 * roster captured at construction would be yesterday's.
 */
// One peer registry per config dir (`peers.js`), asked afresh: a second account's dir is noted
// at the first poll that sees a pane on it, which is after this line runs.
const observer = new Observer({
  store: sharedRoom,
  roster: () => registry.list(),
  peersDirs: () => registry.configDirs.list().map(peersDirOf),
});

/** The observer's 60-second backstop, started in the boot block and stopped on SIGTERM.
 *  Declared here so the shutdown handler — which is written above the boot block — names a
 *  binding that exists however early the signal arrives. */
let sharedSweep = null;

// Transitions + nudge live in watch.js so they can be tested; index.js owns the timer.
const watch = createTeamWatch({ registry, tasks, room, queue, readTeam, asleep: hibernation });
// The one edge that has to be tied after the fact: the watcher takes the registry, so the
// registry cannot take the watcher. `stuck` on a worker's `team` object is what tells the
// rail a worker has been waiting long enough to be the maintainer's problem rather than its
// lead's.
registry.stuckFor = (taskId) => watch.flags(taskId).stuck;
setInterval(() => watch.tick(), 5_000).unref?.();

// Two workers, one file — the room's only genuine broadcast (`to: 'all'`). Git shell-outs
// are too expensive for the 5s tick, so this runs on its own slower timer.
// "Merged" and "live on this Mac" are different facts — see deployed.js. Cached per
// (repo, sha) because this is answered on the roster beat.
const deployed = createDeployTracker();

const conflicts = createConflictScanner({
  tasks,
  readTeam,
  postConflict: (repo, { tasks: pair, paths, now }) => {
    try {
      room.post(repo, {
        from: 'panel', to: 'all', kind: 'conflict', about: pair.join('+'),
        tasks: pair, paths,
        text: `Workers ${pair[0]} and ${pair[1]} are both touching: ${paths.join(', ')}. Lead decides the ordering.`,
      }, { now });
    } catch {
      /* a room post must never take the scanner down */
    }
    watch.nudgeLead(repo, { now });
  },
});
setInterval(() => conflicts.scan().catch(() => {}), 60_000).unref?.();

const app = express();

/*
 * Where a request came from — a **browser guard, not authentication**.
 *
 * A web page on some foreign site must not be able to make the maintainer's own browser act
 * as a LAN peer. That is the whole of what this buys. It restricts nobody on the network:
 * the 2026-08-27 ruling — the panel binds wide and gets no authentication, deliberately —
 * stands untouched, and this is not a boot guard.
 *
 * **First, before the body parsers and before every route**, which is what puts `/hook` on
 * the far side of it: `/hook` is a POST, so the non-GET gate covers it with no special
 * case, and a refused origin never gets its body parsed. Confirmed against the running
 * route rather than assumed, since `/hook` is mounted with its own parser above.
 *
 * **`GET` is deliberately not gated** and the reasoning lives in `origin.js` beside the
 * middleware: a cross-origin page can send a GET but cannot read the response, because no
 * `Access-Control-Allow-Origin` header is ever sent. The WebSocket is the exception — a
 * handshake is a GET that is not subject to CORS and hands over the roster on connect — so
 * it gets its own call site at `verifyClient` below.
 */
app.use(originGuard({ port: PORT, config: { allowedOrigins: ALLOWED_ORIGINS } }));

/**
 * The hook's body is JSON whatever it calls itself.
 *
 * Claude Code's hook is a `curl --data-binary @-` with no `Content-Type`, so curl labels
 * it `application/x-www-form-urlencoded` and the ordinary JSON parser skips it — leaving
 * an empty body, no `session_id`, and nothing recorded. Every hook this panel has ever
 * been sent was dropped on that line: the roster ran entirely on pane scraping, and the
 * one authoritative binding rule never fired once. The sender is not ours to fix (it is
 * written into `~/.claude/settings.json`, and sessions read that at launch and never
 * again), so the receiver stops being fussy.
 */
app.use('/hook', express.json({ type: () => true, limit: '2mb' }));

/*
 * And the status line's body is JSON whatever *it* calls itself, for the same reason.
 *
 * The wrapper does send `Content-Type: application/json` — measured at a scratch sink —
 * and the receiver still must not depend on it. The proof is one file away: the Foreman
 * hook entry sitting in `~/.claude/settings.json` on this Mac has no `Content-Type` at
 * all, because an entry already written is never rewritten. A sender that is out in the
 * world is not ours to fix.
 *
 * `100kb` rather than the hook's `2mb`: the measured payload is 1751 bytes.
 */
app.use('/status', express.json({ type: () => true, limit: '100kb' }));
app.use(express.json({ limit: '2mb' }));
app.use(express.static(WEB_DIR));

// Ship marked from node_modules so the panel needs no build step and no CDN.
const MARKED = path.join(__dirname, '..', 'node_modules', 'marked', 'lib', 'marked.esm.js');
app.get('/vendor/marked.js', (_req, res) => res.type('application/javascript').sendFile(MARKED));

/* ---------------------------------------------------------------- hooks --- */

app.post('/hook', (req, res) => {
  // Answer first: a hook that waits on us adds latency to every tool call.
  res.status(204).end();
  try {
    const payload = req.body || {};
    const event = payload.hook_event_name || req.get('X-Hook-Event') || '';
    const pane = req.get('X-Tmux-Pane') || null;
    const paneId = pane && pane !== '' ? pane : null;
    /*
     * Which tmux server that pane id came from. A header rather than a body field, for
     * the same reason the pane id is one: the body is Claude Code's, arriving on the
     * hook's stdin, and the installer's curl cannot add a key to it without a JSON tool
     * it has no business depending on. Empty is `null` — a session outside tmux expands
     * the variable to nothing, and an older hook entry sends no header at all. Both are
     * accepted; see `foreignTmuxServer` in `status.js` for why that asymmetry is the fix
     * rather than a hole in it.
     */
    const socket = req.get('X-Tmux-Socket') || null;
    status.ingest(event, payload, paneId, socket || null);

    /*
     * …and, additively, the shared room's fast path.
     *
     * **`status.ingest` above is untouched.** This is a second reader of the same payload,
     * not a change to the first: `StatusEngine` is about status and pane<->session binding,
     * and teaching it to read `payload.prompt` would put a second concern in the one module
     * whose whole value is that it has exactly one.
     *
     * **The hook is a nudge, never a record.** Its payload carries the envelope but no
     * `msg_id`, so an entry written from it would have no dedupe key and the transcript read
     * of the same message would then write it a second time. All it says is *"read the tail
     * of this file now"*; everything written comes from the transcript. The 60-second sweep
     * is the backstop and `msgId` dedupe makes the overlap free, which is why nothing here
     * waits on the read or cares whether it found anything.
     */
    if (event === 'UserPromptSubmit' && isPeerPrompt(payload.prompt)) {
      observer
        .onHookPrompt({
          transcriptPath: payload.transcript_path || null,
          sessionId: payload.session_id || payload.sessionId || null,
          paneId,
        })
        .catch(() => {});
    }
  } catch {
    /* never let a malformed hook take the server down */
  }
});

/* ---------------------------------------------------------- status line --- */

/**
 * What Claude Code hands its status-line command, forwarded by the wrapper.
 *
 * The body is the whole payload, unfiltered, and it is handed to the store whole — the
 * endpoint extracts nothing. That split is deliberate rather than lazy: everything issue
 * #52 wants (context window, prompt cache, effort, fast mode, lines added) is already in
 * this body, so it adds a second store fed from this same route, with no change to the
 * wrapper, the installer, `settings.json` or this line.
 *
 * **Answer first**, exactly as `/hook` does: this runs on every redraw of the line under
 * somebody's prompt, and a status line waiting on a socket is a status line that stutters.
 *
 * **No origin special case.** `originGuard` runs above every route and gates every non-GET;
 * curl sends no `Origin` and clause 1 of `origin.js` allows that by construction, which is
 * the whole design. No allowlist entry, no path exemption, no token — the 2026-08-27 ruling
 * stands and this is not the crack in it.
 *
 * The broadcast is conditional on `ingest` reporting a change, and the age deliberately is
 * not a change: `at` moves on every arrival, and re-broadcasting to keep a browser-computed
 * age fresh would rebuild the rail on every render of every status line on the machine.
 */
app.post('/status', async (req, res) => {
  res.status(204).end();
  try {
    const body = req.body || {};
    // No broadcast of its own: the next roster poll reads it and the diff carries it.
    contextFigures.ingest(body);
    if (rateLimits.ingest(body, Date.now(), await statusAccount(body))) broadcastRoster();
  } catch {
    /* never let a malformed payload take the server down */
  }
});

/** Whose quota a payload is about — `accountOfPayload`'s header (`account.js`) has the rules. */
function statusAccount(body) {
  return accountOfPayload(body, { known: registry.configDirs?.list() ?? [], reader: accountReader });
}

/* -------------------------------------------------------------- uploads --- */

/**
 * Take a pasted or dropped image, PDF or text file and hand back a path. The panel puts that
 * path in the message, which is exactly what dropping a file into the terminal does today.
 *
 * **The content-type list here is a body-parser filter, never the gate.** Browsers report
 * an *empty* `File.type` for a `.md` often enough that gating on it would refuse the most
 * ordinary case, and an empty type is what the client sends as `application/octet-stream`
 * — so this list is deliberately wide and `saveUpload` decides, on magic bytes for an
 * image or a PDF and on extension plus a strict UTF-8 read for text. Anything this parser
 * lets through and that refuses is a 400 with the reason. A type missing from the list
 * never reaches it: the body is not read and the answer is "Empty upload".
 */
app.post(
  '/api/upload',
  express.raw({ type: ['image/*', 'text/*', 'application/pdf', 'application/octet-stream'], limit: '25mb' }),
  async (req, res) => {
    try {
      // The header is percent-encoded so spaces and unicode survive the transport.
      let name = req.get('X-Filename') || '';
      try {
        name = decodeURIComponent(name);
      } catch {
        /* malformed encoding — fall back to the raw value, saveUpload sanitises it */
      }
      const saved = await saveUpload(req.body, name, Date.now());
      res.json({ path: saved.path, name: path.basename(saved.path), bytes: saved.bytes });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  },
);

/**
 * Thumbnails for the composer's attachment strip. It serves anything in the upload folder,
 * PDFs and text files included, each under the content type its extension names, but only
 * images are ever *asked* for — the other chips draw a glyph rather than fetching the file,
 * so nothing here needs to know which kind it is holding.
 */
app.get('/api/image/:name', (req, res) => {
  const file = resolveImage(req.params.name);
  if (!file) return res.status(404).end();
  res.sendFile(file);
});

/* ------------------------------------------------------- subagent runs --- */

/**
 * Subagent transcripts live in their own file, named by the parent's tool result.
 *
 * Only files we have actually seen referenced from a transcript are readable — the
 * client names a path, but naming one we've never encountered gets nothing. That keeps
 * this from becoming a read-any-file endpoint.
 */
const knownAgentFiles = new Set();

function rememberAgentFiles(messages) {
  for (const m of messages) {
    const f = m?.result?.agent?.outputFile;
    if (f) knownAgentFiles.add(f);
  }
}

app.get('/api/agent-run', async (req, res) => {
  const file = String(req.query.file || '');
  if (!knownAgentFiles.has(file)) {
    return res.status(404).json({ error: 'Unknown agent transcript.' });
  }
  try {
    const tailer = new Tailer(file);
    const { messages } = await tailer.start();
    tailer.stop();
    rememberAgentFiles(messages); // agents spawn agents
    res.json({ messages });
  } catch (err) {
    res.status(404).json({ error: `Could not read that agent's transcript: ${err.message}` });
  }
});

/* ------------------------------------------------------- bots: the reads --- */

/*
 * A bot's conversations, read off the panel's own copy (`server/bots.js`). Ungated, like
 * every session transcript: anything that can reach the panel can read them.
 *
 * **Every path here comes from `bots.pathOf`**, built from the store's own validated
 * components for a conversation the bot actually holds — never from a path a transcript
 * named. That is why the subagent route takes an *id* and not `/api/agent-run`'s `file`:
 * a bot's `outputFile` is a path inside its container, and `rememberAgentFiles` must never
 * see one, or a bot's transcript would choose which local file the panel reads.
 *
 * A bot conversation id is a session id in shape and nothing else — the registry has never
 * heard of it, so every `/api/sessions/:id/…` route answers it 404, and these answer only
 * what the named bot holds.
 */

/** Registry, helper liveness and disk use for the settings list. `describe()` carries no
 *  token and no hash. */
app.get('/api/bots', (_req, res) => {
  res.json({ bots: bots.describe() });
});

/** One page of a bot's conversations, newest first; `before` is a previous page's `next`. */
app.get('/api/bots/:bot/conversations', (req, res) => {
  const before = typeof req.query.before === 'string' && req.query.before ? req.query.before : undefined;
  const page = bots.conversations(req.params.bot, { before });
  if (!page) return res.status(404).json({ error: 'Unknown bot.' });
  res.json(page);
});

/** One image's bytes from a bot conversation — the session image route's contract. */
app.get('/api/bots/:bot/conversations/:cid/image/:uuid/:index', async (req, res) => {
  const file = bots.pathOf(req.params.bot, req.params.cid);
  if (!file) return res.status(404).end();
  try {
    const found = await readImage(file, req.params.uuid, Number(req.params.index));
    if (!found || !IMAGE_MEDIA.has(found.media)) return res.status(404).end();
    res.set('Content-Type', found.media);
    res.set('Cache-Control', 'public, max-age=31536000, immutable');
    res.set('Content-Length', String(found.buffer.length));
    res.end(found.buffer);
  } catch {
    res.status(404).end();
  }
});

/** A subagent's transcript, `subagents/agent-<agentId>.jsonl` of the copy — the
 *  `/api/agent-run` shape, and nothing remembered from it. */
app.get('/api/bots/:bot/conversations/:cid/agent/:agentId', async (req, res) => {
  const file = bots.pathOf(req.params.bot, req.params.cid, `agent-${req.params.agentId}`);
  if (!file) return res.status(404).json({ error: 'Unknown agent transcript.' });
  const tailer = new Tailer(file);
  try {
    const { messages } = await tailer.start();
    res.json({ messages });
  } catch (err) {
    res.status(404).json({ error: `Could not read that agent's transcript: ${err.message}` });
  } finally {
    tailer.stop();
  }
});

/* ------------------------------------------------------------------ api --- */

app.get('/api/sessions', (_req, res) => {
  res.json({ sessions: registry.list(), groups: groups.list() });
});

/**
 * Send a message, or hold it until the session can hear it.
 *
 * The caller doesn't decide which. It says what to send; the server looks at the pane and
 * either types it or puts it in the queue — because only the server knows, two seconds
 * later, that the session has gone idle and the message can go.
 *
 * v1 got this backwards: the browser held the message in a variable and released it when
 * the roster said idle, so closing the tab lost it.
 */
/**
 * Type it now, or hold it until the pane can hear it — whichever `claim()` decides.
 * Shared with `POST /api/trigger`, which must go through this exact logic rather than
 * a copy of it: it's what stops keystrokes landing in a permission box.
 */
async function sendOrQueue(session, text) {
  if (await claim(session)) {
    try {
      await deliver(session.paneId, text);
      return { queued: false };
    } catch (err) {
      // A prompt or a dialog opened in the gap. That's exactly what the queue is for,
      // so fall through rather than making the sender deal with it.
      if (!(err instanceof PaneBlockedError)) {
        err.status = 500;
        throw err;
      }
    }
  }

  try {
    const item = queue.add(session.paneId, text, { paneCreatedMs: await paneBirthday(session.paneId) });
    registry.refresh().catch(() => {});
    return { queued: true, item };
  } catch (err) {
    err.status = 409;
    throw err;
  }
}

/**
 * `sendOrQueue`, or hold it for a sleeper — the one door every "send to this session" path
 * goes through once hibernation can have closed the session it means.
 *
 * `target` is a live roster row or a sleep record (`hibernation.get`), and which one it is
 * is read off the pane: a row has one, a record never does. A **name that is asleep is held
 * even when a live row carries it**, and that is the order rule rather than an accident: the
 * only way a live row can wear an asleep name is a wake in progress — launches reserve
 * sleepers' names and a wake refuses a name a stranger holds — and the wake drains the held
 * list into the new pane's queue in one synchronous step with the record's removal, so a
 * message arriving mid-wake lands behind the ones that waited rather than jumping them.
 *
 * Held items keep the queue's item shape and reach the pane only through that queue after a
 * wake, so delivery is still `PaneLock` → `assertNotBlocked`, and nothing held ever fires on
 * its own — a merge press included. A full held list is the queue's own 409.
 */
async function sendOrHold(target, text) {
  const name = target?.paneId ? target.tmuxSession : target?.name;
  if (name && hibernation.has(name)) {
    try {
      const item = hibernation.hold(name, text);
      return { queued: false, held: true, item };
    } catch (err) {
      err.status = 409;
      throw err;
    }
  }
  if (!target?.paneId) {
    const err = new Error('That session has no pane and is not asleep.');
    err.status = 409;
    throw err;
  }
  return { held: false, ...(await sendOrQueue(target, text)) };
}

app.post('/api/sessions/:id/send', async (req, res) => {
  const session = registry.get(req.params.id);
  // A sleeper's composer is replaced by Wake, so nothing should type here — and nothing is
  // held either: whoever sent this is looking at the Wake button, and a message they meant
  // for now must not quietly become one for later.
  if (!session && hibernation.bySessionId(req.params.id)) {
    return res.status(409).json({ error: 'This session is asleep — wake it.', asleep: true });
  }
  if (!session) return res.status(404).json({ error: 'Unknown session.' });
  if (!session.paneId) {
    return res.status(409).json({ error: 'This session is read-only — it has no tmux pane.' });
  }
  const text = String(req.body?.text ?? '');
  if (!text.trim()) return res.status(400).json({ error: 'Nothing to send.' });

  try {
    const result = await sendOrQueue(session, text);
    // What is waiting *after* this one, so a sender — a lead above all — knows whether it
    // has just added to a pile, and whether that pile is going anywhere.
    res.json({ ok: true, ...result, ...queueFacts(session.paneId) });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

/*
 * The Handover button (`handover.js` drives, `web/handover-phase.js` decides): Clear's prep
 * message, `/clear` once it is answered, then "welcome back" — every keystroke through
 * `sendOrHold`. Driven off the roster's `tick`, so it outlives the tab.
 */
const handovers = new HandoverRunner({
  send: (session, text) => sendOrHold(session, text),
  queued: (paneId) => queue.list(paneId),
  unqueue: (paneId, itemId) => queue.remove(paneId, itemId),
  readMessages: async (session) => (session.transcriptPath ? (await readTail(session.transcriptPath, 100)).messages : []),
  onChange: () => broadcastRoster(),
});
/*
 * Automatic handover (`auto-handover.js`): the same runner, pressed by the panel for a lead or
 * a worker whose `contextPct` reaches `autoHandoverAt` (80 by default), at a true idle only. After the runner's own beat, so a phase
 * it just moved is what the trigger reads. On unless `config.json` says `autoHandover: false`,
 * read every beat off the cache the settings write refreshes.
 */
let autoHandoverOn = resolveAutoHandover({ config: readConfigFile(CONFIG_FILE).config });
let autoHandoverAt = resolveAutoHandoverAt({ config: readConfigFile(CONFIG_FILE).config });
const autoHandover = new AutoHandover({
  runner: handovers,
  enabled: () => autoHandoverOn,
  threshold: () => autoHandoverAt,
  composerEmpty: readComposerEmpty,
  record: (event) => appendEvent(path.join(STATE_DIR, EVENTS_FILE_NAME), event),
  log: (line) => console.log(line),
  busy: () => relaunching || restoring,
});
/*
 * Every automatic compaction of a lead or a worker, into the same log (`compactions.js`). Its
 * beat runs before the trigger's, so a compaction is logged against the state it interrupted.
 */
const compactions = new CompactionWatch({
  onCompaction: (session, c) => autoHandover.compacted(session, c),
  onAfter: (session, c) => autoHandover.compactedTo(session, c),
});
compactions.seed(readHandoverEvents(path.join(STATE_DIR, EVENTS_FILE_NAME)));
registry.on('tick', (sessions) => {
  handovers
    .tick(sessions)
    .catch((err) => console.error('[handover]', err.message))
    .then(() => compactions.tick(sessions))
    .catch((err) => console.error('[handover] compactions:', err.message))
    .then(() => autoHandover.tick(sessions))
    .catch((err) => console.error('[handover] auto:', err.message));
});

/** The handover log, paired into one row per attempt for Settings' Events table
 *  (`handover-events.js`). Read-only: it writes nothing, settings least of all. */
app.get('/api/handover-events', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(handoverEventsReply(path.join(STATE_DIR, EVENTS_FILE_NAME)));
});

/** Start a handover on this session's pane, or retry one that failed. `text` is the browser's
 *  `clearPrep` — Clear's own prep message; blank means Clear's default. */
app.post('/api/sessions/:id/handover', async (req, res) => {
  const session = registry.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'Unknown session.' });
  if (!session.paneId) return res.status(409).json({ error: 'This session is read-only — it has no tmux pane.' });
  try {
    const handover = await handovers.start(session, req.body?.text);
    autoHandover.manual(session);
    res.json({ ok: true, handover });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

/** Cancel the handover running on this session's pane. Nothing already typed is taken back. */
app.delete('/api/sessions/:id/handover', (req, res) => {
  const session = registry.get(req.params.id);
  if (!session?.paneId) return res.status(404).json({ error: 'Unknown or read-only session.' });
  const cancelled = handovers.cancel(session.paneId);
  registry.refresh().catch(() => {});
  res.json({ ok: true, cancelled });
});

/** How many messages wait for a pane, and whether an interrupt froze them. */
const queueFacts = (paneId) => ({
  waiting: paneId ? queue.size(paneId) : 0,
  frozen: Boolean(paneId && queue.frozen(paneId)),
});

/** Everything waiting for this session, in delivery order, and whether it is frozen. */
app.get('/api/sessions/:id/queue', (req, res) => {
  const session = registry.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'Unknown session.' });
  const frozen = session.paneId ? queue.frozen(session.paneId) : null;
  res.json({ queued: session.paneId ? queue.list(session.paneId) : [], frozen });
});

/** Thaw a queue an interrupt froze: one-per-idle delivery resumes on the next tick. */
app.post('/api/sessions/:id/queue/release', (req, res) => {
  const session = registry.get(req.params.id);
  if (!session?.paneId) return res.status(404).json({ error: 'Unknown or read-only session.' });
  const released = queue.release(session.paneId);
  registry.refresh().catch(() => {});
  res.json({ ok: true, released, queued: queue.list(session.paneId), frozen: null });
});

/** Drop everything waiting for this session. */
app.delete('/api/sessions/:id/queue', (req, res) => {
  const session = registry.get(req.params.id);
  if (!session?.paneId) return res.status(404).json({ error: 'Unknown or read-only session.' });
  const dropped = queue.clear(session.paneId);
  registry.refresh().catch(() => {});
  res.json({ ok: true, dropped, queued: [], frozen: null });
});

/** Change your mind about something you typed ahead. */
app.delete('/api/sessions/:id/queue/:itemId', (req, res) => {
  const session = registry.get(req.params.id);
  if (!session?.paneId) return res.status(404).json({ error: 'Unknown or read-only session.' });
  if (!queue.remove(session.paneId, req.params.itemId)) {
    return res.status(404).json({ error: 'That message is no longer queued — it may have just gone.' });
  }
  registry.refresh().catch(() => {});
  res.json({ ok: true, queued: queue.list(session.paneId), frozen: queue.frozen(session.paneId) });
});

/**
 * Keep a session at the top of the rail, or let it go.
 *
 * Pinned by pane rather than by session id, so `/clear` — which mints a new id and a new
 * transcript — doesn't silently drop the pin on the way through.
 */
app.post('/api/sessions/:id/pin', async (req, res) => {
  const session = registry.get(req.params.id);
  if (!session?.paneId) return res.status(404).json({ error: 'Unknown or read-only session.' });

  // Absent means "the other one", so a row's button needs no state of its own.
  const pinned = req.body?.pinned === undefined ? !session.pinned : Boolean(req.body.pinned);

  // An unpin takes the row out of the order, and a sleeper anchored to it would otherwise
  // drop to the bottom; re-anchored from the order as drawn, nothing else on screen moves.
  const before = pinned ? null : await drawnNames();
  const why = `UI ${pinned ? 'pin' : 'unpin'} (${uiFrom(req)}${req.body?.pinned === undefined ? ', toggle' : ''})`;
  const paneCreatedMs = await paneBirthday(session.paneId);
  if (pins.set(session.paneId, pinned, { paneCreatedMs, name: session.tmuxSession, why })) {
    if (before) reanchorSleepers(before.filter((n) => n !== session.tmuxSession), why);
    registry.refresh().catch(() => {});
  }
  res.json({ ok: true, pinned });
});

/**
 * Rearrange the pinned group — what the rail's grip writes when a drag lands.
 *
 * The body is the whole group, top first, as drawn: a live row by its **pane id** — a pin is
 * keyed by pane, and a `/clear` between the roster frame the drag was read off and this write
 * would otherwise turn a good order into a refusal — and a sleeper as `{asleep: <name>}`,
 * because its pin is its sleep record's. It may only rearrange (`splitPinOrder`): a list that
 * pins, unpins or repeats anything, live or asleep, is refused, 400 for a shape no client
 * sends and 409 for one that was right a moment ago. Either way the current order rides back
 * — the live pins' and each pinned sleeper's anchor — so the rail can put the rows back
 * without waiting for the next roster frame.
 *
 * One order across two stores, and the split is the design: the live rows' order goes to
 * `PinStore` exactly as before, and each sleeper's `pinAfter` becomes the name of the row
 * directly above it (`sleeperAnchors`), which `placePinned` draws back as this very order.
 */
app.post('/api/pins/order', async (req, res) => {
  const result = splitPinOrder(req.body?.panes, pins.order(), pinnedSleeperNames());
  if (result.refused) {
    return res.status(result.refused === 'malformed' ? 400 : 409).json({ error: result.error, ...pinState() });
  }
  const why = `UI drag (${uiFrom(req)})`;
  const moved = pins.reorder(result.panes, { why });
  if (result.entries.some((e) => e.asleep)) {
    const nameOf = new Map(registry.list().map((s) => [s.paneId, s.tmuxSession]));
    for (const p of await listPanes().catch(() => [])) nameOf.set(p.paneId, p.tmuxSession);
    reanchorSleepers(result.entries.map((e) => e.asleep ?? nameOf.get(e.pane) ?? null), why);
  }
  if (moved.changed) registry.refresh().catch(() => {});
  res.json({ ok: true, ...pinState() });
});

/** The names of the sleepers that are pinned — the half of the pinned group `PinStore` never holds. */
function pinnedSleeperNames() {
  return hibernation
    .asleep()
    .filter((r) => r.pinned)
    .map((r) => r.name);
}

/** What the order route answers with: the live pins' order, and each pinned sleeper's anchor. */
function pinState() {
  const asleep = {};
  for (const r of hibernation.asleep()) if (r.pinned) asleep[r.name] = r.pinAfter ?? null;
  return { order: pins.order(), asleep };
}

/** The pinned group as the rail draws it, by name, top first — sleepers in their places. */
async function drawnNames() {
  return drawnPinnedNames(
    await pinnedNames(),
    asleepItems(hibernation.asleep()).filter((s) => s.pinned),
  );
}

/**
 * Write every pinned sleeper's `pinAfter` from this order — the drawn group's names, top
 * first, with whatever is leaving it already taken out. Only a record whose anchor actually
 * changes is touched, so a drop among live rows alone writes nothing here.
 */
function reanchorSleepers(names, why) {
  const sleeping = new Set(pinnedSleeperNames());
  if (!sleeping.size) return;
  for (const [name, pinAfter] of sleeperAnchors(names, sleeping)) {
    if ((hibernation.get(name)?.pinAfter ?? null) !== pinAfter) {
      hibernation.update(name, { pinAfter });
      pins.note('reordered', null, name, `${why}; sleeper now ${pinAfter ? `under ${pinAfter}` : 'at the top'}`);
    }
  }
}

/**
 * A key that means the same thing whatever is on screen. Today that is only `interrupt`.
 *
 * An interrupt **freezes** this pane's queue and puts its own optional `text` ahead of
 * everything waiting — `interruptPane` in `queue-flush.js` has the ordering and why the
 * freeze is taken before the key. Without it the Escape left a free composer, the flusher
 * typed the oldest waiting message into it, and the interrupt's text went last. Both the
 * human's interrupt button and `worker_interrupt` come through here.
 */
app.post('/api/sessions/:id/key', async (req, res) => {
  const session = registry.get(req.params.id);
  if (!session?.paneId) return res.status(404).json({ error: 'Unknown or read-only session.' });

  const ACTIONS = { interrupt: ['Escape'] };
  const action = req.body?.action;
  const keys = ACTIONS[action];
  if (!keys) return res.status(400).json({ error: `Unknown action: ${action}` });
  const text = action === 'interrupt' ? String(req.body?.text ?? '') : '';

  try {
    // An interrupt fires no hook, so nothing else is ever going to correct the record.
    // `Stop` runs on a natural stop; Escape is not one, so the last receipt — `working` —
    // stands for the full `STATUS_STALE_MS` while the pane sits at a composer. This is
    // the one place that knows the session was just stopped, so it is the one place that
    // can say so. See `StatusEngine#interrupted` for why the receipt is dropped rather
    // than rewritten to `idle`. Dropped before the text is tried, which is what lets the
    // claim read the pane rather than a stale `working`.
    const result = await interruptPane(session, text, {
      queue,
      claim,
      deliver,
      sendKeys: async (pane, ...k) => {
        await sendKeys(pane, ...k);
        status.interrupted(session.paneId, session.id);
      },
      paneCreatedMs: paneBirthday,
    });
    registry.refresh().catch(() => {});
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * One key — up, down, Enter or Esc — into a box the panel has no parser for.
 *
 * Everything that makes this safe is in `pressBoxKey` (`box.js`): the pane's lock, the live
 * re-read, and what each key is held to. The answer carries the box as it is *now*, pressed
 * or refused, so the card can redraw without waiting for a poll. No MCP tool calls this.
 */
app.post('/api/sessions/:id/box', async (req, res) => {
  const session = registry.get(req.params.id);
  if (!session?.paneId) return res.status(404).json({ error: 'Unknown or read-only session.' });

  const key = String(req.body?.key ?? '');
  try {
    const result = await pressBoxKey(
      { paneId: session.paneId, key, id: String(req.body?.id ?? ''), boxKey: String(req.body?.box ?? '') },
      { lock: paneLock },
    );
    // Esc can stop a turn, and an Escape fires no hook (`StatusEngine#interrupted`).
    if (result.ok && key === 'esc' && !result.box) status.interrupted(session.paneId, session.id);
    res.status(result.ok ? 200 : 409).json(result);
    registry.refresh().catch(() => {});
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Answer a permission prompt by option number.
 *
 * Deliberately strict. The caller names an option index, and we only send it if that
 * option is on screen *right now* and its label still matches what the client showed
 * the user. Anything else is refused rather than guessed — this is the one endpoint
 * that can approve something on your behalf.
 */
app.post('/api/sessions/:id/answer', async (req, res) => {
  const session = registry.get(req.params.id);
  if (!session?.paneId) return res.status(404).json({ error: 'Unknown or read-only session.' });

  // Re-read the pane instead of trusting the roster snapshot, which can be 2s stale.
  const live = await readPaneState(session.paneId);
  const prompt = live.prompt;
  if (!prompt) {
    return res.status(409).json({ error: 'No permission prompt is open in this session.' });
  }

  /*
   * Two ways to answer, and which one is a property of the screen rather than of the caller.
   *
   * An ordinary permission box is answered by the option's own **digit**, which needs no
   * knowledge of where the cursor sits — that is the whole reason `keyForOption` exists.
   * The folder-trust gate has no digits on v2.1.257: it is answered by walking the cursor
   * onto the row and pressing Enter, which `confirmGateOption` does press-and-re-read
   * because the list wraps. Sending a digit there presses nothing; sending Enter blind
   * presses whichever row the cursor happens to be on, and on that screen it starts on
   * `No, exit`.
   *
   * This endpoint used to refuse the gate outright with a 409. The 2026-09-19 ruling
   * reversed that — see `web/trust-gate.js`'s header for what was weighed and by whom. The
   * exposure it accepted is unchanged and is not re-argued here.
   */
  const gate = isTrustGate(prompt);

  const index = Number(req.body?.option);
  const option = prompt.options?.find((o) => o.index === index);
  const key = gate ? null : keyForOption(prompt, index);
  if (!option || (!gate && !key)) {
    return res.status(400).json({ error: `Option ${req.body?.option} is not on screen.` });
  }

  // Guard against answering a prompt that changed between render and click. The gate gets
  // this *and* `confirmGateOption`'s own re-read, which checks the pane's `❯` is on this
  // exact label before it commits — a label is all it has, there being no digit.
  const expected = req.body?.expectLabel;
  const actual = option.label;
  if (expected && expected !== actual) {
    return res.status(409).json({
      error: 'The prompt changed — nothing was sent. Check the new one and answer again.',
      prompt,
    });
  }

  try {
    if (gate) await confirmGateOption(session.paneId, actual);
    else await sendKeys(session.paneId, key);
    res.json({ ok: true, answered: { index, label: actual } });
    registry.refresh().catch(() => {});
  } catch (err) {
    res.status(gate ? 409 : 500).json({ error: err.message });
  }
});

/**
 * Answer one of Claude's own questions — the `AskUserQuestion` box.
 *
 * Held to the same standard as the permission endpoint, and then some, because the
 * keystrokes are ambiguous in a way a permission box's never are: the same digit toggles
 * on one screen and submits on another. So nothing is fired blind.
 *
 *   - the pane is re-read now, not trusted from the roster
 *   - every option the client displayed must still be on screen with the same label
 *   - a multi-select's toggles are followed by Tab, and the review screen is *re-read and
 *     checked* to say exactly what we chose before the submit digit is sent
 *
 * If the review doesn't match, we stop with the selections made and nothing submitted,
 * and say so. A half-answered question you can finish in the terminal beats a confidently
 * wrong answer sent on your behalf.
 */
app.post('/api/sessions/:id/question', async (req, res) => {
  const session = registry.get(req.params.id);
  if (!session?.paneId) return res.status(404).json({ error: 'Unknown or read-only session.' });

  const box = parseQuestion(await capturePane(session.paneId, 40));
  if (!box) return res.status(409).json({ error: 'No question is open in this session.' });

  const action = String(req.body?.action || 'answer');

  // The review screen only ever takes these two, and takes them by their own digit.
  if (action === 'submit' || action === 'cancel') {
    if (box.kind !== 'review') {
      return res.status(409).json({ error: 'This session is not on the review screen.' });
    }
    await sendKeys(session.paneId, String(action === 'submit' ? box.submitIndex : box.cancelIndex));
    res.json({ ok: true, action });
    registry.refresh().catch(() => {});
    return;
  }

  if (box.kind !== 'question') {
    return res.status(409).json({ error: 'This session is on the review screen, not a question.' });
  }

  // The two escape hatches, for when the answer isn't one of the options. See `planChat`
  // and `planFreeText` — they behave nothing alike, and only one works on every layout.
  if (action === 'chat' || action === 'text') {
    let plan;
    try {
      plan = action === 'chat' ? planChat(box) : planFreeText(box, req.body?.text);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }

    try {
      if (action === 'chat') {
        await sendKeys(session.paneId, plan.keys[0]);
        await new Promise((r) => setTimeout(r, 400));
        if (parseQuestion(await capturePane(session.paneId, 40))?.kind === 'question') {
          return res.status(502).json({ error: 'The question is still open — check the terminal.' });
        }
        registry.refresh().catch(() => {});
        return res.json({ ok: true, action: 'chat' });
      }

      // Open the row's editor, and check it opened before typing a word into a box that
      // might still be a list of options.
      await sendKeys(session.paneId, plan.open);
      await new Promise((r) => setTimeout(r, 300));
      const opened = parseQuestion(await capturePane(session.paneId, 40));
      if (opened?.kind !== 'question' || opened.freeTextIndex !== Number(plan.open)) {
        return res.status(409).json({
          error: 'The free-text row did not open — nothing was typed. Finish it in the terminal.',
        });
      }

      await sendLiteral(session.paneId, plan.text);
      await new Promise((r) => setTimeout(r, 250));

      // The typed text *replaces* the row's label, so the pane can be asked to show it
      // back before anything is submitted. Read from the raw capture rather than a
      // re-parse: what is on screen at this moment is a box whose free-text row no longer
      // says "Type something.", and asking the parser to bless that is asking the wrong
      // question. Flattened because a narrow pane wraps what was typed.
      const flat = (await capturePane(session.paneId, 40)).replace(/\s+/g, ' ');
      const needle = plan.text.slice(0, 40).replace(/\s+/g, ' ');
      if (!flat.includes(needle)) {
        return res.status(409).json({
          error: 'The box is not showing what was typed — nothing was submitted. Finish it in the terminal.',
        });
      }

      await sendKeys(session.paneId, plan.submit);
      await new Promise((r) => setTimeout(r, 400));
      registry.refresh().catch(() => {});
      return res.json({ ok: true, action: 'text', submitted: true, text: plan.text });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  }

  const picks = (Array.isArray(req.body?.options) ? req.body.options : []).map(Number);

  // The labels the client rendered. If any has moved or changed, the box is not the one
  // the user was looking at and no key may be sent.
  for (const { index, label } of req.body?.expect || []) {
    const actual = box.options.find((o) => o.index === Number(index))?.label;
    if (actual !== label) {
      return res.status(409).json({
        error: 'The question changed — nothing was sent. Check the new one and answer again.',
        question: box,
      });
    }
  }

  let plan;
  try {
    plan = planAnswer(box, picks);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }

  try {
    for (const key of plan.keys) {
      await sendKeys(session.paneId, key);
      await new Promise((r) => setTimeout(r, 120));
    }

    if (!plan.needsReview) {
      res.json({ ok: true, submitted: true });
      registry.refresh().catch(() => {});
      return;
    }

    // Tab opens the review, which is the only place a multi-select can be submitted.
    await sendKeys(session.paneId, 'Tab');
    await new Promise((r) => setTimeout(r, 350));

    const review = parseQuestion(await capturePane(session.paneId, 40));
    if (review?.kind !== 'review') {
      return res.status(409).json({
        error: 'Your choices are ticked, but the review screen did not appear — submit it in the terminal.',
        submitted: false,
      });
    }

    const chosenLabels = picks
      .map((i) => box.options.find((o) => o.index === i)?.label)
      .filter(Boolean);
    const shown = review.answers.map((a) => a.answer || '').join(' | ');
    const missing = chosenLabels.filter((l) => !shown.includes(l));
    if (missing.length) {
      return res.status(409).json({
        error: `The review screen doesn't list ${missing.join(', ')} — nothing was submitted. Finish it in the terminal.`,
        submitted: false,
        review,
      });
    }

    await sendKeys(session.paneId, String(review.submitIndex));
    res.json({ ok: true, submitted: true, answered: chosenLabels });
    registry.refresh().catch(() => {});
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/*
 * The box that ends plan mode — see `plan.js` for what makes it its own parser.
 *
 * Held to the permission endpoint's standard and then some, because this screen inverts
 * the rule that endpoint was written for: here option *1* is the broad yes, and it can be
 * "clear context and bypass permissions". So nothing is answered by position, and nothing
 * is answered from the roster's copy of the box.
 */
app.post('/api/sessions/:id/plan', async (req, res) => {
  const session = registry.get(req.params.id);
  if (!session?.paneId) return res.status(404).json({ error: 'Unknown or read-only session.' });

  // Re-read now. The option list is built at every render, so the box the page painted is
  // not necessarily the box on screen, and approving a row you never read is the failure
  // this whole module exists to prevent.
  const box = parsePlanPrompt(await capturePane(session.paneId, 40));
  if (!box) return res.status(409).json({ error: 'No plan approval is open in this session.' });

  const feedback = typeof req.body?.feedback === 'string' ? req.body.feedback : null;
  const index = feedback === null ? Number(req.body?.index) : null;

  // The label the page showed must still be the label at that number.
  if (feedback === null) {
    const expected = req.body?.expectLabel;
    const actual = box.options.find((o) => o.index === index)?.label;
    if (expected && expected !== actual) {
      return res.status(409).json({
        error: 'The plan box changed — nothing was sent. Read the new one and answer again.',
        plan: box,
      });
    }
  }

  let keys;
  try {
    keys = approvalKeys(box, feedback === null ? { index } : { feedback });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }

  try {
    // No `claim()` here, the same as the permission and question endpoints: that lock is
    // about not typing two messages onto one composer line, and this pane has no composer
    // — it is holding a box, and the box is what we are addressing.
    for (const key of keys.keys) {
      if (typeof key === 'string') await sendKeys(session.paneId, key);
      else await sendLiteral(session.paneId, key.text);
      await new Promise((r) => setTimeout(r, 150));
    }
    res.json({ ok: true, answered: keys.label });
    registry.refresh().catch(() => {});
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * The plan file the box names, so you can read what you're approving.
 *
 * The path comes off scraped terminal text, which is not a source to hand to `readFile` —
 * so it is resolved and then refused unless it lands inside the `plans/` folder of a known
 * config dir (`plan-file.js`): the default's, or another account's.
 */
app.get('/api/sessions/:id/plan-file', async (req, res) => {
  const session = registry.get(req.params.id);
  if (!session?.plan?.planPath) return res.status(404).json({ error: 'No plan file to read.' });
  const { status, body } = await readPlanFile(session.plan.planPath, registry.configDirs.list());
  res.status(status).json(body);
});

/** The permission modes a session can be put into, for the composer's picker. */
app.get('/api/modes', (_req, res) => {
  res.json({ modes: MODES.map(({ id, label }) => ({ id, label })) });
});

/**
 * Put a session into a given permission mode.
 *
 * The TUI only offers shift+tab cycling, so this steps and re-reads until the mode
 * matches — never a counted burst of keystrokes.
 */
app.post('/api/sessions/:id/mode', async (req, res) => {
  const session = registry.get(req.params.id);
  if (!session?.paneId) return res.status(404).json({ error: 'Unknown or read-only session.' });
  try {
    const result = await changeMode(session.paneId, String(req.body?.mode || ''));
    res.json({ ok: true, ...result });
    registry.refresh().catch(() => {});
  } catch (err) {
    res.status(409).json({ error: err.message });
  }
});

/* ------------------------------------------------------------ launch --- */

/*
 * Starting a session, the way the other launcher on this Mac starts one — see `launch.js`, which is a port
 * of its `SessionManager`, not a second opinion about how sessions should be made.
 *
 * The panel still launches nothing on its own: this runs because you asked for it, from
 * a dialog you filled in, and the folder comes back from a real Finder chooser rather
 * than from anything a page could name on its own.
 */

app.post('/api/launch/folder', async (req, res) => {
  try {
    res.json(await chooseFolder(req.body?.at || null));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/* `pathRule` (the `//`-anchored glob shape permission rules need) moved to team.js so
 * the lead-settings builder is testable — index.js listens on import. */

/**
 * Everything that makes a session a *lead*: the team dir, the brief, the tool surface,
 * the permission stance — all launch flags and files under `STATE_DIR/teams/`, never
 * anything written into the repo.
 *
 * The tool surface has to be session-scoped (`--mcp-config` + `--strict-mcp-config`), and
 * that is the whole reason it is a launch flag: a lead launches in the repo root, the same
 * folder every *ordinary* session in that repo launches in, so tools registered at project
 * scope would let any of them dispatch workers and answer prompts on your behalf. The
 * forced `lead` label is enforcement for the same kind of reason — one lead per project,
 * because two would mean two things writing one `tasks.json`, and a forced label makes the
 * second collide into `lead-2` where the panel can spot it and refuse.
 *
 * `resume` brings a lead back with its own conversation, for **relaunch all**. It is a
 * flag on the same launch, not a second path, and the reason it is allowed to compose with
 * everything below was measured rather than reasoned about: resumed against an
 * `--append-system-prompt-file` whose contents had been rewritten in between, the session
 * answered out of the *new* file while still remembering the old conversation. So the
 * regeneration three paragraphs down keeps its meaning — a resumed lead is still *today's*
 * lead, with today's brief, today's MCP config and today's `leadMerges` stance, carrying
 * yesterday's context. Had it gone the other way this would be fresh-only.
 *
 * Note what still is *not* plumbed: `skipPermissions`. A bypass lead is not a thing, and
 * the shape of this signature is what keeps it from becoming one.
 *
 * `reserved` is the sleepers' names, defaulting to them rather than to nothing: a lead whose
 * name is asleep is refused ("wake it from its row"), because a second lead minted under
 * that name would leave the sleeper nothing to come back as. Only a wake passes an empty set,
 * since the name it is starting is the sleeper's own.
 */
async function launchLead(folder, { terminal, resume = null, reserved = asleepNames(), configDir = null, via = 'new lead' }) {
  // A lead without git is a lead whose every dispatch fails — workers branch from main.
  // Found by the maintainer's first real launch attempt (a folder not yet in git), so the
  // tick refuses up front with the fix in the message rather than letting the lead discover
  // it. No remote is only a warning-by-behavior: dispatch works, PRs won't — the brief
  // covers that case.
  try {
    await new Promise((resolve, reject) => {
      execFile('git', ['-C', folder, 'rev-parse', '--show-toplevel'], (err) =>
        err ? reject(err) : resolve(),
      );
    });
  } catch {
    const err = new Error(
      'Not a git repository — a team lead needs one: workers branch from main. Run `git init` (and make a first commit) there first.',
    );
    err.status = 400;
    throw err;
  }

  const { dir: tDir, config, decisionsFile } = ensureTeam(folder);

  // One lead per project, permanently — a hard refusal, not a warning. The forced
  // label makes the collision detectable: this folder's lead has exactly one name.
  const leadName = uniqueSessionName(path.basename(folder), 'lead', new Set());
  if ((await liveSessionNames()).includes(leadName)) {
    const err = new Error('This project already has a team lead.');
    err.status = 409;
    throw err;
  }
  if (reserved.has(leadName)) {
    const err = new Error('This project’s lead is asleep — wake it from its row.');
    err.status = 409;
    throw err;
  }

  // The panel's launch model, read before anything below is written, so an unknown
  // `launchModel` in config.json refuses the lead with the reason rather than after the
  // brief, the MCP config and the settings were regenerated for nothing to use.
  const model = launchModelArgs();

  // What this repo actually has, what the lead can reach with it, and what it will read —
  // one call, in `briefs.js`, because `GET /api/briefs` shows the maintainer exactly this
  // brief and a second copy of the assembly would be a claim that decays. Everything below
  // hangs off the one answer, so the brief, the tool surface and the permission stance
  // cannot disagree about which forge the lead is on.
  //
  // Three things it does that reading the call alone would not tell you. The forge is
  // **detected** from the repo's own origin — never a setting, never a stored token
  // (decisions.md, 2026-08-30). `fresh` because a launch is rare and a minute-stale cache
  // is exactly wrong on the launch that follows `git remote add` — the modal passes no
  // such thing, which is the one input the two callers deliberately differ on. And `forge`
  // comes back **demoted**: a credential-carrying MCP entry has already been refused by
  // here, so the brief, the settings and `mcp.json` are all written from the same answer
  // and the brief never promises a tool the file beside it does not contain.
  //
  // `notes` is what could not be given, said out loud in the launch result rather than
  // dropped: a tool that silently isn't there is a lead that fails at the far end of a
  // task.
  const { brief, forge: effective, base, notes, mcpServers, projectServers } = await assembleLead({
    repo: folder,
    teamDir: tDir,
    decisionsFile,
    config,
    fresh: true,
  });

  const mcpFile = mcpFilePath(tDir);
  await fsp.writeFile(mcpFile, JSON.stringify({ mcpServers }, null, 2));

  const briefFile = path.join(tDir, 'brief.md');
  await fsp.writeFile(briefFile, brief);

  // The lead never writes code — enforced, not requested. Deny the checkout, allow
  // the team dir; the shape lives in `leadSettings` (team.js), where it is tested. The
  // file is regenerated here at every launch, so a `leadMerges` flip reaches the *next*
  // lead, never a running one — the panel says so beside the toggle.
  const settingsFile = path.join(tDir, 'lead-settings.json');
  await fsp.writeFile(
    settingsFile,
    JSON.stringify(
      leadSettings({
        repo: folder,
        dir: tDir,
        leadMerges: Boolean(config.toggles?.leadMerges),
        forge: effective,
        // The project servers actually copied into `mcp.json` above — never the team's list
        // as asked, so a skipped name gets no rule.
        projectServers,
      }),
      null,
      2,
    ),
  );

  // standalone-args: exempt — a lead is not a standalone. Its brief, its `foreman` tools and
  // its permission stance are the four flags below, generated per repo under this team's own
  // directory; `standaloneArgs()` would append a second `--mcp-config` and a second brief,
  // and `--strict-mcp-config` here means the last one would be the only one that counted.
  const created = await createSession({
    folder,
    label: 'lead',
    terminal,
    resume,
    reserved,
    // The Claude account it runs on — `+ new`'s picker, or the account a restart, relaunch,
    // wake or restore found it on. Checked against the known dirs inside `createSession`.
    configDir,
    knownDirs: registry.configDirs.list(),
    // skipPermissions deliberately not plumbed — a bypass lead is not a thing.
    extraArgs: [
      '--append-system-prompt-file', briefFile,
      '--mcp-config', mcpFile,
      '--strict-mcp-config',
      '--settings', settingsFile,
      // The panel's launch model, as every non-worker launch gets it — not the team's
      // `defaultModel`, which is what a *worker* starts on. A resumed lead gets it too, and
      // that is the point: `--resume` alone comes back on the transcript's last model.
      ...model,
    ],
  });

  // Pinned from birth — the lead is the row you always want findable.
  if (created.paneId) {
    pins.set(created.paneId, true, {
      paneCreatedMs: await paneBirthday(created.paneId),
      name: created.name,
      why: `lead launch (${via})`,
    });
  } else {
    pins.note('not-pinned', null, created.name, `lead launch (${via}) came back with no pane id`);
  }
  // A tool that could not be given is said out loud — here, in the room, because the
  // launch dialog closes and the room does not, and because a restore or a relaunch has no
  // dialog at all. It used to be posted by `POST /api/launch` alone, which left every
  // other way a lead starts (restore, relaunch all, restart one) dropping its notes in
  // silence. A refused MCP entry, or a project server ticked and not handed over, is a
  // lead that discovers the gap at the far end of a task otherwise.
  for (const note of notes || []) {
    room.post(folder, { from: 'panel', to: 'lead', kind: 'system', alert: true, text: note });
  }
  return { created, config, forge: effective, base, notes };
}

/* ----------------------------------------------------- launch: the account --- */

/**
 * The `+ new` box's **Account** picker: the default dir, then every other known dir that is
 * signed in, by nickname (`launchAccountChoices`, `account.js`). The box shows it only when
 * there is more than one, and starts on the default (the plan's Q7).
 */
app.get('/api/launch/accounts', async (_req, res) => {
  res.json({ accounts: await launchAccountChoices(registry.configDirs.list(), { nicknames: accountNicknames }) });
});

/**
 * The config dir a `+ new` asked for, by **key** — an index into the known dirs, never a
 * path: the panel is LAN-reachable with no authentication, so a request must not be able to
 * name a folder to start Claude Code on. Absent is the default dir (Q7). A key that is not a
 * signed-in choice is refused.
 */
async function launchDirFor(key) {
  if (key === undefined || key === null || key === '' || Number(key) === 0) return null;
  const dirs = registry.configDirs.list();
  const choice = (await launchAccountChoices(dirs, { nicknames: accountNicknames })).find((c) => c.key === Number(key));
  if (!choice) {
    const err = new Error('That account isn’t one the panel can start a session on — reopen the box and pick again.');
    err.status = 400;
    throw err;
  }
  return dirs[choice.key];
}

app.post('/api/launch', async (req, res) => {
  try {
    const configDir = await launchDirFor(req.body?.account);
    if (req.body?.lead) {
      const folder = String(req.body?.folder || '').trim();
      if (!folder) return res.status(400).json({ error: 'Which folder?' });
      const { created, forge, base, notes } = await launchLead(folder, { terminal: req.body?.terminal !== false, configDir });
      await registry.refresh().catch(() => {});
      const session = created.paneId ? registry.byPane(created.paneId) : null;
      // The notes are already in the room (`launchLead` posts them, for every way a lead
      // starts); they come back here too so the launch dialog can say them.
      return res.json({
        ok: true,
        ...created,
        lead: true,
        sessionId: session?.id ?? null,
        forge: forge?.reading ?? null,
        base,
        notes: notes || [],
      });
    }

    const created = await createSession({
      folder: req.body?.folder,
      label: req.body?.label ?? null,
      skipPermissions: Boolean(req.body?.skipPermissions),
      // Absent means yes, the same shape `/api/snapshot/restore` uses — a client that
      // predates the checkbox keeps getting a window, which is what it was built expecting.
      terminal: req.body?.terminal !== false,
      // A sleeper's name is not free, although tmux says it is.
      reserved: asleepNames(),
      extraArgs: await standaloneArgs(),
      configDir,
      knownDirs: registry.configDirs.list(),
    });
    // The pane exists now; the roster is up to two seconds behind it.
    await registry.refresh().catch(() => {});
    const session = created.paneId ? registry.byPane(created.paneId) : null;
    res.json({ ok: true, ...created, sessionId: session?.id ?? null });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

/**
 * The last few messages of a session, bounded — built for the lead's `worker_read`, and
 * useful anywhere a snapshot beats a subscription. Never more than 100.
 */
app.get('/api/sessions/:id/tail', async (req, res) => {
  const session = registry.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'Unknown session.' });
  if (!session.transcriptPath) {
    return res.json({ messages: [], truncated: false, note: 'No transcript yet — the session has not spoken.' });
  }
  try {
    const count = Math.min(Math.max(1, Number(req.query.count) || 30), 100);
    res.json(await readTail(session.transcriptPath, count));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * The session behind a read-only GET: the live row, or else the sleeper with that session id.
 * Only readers go through it — the four routes below (images, image, outputs, output) and
 * the transcript `subscribe` a sleeper's pane is opened with, desktop and phone alike; they
 * need a transcript path and nothing else. The path is the one the panel itself wrote into
 * the sleep record, never anything the client sent. Nothing that types, sends, ends or
 * relaunches may use this: a sleeper has no pane.
 */
const readableSession = (id) => registry.get(id) ?? hibernation.bySessionId(id);

/**
 * Every image this session has produced, oldest first — the whole transcript, not the
 * window on screen.
 *
 * That distinction is the whole feature. The panel never loads a transcript whole: the
 * tailer backfills a byte window and `probe` samples head and tail, so a gallery built
 * from `view.messages` would be a subset and would look complete. `scanImages` makes its
 * own streaming pass. Measured on this Mac: **10ms for a 2.9MB file** (1,115 lines, 45
 * of them parsed, 9 images) and **55ms for the largest transcript here, 26MB** (3,014
 * lines, 158 parsed, 90 images). Cheap enough to do on every open, so nothing is cached
 * and there is nothing to invalidate as the file grows.
 *
 * Refs only. The bytes are the route below.
 */
app.get('/api/sessions/:id/images', async (req, res) => {
  const session = readableSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Unknown session.' });
  if (!session.transcriptPath) {
    return res.json({ images: [], note: 'No transcript yet — the session has not spoken.' });
  }
  try {
    const { images, scan } = await scanImages(session.transcriptPath);
    res.json({ images, scan });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * One image's bytes, addressed by the record it lives in and its ordinal within it.
 *
 * Immutable, and genuinely so rather than as a hopeful header: transcripts are
 * append-only, a record is written once, and the bytes at a given uuid+index never
 * change. So the browser fetches each thumbnail once no matter how many times the strip
 * is repainted or the gallery reopened — which is half the reason the refs travel over
 * the socket and the bytes do not.
 *
 * The `Content-Type` comes from the block's own `media_type` but only through
 * `IMAGE_MEDIA`, so an unexpected string in a transcript cannot be reflected into a
 * response header. `readImage` has already refused anything outside that set, which makes
 * the check here belt to its braces.
 */
app.get('/api/sessions/:id/image/:uuid/:index', async (req, res) => {
  const session = readableSession(req.params.id);
  if (!session?.transcriptPath) return res.status(404).end();
  try {
    const found = await readImage(session.transcriptPath, req.params.uuid, Number(req.params.index));
    if (!found || !IMAGE_MEDIA.has(found.media)) return res.status(404).end();
    res.set('Content-Type', found.media);
    res.set('Cache-Control', 'public, max-age=31536000, immutable');
    res.set('Content-Length', String(found.buffer.length));
    res.end(found.buffer);
  } catch {
    res.status(404).end();
  }
});

/**
 * This session's subagents: the ones running now, with the terminal's own elapsed time and
 * token count, and the ones that ran earlier — for the background line above the composer,
 * which asks this only while it is unfolded (and once on open, to know whether there is an
 * "earlier" at all).
 *
 * The running rows come from the last poll's scrape (`registry.agentPanel`), never from the
 * roster: their numbers tick every poll and the roster is broadcast on a diff, so they are
 * held beside it instead. The earlier half is a whole-transcript pass (`scanAgents`), for
 * the reason the images and outputs routes give — a list built from the window a browser
 * has loaded would be a subset that looks complete. The join between the two, and every
 * measurement behind it, is in `server/agents.js`.
 *
 * Live sessions only. A sleeper has no composer and so no line to unfold; nothing here
 * types, and nothing here opens `/tasks` — that would be typing into the session.
 */
app.get('/api/sessions/:id/agents', async (req, res) => {
  const session = registry.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'Unknown session.' });
  const panel = session.background ? registry.agentPanel(session.id) : null;
  try {
    const { runs, scan } = session.transcriptPath ? await scanAgents(session.transcriptPath) : { runs: [], scan: null };
    res.json({ ...agentList(runs, panel), known: Boolean(session.background), scan });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Everything this session produced for a human to read, oldest first — files and links,
 * refs only — plus one boolean the scan deliberately does not carry.
 *
 * `images` above is this route's ancestor and the same thing is load-bearing here: the
 * panel never loads a transcript whole (the tailer backfills a byte window, `probe`
 * samples head and tail), so a Files view built from `view.messages` would be a subset and
 * would look complete. `scanOutputs` makes its own streaming pass — measured by the
 * planner at **60.5 ms on the largest transcript here (26 MB)** and **2.5 ms on a typical
 * 0.5 MB one**. Cheap enough to redo on every open, so nothing is cached and there is
 * nothing to invalidate as the file grows.
 *
 * `onDisk` is added here rather than in the scan, one `stat` per pathed entry (median 2
 * per session, max 35 — free). A `stat` is a disk read and the scan is a transcript read;
 * folding them together would make a pure function impure for one boolean. It is **`null`,
 * not `false`, for a pathless entry** — 76% of the images here have no path at all, and
 * "there is no file to look for" is a different answer from "the file is gone". A client
 * that read a missing key as falsy would draw three images in four as deleted.
 *
 * Note also what the *files* half deliberately still answers when `onDisk` is false: a
 * `write` entry's bytes are in the transcript, so a document that has since been deleted
 * or rewritten still previews as written. Only a `sendfile` attachment truly loses its
 * bytes with the file.
 */
app.get('/api/sessions/:id/outputs', async (req, res) => {
  const session = readableSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Unknown session.' });
  if (!session.transcriptPath) {
    return res.json({ outputs: [], links: [], note: 'No transcript yet — the session has not spoken.' });
  }
  try {
    const { outputs, links, scan } = await scanOutputs(session.transcriptPath);
    const withDisk = await Promise.all(
      outputs.map(async (o) => {
        if (!o.path) return { ...o, onDisk: null };
        try {
          const st = await fsp.stat(o.path);
          return { ...o, onDisk: st.isFile() };
        } catch {
          return { ...o, onDisk: false };
        }
      }),
    );
    res.json({ outputs: withDisk, links, scan });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * One output's bytes, addressed by the record it lives in and its ordinal within it.
 *
 * **There is no path parameter, and there must never be one.** The browser sends back the
 * same `{uuid, index}` the list handed it and the server re-reads *this session's own*
 * transcript to find out what that names. A LAN peer cannot name a file, only a record —
 * and the records were written by Claude, not by the caller. That is the whole bound this
 * feature rests on, and it is a property of the address space rather than a check that
 * could be loosened: the prior art this was measured against accepts any absolute path on
 * its read, open and reveal routes.
 *
 * `:index` is optional and defaults to 0, because a `Write`-created document is the only
 * output its record holds while a tool result can hold several images. One shape, one
 * enumerator (`outputBlocks`), both ends.
 *
 * Caching splits on where the bytes came from, and backwards is a stale screenshot shown
 * forever: a transcript record is written once and never changes, so `immutable` is
 * genuinely true for an `image` or a `write`; a `sendfile` attachment on disk can be
 * overwritten between two opens, so it gets `no-store` and an `ETag` off mtime+size.
 *
 * The `Content-Type` comes only through `OUTPUT_MEDIA`, so a `media_type` written into a
 * transcript by some tool cannot be reflected into a response header — `readOutput` has
 * already refused anything outside that table, which makes the check here belt to its
 * braces. `nosniff` and the sandbox CSP are for the one member of the set that can carry
 * script: an `<img>` never runs an SVG's, but a browser navigated straight at this URL
 * would, on the panel's own origin.
 */
app.get('/api/sessions/:id/output/:uuid/:index?', async (req, res) => {
  const session = readableSession(req.params.id);
  if (!session?.transcriptPath) return res.status(404).end();
  const index = req.params.index === undefined ? 0 : Number(req.params.index);
  try {
    const found = await readOutput(session.transcriptPath, req.params.uuid, index);
    if (!found || !OUTPUT_MEDIA.has(found.media)) return res.status(404).end();

    res.set('Content-Type', found.media);
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Security-Policy', "sandbox; default-src 'none'");
    if (found.source === 'sendfile') {
      const etag = `W/"${Math.round(found.mtimeMs)}-${found.size}"`;
      res.set('ETag', etag);
      res.set('Cache-Control', 'no-store');
      if (req.headers['if-none-match'] === etag) return res.status(304).end();
    } else {
      res.set('Cache-Control', 'public, max-age=31536000, immutable');
    }
    res.set('Content-Length', String(found.buffer.length));
    res.end(found.buffer);
  } catch {
    res.status(404).end();
  }
});

/**
 * Show one of this session's outputs in Finder — selected, never opened.
 *
 * **The body is `{uuid, index}` and there is no path parameter, here least of all.** The
 * byte route above says why for bytes; this one is the same bound guarding the one thing
 * in the feature that reaches outside the browser. `revealablePath` re-reads *this
 * session's own* transcript, finds that record with the same enumerator the list was
 * minted from, re-checks a `Write`'s extension against the shared human-facing list, and
 * answers the path the record itself carries. A LAN peer names a record; Claude named the
 * file. A real uuid belonging to some *other* session is simply not in this transcript and
 * so misses like a fabricated one — the address space is the check, and there is no second
 * one to loosen.
 *
 * **And it reveals rather than opens.** `revealFile` runs `open -R`, which brings Finder
 * forward with the file selected and executes nothing; `/usr/bin/open <file>` without
 * `-R` runs the file's default handler, and this panel's own launcher gets a Terminal
 * window by writing a `.command` and opening it. The 2026-09-10 ruling dropped "open on
 * the Mac" for exactly that reason, so what is missing here is a whole endpoint rather
 * than a bound on one — and `revealFile` is a sibling of `revealInFinder` rather than a
 * relaxation of it, or the folder reveal beside it would quietly become a launcher for
 * the first path that was not a directory.
 *
 * Every refusal is the same 404 with a sentence: an unknown record, an entry outside the
 * human-facing set, an image block with no path, a file that has since been deleted. The
 * caller cannot act on the difference and nothing is revealed in any of those cases,
 * which is the only fact the button needs.
 */
app.post('/api/sessions/:id/output/reveal', async (req, res) => {
  const session = registry.get(req.params.id);
  if (!session?.transcriptPath) return res.status(404).json({ error: 'Unknown session.' });
  const raw = req.body?.index;
  const index = raw === undefined || raw === null ? 0 : Number(raw);
  try {
    const target = await revealablePath(session.transcriptPath, req.body?.uuid, index);
    if (!target) return res.status(404).json({ error: 'Nothing in this session names a file there.' });
    res.json({ ok: true, path: await revealFile(target) });
  } catch (err) {
    res.status(404).json({ error: err.message });
  }
});

/**
 * Show the **folder** one of this session's outputs lives in — the other end of item 8's
 * path links, and the only thing in the panel that reveals a directory it was not given.
 *
 * The body is `{uuid, index}` and, as on every route in this feature, **there is no path
 * parameter**. A folder link in the conversation is drawn only when the text resolves to
 * the parent directory of an output this session produced, so what the browser sends back
 * is the *output's* address and the server does the `dirname` itself
 * (`revealableFolder`). The alternative — a `{folder}` body, checked against a list — is
 * the same endpoint with a path in it, which is the prior art the plan was measured
 * against and refused. The browser never names a directory either.
 *
 * `revealInFinder`, not `revealFile`: this one opens a Finder window on a directory and
 * refuses a file, which is the opposite guard its sibling carries. The two are separate
 * functions precisely so a folder reveal can never become `open <file>` on the first path
 * that turns out not to be a directory — `open` on a file runs its default handler, and
 * this panel's own launcher gets a Terminal window by writing a `.command` and opening it.
 *
 * Every refusal is the same 404 the file reveal answers with, plus one more: a **gone**
 * file. Its folder may well still be there, and the panel still declines — the thing that
 * makes a directory revealable here is an output it can confirm, and a folder inferred
 * from a path that no longer resolves is a guess. `revealableFolder`'s header says the
 * same from the other side.
 */
app.post('/api/sessions/:id/output/reveal-folder', async (req, res) => {
  const session = registry.get(req.params.id);
  if (!session?.transcriptPath) return res.status(404).json({ error: 'Unknown session.' });
  const raw = req.body?.index;
  const index = raw === undefined || raw === null ? 0 : Number(raw);
  try {
    const dir = await revealableFolder(session.transcriptPath, req.body?.uuid, index);
    if (!dir) return res.status(404).json({ error: 'Nothing in this session names a file in that folder.' });
    res.json({ ok: true, folder: await revealInFinder(dir) });
  } catch (err) {
    res.status(404).json({ error: err.message });
  }
});

/**
 * Another session in the same folder as this one, named after it.
 *
 * Everything `+ new` asks you for is already on the row you pressed, so this asks for
 * nothing. Three things it gets from the session rather than from the request:
 *
 *   `paneCwd`, not `cwd` — Claude Code rewrites a transcript's `cwd` when a session
 *   changes directory mid-conversation, so `cwd` is where it wandered to and `paneCwd` is
 *   where it was launched. Duplicating into the former files the copy under a different
 *   rail heading, and so out of the group its original sits in.
 *
 *   The label is the source's own slug, via `slugFor` — the inverse of the naming in
 *   `launch.js`. `uniqueSessionName` then suffixes it, so a duplicate of
 *   `<prefix>alpha-main` is `<prefix>alpha-main-2`. Letting it auto-number instead would
 *   produce `<prefix>alpha-1`, a name with no visible relationship to the row you pressed.
 *   A tmux session never minted that way yields `null` and does auto-number.
 *
 *   Bypass carries over. A copy of a session that never stops to ask must also never stop
 *   to ask — one that quietly behaved differently from its original would be worse than no
 *   button at all. The rail row says so before you press it.
 */
app.post('/api/sessions/:id/duplicate', async (req, res) => {
  const session = registry.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'Unknown session.' });
  if (!session.paneCwd) return res.status(400).json({ error: 'No folder to duplicate into.' });
  // The copy runs on the source's account, for the bypass reasoning above: a copy that
  // quietly spent a different subscription would be a different session.
  const configDir = rowConfigDir(session);
  if (configDir === undefined) {
    return res.status(409).json({ error: 'It runs on another Claude account, and which one can’t be read — not duplicated.' });
  }

  try {
    const created = await createSession({
      folder: session.paneCwd,
      label: slugFor(session.tmuxSession, session.paneCwd),
      skipPermissions: Boolean(session.bypass),
      reserved: asleepNames(),
      configDir,
      knownDirs: registry.configDirs.list(),
      // A copy that behaved differently from its original would be worse than no button —
      // which is the reasoning above about bypass, and it holds for the rooms brief too.
      extraArgs: await standaloneArgs(),
    });
    await registry.refresh().catch(() => {});
    const made = created.paneId ? registry.byPane(created.paneId) : null;
    res.json({ ok: true, ...created, sessionId: made?.id ?? null });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

/* --------------------------------------------------------------- team --- */

/**
 * Every team on disk — one row per `TEAMS_DIR` entry with a readable, parseable
 * `team.json`. The mobile home list's whole source: nothing else in the codebase
 * enumerates `TEAMS_DIR` today.
 *
 * `repo` is read out of the file, never reconstructed from the directory name — `teamKey`
 * turns every `/` into `-` and is not invertible (two different real paths can produce the
 * same directory name), so a reconstructed path would launch nothing and match no session.
 */
app.get('/api/teams', async (_req, res) => {
  let entries = [];
  try {
    entries = await fsp.readdir(TEAMS_DIR, { withFileTypes: true });
  } catch {
    return res.json({ teams: [] });
  }
  const repos = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      const stored = JSON.parse(await fsp.readFile(path.join(TEAMS_DIR, entry.name, 'team.json'), 'utf8'));
      if (!stored?.repo) continue;
      repos.push(stored.repo);
    } catch {
      /* no team.json, or unparseable — skip */
    }
  }
  // Parallel, not a `for` of awaits: each entry costs a `git remote get-url` (see
  // `resolveForge`), and a sequential walk would make the home screen wait on N of those
  // in a row instead of the slowest one.
  const teams = await Promise.all(repos.map((repo) => teamListEntry(repo)));
  teams.sort((a, b) => a.name.localeCompare(b.name));
  res.json({ teams });
});

/**
 * The four briefs a session launched here would read — read-only, and that is the whole
 * design.
 *
 * **It is a GET and it creates nothing.** `briefsFor` computes every path and reads the
 * team's config through `readTeam` → `teamDefaults`, never `ensureTeam`: opening a modal
 * must not seed a team directory, a `team.json` or a `decisions.md` for a repo nobody has
 * started a team on. There is no POST beside this and no refresh control — a brief is
 * generated at launch, so what comes back here is what the *next* lead, worker, planner
 * or standalone session would read, which is not necessarily what a running one is on.
 * The modal says so in its own words; CLAUDE.md's "known gap" is the long version.
 *
 * `repo` is optional. Without one the standalone brief still comes back, because that one
 * is a single file for the whole machine and has no repo to be about.
 *
 * The forge read this costs is cached (`resolveForge`'s TTL) and deliberately not `fresh`
 * — that flag belongs to the launch, where a minute-stale cache is exactly wrong on the
 * launch after a `git remote add`. Here it is a page somebody opened.
 */
app.get('/api/briefs', async (req, res) => {
  try {
    res.json(await briefsFor(String(req.query.repo || '').trim() || null));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * One row of `GET /api/teams`: the repo, its folder name for display, and the forge link
 * for the phone's Leads tab. `forgeSummary` (`server/forge.js`) carries `webUrl: null` for
 * `push only` / `no remote`, and is `null` outright only when resolution itself throws —
 * the mark is decoration, never worth failing the whole list over.
 */
async function teamListEntry(repo) {
  return { repo, name: path.basename(repo), forge: await forgeSummary(repo) };
}

/*
 * Dispatch — the machinery the team lead drives. No UI calls this: a worker exists
 * because a lead asked for one, which is itself because a human asked the lead first.
 *
 * The deliberate absence: `skipPermissions` is not read from the request. Workers never
 * launch with bypass — a prompt a worker hits is the escalation signal, not friction.
 */

const WORKER_CAP = Number(process.env.FOREMAN_WORKER_CAP || 3);

/**
 * Dispatches that have passed every check and have no task record yet, per repo.
 *
 * Cutting a worktree fetches first, so it takes seconds, and the record the cap counts is
 * only written after it. A lead that may start several workers at once would pass the cap
 * check with every one of them, so an `unasked` dispatch counts these too.
 */
const startingByRepo = new Map();
const startingIn = (repo) => startingByRepo.get(repo) || 0;
function markStarting(repo) {
  startingByRepo.set(repo, startingIn(repo) + 1);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    const left = startingIn(repo) - 1;
    if (left > 0) startingByRepo.set(repo, left);
    else startingByRepo.delete(repo);
  };
}

/**
 * A task's tags as a request carries them, for the two routes that record a task.
 *
 * Absent is accepted and means untagged, for now. A running lead's MCP process keeps the
 * code it was started with until the lead is relaunched, so a lead launched before tags
 * existed sends none — and refusing it would break `task_add` and `task_dispatch` on every
 * running team the moment the panel restarts. Present means `parseTags`, strictly: `[]`,
 * two words, an unknown word or a non-list are all refused, so nothing can *write* a task
 * untagged.
 *
 * @returns {{tags: string[]|undefined} | {error: string}} `undefined` for absent, which
 *   `TaskStore#create` reads as `[]`
 */
function requestTags(body) {
  if (body?.tags === undefined) return { tags: undefined };
  return parseTags(body.tags);
}

/**
 * The rail group a repo's workers are filed under — found by name, made if missing.
 *
 * Made with `auto`, which is the only thing that will ever let the panel delete it again:
 * these hold worktrees the panel deletes at close, so without that the heading outlives
 * everything under it. A group of the same name that the maintainer made by hand is found
 * here and used as-is — including its flag, so filing workers into it never makes it
 * disposable.
 */
function teamGroup(repoTop) {
  const name = path.basename(repoTop);
  const found = groups.list().find((g) => g.name.toLowerCase() === name.toLowerCase());
  return found || groups.create(name, { auto: true });
}

/*
 * Start a worker — and, with `id`, start a *pending* one.
 *
 * Promotion is this same handler against an existing record rather than a path of its
 * own, and that is deliberate rather than lazy: a promoted worker has to get literally
 * the same worktree, setup command, settings file, brief, MCP config, trust-gate answer,
 * group filing, queue delivery and room lines as any other dispatch. Two code paths
 * would drift, and the half nobody exercises is the half that rots — so `id` only
 * decides *where the arguments come from*, and everything from `createWorktree` down
 * cannot tell the difference.
 */
app.post('/api/team/dispatch', async (req, res) => {
  // Looked up before anything else is read, because on a promotion the record is where
  // most of the request comes from.
  const promoteId = String(req.body?.id || '').trim();
  const pending = promoteId ? tasks.get(promoteId) : null;
  if (promoteId && !pending) {
    return res.status(404).json({ error: `No such task: ${promoteId}.` });
  }
  if (pending && pending.state !== 'pending') {
    // Naming the state is the whole value of this refusal. The case that matters is a
    // worker already running under this label — "it is working" and "there is no such
    // task" are very different problems, and a lead told only "no" would retry.
    return res.status(409).json({
      error: `${promoteId} is ${pending.state}, not pending — only a pending task can be started.`,
    });
  }

  // The record says which repo it belongs to; a `folder` that disagrees is a mistake
  // worth naming rather than silently overruling, since the folder is what a worktree
  // gets cut from.
  const askedFolder = String(req.body?.folder || '').trim();
  if (pending && askedFolder && askedFolder !== pending.repo) {
    return res.status(400).json({ error: `${promoteId} belongs to ${pending.repo}, not ${askedFolder}.` });
  }

  const repo = pending ? pending.repo : askedFolder;
  const rawLabel = pending ? pending.id : String(req.body?.label || '').trim();
  // A `body` override is the point of a pending task: the brief stays cheap to change,
  // and the last moment it can change is the moment it starts.
  const body = String(req.body?.body || '').trim() || (pending ? pending.body : '');
  if (!repo) return res.status(400).json({ error: 'Which folder?' });
  if (!rawLabel) return res.status(400).json({ error: 'A worker needs a label.' });
  if (!body) return res.status(400).json({ error: 'A worker needs a task.' });

  // `plan` dispatches a planner: same worktree, same branch, same room, and a permission
  // stance that makes "cannot write code" a wall rather than a line in a prompt.
  const kind = String(req.body?.kind || pending?.kind || 'build').trim() || 'build';
  if (!TASK_KINDS.includes(kind)) {
    return res.status(400).json({ error: `No such task kind: ${kind} — it is one of ${TASK_KINDS.join(', ')}.` });
  }

  // The tag is checked here, with the rest of the request, and long before `createWorktree`:
  // past that line a failed task keeps its checkout as evidence, so a tag checked any later
  // would turn a typo into a stranded worktree. A promotion carries the tag it was recorded
  // with — it rides the `tasks.update` merge below untouched — and one sent with the start is
  // refused out loud rather than ignored, because quietly dropping it would look like it
  // worked. Changing a tag is `POST /api/team/tasks/:id/tags`, on its own.
  if (pending && req.body?.tags !== undefined) {
    return res.status(400).json({
      error: `${promoteId} keeps the tag it was recorded with — a start does not change it; task_set_tags does.`,
    });
  }
  const requested = requestTags(req.body);
  if (requested.error) return res.status(400).json({ error: requested.error });

  // No `tidyLabel` on a promotion: the id was tidied when the task was recorded, and
  // re-tidying a stored id is a rename waiting to happen.
  const label = pending ? pending.id : tidyLabel(rawLabel);
  // The duplicate check stands for every case except the one where the duplicate *is*
  // the record being promoted.
  if (!pending && tasks.get(label)) {
    return res.status(409).json({ error: `A task is already called “${label}” — pick another label.` });
  }
  // The team's config fills whatever the request doesn't say: cap, setup command, allow
  // entries. A repo with no team yet gets the old env-var default — dispatch worked
  // before teams existed and keeps working without one.
  const team = readTeam(repo);
  const cap = team?.maxWorkers ?? WORKER_CAP;

  // `unasked` is the lead saying the human did not confirm this one. It needs the team's
  // dispatch switch, read off `team.json` here and not from anything cached at a launch,
  // and it is settled before `createWorktree` so a refusal leaves nothing behind.
  //
  // This is the wall, and it is only half the rule — the split `merge-check.js` makes. The
  // panel cannot see a conversation, so a lead that omits `unasked` on a dispatch nobody
  // confirmed is not caught here; the brief is what tells it not to.
  const unasked = req.body?.unasked ?? false;
  if (typeof unasked !== 'boolean') {
    return res.status(400).json({ error: 'unasked is true or false.' });
  }
  // One line, because it is drawn as one in the room.
  const unaskedReason = String(req.body?.unaskedReason || '').replace(/\s+/g, ' ').trim();
  if (!unasked && unaskedReason) {
    return res.status(400).json({
      error: 'unaskedReason goes with unasked: true. A dispatch the human confirmed carries neither.',
    });
  }
  if (unasked && pending) {
    return res.status(400).json({
      error: `${promoteId} is a pending task — starting it needs a fresh yes from ${humanName(repo)} whatever the team's switch says.`,
    });
  }
  if (unasked && !leadMayDispatch(team)) {
    return res.status(409).json({
      error: `"Lead starts workers without asking" is off for this team — nothing was started. Ask ${humanName(repo)}, and dispatch it on their yes without unasked.`,
    });
  }
  if (unasked && !unaskedReason) {
    return res.status(400).json({
      error: `Starting a worker unasked needs a one-line unaskedReason: what ${humanName(repo)} asked for that it serves. It is posted to the room.`,
    });
  }
  // Unchanged by promotion, and it has to be: `pending` is outside `ACTIVE` precisely so
  // a backlog cannot fill the cap, which means starting one moves a task *into* the
  // counted set. A promotion at cap is refused exactly like any other dispatch — but the
  // refusal points somewhere: a plain dispatch has nowhere to go but the backlog, and a
  // promotion already has a home to go back to.
  if (tasks.active(repo).length + (unasked ? startingIn(repo) : 0) >= cap) {
    return res.status(409).json({
      error: unasked
        // Not the backlog: a pending task needs a yes of its own, which this never had.
        ? `Already ${cap} active workers on this repo — hold ${label} and start it when a slot frees.`
        : pending
        ? `Already ${cap} active workers on this repo — ${label} stays pending.`
        : `Already ${cap} active workers on this repo — record it with task_add and start it when a slot frees.`,
    });
  }

  // The model is the lead's call, per task, judged on size and complexity — the maintainer's
  // ruling (2026-08-26) — validated against the known list before anything touches
  // disk: an unknown id must fail the dispatch, not become a launch flag. A departure
  // from the team default needs a reason, because the room line's "why" is the whole
  // point: the maintainer wants to see when the lead has called it wrong.
  //
  // A pending record stores its model *unresolved* — `null` means "the team default at
  // the time it starts" — so a promotion resolves it here, now, and the departure line
  // below fires off that answer. Nothing writes the resolved value back onto the record
  // before launch; what lands on it is what actually launched.
  let model;
  try {
    // A recorded model is a *stored* value, so a retired one reads as its successor
    // (`readStoredModel`) — a task parked on Opus 5.5 starts on 5.6 rather than failing.
    // An explicit `model` in this request is still refused if it is retired.
    model = resolveWorkerModel(req.body?.model ?? readStoredModel(pending?.model), team?.defaultModel);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  const modelReason = String(req.body?.modelReason || pending?.modelReason || '').trim();
  if (!model.isDefault && !modelReason) {
    return res.status(400).json({
      error: `Naming a non-default model (${model.model} over ${model.defaultModel}) needs a one-line modelReason — ${humanName(repo)} reads it in the room.`,
    });
  }
  // The effort, on the model's exact pattern — the maintainer's ruling of 2026-11-10: the
  // team default unless the lead says otherwise, a departure needs a reason, an unknown
  // level fails here before any worktree exists. Resolved against the model just resolved,
  // because a model that takes no effort level launches without the flag (`takesEffort`).
  // A pending record stores its effort unresolved, `null` meaning the team default at the
  // time it starts, so a promotion resolves it now — as it does the model.
  let effort;
  try {
    effort = resolveWorkerEffort(req.body?.effort ?? pending?.effort, team?.defaultEffort, model.model);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  const effortReason = String(req.body?.effortReason || pending?.effortReason || '').trim();
  if (!effort.isDefault && !effortReason) {
    return res.status(400).json({
      error: `Naming a non-default effort (${effort.effort} over ${effort.defaultEffort}) needs a one-line effortReason — ${humanName(repo)} reads it in the room.`,
    });
  }

  // The worker's account is its lead's, read live off the lead's row — the maintainer's
  // ruling (Q3 of the multi-account plan). Resolved here, with the rest of the request and
  // before `createWorktree`, because past that line a refused task leaves a checkout behind
  // as evidence: a lead on an account with no status hook must be turned away with nothing on
  // disk, and a promotion must stay `pending` with its brief intact.
  const account = resolveWorkerAccount({
    leads: leadRowsFor(registry.list(), repo),
    knownDirs: registry.configDirs.list(),
    hookOf: (dir) => installStatus(installTarget(dir), PORT).hook,
  });
  if (account.error) return res.status(account.status || 409).json({ error: account.error });

  // Nothing above this line awaits, so the cap check and the hold are one step. Released just
  // below, in the same synchronous run that writes the record counted in its place.
  const release = markStarting(repo);
  let wt;
  try {
    await pruneWorktrees(repo);
    wt = await createWorktree({ repo, label });
  } catch (err) {
    release();
    return res.status(400).json({ error: err.message });
  }
  release();

  // Known before the file exists, so `plan_read` can tell "not written yet" apart from
  // "no such task" — and so the brief can name the exact path the planner must write to.
  const planFile = kind === 'plan' ? planPath(repo, label) : null;

  // Create if new, update if promoting. `tasks.create` throws on a duplicate id, so a
  // promotion has to be an update — and a delete-and-recreate would throw away
  // `createdAt`, which is the only record of how long an idea waited. `source` is left
  // alone on a promotion: it says where the idea came from, not who started it.
  //
  // Note this is the first thing on the promotion path to touch the record at all. If
  // `createWorktree` above threw, the handler has already returned 400 and the task is
  // still `pending` with its brief intact. Past this line the existing failure rules
  // apply exactly: setup or launch failure sets `failed` and keeps the worktree as
  // evidence, and must never fall back to `pending` — a `failed` record with a checkout
  // on disk is the evidence rule this whole system runs on.
  const fields = {
    kind,
    planFile,
    body,
    branch: wt.branch,
    worktree: wt.dir,
    base: wt.base,
    staleBase: wt.stale,
    model: model.model,
    // Validated at dispatch and posted to the room since the model argument existed, and
    // until now never stored — so every worker that has ever run has a blank one.
    modelReason: modelReason || null,
    // What it launched at — `null` only for a model that takes no effort level, which is
    // then also launched without the flag.
    effort: effort.effort,
    effortReason: effortReason || null,
    // Where it ran — absolute, `null` for the default account. Stored on the record so the
    // account a worker was started on survives its lead moving or closing.
    configDir: account.configDir,
  };
  const task = pending
    ? tasks.update(label, {
        ...fields,
        state: 'queued',
        // What the maintainer said to green-light *this* task. The endpoint stores what it
        // is given rather than demanding it — the per-task-yes rule is enforced where it
        // can actually be enforced, in the `task_start` tool, which requires a confirmation
        // and posts it to the room where the maintainer can see the claim.
        startedBy: String(req.body?.startedBy || '').trim() || null,
      })
    : tasks.create({
        ...fields,
        id: label,
        repo,
        source: req.body?.source || 'chat',
        // Not in `fields`, and must never be: a promotion is a merge, so the recorded tag
        // carries through it on its own, and a `tags` in `fields` would overwrite it on
        // every start.
        tags: requested.tags,
      });

  // Setup before launch, so the worker's first look at the tree is a working one. A
  // failed setup fails the task and keeps the worktree — the log says why. The command
  // is detected from the tree itself (a legacy team.json `setup` still wins); nothing in
  // the request can override it, so there is exactly one answer to "what will run".
  const setup = await runSetup(wt.dir, resolveSetup(team?.setup, wt.dir).command);
  if (!setup.ok) {
    tasks.update(label, { state: 'failed' });
    return res.status(500).json({ error: `Setup failed: ${setup.error}`, logFile: setup.logFile, task });
  }

  try {
    // Both files live in the team dir; ensure it exists even when no lead has run yet.
    // `ensureTeam` also makes `plans/`, which the planner's allow rule names — a rule
    // pointing at a folder that does not exist is a rule nobody can check.
    const { dir: tDir, decisionsFile } = ensureTeam(repo);

    // A planner's stance is denies, not asks (team.js `plannerStance`): its own worktree,
    // every sibling worktree, the real checkout, and git commit/push. `writeWorkerSettings`
    // puts the destructive-git floor underneath either way.
    const stance = kind === 'plan'
      ? plannerStance({ repo: wt.top, worktree: wt.dir, plans: plansDir(repo), worktreesRoot: WORKTREES_DIR })
      : { deny: [], allow: [] };
    // The repo's own project MCP servers the team ticked — for a **build** worker only
    // (`workerProjectMcp`: a planner gets none). It resolves through the same call the
    // lead's tool surface makes, with the same repo — the main checkout, because a worktree
    // has no `.claude/settings.local.json` and that is where the approval usually lives —
    // and the same list, so a lead and its workers cannot disagree about what the repo
    // allows.
    const project = workerProjectMcp({ kind, repo, allow: team?.projectMcpServers ?? [] });
    const settingsFile = await writeWorkerSettings({
      repo: wt.top,
      label,
      allow: [
        ...(Array.isArray(req.body?.allow) ? req.body.allow : (team?.allow ?? [])),
        ...stance.allow,
        // The handover note its brief names (`handoverSection`): the team dir, never the repo.
        pathRule('Edit', handoversDir(repo)),
      ],
      deny: stance.deny,
      projectServers: project.names,
    });

    // The worker's voice (Wave C): a brief teaching the two-channel escalation rule, and
    // exactly two tools — room_post and task_report — scoped to its own task by env. A
    // planner gets a different brief and the same two tools: its output is a file, and
    // it reports on it exactly the way a build worker reports on a branch.
    const wBriefFile = path.join(tDir, `worker-${label}.brief.md`);
    await fsp.writeFile(
      wBriefFile,
      kind === 'plan'
        ? plannerBrief({ repo: wt.top, taskId: label, planFile, decisionsFile, handoverFile: handoverPath(repo, label), human: humanName(repo), base: bareBase(wt.base) })
        : workerBrief({
            repo: wt.top,
            taskId: label,
            decisionsFile,
            handoverFile: handoverPath(repo, label),
            human: humanName(repo),
            base: bareBase(wt.base),
            projectServers: project.names,
          }),
    );
    const wMcpFile = path.join(tDir, `worker-${label}.mcp.json`);
    await fsp.writeFile(
      wMcpFile,
      JSON.stringify(
        { mcpServers: { foreman: foremanEntry({ repo, role: 'worker', task: label }), ...project.servers } },
        null,
        2,
      ),
    );

    // standalone-args: exempt — a worker is not a standalone. It gets its own brief, its own
    // two-tool MCP config (plus any project server the team carries) and
    // `--strict-mcp-config`, all scoped to its task; the group tools
    // are deliberately not in `WORKER_TOOLS` and a worker is not an @-addressable peer.
    const created = await createSession({
      folder: wt.dir,
      label,
      nameComponent: path.basename(wt.top),
      terminal: false,
      // `--model` and `--effort` and nothing else — each is a value validated against its
      // own list, never a general extra-flags channel, and skipPermissions stays
      // unreachable from here. `--effort` is session-only (measured: settings.json is
      // untouched) and is left off for a model that takes no effort level.
      extraArgs: [
        '--settings', settingsFile,
        '--append-system-prompt-file', wBriefFile,
        '--mcp-config', wMcpFile,
        '--strict-mcp-config',
        '--model', model.model,
        ...(effort.effort ? ['--effort', effort.effort] : []),
      ],
      // The lead's account: a validated, known dir or `null`, never a request field. Workers
      // never launch with bypass, so `bypassConfirmProblem` has nothing to refuse here.
      configDir: account.configDir,
      knownDirs: registry.configDirs.list(),
    });

    // Every worktree is a fresh folder, so the trust gate is expected, once. The answer
    // is guarded inside — a gate naming any other folder is left standing.
    const gate = await answerTrustGate(created.paneId, wt.dir);

    // The *name* the rail draws, not the path: the roster's folder key is
    // `basename(cwd)`, so a group filed with the absolute directory matched no session
    // and every team heading read `· 0` with its workers live three rows below.
    const group = teamGroup(wt.top);
    groups.assign(path.basename(wt.dir), group.id);

    await registry.refresh().catch(() => {});
    const session = created.paneId ? registry.byPane(created.paneId) : null;
    tasks.update(label, { state: 'dispatched', tmuxSession: created.name, pane: created.paneId });

    // The task body is the worker's first message, through the queue — delivered when
    // the composer is free, behind `claim()`, like everything else the panel types.
    if (created.paneId) {
      queue.add(created.paneId, body, { paneCreatedMs: await paneBirthday(created.paneId) });
    }

    // `event` names the machinery, so the room can colour a dispatch without reading the
    // sentence. `about` cannot do that job — it is the task id, and the transition line
    // that follows this one carries the same one. Rides the same `...rest` as `conflict`
    // and `report`; `room.js` is untouched.
    room.post(repo, {
      from: 'panel', to: 'lead', kind: 'system', about: label, event: 'dispatch',
      text: `${kind === 'plan' ? 'Planner' : 'Worker'} ${label} dispatched on ${wt.branch}${wt.stale ? ` (base: local ${wt.base} — fetch failed)` : ''}${project.names.length ? `, carrying project MCP ${project.names.join(', ')}` : ''}.`,
    });
    // A project server the team ticked and this worker was not handed — said, the same way
    // the lead's launch says it, so the worker that needed it is not the first to find out.
    for (const note of project.notes) {
      room.post(repo, { from: 'panel', to: 'lead', kind: 'system', about: label, alert: true, text: note });
    }
    // A departure from the team default is said out loud, with the lead's why — so the
    // maintainer can see when the lead has called it wrong. The default going out silently
    // is the point of it being the default. `event: 'model'` is the same additive stamp the
    // dispatch line above carries: the keyword comes off the record, never off the sentence,
    // which is what lets this line be reworded without a keyword turning off in silence.
    if (!model.isDefault) {
      room.post(repo, {
        from: 'panel', to: 'lead', kind: 'system', about: label, event: 'model',
        text: `Worker ${label} launched on ${model.model}, not the default ${model.defaultModel} — ${modelReason}`,
      });
    }
    // The same for effort, as its own line with its own stamp: a task can depart on one and
    // not the other, and `event: 'effort'` lets the room name it without reading the
    // sentence. Uncoloured, like the model line — `roomEntryNode` gives no hue to either.
    if (!effort.isDefault) {
      room.post(repo, {
        from: 'panel', to: 'lead', kind: 'system', about: label, event: 'effort',
        text: `Worker ${label} launched at ${effort.effort} effort, not the default ${effort.defaultEffort} — ${effortReason}`,
      });
    }

    // Started on the lead's own word, so it is said with the reason it gave. `event:
    // 'unasked'` is the stamp; uncoloured, like the departures above — the green line is the
    // dispatch, and this is the fact about it.
    if (unasked) {
      room.post(repo, {
        from: 'panel', to: 'lead', kind: 'system', about: label, event: 'unasked',
        text: `${kind === 'plan' ? 'Planner' : 'Worker'} ${label} was started without asking — ${unaskedReason}`,
      });
    }

    // Another account is said out loud, the way a model or effort departure is: the worker
    // spends that subscription's quota and the maintainer should be able to see it. Named by
    // nickname or folder, never an email or an id. `event: 'account'` is the stamp, and the
    // room gives it no colour of its own, like `model` and `effort` — a fact to read.
    if (account.configDir) {
      room.post(repo, {
        from: 'panel', to: 'lead', kind: 'system', about: label, event: 'account',
        text: `${kind === 'plan' ? 'Planner' : 'Worker'} ${label} runs on the ${account.name} account, its lead's.`,
      });
    } else if (account.note) {
      room.post(repo, { from: 'panel', to: 'lead', kind: 'system', about: label, event: 'account', text: account.note });
    }

    broadcastRoster();
    res.json({ ok: true, task: tasks.get(label), gate, sessionId: session?.id ?? null });
  } catch (err) {
    tasks.update(label, { state: 'failed' });
    res.status(500).json({ error: err.message, task: tasks.get(label) });
  }
});

/**
 * How many workers a lead can start right now, and whether it may start one unasked — read
 * off `team.json` and the task store at call time, because `team_status` is where a lead
 * learns the switch's state and a cached answer would outlive a flip. The same two numbers
 * the dispatch above decides by. Seeds nothing: a repo with no team reads as off.
 */
app.get('/api/team/dispatch', (req, res) => {
  const repo = String(req.query.folder || '').trim();
  if (!repo) return res.status(400).json({ error: 'Which folder?' });
  const team = readTeam(repo);
  res.json({
    [LEAD_DISPATCHES]: leadMayDispatch(team),
    maxWorkers: team?.maxWorkers ?? WORKER_CAP,
    activeWorkers: tasks.active(repo).length + startingIn(repo),
  });
});

/*
 * Record a task without starting one — the front half of `/api/team/dispatch` and
 * nothing else.
 *
 * The third place an idea can go. Today it becomes a Gitea issue (ceremony) or a
 * dispatched worker (a session, a worktree, a cap slot and money, this minute); the kind
 * of idea that is neither lives in the lead's head, which is the one thing here that does
 * not survive `/clear`. This writes it down with its context while changing it is still
 * free.
 *
 * Everything past the validation is deliberately absent: no worktree, no branch, no
 * settings file, no MCP config, no session, no trust gate, no group filing. What it does
 * keep is every check dispatch makes *before* touching disk, because the point of recording
 * an idea now is that starting it later is uneventful — an unknown model id or a colliding
 * label must fail here, while the maintainer is still in the conversation, not eight hours
 * from now against a record nothing can promote.
 */
app.post('/api/team/tasks', (req, res) => {
  const repo = String(req.body?.folder || '').trim();
  const rawLabel = String(req.body?.label || '').trim();
  const body = String(req.body?.body || '').trim();
  if (!repo) return res.status(400).json({ error: 'Which folder?' });
  if (!rawLabel) return res.status(400).json({ error: 'A worker needs a label.' });
  if (!body) return res.status(400).json({ error: 'A worker needs a task.' });

  const kind = String(req.body?.kind || 'build').trim() || 'build';
  if (!TASK_KINDS.includes(kind)) {
    return res.status(400).json({ error: `No such task kind: ${kind} — it is one of ${TASK_KINDS.join(', ')}.` });
  }
  // Refused before anything is recorded or posted, so a bad set leaves no record and no
  // room line behind it.
  const requested = requestTags(req.body);
  if (requested.error) return res.status(400).json({ error: requested.error });

  // `tidyLabel` rewrites what the lead typed, and the response carries the result: the id
  // is the name the task will be started by, and a lead holding the untidied string would
  // later ask to promote a record that isn't there.
  const label = tidyLabel(rawLabel);
  if (tasks.get(label)) {
    return res.status(409).json({ error: `A task is already called “${label}” — pick another label.` });
  }

  // Validated exactly as a dispatch validates it — and then thrown away. What lands on
  // the record is the *request* (`null` when omitted), because `null` means "the team
  // default at the time it starts". Freezing today's resolved default onto an idea that
  // may sit for a month would launch it on a default nobody chose, and silently: the
  // record would look explicit, so the "departure from the default" room line — the whole
  // way the maintainer sees the lead's model calls — would never fire.
  const team = readTeam(repo);
  let model;
  try {
    model = resolveWorkerModel(req.body?.model, team?.defaultModel);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  const modelReason = String(req.body?.modelReason || '').trim();
  if (!model.isDefault && !modelReason) {
    return res.status(400).json({
      error: `Naming a non-default model (${model.model} over ${model.defaultModel}) needs a one-line modelReason — ${humanName(repo)} reads it in the room.`,
    });
  }
  // The effort the same way, and stored the same way: validated against today's answers,
  // then recorded as asked, `null` meaning the team default at the time it starts.
  let effort;
  try {
    effort = resolveWorkerEffort(req.body?.effort, team?.defaultEffort, model.model);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  const effortReason = String(req.body?.effortReason || '').trim();
  if (!effort.isDefault && !effortReason) {
    return res.status(400).json({
      error: `Naming a non-default effort (${effort.effort} over ${effort.defaultEffort}) needs a one-line effortReason — ${humanName(repo)} reads it in the room.`,
    });
  }

  // No `branch`, `worktree`, `base` or `planFile`: all four are facts about a checkout,
  // and there is no checkout. A plan task's `planFile` is derived at promotion by
  // `planPath(repo, id)` and `GET /api/team/plans/:id` falls back to the same call, so a
  // pending planner reads back as "no plan written yet", which is true.
  const task = tasks.create({
    id: label,
    repo,
    kind,
    body,
    source: req.body?.source || 'chat',
    state: 'pending',
    model: req.body?.model ?? null,
    modelReason: modelReason || null,
    effort: req.body?.effort ?? null,
    effortReason: effortReason || null,
    tags: requested.tags,
  });

  // `event` names the machinery so the room can style this without reading the sentence —
  // the same rule the dispatch line's green follows, and the reason a reword can never
  // silently turn it off. This one is styled *quieter* than a plain system line: the two
  // coloured lines in the room mean "look at this", and this one means the opposite.
  room.post(repo, {
    from: 'panel', to: 'lead', kind: 'system', about: label, event: 'pending',
    text: `${kind === 'plan' ? 'Planner' : 'Task'} ${label} recorded as pending — nothing is running.`,
  });

  broadcastRoster();
  res.json({ ok: true, id: label, task });
});

/**
 * The tickets, with live state joined on — stored state is not the whole truth.
 *
 * Two additive query params, both for a narrow client polling this every few seconds:
 * `folder` (exact match on `t.repo`) and `brief=0` (omit `body`, the bulk of the payload —
 * measured at 434 KB of 502 KB across every team's tasks). Both absent must answer exactly
 * as before: the desktop calls this unfiltered every 3s and is not being changed.
 */
app.get('/api/team/tasks', async (req, res) => {
  const folder = String(req.query.folder || '').trim();
  const includeBrief = req.query.brief !== '0';
  const byTmux = new Map(registry.list().map((s) => [s.tmuxSession, s]).filter(([k]) => k));
  const rows = await Promise.all(
    tasks.list(folder || null).map(async (t) => {
      const live = t.tmuxSession ? byTmux.get(t.tmuxSession) : null;
      const { body, ...withoutBrief } = t;
      return {
        ...(includeBrief ? t : withoutBrief),
        // `status` is the roster's word for it, not `state` — verified against
        // /api/sessions, where a first draft of this join returned undefined.
        live: live
          ? {
              sessionId: live.id, status: live.status, model: live.model, needsYou: live.needsYou, stuck: watch.flags(t.id).stuck,
              // What a lead has already stacked on this worker, and whether an interrupt froze it.
              waiting: live.queued?.length || 0, queueFrozen: Boolean(live.queueFrozen),
            }
          : null,
        // Merged is not live: `done` says the PR landed on the Gitea box, this says
        // whether the code reached the checkout — and the process — in front of you.
        deploy: await deployed.status(t).catch(() => null),
      };
    }),
  );
  res.json({ tasks: rows });
});

/**
 * One task, with its `body` — so a brief modal can fetch the one it needs instead of
 * re-pulling every team's tasks. Mirrors `GET /api/team/plans/:id`. A different method
 * (`GET`, not `POST`) on the longer path below is safe alongside `PATCH /api/team/tasks/:id`
 * and `POST /api/team/tasks/:id/close` — express matches on method too.
 */
app.get('/api/team/tasks/:id', (req, res) => {
  const task = tasks.get(req.params.id);
  if (!task) return res.status(404).json({ error: `Unknown task: ${req.params.id}` });
  res.json({ task });
});

/**
 * A planner's output — the document itself, by task id.
 *
 * Read through an endpoint rather than handed to the lead as a path to `cat`, for the
 * reason the whole `foreman` surface exists: the lead's tools are the lead's hands, and a
 * lead that shells around the panel to find things is a lead nobody can audit. A plan
 * that has not been written yet is a 404 that says so, and names where it will be.
 *
 * `task.planFile` is recorded at dispatch time and can go stale — a state-dir or team-key
 * rename (moving the checkout, renaming the repo folder) leaves it naming a path that no
 * longer exists, while the file itself sits untouched at the computed `planPath`. So a
 * recorded path that fails to read falls back to the computed one before giving up; the
 * 404 then names both, so a genuine "not written yet" is told apart from a stale record.
 */
app.get('/api/team/plans/:id', async (req, res) => {
  const task = tasks.get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Unknown task.' });
  if (task.kind !== 'plan') {
    return res.status(400).json({ error: `${task.id} is a ${task.kind} task — it has no plan.` });
  }
  const computed = planPath(task.repo, task.id);
  const candidates = task.planFile && task.planFile !== computed ? [task.planFile, computed] : [computed];
  for (const file of candidates) {
    try {
      const text = await fsp.readFile(file, 'utf8');
      res.json({ ok: true, id: task.id, state: task.state, path: file, text });
      return;
    } catch {
      // Try the next candidate, if any.
    }
  }
  res.status(404).json({
    error: `No plan has been written yet — ${task.id} is ${task.state}.`,
    id: task.id, state: task.state, path: candidates[candidates.length - 1], triedPaths: candidates,
  });
});

/** The room: read since a cursor. View-only for humans, `room_read` for the lead. */
app.get('/api/team/room', (req, res) => {
  const repo = String(req.query.folder || '').trim();
  if (!repo) return res.status(400).json({ error: 'Which folder?' });
  // `slate` rides along so a fresh HTTP read knows where the room starts, the same answer
  // the socket's `room` frame carries. Read off `readTeam` rather than stored anywhere here:
  // the room store knows nothing about it and must not — it is a *view* of an append-only
  // log, and the log is untouched.
  res.json({ ...room.read(repo, { since: Number(req.query.since) || 0 }), slate: readTeam(repo)?.slate ?? null });
});

/** Post to the room — the lead and workers, via their foreman tools. */
app.post('/api/team/room', (req, res) => {
  const repo = String(req.body?.folder || '').trim();
  const from = String(req.body?.from || '').trim();
  if (!repo || !from) return res.status(400).json({ error: 'A room post needs a folder and a sender.' });
  const { folder, ...entry } = req.body;
  try {
    const posted = room.post(repo, entry);
    // A worker's escalation is exactly what the nudge exists for; the lead's own posts
    // are not — it wrote them, it knows.
    if (from !== 'lead') watch.nudgeLead(repo);
    res.json({ ok: true, entry: posted });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

/**
 * The room's slate — `clear` and `show all`, the two halves of one stored pointer.
 *
 * **Nothing is deleted, ever.** `room.jsonl` is append-only and neither of these writes a
 * byte to it beyond one more line; what moves is `team.slate`, a `seq` the panel draws
 * *from*. `show all` unsets it and the whole log is back. That is the maintainer's ruling
 * (2026-09-08) and it is the reason this is a pointer rather than a truncation: a room you
 * cleared last week is still the record of what happened last week.
 *
 * On disk rather than in the browser for the same ruling's other half — the panel is an
 * installed app on more than one device, and a slate cleared on one is cleared on all of
 * them. `localStorage` cannot answer that.
 *
 * `clear` writes the divider **first** and points the slate at its own `seq`, so the first
 * thing in the cleared room is the line saying it was cleared. Pressed again with a slate
 * already up, it simply writes a second divider and moves the pointer; the old one is
 * history and reappears, in its place, under `show all`.
 *
 * `from: 'panel'`, not `human`. The maintainer's ruling of 2026-09-08 (A) is that every
 * machinery line names `panel` as its author, and this is one: `roomPill` draws `e.from`
 * verbatim, so a `human` sender would put a pill reading `human` on the one tier that has
 * no such speaker. What a human did is in the sentence; who wrote the line is `panel`.
 */
app.post('/api/team/room/clear', (req, res) => {
  const repo = String(req.body?.folder || '').trim();
  if (!repo) return res.status(400).json({ error: 'Which folder?' });
  if (!readTeam(repo)) return res.status(404).json({ error: 'No team for this folder.' });
  const entry = room.post(repo, {
    from: 'panel', to: 'all', kind: 'system', event: 'clear',
    text: 'Room cleared — everything before this is behind “show all”.',
  });
  const slate = setSlate(repo, entry.seq);
  broadcastRoomSlate(repo, slate);
  res.json({ ok: true, slate });
});

app.post('/api/team/room/show-all', (req, res) => {
  const repo = String(req.body?.folder || '').trim();
  if (!repo) return res.status(400).json({ error: 'Which folder?' });
  if (!readTeam(repo)) return res.status(404).json({ error: 'No team for this folder.' });
  // No line for this one. `clear` leaves a divider because the room without it would start
  // mid-conversation with nothing saying why; putting the history back explains itself, and
  // a log line per press would be the panel narrating the reader's own scrolling.
  const slate = setSlate(repo, null);
  broadcastRoomSlate(repo, slate);
  res.json({ ok: true, slate });
});

/** Team config: the toggles and dispatch defaults. PATCH is the maintainer's — the popover. */
app.get('/api/team/config', async (req, res) => {
  const repo = String(req.query.folder || '').trim();
  if (!repo) return res.status(400).json({ error: 'Which folder?' });
  const team = readTeam(repo);
  if (!team) return res.status(404).json({ error: 'No team for this folder.' });
  // `setupResolved` is computed, never stored: the same answer dispatch will use, with
  // the reason the panel shows read-only. Detection is a readdir — cheap enough per GET.
  // `models` rides along so the panel's default-model picker offers exactly the list
  // dispatch will accept, from the one place it is defined — and `modelNames` beside it is
  // what each id is *called*, because `claude-opus-5-5` and `claude-opus-5` are one
  // character apart in a dropdown the maintainer is expected to answer correctly. The
  // names are served rather than spelled in the browser so there is still only one copy.
  // `efforts` is the same for the default-effort picker beside it; the levels are their own
  // names, so no map rides with them.
  //
  // `forgeResolved` and `baseResolved` are the same pattern and the same ruling (a control
  // the user cannot answer correctly should not be a control) — with one real difference
  // from `resolveSetup`, which is why this handler is now async: those two shell out to
  // git. It is cheap (`git remote get-url` and `symbolic-ref` read `.git/config`, no
  // network) but it is a process rather than a readdir, so both cache per repo. Neither is
  // ever stored, and PATCH refuses to write either.
  //
  // `projectMcpResolved` is the same pattern once more: the repo's own `.mcp.json` servers
  // and whether its own Claude Code settings approve each — computed per GET from three
  // small files, never stored. Names and verdicts only; an entry is a command line and
  // stays on this side.
  const [forgeResolved, baseResolved] = await Promise.all([resolveForge(repo), resolveBaseBranch(repo)]);
  res.json({
    ...team,
    models: WORKER_MODELS,
    modelNames: workerModelNames(team.defaultModel),
    efforts: WORKER_EFFORTS,
    setupResolved: resolveSetup(team.setup, repo),
    forgeResolved,
    baseResolved,
    projectMcpResolved: projectMcpCatalogue(repo, team.projectMcpServers),
  });
});

app.patch('/api/team/config', async (req, res) => {
  const repo = String(req.body?.folder || '').trim();
  if (!repo) return res.status(400).json({ error: 'Which folder?' });
  const team = readTeam(repo);
  if (!team) return res.status(404).json({ error: 'No team for this folder.' });

  const patch = req.body?.toggles || {};
  // mergePRs is a display of intent, not a capability — it stays refusable at every
  // endpoint regardless, and it is not flippable from here either.
  delete patch.mergePRs;
  if (patch.stuckAfterMinutes !== undefined) {
    const mins = Number(patch.stuckAfterMinutes);
    if (!Number.isFinite(mins) || mins < 1) {
      return res.status(400).json({ error: 'stuckAfterMinutes must be a number of minutes, at least 1.' });
    }
    patch.stuckAfterMinutes = mins;
  }
  // The two toggles that are type-checked rather than stored as sent. Every other boolean
  // here is read for truthiness by something that merely reports; these gate a merge and a
  // worker's start, and `"false"` — the string a form control hands you — is truthy.
  // Refusing a non-boolean costs a caller one fixed request; accepting one turns the toggle
  // on by accident.
  for (const key of ['leadDecidesMerges', LEAD_DISPATCHES]) {
    if (patch[key] !== undefined && typeof patch[key] !== 'boolean') {
      return res.status(400).json({ error: `${key} is true or false.` });
    }
  }
  const next = { ...team, toggles: { ...team.toggles, ...patch } };
  if (typeof req.body?.maxWorkers === 'number') next.maxWorkers = req.body.maxWorkers;
  // Panel chrome — whether the aside's SETTINGS block is folded away. Kept out of
  // `toggles` on purpose (those are the autonomy dials) and whitelisted key by key, so
  // this never becomes a general "write anything into team.json" channel.
  if (req.body?.ui && typeof req.body.ui === 'object') {
    next.ui = { ...team.ui };
    if (req.body.ui.settingsOpen !== undefined) next.ui.settingsOpen = Boolean(req.body.ui.settingsOpen);
  }
  if (req.body?.defaultModel !== undefined) {
    // The same validation dispatch applies — a default the dispatch would refuse must
    // never be storable. Passed as the *requested* model, so the refusal reads as
    // "unknown model" with the list, not as a complaint about a file nobody edited.
    try {
      next.defaultModel = resolveWorkerModel(req.body.defaultModel, null).model;
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  }
  // The default effort, validated exactly as a dispatch validates a requested one — a
  // default the dispatch would refuse must never be storable. No model is passed: a default
  // is a team's answer for every model, and the one kind that takes none is the dispatch's
  // business, not the picker's.
  if (req.body?.defaultEffort !== undefined) {
    try {
      next.defaultEffort = resolveWorkerEffort(req.body.defaultEffort, null).effort;
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  }
  // The bound on `leadDecidesMerges`, and the one new top-level key this endpoint writes.
  // Whitelisted by name like every other, and validated through the one function that
  // decides the list's shape (`normalizeReviewPaths`) — so what the panel stores and what
  // `mergeVerdict` matches against cannot be two different ideas of an entry. The refusal
  // carries the thrown message verbatim, because it names the entry that was wrong and a
  // 400 saying "invalid" would send the maintainer back to guess which line.
  if (req.body?.humanReviewPaths !== undefined) {
    try {
      next.humanReviewPaths = normalizeReviewPaths(req.body.humanReviewPaths);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  }
  // Which of the repo's own project MCP servers this team carries. Whitelisted by name like
  // every key here, and shaped by the one function that decides what a name may be
  // (`normalizeProjectMcpServers`) — which refuses `foreman` and both forge servers' names,
  // because an allow rule `mcp__<name>` on any of them would reach the panel's own tools.
  // Whether the repo declares and approves a name is the launch's question, not this one's:
  // the launch re-reads the repo every time and says which names it skipped.
  if (req.body?.projectMcpServers !== undefined) {
    try {
      next.projectMcpServers = normalizeProjectMcpServers(req.body.projectMcpServers);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  }
  // `setup` deliberately not writable — it is detected from the project's files
  // (setup-detect.js). A legacy value already in team.json is honoured; nothing new
  // writes one. If detection is wrong, that is a bug in detection, not a box to correct.
  //
  // `forge` and `base` are the same: detected per repo from the repo's own origin
  // (`forge.js`, `base-branch.js`), never stored and never patchable. A `forge` key in the
  // body is ignored exactly the way a `setup` key is — there is no whitelist entry for it
  // above, so it simply never reaches `next`, and this comment is what stops somebody
  // adding one later out of kindness.
  try {
    // Awaited, unlike the first version — a write that failed used to resolve as a 200
    // with config that never landed.
    await fsp.writeFile(path.join(teamDir(repo), 'team.json'), JSON.stringify(next, null, 2));
    // Same shape as the GET — the panel replaces its cached config with this wholesale,
    // and the model picker must not lose its option list on the first flip.
    const [forgeResolved, baseResolved] = await Promise.all([resolveForge(repo), resolveBaseBranch(repo)]);
    res.json({
      ...next,
      models: WORKER_MODELS,
      modelNames: workerModelNames(next.defaultModel),
      efforts: WORKER_EFFORTS,
      setupResolved: resolveSetup(next.setup, repo),
      forgeResolved,
      baseResolved,
      projectMcpResolved: projectMcpCatalogue(repo, next.projectMcpServers),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * A worker's own report — the only PATCH a worker holds, and it can only say `working`
 * or `review`. `review` posts the summary to the room and nudges the lead: this is how
 * "done" travels.
 */
app.patch('/api/team/tasks/:id', async (req, res) => {
  const task = tasks.get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Unknown task.' });

  // The lead's one write: the PR it just opened. Kept apart from the worker's report —
  // a PATCH carries either a state (worker) or a pr (lead), never a free-for-all.
  if (req.body?.pr !== undefined && req.body?.state === undefined) {
    const pr = String(req.body.pr || '').trim();
    if (!/^https?:\/\//.test(pr)) return res.status(400).json({ error: 'A PR is recorded by its URL.' });
    tasks.update(task.id, { pr });
    // Machinery, not speech: the lead did it, the panel is recording it, and it renders
    // as an inline log line like every other state change in the room. `event: 'pr'` is
    // what gives it its keyword — `about` is the task id and every task-scoped line carries
    // one, so it can tell this apart from nothing.
    room.post(task.repo, {
      from: 'panel', to: 'lead', kind: 'system', about: task.id, event: 'pr',
      text: `PR opened for ${task.id}: ${pr}`,
    });
    broadcastRoster();
    return res.json({ ok: true, task: tasks.get(task.id) });
  }

  const state = String(req.body?.state || '');
  if (state !== 'working' && state !== 'review') {
    return res.status(400).json({ error: 'A worker may only report "working" or "review".' });
  }
  const summary = String(req.body?.summary || '').trim();
  tasks.update(task.id, { state });

  // A planner's deliverable is a file, not a branch, so "did it actually land" is a
  // different question here — and worth asking, because a planner that reports without
  // writing anything looks exactly like one that succeeded.
  const planFile = task.kind === 'plan' ? (task.planFile || planPath(task.repo, task.id)) : null;
  const planWritten = planFile ? await fsp.access(planFile).then(() => true, () => false) : false;

  // The summary is the *worker's* words — it goes in as the worker, so the room draws it
  // as that worker speaking rather than as a panel line about it. Only the fact that this
  // is the done report travels as data (`report`), which the card renders under the
  // bubble and the lead reads straight out of `room_read`.
  try {
    room.post(task.repo, {
      from: task.id, to: 'lead', kind: 'status', about: task.id,
      text: summary || (state === 'review' ? 'Done — no summary given.' : 'Working.'),
      // `plan` rides the same `...rest` as `report` and `branch`: the lead reads the
      // path straight out of `room_read` and fetches the document with `plan_read`.
      // The room stays a log — a plan is a page long and belongs behind a tool call.
      ...(state === 'review'
        ? { report: 'review', branch: task.branch, ...(planWritten ? { plan: planFile } : {}) }
        : {}),
    });
    // Only on the bad path, which is why it is not noise: a planner that reported
    // without writing its plan is a failure nobody else would notice.
    if (state === 'review' && planFile && !planWritten) {
      room.post(task.repo, {
        from: 'panel', to: 'lead', kind: 'system', about: task.id, alert: true,
        text: `${task.id} reported done but wrote no plan at ${planFile}.`,
      });
    }
  } catch {
    /* a room post must never fail a worker's own report */
  }
  watch.nudgeLead(task.repo);

  // The branch tip, recorded while the branch still exists — after the merge and the
  // worktree sweep it is gone from this checkout, and with it any way to ask whether the
  // work in front of the maintainer is running. Off the response path: git must not slow a
  // report.
  if (state === 'review' && task.branch && task.kind !== 'plan') {
    // The base is the task's own, or the repo's detected default — never a hardcoded
    // `main`, which was wrong on every repo that calls its default branch anything else.
    Promise.resolve(task.base || resolveBaseBranch(task.repo).then((b) => b.branch))
      .then((base) => branchFacts(task.repo, { branch: task.branch, base }))
      .then((facts) => facts && tasks.update(task.id, facts))
      .catch(() => {});
  }

  broadcastRoster();
  res.json({ ok: true, task: tasks.get(task.id) });
});

/**
 * Change a task's tag — the lead's `task_set_tags`, and the menu on a task row.
 *
 * A route of its own rather than a third shape on the PATCH above, which a worker holds and
 * which carries a state or a pr and never a free-for-all. Any state may be retagged, `done`
 * included, because the tag describes the record for its whole life; `setTags` leaves
 * `updatedAt` alone so the row does not jump under the cursor that just changed it. No room
 * line: the row already shows the tag, and the room is a log a human scans.
 *
 * `folder` is optional and checked when given, worded as the dispatch words it — a lead
 * passes its own repo, so a task id that belongs to another team is refused, not retagged.
 * Not an exposure key: a LAN peer can already drop a task, and may retag one.
 */
app.post('/api/team/tasks/:id/tags', (req, res) => {
  const task = tasks.get(req.params.id);
  if (!task) return res.status(404).json({ error: `Unknown task: ${req.params.id}` });
  const askedFolder = String(req.body?.folder || '').trim();
  if (askedFolder && askedFolder !== task.repo) {
    return res.status(400).json({ error: `${task.id} belongs to ${task.repo}, not ${askedFolder}.` });
  }
  // Strict, unlike the two routes that record a task: absent is a refusal here, because
  // setting a tag is the whole of this request.
  const parsed = parseTags(req.body?.tags);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  tasks.setTags(task.id, parsed.tags);
  broadcastRoster();
  res.json({ ok: true, task: tasks.get(task.id) });
});

/**
 * The gate in front of `outcome: "done"`. Returns `{ok: true}` when the close may proceed,
 * or `{ok: false, error}` with a message naming what to do about it.
 *
 * Written as a refusal rather than a warning on purpose: the close force-deletes the
 * branch, so "are you sure?" from a machine that already knows the answer is worse than
 * a no. And the way out is never hidden — the message names `abandon`, which is the word
 * for deliberately discarding work.
 */
async function mergedIntoBase(task) {
  const base = task.base || (await resolveBaseBranch(task.repo)).branch;
  const bare = bareBase(base) || 'main';
  const verdict = await mergedInto(task.repo, { branch: task.branch, base });
  if (verdict.gone || verdict.merged) return { ok: true, base: bare };
  return {
    ok: false,
    base: bare,
    error:
      `${task.branch} is not merged into ${bare} — checked origin/${bare} and ${bare}. ` +
      `Closing as done removes the worktree and force-deletes the branch, so this is refused. ` +
      `Merge it first (the PR, or \`git merge --no-ff ${task.branch}\` locally), then close it — ` +
      `or close with outcome "abandon" to discard the branch deliberately.`,
  };
}

/*
 * What the "done" line says about who decided this merge — one clause, on a self-merge
 * team only, and never a refusal.
 *
 * A second refusal on close would be the obvious move and is the wrong one: it would catch
 * merges the *maintainer* ordered on a team that also lets the lead decide, which breaks
 * the one thing this feature promised not to touch. So this is a visible non-event
 * instead, the same trade the trigger endpoint makes — a `done` task with no decision
 * recorded says so, in the line the maintainer already reads, and they can go and look.
 *
 * The comparison is against **the head that merged** (re-read a few lines above, because
 * review fixes commit after the review), not merely against "there is a selfMerge". A
 * verdict is bound to the commit it was taken on, so a check on commit A followed by a
 * push and a merge of commit B is exactly the case worth surfacing — and it surfaces as
 * "no merge decision recorded", which understates it slightly and errs towards being
 * looked at, which is the safe direction for this particular sentence.
 *
 * On a team with the toggle off this returns `''`, so the line is the one it has always
 * been — the same "byte-identical by default" rule the brief follows.
 */
function selfMergeClause(repo, task) {
  let team = null;
  try {
    team = readTeam(repo);
  } catch {
    /* no team, no toggle, no clause — a close must never fail over a sentence */
  }
  if (!team?.toggles?.leadDecidesMerges) return '';
  const decision = task?.selfMerge;
  const head = task?.head || null;
  if (decision?.allowed && head && decision.head === head) {
    return ` — merged on the lead's own judgment (checked ${new Date(decision.at).toLocaleString()}).`;
  }
  return ' — no merge decision recorded for this task.';
}

/**
 * The close line's last clause, when ending the session stopped background work — the box's
 * own list, verbatim, so what the close ended is on the record rather than silent. `''`
 * otherwise, so a close with nothing running reads exactly as it always has.
 *
 * @param {string[]} stopped
 */
function stoppedClause(stopped) {
  return stopped.length ? ` Its session had background work running, stopped on exit: ${stopped.join('; ')}.` : '';
}

/**
 * Abandon a task: end its session (same guards as the bin — never type into a box),
 * remove its worktree and branch, mark it. A `failed` task keeps its worktree as
 * evidence unless the request insists.
 *
 * **Nothing is swept until the session is gone.** The order is: every refusal that needs
 * no keystroke (the merged gate), then `/exit` and a wait for the tmux *name* to leave
 * (`exitAndWait`), and only then the record, the worktree, the branch and the room line. A
 * session that will not go is a 409 that has changed nothing — task state, worktree and
 * branch all stay — because the alternative, found live, is a session left running in a
 * deleted folder with no task to show it under, announced as cleaned up.
 */
app.post('/api/team/tasks/:id/close', async (req, res) => {
  const task = tasks.get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Unknown task.' });

  // A pending task never ran: no session, no worktree, nothing to sweep. The rest of this
  // handler would mostly no-op its way past that — but it would still announce a worktree
  // removal that never happened, and `outcome: 'done'` would call a never-started idea
  // "merged and cleaned up". Both are the panel lying about disk, guarded here rather than
  // trusted to fall through.
  if (task.state === 'pending') {
    if (req.body?.outcome === 'done') {
      return res.status(400).json({ error: `${task.id} never started — it cannot be done.` });
    }
    tasks.update(task.id, { state: 'abandoned' });
    room.post(task.repo, {
      from: 'panel', to: 'lead', kind: 'system', about: task.id,
      text: `Pending task ${task.id} dropped before it started.`,
    });
    broadcastRoster();
    return res.json({ ok: true, task: tasks.get(task.id) });
  }

  // `done` is earned, not default: it records that the work was merged, and the lead's
  // brief requires the PR verified merged before asking for it. Everything else is an
  // abandonment, and a failed task keeps its evidence either way unless told otherwise.
  // Read once, here: the exit below can take seconds, and the crash sweep may mark a task
  // `failed` the moment its session leaves — which is this close working, not a crash.
  const failed = task.state === 'failed';
  const done = req.body?.outcome === 'done' && !failed;
  const keepWorktree = failed && !req.body?.removeWorktree;

  /*
   * **`done` is checked, not trusted.** Closing as done force-deletes the branch
   * (`git branch -D` in `removeWorktree`), and for the whole life of this feature the only
   * thing between that and a worker's unmerged commits was a sentence in the lead's brief.
   * With no forge there is nothing to verify against at all — "done" means "I merged it
   * locally", and nobody was checking.
   *
   * So: the branch must already be an ancestor of the base. Both spellings, because the
   * two paths land the merge in different places — a forge merges on the box and this
   * checkout's local branch lags it, while a no-forge merge is local and there is no
   * remote at all. Fetch first (short timeout, failure ignored) so a lead that merged on
   * the forge and has not pulled yet is not refused for a stale ref.
   *
   * Three deliberate exemptions. A planner's branch carries no commits, so there is
   * nothing to protect. A task whose branch is already gone has nothing to force-delete.
   * And `abandon` is untouched — discarding a branch is exactly what that word means.
   */
  if (done && task.branch && task.kind !== 'plan') {
    // Fail **closed**: a guard in front of a force delete that lets the close through
    // when it could not check is not a guard. `abandon` is always available and says what
    // it means, so nobody is stuck.
    const verdict = await mergedIntoBase(task).catch((err) => ({
      ok: false,
      error: `Could not check whether ${task.branch} is merged (${err.message}) — refusing, since closing as done force-deletes it. Close with outcome "abandon" if you meant to discard it.`,
    }));
    if (!verdict.ok) {
      return res.status(409).json({ error: verdict.error, branch: task.branch, base: verdict.base });
    }
  }

  /*
   * End the session, and know it ended. The gate above runs first, so a refused close has
   * not touched the worker either.
   *
   * `/exit` with background work running raises "Background work is running" instead of
   * exiting, and `exitAndWait` answers it with `Exit and stop tasks` — the lead's call, in
   * the team's decisions, which the maintainer may reverse: this close is already the order
   * to end the session and delete its folder, `Move to background` would leave work running
   * in that folder, and `Stay` is the orphan. What it stopped is named in the room line.
   */
  const session = task.tmuxSession
    ? registry.list().find((s) => s.tmuxSession === task.tmuxSession)
    : null;
  let stopped = [];
  if (session?.paneId) {
    // Every way a pane can be holding something (`heldBy`): a box that was up before this
    // close is somebody else's, and is never answered here.
    const held = heldBy(await readPaneState(session.paneId));
    if (held) {
      return res.status(409).json({
        error: `The worker was not closed: ${held}. Answer or interrupt it first — nothing was changed.`,
      });
    }
    const exit = await exitAndWait(
      { paneId: session.paneId, name: session.tmuxSession },
      { sendText, sendKeys, capturePane: (paneId) => capturePane(paneId, 40), readPaneState, liveSessionNames },
    ).catch((err) => ({ gone: false, stopped: [], why: `/exit was refused (${err.message})` }));
    if (!exit.gone) {
      const error =
        `${task.id} was not closed: its session ${session.tmuxSession} ${exit.why}. ` +
        `Nothing was changed — the task is still ${task.state}, and its worktree and branch are still there.`;
      room.post(task.repo, { from: 'panel', to: 'lead', kind: 'system', about: task.id, alert: true, text: error });
      await registry.refresh().catch(() => {});
      broadcastRoster();
      return res.status(409).json({ error, stopped: exit.stopped });
    }
    stopped = exit.stopped;
  }

  // Last chance to read the branch: the sweep below deletes it. Re-read even when the
  // review report already recorded a tip, because review fixes commit after it — the tip
  // that matters is the one that got merged.
  // A planner's branch has no commits on it, so there is nothing to record and an empty
  // three-dot diff would read as "nothing to restart for" — skip it entirely.
  if (done && task.branch && task.kind !== 'plan') {
    const closeBase = task.base || (await resolveBaseBranch(task.repo)).branch;
    const facts = await branchFacts(task.repo, { branch: task.branch, base: closeBase }).catch(() => null);
    // …but keep the review-time file list if the merge already happened: a three-dot
    // diff against a main that now *contains* the branch is empty, and an empty change
    // list reads as "nothing to restart for".
    if (facts) {
      tasks.update(task.id, {
        head: facts.head,
        changed: facts.changed?.length ? facts.changed : task.changed,
      });
    }
  }

  if (!keepWorktree && task.worktree) {
    // Reported, not swallowed. `removeWorktree` no longer eats the `branch -D` failure,
    // and with the gate above in front of it a failure here means the branch is still on
    // disk after the panel said it swept it — which is a room line, not a silence.
    const swept = await removeWorktree({ repo: task.repo, dir: task.worktree, branch: task.branch, force: true }).catch(
      (err) => ({ branchRemoved: false, error: err.message }),
    );
    if (task.branch && swept && !swept.branchRemoved) {
      room.post(task.repo, {
        from: 'panel', to: 'lead', kind: 'system', about: task.id, alert: true,
        text: `${task.id}: the worktree is gone but ${task.branch} is still here — ${swept.error || 'git said no'}.`,
      });
    }
    // The folder is off disk; its filing is dead weight, and the team's group is litter
    // once the last one goes. A `failed` task keeping its worktree keeps its shelf too —
    // there is still something there to go and look at.
    groups.retireWorktree(task.worktree);
  }
  tasks.update(task.id, { state: failed ? 'failed' : done ? 'done' : 'abandoned' });
  // One `event` for every way this line can read. It names what the *panel* did — the task
  // was closed — and never the outcome, which is `done`, `abandoned` or `failed` and is
  // already in the sentence for a human. Splitting it into three keywords would put the
  // outcome in two places, and the room's keyword is a category, not a verdict.
  room.post(task.repo, {
    from: 'panel', to: 'lead', kind: 'system', about: task.id, event: 'closed',
    text: (done
      ? task.kind === 'plan'
        // Worth saying out loud: closing a plan task removes its worktree and branch and
        // leaves the plan itself alone — it lives in the team folder, not the checkout.
        ? `Plan task ${task.id} is done; the plan stays at ${task.planFile || planPath(task.repo, task.id)}.`
        : `Task ${task.id} is done — merged and cleaned up.${task.pr ? ` (${task.pr})` : ''}${selfMergeClause(task.repo, tasks.get(task.id))}`
      : `Task ${task.id} closed (${tasks.get(task.id).state}); worktree ${keepWorktree ? 'kept' : 'removed'}.`) +
      stoppedClause(stopped),
  });
  await registry.refresh().catch(() => {});
  broadcastRoster();
  res.json({ ok: true, task: tasks.get(task.id), worktreeKept: keepWorktree, stopped });
});

/* ------------------------------------------------------------ trigger --- */

/*
 * `POST /api/trigger` — a webhook puts one pre-authorized sentence into one team's lead.
 *
 * The whole feature is a machine doing the typing the maintainer would otherwise do: the
 * frontend service files a feedback issue, `review feedback issue 66` arrives here, and it
 * lands in that team's lead — which already has standing permission, written in its own
 * `decisions.md`, to run its playbook without asking. Nothing wider than that. One
 * sentence, into one session that is already running, chosen by folder.
 *
 * Every answer is a refusal until proven otherwise, and each refusal is a different status
 * because the caller can act on the difference:
 *
 *   503  the feature is off — no `FOREMAN_TRIGGER_TOKEN` at boot
 *   401  no credential, or the wrong one
 *   400  no `folder`, or one that is not an absolute path
 *   404  no team for that folder
 *   403  the phrase is not on this team's allow-list
 *   409  the identical phrase already went through inside the dedupe window
 *   409  no lead is running for that folder — and nothing is launched to fix that
 *   503  the lead's queue is full (MAX_PER_PANE): try later, something is looping
 *   200  typed, or queued for when the lead can hear it, or — the lead is asleep — held
 *        for it until the maintainer wakes it (`held: true`; nothing is woken by this)
 *
 * Two things it deliberately does not do. It does not decide for itself whether the lead
 * can hear it: `sendOrQueue` claims the pane and re-reads it live, because the roster is
 * up to a poll stale and an endpoint that checked `status === 'idle'` and then typed is
 * the exact bug the lock exists to prevent. And it never launches a lead — a fresh one has
 * not read `decisions.md`, so it would stop to ask for permission it already has, at 3am,
 * into a room nobody is reading. A 409 with a room line is a *visible* non-event, and that
 * is the better failure.
 *
 * Note that this route sits on the main app like every other one. It was planned as a
 * separate one-route listener so the panel could stay on loopback; that is no longer the
 * design, because the maintainer ruled (2026-08-27) that the panel is reachable from their
 * LAN and gets no authentication at all. The token here answers a different question from
 * "who may reach the panel": it is what stops arbitrary text being typed into a session
 * that dispatches workers on their behalf.
 */

/**
 * Is this request carrying the token? Constant-time, and it never throws on a header it
 * cannot parse.
 *
 * `timingSafeEqual` throws on unequal lengths, so the length check has to come first —
 * that leaks the token's length and nothing else, which is the usual trade. A plain `===`
 * leaks the token itself a byte at a time, and it costs three lines not to.
 */
function triggerAuthorized(req) {
  const m = /^Bearer\s+(\S+)$/.exec(String(req.get('authorization') || '').trim());
  if (!m) return false;
  const given = Buffer.from(m[1], 'utf8');
  const want = Buffer.from(TRIGGER_TOKEN, 'utf8');
  if (given.length !== want.length) return false;
  return crypto.timingSafeEqual(given, want);
}

/**
 * Phrases already accepted: `teamKey + ' ' + text` -> the ms it was accepted at.
 *
 * In memory on purpose — a panel restart clearing this is the behaviour we want, not a
 * bug. What it guards is a webhook retrying after a timeout, and by the time the panel has
 * restarted the message it would re-send is long gone. It is **not** a rate limit: a rate
 * limit answers this badly, letting a *second* issue through while blocking the retry.
 */
const triggerSeen = new Map();

/** The caller as the room should name it. Express with no `trust proxy` reports the
 *  socket's own address, which is the honest answer: whoever actually connected. */
const triggerSource = (req) => req.ip || req.socket?.remoteAddress || 'unknown';

/**
 * What a phrase looks like in a room line — collapsed to one line and clamped.
 *
 * The refusal line quotes text this endpoint never matched, and `room.jsonl` is append-only
 * and is the maintainer's scan surface. `matchTrigger` refuses anything over the cap
 * without looking at it, so without this an authenticated caller could append a megabyte
 * per request. Sliced before the collapse, so the regex never sees the long string either.
 */
function forRoom(text) {
  const raw = String(text);
  const clipped = raw.slice(0, MAX_TRIGGER_TEXT).replace(/\s+/g, ' ').trim();
  return raw.length > MAX_TRIGGER_TEXT ? `${clipped}…` : clipped;
}

app.post('/api/trigger', async (req, res) => {
  if (!TRIGGER_TOKEN) {
    return res.status(503).json({ error: 'Triggers are off — no FOREMAN_TRIGGER_TOKEN was set at boot.' });
  }
  if (!triggerAuthorized(req)) {
    // stderr and nowhere else. A refused credential must not reach the room: anyone who
    // can reach the port and guess a folder path could otherwise flood a team's
    // append-only log. A refused *phrase* is different — that caller has already proved it
    // holds the secret, and that line is exactly the one the maintainer wants to see.
    console.error(`[trigger] refused an unauthenticated request from ${triggerSource(req)}`);
    return res.status(401).json({ error: 'Unauthorized.' });
  }

  const folder = String(req.body?.folder || '').trim();
  const text = String(req.body?.text ?? '');
  // Relative would resolve against this process's cwd, which is a different folder that
  // could happen to be right — an accident, not an answer.
  if (!folder || !path.isAbsolute(folder)) {
    return res.status(400).json({ error: "A trigger needs `folder`, the repo's absolute path." });
  }
  const repo = path.resolve(folder);
  const team = readTeam(repo);
  if (!team) return res.status(404).json({ error: 'No team for this folder.' });

  const ip = triggerSource(req);
  const id = matchTrigger(text, team.triggers);
  if (!id) {
    room.post(repo, {
      from: 'panel', to: 'lead', kind: 'system', event: 'trigger', alert: true,
      text: `Trigger refused from ${ip}: "${forRoom(text)}" is not on this team's allow-list.`,
    });
    return res.status(403).json({ error: 'That phrase is not a trigger for this team.' });
  }

  const phrase = text.trim();
  const key = `${teamKey(repo)} ${phrase}`;
  const now = Date.now();
  for (const [k, at] of triggerSeen) if (now - at > TRIGGER_DEDUPE_MS) triggerSeen.delete(k);
  const last = triggerSeen.get(key);
  if (last !== undefined) {
    // No room line. This is the retry being absorbed, which is the feature working; the
    // line for the original is already there, carrying the timestamp that matters.
    return res.status(409).json({
      error: 'That exact phrase already went through — treating this as a retry.',
      trigger: id, duplicate: true, secondsAgo: Math.round((now - last) / 1000),
    });
  }
  // Stamped here — the moment the allow-list said yes, and *before* we know whether there
  // is a lead to take it. Stamping after the lead was found would read more like
  // "accepted", but a webhook retries on any non-2xx, so a folder with no lead would take
  // one alert line per retry forever, into an append-only file that is the maintainer's scan
  // surface. One line per phrase per window is the point. The only stamp that comes back
  // off is the one below, where the send itself failed and we told the caller to try
  // later.
  triggerSeen.set(key, now);

  const lead = findLead(registry.list(), repo);
  // A sleeping lead is not "no lead": the phrase is held for it and waits for a wake, which
  // is the maintainer's press and never this endpoint's — a trigger still launches nothing.
  const sleeper = lead ? null : hibernation.leadFor(repo);
  if (!lead && !sleeper) {
    room.post(repo, {
      from: 'panel', to: 'lead', kind: 'system', event: 'trigger', alert: true,
      text: `Trigger "${id}" from ${ip} could not be delivered: no lead is running in ${repo}. Nothing was launched.`,
    });
    return res.status(409).json({ error: 'No lead is running for this folder.', trigger: id });
  }

  // Announced at arrival, not at delivery, and that is the whole reason this line exists.
  // `queue.fail` backs off and retries forever, so a trigger that lands while the lead is
  // holding a permission box delivers whenever that box is answered — six hours later, if
  // that is when someone answers it. This timestamp is the only record that there was a
  // gap at all.
  //
  // Hence "handed to", not "delivered to". Posting at arrival means the outcome is not
  // known yet, and on a full queue this line is immediately followed by one saying the
  // message never arrived — benched, and two adjacent lines contradicting each other on the
  // maintainer's scan surface is worse than the vaguer verb. "Handed to" is true of all
  // three endings: typed, queued for hours, or refused by the line below.
  room.post(repo, {
    from: 'panel', to: 'lead', kind: 'system', event: 'trigger',
    text: `Trigger "${id}" from ${ip}: "${forRoom(phrase)}" — handed to the lead${sleeper ? ', which is asleep' : ''}.`,
  });

  try {
    const { queued, held } = await sendOrHold(lead || sleeper, phrase);
    res.json({ ok: true, trigger: id, sessionId: lead?.id ?? sleeper.sessionId, delivered: !queued && !held, queued, held });
  } catch (err) {
    // A full queue is `sendOrQueue`'s 409, which is right for the panel's own send box —
    // whoever pressed the button can see the twenty messages waiting. A webhook cannot,
    // and "try later" is what it needs to hear, so it becomes a 503 here. The stamp comes
    // back off with it: we just told the caller to retry, and a dedupe hit on that retry
    // would contradict the status we sent.
    triggerSeen.delete(key);
    room.post(repo, {
      from: 'panel', to: 'lead', kind: 'system', event: 'trigger', alert: true,
      text: `Trigger "${id}" from ${ip} did not reach the lead: ${err.message}`,
    });
    res.status(err.status === 409 ? 503 : err.status || 500).json({ error: err.message, trigger: id });
  }
});

/* -------------------------------------------------------- merge queue --- */

/*
 * `GET /api/team/merge` and `POST /api/team/merge` — the PRs waiting on the maintainer, and
 * the button that asks their lead to merge one.
 *
 * These mirror `/api/trigger` above deliberately, because they are the same move: one
 * sentence, into one lead that is already running, chosen by folder, with the panel never
 * doing the thing itself. What the webhook does for a pre-authorized phrase, the button
 * does for the maintainer's own press — and their press *is* their explicit per-PR word
 * (decisions.md, 2026-08-30), which is the one thing the merge rule has always required.
 *
 * What is deliberately absent, and is not an oversight:
 *
 *   - **No token.** `/api/trigger` has one because a webhook is a machine on the network
 *     typing into a session that dispatches workers. This is the panel's own UI, on a
 *     panel the maintainer ruled (2026-08-27, restated 2026-08-30) is reachable from their LAN with
 *     no authentication in front of it and no plan for any. Adding one here would be a
 *     guard written quietly against a decision taken out loud.
 *   - **No merging.** No Gitea call, no `task_close`, no pull, no restart. Every one of
 *     those is the lead's, is already implemented, and is already ruled on; repeating any
 *     of them here — even in the sentence — is how a second source of truth starts.
 *   - **No launching.** No lead running is a 409 and a room line, exactly as the trigger
 *     ruling settled (2026-08-27): a fresh lead has not read `decisions.md`, and a
 *     visible non-event is the better failure.
 *
 * The refusals, and each is a status the caller can act on:
 *
 *   400  no `folder`, or one that is not absolute; no `tasks`; no `expect`
 *   404  a task id nobody has heard of
 *   409  a task that is no longer in `review`, or whose PR moved under the click
 *   409  a task with no PR yet — there is nothing to merge
 *   409  a batch that does not compose (never a single press — plan §1)
 *   409  the same task again inside the window, or one that already merged
 *   409  no lead is running — and nothing is launched to fix that
 *   503  the lead's queue is full
 *   200  typed, or queued for when the lead can hear it, or — the lead is asleep — held
 *        for it until the maintainer wakes it (`held: true`; nothing is woken by this)
 */

/**
 * Merge lines already sent: `${teamKey} ${taskId}` -> the ms it went.
 *
 * In memory, cleared by a restart, on purpose — the same idiom and the same reasoning as
 * `triggerSeen`. What it guards is the window between the press and the lead's
 * `task_close`, where the row is still on screen and a second press would ask for the same
 * merge twice; a panel restart is long past that. It is stamped only on a **successful**
 * send, which is where it differs from the trigger's: a webhook retries and must be
 * absorbed, but a human whose press was refused for want of a lead should be able to start
 * one and press again.
 */
const mergeSeen = new Map();

/** Ids sent for this team inside the window, pruned as we go. */
function sentFor(repo, now = Date.now()) {
  const prefix = `${teamKey(repo)} `;
  const ids = new Set();
  for (const [k, at] of mergeSeen) {
    if (now - at > TRIGGER_DEDUPE_MS) mergeSeen.delete(k);
    else if (k.startsWith(prefix)) ids.add(k.slice(prefix.length));
  }
  return ids;
}

/** The lead as the block needs it: enough to say whether there is one, and nothing more. */
const leadRow = (lead) =>
  lead
    ? {
        id: lead.id,
        tmuxSession: lead.tmuxSession,
        status: lead.status,
        // How many messages are waiting, not what they say: the block only needs to tell
        // the maintainer their press will land behind something, and the queue's contents
        // are another screen's business.
        queued: Array.isArray(lead.queued) ? lead.queued.length : 0,
      }
    : null;

app.get('/api/team/merge', async (req, res) => {
  const folder = String(req.query.folder || '').trim();
  // Relative would resolve against this process's cwd, which is a different folder that
  // could happen to be right — an accident, not an answer.
  if (!folder || !path.isAbsolute(folder)) {
    return res.status(400).json({ error: "The merge queue needs `folder`, the repo's absolute path." });
  }
  const repo = path.resolve(folder);
  try {
    // The forge decides whether there is a queue at all: with none, there are no PRs to
    // wait on and the block is removed rather than filled with rows that can never be
    // pressed. `forge` rides along so the client can say which, without a second call.
    const [forge, baseInfo] = await Promise.all([resolveForge(repo), resolveBaseBranch(repo)]);
    const { rows, batch } = await collectQueue({
      tasks: tasks.list(),
      repo,
      sent: sentFor(repo),
      forge: forge.forge,
      base: baseInfo.branch,
    });
    res.json({ lead: leadRow(findLead(registry.list(), repo)), rows, batch, forge: forge.reading });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/team/merge', async (req, res) => {
  const folder = String(req.body?.folder || '').trim();
  if (!folder || !path.isAbsolute(folder)) {
    return res.status(400).json({ error: "A merge needs `folder`, the repo's absolute path." });
  }
  const repo = path.resolve(folder);

  const wanted = Array.isArray(req.body?.tasks) ? req.body.tasks.map((id) => String(id || '').trim()).filter(Boolean) : [];
  if (!wanted.length) return res.status(400).json({ error: 'A merge names the tasks it is for.' });
  if (new Set(wanted).size !== wanted.length) {
    return res.status(400).json({ error: 'The same task is named twice.' });
  }

  /*
   * `expect` is required, not optional.
   *
   * It is what catches a PR that moved under the click — the row was drawn from a poll up
   * to three seconds old, and the record behind it can have been re-PR'd since. Optional
   * safety is not safety: a client that forgot the field would merge blind and nothing
   * would say so. It has to name exactly the same tasks, so "I checked the ones I meant"
   * is structural rather than a promise.
   */
  const expect = Array.isArray(req.body?.expect) ? req.body.expect : null;
  if (!expect || expect.length !== wanted.length) {
    return res.status(400).json({
      error: 'A merge needs `expect`: one {id, pr} per task, the PR the row was showing when it was pressed.',
    });
  }
  const expected = new Map(expect.map((e) => [String(e?.id || '').trim(), e?.pr == null ? null : String(e.pr)]));
  if (wanted.some((id) => !expected.has(id))) {
    return res.status(400).json({ error: '`expect` must name exactly the tasks being merged.' });
  }

  const rowsWanted = [];
  for (const id of wanted) {
    const task = tasks.get(id);
    if (!task) return res.status(404).json({ error: `Unknown task: ${id}` });
    if (path.resolve(task.repo || '') !== repo) {
      return res.status(409).json({ error: `${id} is not a task in this folder.` });
    }
    if (task.state !== 'review') {
      // Not a 400: nothing about the request was malformed. The row was true when it was
      // drawn and the task has moved since, which is the caller's cue to re-read.
      return res.status(409).json({ error: `${id} is ${task.state}, not in review — the row is out of date.`, stale: true });
    }
    if ((task.pr || null) !== expected.get(id)) {
      return res.status(409).json({
        error: `${id}'s PR changed under the click — the row said ${expected.get(id) || 'no PR'} and the record says ${task.pr || 'no PR'}.`,
        stale: true,
      });
    }
    /*
     * A planner is refused **by kind**, and ahead of the PR check on purpose.
     *
     * A plan is read and approved in conversation, not merged, and it never gets a PR —
     * so the check below would already refuse it. That is the accident, not the rule.
     * The row exists so the block's count agrees with the rail's amber `N in review`
     * (ruled 2026-08-30), and a row that exists is a row a client can name in a request;
     * whether it can be merged must be the server's answer and not a habit of items 2 and
     * 3 leaving it out. Same reason the sentence is composed here and the trust gate is
     * refused here.
     */
    if (task.kind === 'plan') {
      return res.status(409).json({ error: `${id} is a plan — it is read and approved, not merged.` });
    }
    if (!task.pr) return res.status(409).json({ error: `${id} has no PR yet — there is nothing to merge.` });
    rowsWanted.push(task);
  }

  const now = Date.now();
  const sent = sentFor(repo, now);
  let queue;
  try {
    const [forge, baseInfo] = await Promise.all([resolveForge(repo), resolveBaseBranch(repo)]);
    // Same answer the GET gives, so a press cannot succeed against a queue the panel
    // would not have drawn: with no forge there are no rows, and every id is "stale".
    queue = await collectQueue({ tasks: tasks.list(), repo, sent, forge: forge.forge, base: baseInfo.branch });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
  const byId = new Map(queue.rows.map((r) => [r.id, r]));
  const rows = wanted.map((id) => byId.get(id)).filter(Boolean);
  if (rows.length !== wanted.length) {
    return res.status(409).json({ error: 'The queue moved under the click — re-read it.', stale: true });
  }

  for (const row of rows) {
    if (row.state === 'merged') {
      return res.status(409).json({ error: `${row.id} has already merged and is waiting to be closed.`, stale: true });
    }
    if (row.state === 'sent') {
      // The second press. No room line: the line for the first one is already there,
      // carrying the timestamp that matters.
      return res.status(409).json({
        error: `A merge line for ${row.id} already went to the lead — it is still working on it.`,
        duplicate: true,
        secondsAgo: Math.round((now - (mergeSeen.get(`${teamKey(repo)} ${row.id}`) ?? now)) / 1000),
      });
    }
  }

  /*
   * The rule the whole design turns on: a **batch** press is refused when the batch does
   * not compose; an **individual** press is never refused, only annotated. One press
   * standing for several decisions is the thing the maintainer cannot evaluate, so the panel
   * withholds it — and it withholds it *here*, on the server, so the refusal is a property
   * of the panel and not a habit of a browser. That is the trust-gate move.
   */
  if (rows.length > 1) {
    const batch = composition(rows);
    if (!batch.allowed) {
      return res.status(409).json({
        error: batch.why || 'These PRs cannot be merged as one press.',
        batch: false,
        tasks: rows.map((r) => r.id),
      });
    }
  }

  const lead = findLead(registry.list(), repo);
  // A sleeping lead is held for, the trigger's rule: the line waits for the maintainer's Wake
  // and is typed only after it, through the pane queue — a held press never merges by itself.
  const sleeper = lead ? null : hibernation.leadFor(repo);
  if (!lead && !sleeper) {
    room.post(repo, {
      from: 'panel', to: 'lead', kind: 'system', event: 'merge', alert: true,
      about: rows.map((r) => r.id).join('+'), tasks: rows.map((r) => r.id),
      text: `Merge pressed for ${rows.map((r) => prName(r)).join(', ')} but no lead is running in ${repo}. Nothing was launched, and nothing was merged.`,
    });
    return res.status(409).json({ error: 'No lead is running for this folder.', tasks: rows.map((r) => r.id) });
  }

  const line = mergeLine(rows, humanName(repo));
  try {
    const { queued, held } = await sendOrHold(lead || sleeper, line);
    // Stamped on success only — see `mergeSeen`. A held line is a success: it is waiting
    // for the lead, and a second press would hold a second copy behind it.
    for (const row of rows) mergeSeen.set(`${teamKey(repo)} ${row.id}`, now);
    // `event: 'merge'`, never a matched sentence: the text is a message to a human and
    // will be reworded, and a string-matched colour turns off silently the day it is.
    room.post(repo, {
      from: 'panel', to: 'lead', kind: 'system', event: 'merge',
      about: rows.map((r) => r.id).join('+'), tasks: rows.map((r) => r.id),
      text: `${humanName(repo)} pressed merge in the panel for ${rows.map((r) => prName(r)).join(', ')} (${rows.map((r) => r.id).join(', ')}) — ${held ? 'handed to the lead, which is asleep' : `${queued ? 'queued for' : 'handed to'} the lead`}.`,
    });
    broadcastRoster();
    res.json({ ok: true, line, queued, held, delivered: !queued && !held, tasks: rows.map((r) => r.id), sessionId: lead?.id ?? sleeper.sessionId });
  } catch (err) {
    room.post(repo, {
      from: 'panel', to: 'lead', kind: 'system', event: 'merge', alert: true,
      about: rows.map((r) => r.id).join('+'), tasks: rows.map((r) => r.id),
      text: `Merge pressed for ${rows.map((r) => prName(r)).join(', ')} did not reach the lead: ${err.message}`,
    });
    res.status(err.status === 409 ? 503 : err.status || 500).json({ error: err.message });
  }
});

/*
 * `POST /api/team/tasks/:id/merge-check` — may the lead merge this one on its own?
 *
 * The other half of the merge story, and it points the other way: the endpoint above is
 * the maintainer's press travelling *to* the lead, and this is the lead asking the panel
 * whether it may act without one. Behind the team's `leadDecidesMerges` toggle, which is
 * off by default and is the maintainer's own answer to "may it at all".
 *
 * Four things about it that are decisions rather than shape:
 *
 *   - **It never merges, and never will.** It returns a verdict. The merge stays the
 *     forge tool the lead already holds, so the panel gains no forge capability and the
 *     2026-08-30 ruling ("the panel holds no Gitea credentials") is untouched. There is
 *     deliberately no tool in `mcp/foreman.js` that performs one.
 *   - **The room line goes on every call, allowed or refused.** A refusal that left no
 *     trace would make "the lead never tried" indistinguishable from "the lead tried, was
 *     told no, and went round". `event: 'self-merge'`, never a matched sentence — the text
 *     is a message to a human and will be reworded, and a string-matched colour turns off
 *     silently the day it is.
 *   - **A refusal is a 200, not an error.** The verdict *is* the answer; a 4xx would make
 *     the tool report a failure where the panel did exactly its job. The 4xx cases below
 *     are the ones where there is no verdict to give: a malformed folder, an unknown task,
 *     a folder with no team.
 *   - **It records `selfMerge` on the task and adds no task state.** `TaskStore#load`
 *     spreads unknown fields through, so this survives; `TASK_STATES` is strict and a state
 *     added here would be the rollback hazard CLAUDE.md spends a paragraph on, for a
 *     feature that does not need one.
 */
app.post('/api/team/tasks/:id/merge-check', async (req, res) => {
  const folder = String(req.body?.folder || '').trim();
  if (!folder || !path.isAbsolute(folder)) {
    return res.status(400).json({ error: "A merge check needs `folder`, the repo's absolute path." });
  }
  const repo = path.resolve(folder);
  const team = readTeam(repo);
  // No team, no toggle and no room to post the refusal into — and `room.post` would create
  // the team directory as a side effect of saying no, which is worse than saying nothing.
  if (!team) return res.status(404).json({ error: 'No team for this folder.' });

  const task = tasks.get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Unknown task.' });

  let verdict;
  try {
    const [forge, baseInfo] = await Promise.all([resolveForge(repo), resolveBaseBranch(repo)]);
    verdict = await mergeVerdict({
      team,
      task,
      repo,
      forge,
      base: baseInfo.branch,
      head: req.body?.head,
      mergeable: req.body?.mergeable,
      checks: req.body?.checks,
      evidence: req.body?.evidence,
      reason: req.body?.reason,
      suiteQuote: req.body?.suiteQuote,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }

  const at = Date.now();
  // Only on the task the caller actually named in its own folder — a verdict about
  // somebody else's task is a refusal, and writing to their record would be the endpoint
  // doing the very cross-team thing it just refused.
  if (String(task.repo || '') === repo) {
    tasks.update(task.id, { selfMerge: { at, allowed: verdict.allowed, head: verdict.head, reasons: verdict.reasons } });
  }

  const said = [
    req.body?.reason ? `Reason: ${String(req.body.reason).trim()}` : null,
    req.body?.evidence ? `Evidence: ${String(req.body.evidence).trim()}` : null,
  ].filter(Boolean).join(' — ');
  const named = task.pr ? `${prName({ pr: task.pr, prNumber: prNumber(task.pr) })} (${task.id})` : task.id;
  try {
    room.post(repo, {
      from: 'lead', to: 'all', kind: 'system', event: 'self-merge', about: task.id,
      allowed: verdict.allowed, pr: task.pr || null, head: verdict.head, reasons: verdict.reasons,
      text: verdict.allowed
        ? `Self-merge allowed for ${named}. ${said}`.trim()
        : `Self-merge refused for ${named} — ${verdict.reasons[0]}.${said ? ` ${said}` : ''}`,
    });
  } catch {
    /* a room post must never turn a verdict into an error */
  }
  broadcastRoster();
  res.json(verdict);
});


/* ------------------------------------------ peer messages (shared room) --- */

/*
 * The machine-wide log of what the sessions on this Mac say to each other. **The panel
 * calls it `peer messages`; every identifier here still says `shared`** — the store class,
 * this route, the three socket frames, the CSS. The rename was display copy only,
 * deliberately: renaming a store class and three socket frames for a label is a large diff
 * whose failure mode is silent (a frame the client no longer switches on), and `peer_*`
 * beside `peers.js` would be the sibling-name mistake CLAUDE.md's `room_*` / `group_*`
 * trap refuses. `server/shared-room.js`'s header says the same thing from the store's end.
 *
 * **It is read-only now, and that is the whole feature.** The panel writes nothing here:
 * the observer (wired at `/hook` above and on the sweep timer in the boot block) is pure
 * observation, writing down traffic that would have happened without the panel at all.
 * There used to be a second half — an `@` composer that typed the maintainer's own message
 * into one chosen session, recorded as `kind: 'human'` — and a group room with one member
 * is exactly that, with a shared record and a proper log, so it was retired on 2026-09-05.
 * **The `human` entries already on disk stay and still render**: three of the seven in
 * `~/.foreman/shared-room.jsonl` are that composer's history, and only the writer went.
 */

/** The room, as a tail. `since` is a seq, and `read` caps from the end. */
app.get('/api/shared-room', (req, res) => {
  const since = Number.parseInt(String(req.query.since ?? ''), 10);
  const limit = Number.parseInt(String(req.query.limit ?? ''), 10);
  res.json(
    sharedRoom.read({
      since: Number.isFinite(since) && since > 0 ? since : 0,
      ...(Number.isFinite(limit) && limit > 0 ? { limit } : {}),
    }),
  );
});


/* --------------------------------------------------------- group rooms --- */

/*
 * Named rooms: a handful of sessions coordinating on one thing, where a member says
 * something once and the panel types a copy into every *other* member's terminal.
 *
 * Three modules and a hard split between them, which is what makes each half testable on
 * its own. `rooms.js` is the store — the index and one append-only log per room, and every
 * refusal it can make. `rooms-line.js` is pure — a stored member to a live roster row, and
 * a room plus a body to the string a terminal receives. **This block is the only place
 * that touches a pane**, and it does it through `sendOrQueue` like everything else the
 * panel types.
 *
 * ## Why the socket frames are not called `room-*`
 *
 * `subscribe-room`, `room` and `room-append` are already taken, by the **team** room, and
 * they are keyed by `repo`. The client switches on the frame's `type` and then filters on
 * `msg.repo`, so a group-room frame arriving under `room-append` with a `roomId` and no
 * `repo` is a frame the team-room handler silently swallows — and the day somebody adds a
 * group handler under the same name, the team room breaks instead. That is `rooms_post`
 * beside `room_post` (the plan's §5.3) in socket clothing: one word apart, doing different
 * things. So the frames are `group-room` / `group-room-append`, the message types are
 * `subscribe-group-room` / `unsubscribe-group-room` / `markGroupRoomRead`, and the store's
 * class is `GroupRoomStore` for the same reason. The HTTP routes can be `/api/rooms`
 * because no team-room route is spelled that way.
 */

/**
 * The store's refusals, as statuses. Mapped on `err.code` and **never** by matching a
 * sentence: every one of those sentences is written for a person or a session to read and
 * will be reworded, and a status decided by a phrase list turns off silently the day it is.
 */
const ROOM_FAULTS = new Map([
  ['bad-name', 400],
  ['bad-description', 400],
  ['bad-member', 400],
  ['bad-sender', 400],
  ['bad-poster', 400],
  ['bad-room-id', 400],
  ['duplicate-member', 400],
  ['too-many-members', 400],
  ['no-room', 404],
  ['archived', 409],
  ['not-a-member', 409],
  ['rate-limited', 429],
]);

/** A store throw as a response, or a rethrow for anything this map has never heard of —
 *  a 500 with a stack in the log beats a 400 that says "bad request" about a bug. */
function roomFault(res, err) {
  const status = ROOM_FAULTS.get(err?.code);
  if (!status) throw err;
  const body = { error: err.message, code: err.code };
  if (err.code === 'rate-limited') body.retryAfterMs = err.retryAfterMs ?? null;
  return res.status(status).json(body);
}

/**
 * One fan-out at a time per room, and the reason is the gap between checking and
 * appending.
 *
 * The refusals have to be answered **before** anything is typed — `rateFault` is public for
 * exactly that, and its own comment says so — but the handoff marks ride on the entry, so
 * the append can only happen **after** the fan-out. That leaves a window: two posts to one
 * room landing together both pass `rateFault`, both type into every pane, and the second is
 * then refused by `post()` with the copies already delivered and nothing written down. For
 * a single poster the limiter only ever gets more forgiving as time passes, so the window
 * needs a *second* poster — which is precisely what a room is for.
 *
 * A promise chain per room closes it, the way `PaneLock` serialises per pane. A fan-out is
 * a second or two; posts are minutes apart.
 */
const roomTurns = new Map(); // roomId -> Promise, deleted when it is the tail and settles
function roomTurn(id, work) {
  const next = (roomTurns.get(id) ?? Promise.resolve()).then(work, work);
  const done = next.then(
    () => {},
    () => {},
  );
  roomTurns.set(id, done);
  // Not a leak that matters — rooms are few — but a Map that only grows is a Map somebody
  // has to reason about later. It is cleared only if nothing queued behind it.
  done.then(() => {
    if (roomTurns.get(id) === done) roomTurns.delete(id);
  });
  return next;
}

/** Machine tokens for why a member's copy did not go, beside `rooms-line.js`'s own two.
 *  Tokens rather than sentences: these ride on an append-only log entry that a card reads,
 *  and a sentence written into history is a sentence that cannot be reworded. */
const NO_PANE = 'no-pane';
/** The member's tmux session name is asleep: its copy is held (`state: 'held'`) and moves to
 *  the woken pane's queue on wake. Beside `NO_PANE` because both are "no pane"; only this one
 *  has somewhere for the copy to wait. */
const ASLEEP = 'asleep';
const QUEUE_FULL = 'queue-full';
const SEND_FAILED = 'send-failed';
const BAD_ENVELOPE = 'bad-envelope';

/** What a member is called on the log entry and in the line its peers read. The live row
 *  wins when there is one — it is today's answer — with the stored ids behind it so a
 *  member that resolved to nothing is still named something. */
const memberName = (member, row) =>
  rowName(row) || member?.name || member?.tmuxSession || member?.paneId || 'a session';

/**
 * The roster a **caller** is decided against: the panel's in-memory one, refreshed once when
 * it does not hold the caller's pane at all.
 *
 * The roster is a poll behind, and a session that was just started or restarted can call a
 * tool before the next poll has seen its pane. Deciding membership against the roster —
 * which `callerMember` does, and must — would refuse that call for the length of one poll,
 * a refusal the caller cannot tell from a real one. A pane the roster *does* hold is
 * answered without a refresh, so the ordinary call, including the ordinary "in no rooms",
 * reads nothing.
 */
async function rosterForCaller(paneId) {
  if (!registry.byPane(paneId)) await registry.refresh().catch(() => {});
  return registry.list();
}

/**
 * Every room, with `unseen` and `lastAt` folded in. `list()` reads no file.
 *
 * `?paneId=` narrows it to the rooms one member is in, and it exists for exactly one
 * caller: `group_list` in `mcp/foreman.js`, where a session asks which rooms it is in and
 * the only id it holds about itself is its own `TMUX_PANE` (the plan's §5.1). `group_read`
 * scopes itself by the same answer.
 *
 * The filter is `callerMember` — **the same matcher `POST /api/rooms/:id/post` decides a
 * poster by**, and that is the whole reason it is a query here rather than a filter in the
 * MCP process. A second spelling of "is this pane a member" would be free to disagree with
 * the first, and the shape of the disagreement is a session shown a room its next post is
 * refused from, or refused a room it was never shown. One matcher, asked twice. It was
 * asked twice before, too — of a matcher comparing the caller's pane id with the stored
 * one, which a restart leaves stale — so a restarted member was refused by both at once
 * while still receiving every post. `callerMember`'s header has the rest.
 *
 * The member the caller resolved to carries `you: true`, because after a restart the
 * caller's own pane id is not the one stored on its member, and that pane id was the only
 * way `group_list` could tell a session which member was itself.
 *
 * A pane that is in no room answers `[]`, which is the ordinary case and not a 404: the
 * question was "which rooms am I in", and none is an answer to it.
 */
app.get('/api/rooms', async (req, res) => {
  const open = req.query.open === '1' || req.query.open === 'true';
  const paneId = String(req.query.paneId ?? '').trim();
  if (!paneId) return res.json({ rooms: rooms.list({ open }), maxMembers: MAX_MEMBERS });

  const sessions = await rosterForCaller(paneId);
  const mine = [];
  for (const room of rooms.list({ open })) {
    const me = callerMember(room.members, paneId, sessions);
    if (!me) continue;
    mine.push({ ...room, members: room.members.map((m, i) => (i === me.index ? { ...m, you: true } : m)) });
  }
  res.json({ rooms: mine, maxMembers: MAX_MEMBERS });
});

/**
 * Create a room. **The maintainer's own press and nobody else's** — the enforcement is
 * that no `foreman` tool reaches this route. Membership is who may type into whose
 * terminal, so it is his call and there is deliberately no door for a session to make it.
 *
 * `members` are **session ids**, because that is what the picker has: the modal is built
 * from the live roster, so the ids it holds are roster ids. They are turned into member
 * records here, through `memberFor`, which is the only correct way to build one — it
 * stores all three ids, and which of them will still answer in a week is not knowable now.
 *
 * The refusals:
 *
 *   404  a session id the roster does not hold — it exited between the picker and the press
 *   409  a worker: `participant` is an allow-list on role, and a worker's channel is its lead
 *   400  no name, an over-long one, a character that would forge a header line, a duplicate
 *        member, or more than `MAX_MEMBERS`
 *
 * The roster is read before the name, which is the opposite of `POST /api/rooms/:id/post`'s
 * order, and deliberately: there the body is the one thing the caller can fix by editing
 * what they typed, while here a vanished session id is a fact about the world that a person
 * retyping the name would never discover.
 */
app.post('/api/rooms', (req, res) => {
  const ids = Array.isArray(req.body?.members) ? req.body.members : [];
  const members = [];
  for (const raw of ids) {
    const id = String(raw ?? '').trim();
    const row = id ? registry.get(id) : null;
    if (!row) {
      return res.status(404).json({
        error: `No session ${id || '(none)'}. The panel is not watching one by that id — it may have exited.`,
      });
    }
    if (!participant(row)) {
      return res.status(409).json({
        error:
          `${rowName(row)} is a worker, so it cannot be in a room — its messages are its lead's ` +
          'business. Put its lead in instead.',
      });
    }
    members.push(memberFor(row));
  }

  let room;
  try {
    room = rooms.create(String(req.body?.name ?? ''), members, {
      description: req.body?.description ?? null,
    });
  } catch (err) {
    return roomFault(res, err);
  }
  rooms.flush();
  broadcastRoster();
  res.json({ ok: true, room });
});

/**
 * Rename, describe, add or remove a member, archive or unarchive. One route rather than four,
 * because every one of them is the same press on the same card and none of them can happen
 * to a room that is not there.
 *
 * `add` is a session id (the picker again); `remove` is any one of the three member ids,
 * and the strongest one held should be passed — a tmux session name survives a `/clear`
 * and a relaunch, a pane id survives neither reliably.
 *
 * Archiving is **not** deleting: the record stays, the log stays readable, and
 * `archivedAt` is what takes it out of the open list. Nothing in this feature deletes a
 * room or a line of one.
 */
app.patch('/api/rooms/:id', (req, res) => {
  const { id } = req.params;
  if (!rooms.get(id)) return res.status(404).json({ error: `There is no room ${id}.`, code: 'no-room' });

  let room = null;
  try {
    if (req.body?.name !== undefined) room = rooms.rename(id, String(req.body.name));
    // Empty, blank or null clears it — there is no separate "remove" key.
    if (req.body?.description !== undefined) room = rooms.describe(id, req.body.description);

    if (req.body?.add !== undefined) {
      const who = String(req.body.add ?? '').trim();
      const row = who ? registry.get(who) : null;
      if (!row) {
        return res.status(404).json({
          error: `No session ${who || '(none)'}. The panel is not watching one by that id — it may have exited.`,
        });
      }
      if (!participant(row)) {
        return res.status(409).json({
          error:
            `${rowName(row)} is a worker, so it cannot be in a room — its messages are its lead's ` +
            'business. Put its lead in instead.',
        });
      }
      room = rooms.addMember(id, memberFor(row));
    }

    if (req.body?.remove !== undefined) {
      const key = String(req.body.remove ?? '').trim();
      const after = rooms.removeMember(id, key);
      if (!after) {
        // `removeMember` answers null for "nothing matched" as well as for "no such room",
        // and the room was read at the top of this handler — so this is the first, and it
        // is a 404 about the *member*, said as such rather than as a silent success.
        return res.status(404).json({ error: `${key || '(none)'} is not in that room.` });
      }
      room = after;
    }

    if (req.body?.archived !== undefined) {
      // `archive`/`unarchive` answer null when the room is already in that state, which is
      // not a refusal — the press asked for a state and the room is in it.
      room = (req.body.archived ? rooms.archive(id) : rooms.unarchive(id)) ?? rooms.get(id);
    }
  } catch (err) {
    return roomFault(res, err);
  }

  rooms.flush();
  broadcastRoster();
  res.json({ ok: true, room: room ?? rooms.get(id) });
});

/** One room's log, as a tail. `since` is a seq and `read` caps from the end —
 *  `/api/shared-room`'s shape, with the room's own record beside it. */
app.get('/api/rooms/:id', (req, res) => {
  const room = rooms.get(req.params.id);
  if (!room) return res.status(404).json({ error: `There is no room ${req.params.id}.`, code: 'no-room' });

  const since = Number.parseInt(String(req.query.since ?? ''), 10);
  const limit = Number.parseInt(String(req.query.limit ?? ''), 10);
  try {
    res.json({
      room,
      ...rooms.read(req.params.id, {
        since: Number.isFinite(since) && since > 0 ? since : 0,
        ...(Number.isFinite(limit) && limit > 0 ? { limit } : {}),
      }),
    });
  } catch (err) {
    roomFault(res, err);
  }
});

/**
 * The fan-out — one thing said once, typed into every other member's terminal.
 *
 * Who is speaking is decided by **what the request carries**, not by a word in the body.
 * A `paneId` means a session posting through its own MCP tool, which reads it from its
 * `TMUX_PANE`; nothing means the panel's own composer, and the panel is the maintainer.
 * There is no `speaker` field and there must never be one: it would be a one-word
 * promotion of a session's message to the human's word, which is the whole distinction
 * `envelope.js` exists to keep — `roomPeerLine` and `roomHumanLine` are two functions for
 * exactly this reason, so which envelope is composed is decided by which branch called it
 * and there is no argument to plumb.
 *
 * Delivery is `resolveMembers` -> `sendOrQueue` -> `PaneLock#claim` -> `sendText` ->
 * `assertNotBlocked`, **reused unmodified** and never `send-keys`: three live reads of the
 * pane, each one there because something once got typed into the wrong place. And **no
 * roster-status pre-check in front of it** — `claim` deliberately dropped one, because the
 * roster is a poll stale and could veto a send it should have rescued, and because
 * "blocked" is wider than any one status (the trust gate sets no `dialog` at all, and
 * reads as a fully populated permission box).
 *
 * The refusals, in the order they are answered:
 *
 *   400  an empty body, one over `MAX_MESSAGE_TEXT`, or one carrying a character that can
 *        make a quoted line draw as an unquoted one — **first**, because it is true of the
 *        message whatever room it was going to, and it is the only refusal the caller can
 *        fix by editing what they typed
 *   404  no such room
 *   409  the room is archived — still readable, nothing more goes into it
 *   409  the poster is not a member
 *   429  over a limit, with the store's own `retryAfterMs`
 *
 * A member that **cannot be reached is not a refusal of the post.** The post happened; the
 * entry says who missed it. And the word on the entry is `handed`, never *delivered*: a
 * queued copy may sit for hours and `queue.prune` may drop it silently, so the log records
 * a handoff and nothing about it is a promise that anybody read anything. A member whose
 * name is **asleep** is handed one too — `state: 'held'`, reason `asleep` — and its copy
 * waits in the hibernation store until the maintainer wakes it; the word stays `handed`.
 *
 * **`@name` decides who gets a copy** — the maintainer's ruling of 2026-11-20, reversing
 * their ruling of 2026-09-05 that a mention was a signal only. `deliveryFor` reads the body
 * against the room's own membership once: a post naming members is typed to those members
 * only, a post naming nobody — or saying `@all` — to every other member, and the log entry
 * records every post either way, with `handed` saying who was typed a copy and `narrowedTo`
 * saying the post was narrowed. The reasoning is in `rooms-line.js`'s header, part three.
 * Narrowing only ever *removes* members from the loop: it never adds a destination, and every
 * copy still goes through the same guarded path.
 */
app.post('/api/rooms/:id/post', async (req, res) => {
  const { id } = req.params;
  const text = String(req.body?.text ?? '');
  try {
    // Refused, never trimmed, escaped or shortened. The error names the character it
    // found, which is the only way a person or a session can act on it.
    assertSendableBody(text, 'A room message');
  } catch (err) {
    return res.status(400).json({ error: err.message, cap: MAX_MESSAGE_TEXT });
  }

  // No pane is the panel's own composer, which is the maintainer. A session always names
  // its pane — `group_post` sends its own `TMUX_PANE` and has no way to omit it.
  const paneId = String(req.body?.paneId ?? '').trim();

  try {
    return await roomTurn(id, async () => {
      const room = rooms.get(id);
      if (!room) return res.status(404).json({ error: `There is no room ${id}.`, code: 'no-room' });
      if (room.archivedAt) {
        return res.status(409).json({
          error: `"${room.name}" is archived. It is still readable; nothing more can be posted to it.`,
          code: 'archived',
        });
      }

      /*
       * Who is posting, decided the way delivery decides who a member is: the caller's pane
       * to its live row, and the caller is the member that *resolves* to that row
       * (`callerMember`, the one matcher `GET /api/rooms?paneId=` asks too). Never the pane
       * id against the stored one — a restart leaves that stale, and a tmux server restart
       * can hand it to a stranger.
       *
       * Everything downstream follows the member, never the raw pane: `by` is its stored
       * key, so the limiter counts one member across a restart; its row is what the fan-out
       * skips; `from` is its name. `null` spells the maintainer, and it is spelled
       * rather than defaulted: `post` refuses an omitted `by` outright, so a session that
       * forgot to name itself cannot skip the membership check and the limiter by omission.
       */
      const sessions = paneId ? await rosterForCaller(paneId) : registry.list();
      const author = paneId ? callerMember(room.members, paneId, sessions) : null;
      if (paneId && !author) {
        return res.status(409).json({ error: `${paneId} is not in "${room.name}".`, code: 'not-a-member' });
      }
      const by = author ? memberKey(author.member) : null;
      const over = rooms.rateFault(id, by);
      if (over) {
        return res.status(429).json({ error: over.message, code: over.code, retryAfterMs: over.retryAfterMs });
      }

      /*
       * One resolution pass for the whole fan-out, against one roster read. Resolving per
       * member would ask the registry N times for an answer that cannot have changed
       * between them, and would let two members resolve against two different rosters —
       * which is how a member ends up recorded against a row that had already gone.
       */
      /*
       * Who the post named and who it is typed to, parsed **once, here** — not in the browser
       * and not in the MCP process, so the maintainer typing `@beta-main` into the room pane
       * and a session posting the same words through `group_post` get identical treatment.
       * The browser's autocomplete only helps somebody type it.
       *
       * `only` is the narrowed list, or `null` for everyone (`deliveryFor`). The author's
       * own label is passed so a post naming only its author narrows nothing.
       */
      const { to, only } = deliveryFor(text, room.members, {
        author: author ? memberLabel(author.member) : '',
      });
      // The arrow says who got a copy: the narrowed list, or `→ all`.
      const arrow = only ?? [];

      const resolved = resolveMembers(room.members, sessions);
      const from = author ? memberName(author.member, author.row) : 'panel';

      /*
       * Compose once before anything is typed, so a room whose own *name*, id or member
       * list would forge a header line is a 400 with nothing sent — rather than a partial
       * fan-out that stops halfway. The per-member composition below differs only in the
       * maintainer's name, which is resolved per folder, so this catches everything
       * shared: the body, the sender and the room.
       */
      try {
        // `you` is deliberately omitted: that composes the variant naming every recipient,
        // which is therefore the one that would find a bad name in the list.
        if (by === null) roomHumanLine({ room, body: text, to: arrow });
        else roomPeerLine({ room, from, body: text, to: arrow });
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }

      const handed = [];
      for (let i = 0; i < resolved.length; i += 1) {
        const entry = resolved[i];
        // Never to the author. A session handed its own post would answer it. Keyed on the
        // row the author resolved to rather than on its index, so no member — however the
        // file came to hold it — can route the post back into the pane that wrote it.
        if (author && entry.row && entry.row.paneId === author.row.paneId) continue;
        /*
         * A narrowed post is typed to the members it names and nobody else. Tested on
         * `memberLabel` — the stored label the parse matched — and never on the live row's
         * name, or a member renamed by a relaunch would be named and then skipped. A member
         * skipped here is not in `handed`: the list is who a copy was handed to, and the log
         * entry itself is how everybody else can read the post.
         */
        if (only && !only.includes(memberLabel(entry.member))) continue;

        const mark = {
          name: memberName(entry.member, entry.row),
          tmuxSession: entry.row?.tmuxSession ?? entry.member?.tmuxSession ?? null,
          state: 'unreachable',
          reason: entry.reason,
        };
        handed.push(mark);

        /*
         * A member that resolved to no row because its name is asleep. Only `unknown` is
         * asked about: `not-a-participant` resolved to a live row and is refused on role,
         * which no sleep changes. The record stands in for the row in exactly two places —
         * the folder the maintainer's name is resolved for, and the name the copy is held
         * under — and the copy is composed by the same two functions as everybody's.
         */
        const sleeper =
          !entry.row && entry.reason === UNKNOWN && mark.tmuxSession ? hibernation.get(mark.tmuxSession) : null;
        if (!entry.row && !sleeper) continue; // `unknown` or `not-a-participant` — `resolveMember`'s own word
        if (entry.row && !entry.row.paneId) {
          mark.reason = NO_PANE;
          continue;
        }

        /*
         * Composed **per member**, because the maintainer's name is resolved for the folder
         * that will read it — a brief and this must not call him two different things —
         * and a room's members are in different folders by construction.
         */
        let line;
        try {
          const human = humanName(sleeper ? sleeper.folder : entry.row.paneCwd || entry.row.cwd || null);
          /*
           * `memberLabel` and never `memberName` — the second prefers the *live* row's name
           * and this test has to agree with the parse, which read the stored membership.
           * One name asked twice; two would address a post to a member whose own copy is
           * then told it was for somebody else.
           */
          const you = memberLabel(entry.member);
          line =
            by === null
              ? roomHumanLine({ room, body: text, human, to: arrow, you })
              : roomPeerLine({ room, from, body: text, human, to: arrow, you });
        } catch {
          // Only the per-folder name can differ from the composition above, so this is one
          // member's miss and not the post's refusal.
          mark.reason = BAD_ENVELOPE;
          continue;
        }

        try {
          const { queued, held } = await sendOrHold(sleeper || entry.row, line);
          mark.state = held ? 'held' : queued ? 'queued' : 'typed';
          mark.reason = held ? ASLEEP : null;
        } catch (err) {
          // A full queue (409) or a pane that threw. Not a refusal of the post: the entry
          // records the miss and everybody else still heard it.
          mark.reason = err.status === 409 ? QUEUE_FULL : SEND_FAILED;
          mark.detail = err.message;
        }
      }

      /*
       * The entry, appended once, after the fan-out because the marks ride on it. The
       * author is deliberately absent from `handed` — the list is who a copy was handed to,
       * and `from` already names who said it.
       *
       * `post` re-checks every refusal above; passing them a moment ago and failing here
       * would mean another post landed in between, which `roomTurn` is what prevents.
       */
      let entry;
      try {
        entry = rooms.post(
          id,
          // `to` only when there is one: an old entry carries none, and a new entry naming
          // nobody should be spelled the same way rather than carrying an empty list.
          // `narrowedTo` likewise, and only on a post typed to its named members alone — an
          // entry carrying `to` without it went to everyone, which is what every entry
          // written before 2026-11-20 did, so an old line reads correctly with no rewrite.
          {
            from,
            kind: by === null ? 'human' : 'peer',
            text,
            ...(to.length ? { to } : {}),
            ...(only ? { narrowedTo: only } : {}),
            handed,
          },
          { by },
        );
      } catch (err) {
        return roomFault(res, err);
      }
      return res.json({ ok: true, entry, handed });
    });
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.message });
  }
});

/* --------------------------------------------------------------- bots --- */

/*
 * The bots wire, protocol v1 — where a helper beside a headless deployment ships its
 * transcripts in. Three routes, each a thin wrapper over the store: `bots.js` answers
 * `{status, body}` and this sends it, so the contract is pinned there and in
 * `test/fake-bot-panel.js`, not here.
 *
 *   POST /api/bots/:bot/hello      JSON `{v, instance, helperVersion, host, roots, files}`
 *   GET  /api/bots/:bot/manifest   what the panel holds for the bot
 *   POST /api/bots/:bot/append     octet-stream, at `?root=&project=&session=&agent=&offset=&reset=`
 *
 * Plain HTTP, never a second `WebSocketServer`: `ws` hands every upgrade on this server to
 * every server attached to it, and one that does not own the path aborts it with a 400 —
 * so a second one would break `/ws`.
 *
 * **An append's body is read only after the token is checked.** `botAuth` runs ahead of
 * each route's own parser, so an append from a stranger is refused without five megabytes
 * being buffered first. (A hello sent as JSON is parsed by the global parser before any
 * route runs, like every JSON request here, and is capped by it.) The append body has its
 * own `express.raw`, because the global
 * `express.json` above only parses JSON types: it leaves an octet-stream body alone, and
 * would parse — and cap — an append that called itself JSON, which the store then refuses
 * as not bytes. Hello gets its own JSON parser for the opposite reason: the fake panel
 * reads a hello whatever it calls itself, and so does this.
 *
 * **One 401 for an unknown bot and a wrong token**, same body, and `verify` costs the same
 * for both. Every refusal is one stderr line per (bot, remote address, reason) and never a
 * room line — the trigger endpoint's rule, for the trigger's reason: anything that can
 * reach the port could otherwise write into a log the maintainer scans. The `409 {size}`
 * that tells a helper where to resume is the protocol working, not a refusal, and is not
 * logged.
 *
 * **A registration reaches a running panel without a restart.** `foreman-panel bots add`
 * writes `bots.json` from another process; `reloadRegistry` re-reads it when its mtime, size
 * or inode moved. Checked on a miss — that is how an `add` is picked up — and on a hit too,
 * each at most once every two seconds, because a check on misses alone would never see a
 * `bots remove`: a revoked token still verifies against the registry in memory, so it would
 * keep being accepted until the next restart.
 *
 * The routes are token-gated writes and nothing else. A helper can add conversations to its
 * own bot and cannot type, read a session, or touch anything else; what a bot looks like
 * from the panel's side — the roster field, the reads — is built elsewhere.
 */

/** How often each of the two registry checks may stat `bots.json`. */
const BOT_RELOAD_MS = 2_000;
const botRegistryCheckedAt = { hit: -Infinity, miss: -Infinity };

/** Re-read `bots.json` if it changed, at most once per `BOT_RELOAD_MS` for this kind of check. */
function reloadBots(kind) {
  const now = Date.now();
  if (now - botRegistryCheckedAt[kind] < BOT_RELOAD_MS) return false;
  botRegistryCheckedAt[kind] = now;
  return bots.reloadRegistry();
}

/**
 * The refusals already logged, as `bot \0 address \0 reason`. Capped, because the bot in the
 * key comes from the URL: a caller cycling made-up ids would otherwise grow it, and the log,
 * without end. In memory on purpose — a restart printing each one once more is the point.
 */
const botRefusalsLogged = new Set();
const BOT_REFUSALS_LOGGED_MAX = 1_000;

function logBotRefusal(req, bot, status, reason) {
  // Only an id that passes the regex is printed: `:bot` is decoded from the URL and could
  // carry a newline into the log.
  const who = isBotId(bot) ? bot : '(not a bot id)';
  const addr = req.socket?.remoteAddress || 'unknown';
  const key = `${who}\0${addr}\0${reason}`;
  if (botRefusalsLogged.has(key)) return;
  if (botRefusalsLogged.size >= BOT_REFUSALS_LOGGED_MAX) return;
  botRefusalsLogged.add(key);
  console.error(`[bots] refused ${who} from ${addr}: ${reason} (${status})`);
  if (botRefusalsLogged.size === BOT_REFUSALS_LOGGED_MAX) {
    console.error(`[bots] ${BOT_REFUSALS_LOGGED_MAX} different refusals logged; no more until the panel restarts`);
  }
}

function botAuth(req, res, next) {
  const bot = req.params.bot;
  const m = /^Bearer\s+(\S+)$/.exec(String(req.get('authorization') || '').trim());
  const token = m ? m[1] : '';
  let ok = bots.verify(bot, token);
  if (ok) {
    if (reloadBots('hit')) ok = bots.verify(bot, token);
  } else if (reloadBots('miss')) {
    ok = bots.verify(bot, token);
  }
  if (ok) return next();
  const reason = !m ? 'no bearer token' : bots.has(bot) ? 'wrong token' : 'unknown bot';
  // The store keeps the last refusal for its settings list — for a bot it knows, and the
  // reason stays on this Mac either way; the caller is told nothing that tells the two apart.
  bots.noteRefusal(bot, 401, reason);
  logBotRefusal(req, bot, 401, reason);
  return res.status(401).json({ error: 'unknown bot or wrong token' });
}

/** Send what the store answered, logging it if it is a refusal. */
function answerBot(req, res, { status, body }) {
  if (status >= 400 && !(status === 409 && Number.isSafeInteger(body?.size))) {
    const reason = body?.error
      ?? (status === 426 ? 'unsupported protocol' : status === 409 ? 'another helper instance is reporting for this bot' : `HTTP ${status}`);
    logBotRefusal(req, req.params.bot, status, reason);
  }
  res.status(status).json(body);
}

/**
 * A body the route's own parser refused (too big, not JSON, cut off) or anything the store
 * threw. Mounted last in each route, so it sees only what that route raised — the token was
 * already accepted, so the bot is a known one and the refusal is noted against it.
 */
function botFault(err, req, res, _next) {
  const status = Number.isInteger(err?.status) && err.status >= 400 && err.status < 600 ? err.status : 500;
  const reason = err?.type === 'entity.too.large' ? `a chunk is at most ${BOT_CHUNK_MAX} bytes`
    : err?.type === 'entity.parse.failed' ? 'the body is not JSON'
    : status < 500 ? String(err?.message || `HTTP ${status}`)
    : 'the panel could not store this';
  if (status >= 500) console.error(`[bots] ${isBotId(req.params.bot) ? req.params.bot : '(not a bot id)'}: ${err?.stack || err}`);
  bots.noteRefusal(req.params.bot, status, reason);
  logBotRefusal(req, req.params.bot, status, reason);
  if (!res.headersSent) res.status(status).json({ error: reason });
}

app.post(
  '/api/bots/:bot/hello',
  botAuth,
  express.json({ type: () => true, limit: '256kb' }),
  (req, res) => answerBot(req, res, bots.hello(req.params.bot, req.body)),
  botFault,
);

app.get(
  '/api/bots/:bot/manifest',
  botAuth,
  (req, res) => answerBot(req, res, bots.manifest(req.params.bot)),
  botFault,
);

app.post(
  '/api/bots/:bot/append',
  botAuth,
  // 5 MB against a 4 MiB chunk: a body between the two reaches the store, which answers
  // its own 413; past 5 MB the parser stops reading and this route's `botFault` does.
  express.raw({ type: 'application/octet-stream', limit: '5mb' }),
  (req, res) => {
    const { root, project, session, agent, offset, reset } = req.query;
    answerBot(req, res, bots.append(req.params.bot, { root, project, session, agent }, offset, req.body, { reset }));
  },
  botFault,
);

/* -------------------------------------------------------------- model --- */

/*
 * Switching model, session-only — see `model.js` for why this is the one numbered screen
 * the panel drives with arrow keys instead of a digit.
 *
 * Three endpoints rather than one because the dialog stays open between them: `open` puts
 * it up and reads it, the panel draws the real rows, and `set` steps the cursor onto the
 * one you clicked and presses `s`. The box being open in the terminal while the menu is
 * open in the browser is correct — the panel is a remote control for it, not a copy.
 */

/*
 * A bound on stepping, never a count. Five rows today, fourteen at most, and on a short
 * pane the list is a three-row scrolling window — so reaching the last row from the first
 * can be thirteen presses rather than four. Every one of them is re-read before the next.
 */
const MODEL_STEPS = 24;

/** Between one arrow key and the read that says where it landed. */
const MODEL_STEP_MS = 180;

/**
 * Answer a `/model` or `/effort` request that did not work, having closed the box first.
 *
 * Every failure past the point where the box is up goes through here, so there is no way out
 * of these endpoints that leaves the session blocked without saying so. See `own-box.js` for
 * why the closing never asks whether the box could be read.
 */
async function failOwnBox(res, paneId, kind, status, error) {
  const closed = await closeOwnBox(paneId, kind).catch(() => false);
  registry.refresh().catch(() => {});
  return res.status(status).json({
    error: `${error} ${closed ? 'Nothing is left open in the terminal.' : 'The box is still open: press Esc in the terminal.'}`,
  });
}

/** What to say when the box a command opens could not be read. `got` is `readOwnBox`'s. */
const unreadableBox = (what, got) =>
  !got.came
    ? `${what} did not come up.`
    : got.closed
      ? `${what} came up in a shape the panel could not read, so it has been closed and nothing was changed. Use the terminal for this one.`
      : `${what} came up in a shape the panel could neither read nor close. Press Esc in the terminal.`;

/** Where the cursor is. `Infinity` on the unnumbered `More models` row, below every number. */
const modelCursor = (dialog) => (dialog.cursorOnMore ? Infinity : dialog.cursorIndex);

/**
 * Walk the cursor round the window until every row of the list has been seen.
 *
 * On a short pane the picker shows three rows of five, so the menu the browser draws from
 * one read is missing two models — and the two it is missing are the two at the bottom,
 * which is where Sonnet and Haiku live. The box scrolls with the cursor and nothing else
 * moves it, so the only way to learn the rest is to step and re-read.
 *
 * Two things make that affordable rather than reckless. `Down` is one of the two keys in
 * this dialog that cannot commit anything — a digit writes the global default and `Enter`
 * writes it outright, and neither is ever sent from here — and the list **wraps**, so one
 * direction reaches every row and comes back to where it started.
 *
 * **The lap is the stop condition, not `… +N models`,** and that is deliberate. The count
 * is right at every size the panel actually produces (three rows at 80×23 and at 220×23,
 * two at 60×12 — `visible + N` is five in all of them), and it is one short at 60×10, where
 * the window degenerates to a single row. Nothing here is worth resting on a number that
 * has already been seen to be off by one: the walk stops when the cursor returns home, or
 * when two presses in a row teach it nothing, or on a read it cannot parse, or on the step
 * bound — never on a count. `total` stays in the parse result as what the box says, and is
 * not what this trusts.
 *
 * A completed lap leaves the cursor where it was found. A walk that stopped early does not,
 * so it is walked back. Nothing in the panel depends on where it sits, but somebody may be
 * looking at that terminal, and a menu that silently moved their selection is the panel
 * editing a screen it was only asked to read.
 */
async function readWholeModelList(paneId, first) {
  if (!first.partial) return first;

  const seen = new Map(first.options.map((o) => [o.index, o]));
  const home = modelCursor(first);
  let at = home;
  let lap = false;

  for (let i = 0; i < MODEL_STEPS; i += 1) {
    await sendKeys(paneId, 'Down');
    await new Promise((r) => setTimeout(r, MODEL_STEP_MS));
    const next = parseModelDialog(await capturePane(paneId, 40));
    if (!next) break; // stop rather than press on into a screen we stopped understanding
    for (const o of next.options) if (!seen.has(o.index)) seen.set(o.index, o);
    const moved = modelCursor(next);
    // A press that does not move the cursor is the end of a list that does not wrap.
    //
    // This is the stall test, and it is deliberately about the *cursor* rather than about
    // whether the press revealed a new row. "Two presses that taught us nothing, so stop"
    // was the first version and it was wrong for an ordinary reason: the window only
    // scrolls once the cursor reaches its edge, so walking from row 1 of a three-row window
    // spends two presses inside the rows already on screen. It stopped there — three models
    // of five, from exactly the state a freshly opened picker is in when the current model
    // is the first row. Caught by driving the real menu from a browser rather than by
    // driving the endpoint from a row the walk happened to start below.
    if (moved == null || moved === at) break;
    at = moved;
    if (at === home) {
      lap = true; // all the way round
      break;
    }
  }

  // Back to where it was found. Bounded and re-read, like every other step here.
  for (let i = 0; i < MODEL_STEPS && at !== home; i += 1) {
    const key = stepToward(at, home);
    if (!key) break;
    await sendKeys(paneId, key);
    await new Promise((r) => setTimeout(r, MODEL_STEP_MS));
    const now = parseModelDialog(await capturePane(paneId, 40));
    if (!now) break;
    at = modelCursor(now);
  }

  const options = [...seen.values()]
    .sort((a, b) => a.index - b.index)
    .map((o) => ({ ...o, cursor: o.index === at }));
  return {
    ...first,
    options,
    cursorIndex: Number.isFinite(at) ? at : null,
    cursorOnMore: at === Infinity,
    currentIndex: options.find((o) => o.current)?.index ?? null,
    total: options.length,
    // Honest rather than optimistic: a walk that never came home, over a box that claimed
    // more rows than it saw, is still a partial menu and the client should know it is
    // drawing one. A completed lap saw them all; v2.1.350's count includes `More models`.
    partial: !lap && options.length < (first.total ?? options.length),
  };
}

/** Open `/model` in this session and read what it offers. */
app.post('/api/sessions/:id/model/open', async (req, res) => {
  const session = registry.get(req.params.id);
  if (!session?.paneId) return res.status(404).json({ error: 'Unknown or read-only session.' });
  await inTurn(session.paneId, () => openModelPicker(session.paneId, res)).catch(async (err) => {
    if (!res.headersSent) await failOwnBox(res, session.paneId, 'model', 500, err.message);
  });
});

async function openModelPicker(paneId, res) {
  const before = await readPaneState(paneId);
  if (before.prompt || before.plan || before.question || before.state === 'needs-decision') {
    return res.status(409).json({ error: 'Answer what is open in the terminal first.' });
  }
  // Already up — from a previous open, or opened by hand. Just read it.
  const already = await capturePane(paneId, 40);
  let showing = parseModelDialog(already);
  if (showing?.cursorOnMore) {
    // The one row that offers no `s`, so which picker this is cannot be told from here.
    await sendKeys(paneId, 'Up');
    await new Promise((r) => setTimeout(r, MODEL_STEP_MS));
    showing = parseModelDialog(await capturePane(paneId, 40));
  }
  if (showing) {
    // `/config` leads to a picker with the same heading, whose only commit is the default
    // for every new session. The panel did not open it and cannot use it.
    if (!showing.sessionOnly) {
      return res.status(409).json({
        error: 'A model picker that only sets the default for new sessions is open in the terminal. Close it there first.',
      });
    }
    return res.json({ ok: true, dialog: await readWholeModelList(paneId, showing) });
  }
  // Up, and unreadable. Say which box, and get out of it rather than leaving the session
  // holding one the panel may have put there — the failure this exists to end was a 409
  // repeated forever over a picker nothing would close.
  if (holdsOwnBox(already, 'model') === 'titled') {
    return failOwnBox(res, paneId, 'model', 502, 'The model picker was already open, in a shape the panel could not read.');
  }

  if (before.state === 'dialog') {
    return res.status(409).json({ error: `${before.dialog} is open in the terminal.` });
  }
  if (paneLock.held(paneId)) {
    return res.status(409).json({ error: 'The panel is typing into this session. Try again in a moment.' });
  }

  try {
    await sendText(paneId, '/model');
  } catch (err) {
    return res.status(err instanceof PaneBlockedError ? 409 : 500).json({ error: err.message });
  }
  const got = await readOwnBox(paneId, 'model', parseModelDialog);
  if (!got.dialog) {
    registry.refresh().catch(() => {});
    return res.status(502).json({ error: unreadableBox('The model picker', got) });
  }
  if (!got.dialog.sessionOnly) {
    return failOwnBox(res, paneId, 'model', 502, 'The model picker did not offer to switch this session only, so nothing was changed.');
  }
  return res.json({ ok: true, dialog: await readWholeModelList(paneId, got.dialog) });
}

/** Escape out of it, leaving nothing open behind the panel. */
app.post('/api/sessions/:id/model/cancel', async (req, res) => {
  const session = registry.get(req.params.id);
  if (!session?.paneId) return res.status(404).json({ error: 'Unknown or read-only session.' });
  const closed = await inTurn(session.paneId, () => closeOwnBox(session.paneId, 'model')).catch(() => false);
  registry.refresh().catch(() => {});
  res.json({ ok: true, closed });
});

/**
 * Tell the roster what was just picked, and say what the label should read meanwhile.
 *
 * Both halves of the same fact, so they cannot disagree: the seed the next roster frame is
 * built from, and the name the answer carries back for the browser to paint straight away.
 * The model in the roster is scraped off the composer footer, which the terminal redraws in
 * its own time — until it does, the honest source for "what is this session running" is the
 * key this panel just pressed. A row `footerModelName` cannot read yields null, and then
 * nothing is seeded and nothing is painted: the label lags by a poll, exactly as it did
 * before, rather than being confidently wrong.
 */
function noteSwitched(paneId, target) {
  const footerModel = footerModelName(target);
  registry.noteModel(paneId, footerModel);
  return footerModel;
}

/**
 * Pick a model for this session, and only this session.
 *
 * The cursor is stepped one press at a time and the pane re-read after each, so a layout
 * that ever changes stops this rather than landing somewhere nobody chose. `s` commits.
 * **A digit would commit as the global default**, and `Enter` writes it outright — neither
 * is ever sent from here.
 */
app.post('/api/sessions/:id/model', async (req, res) => {
  const session = registry.get(req.params.id);
  if (!session?.paneId) return res.status(404).json({ error: 'Unknown or read-only session.' });

  const { paneId } = session;
  await inTurn(paneId, () => setModel(paneId, Number(req.body?.index), req.body?.expectLabel, res)).catch(
    async (err) => {
      if (!res.headersSent) await failOwnBox(res, paneId, 'model', 500, err.message);
    },
  );
});

async function setModel(paneId, wanted, expectLabel, res) {
  const fail = (status, error) => failOwnBox(res, paneId, 'model', status, error);

  for (let step = 0; step <= MODEL_STEPS; step += 1) {
    const text = await capturePane(paneId, 40);
    const dialog = parseModelDialog(text);
    if (!dialog) {
      // Not open is one answer; open and unreadable is a different one, and leaving that
      // second case alone is what used to strand a session behind its own picker.
      if (!holdsOwnBox(text, 'model')) return res.status(409).json({ error: 'The model picker is not open.' });
      return fail(409, 'The picker changed into something the panel could not read, so nothing was set.');
    }

    const target = dialog.options.find((o) => o.index === wanted);
    if (!target) {
      // On a short pane the box is a three-row window onto the list, so the row that was
      // clicked can be off screen entirely — which is not "no such option", it is "not
      // yet". Step toward it off the window's own bounds and re-read, the same discipline
      // as every other press here; `expectLabel` is checked the moment it comes into view,
      // which is still before anything is committed.
      const first = dialog.options[0]?.index;
      const last = dialog.options[dialog.options.length - 1]?.index;
      const key =
        dialog.windowed && wanted >= 1 && wanted <= (dialog.total ?? Infinity)
          ? wanted < first || dialog.cursorOnMore
            ? 'Up'
            : wanted > last
              ? 'Down'
              : null
          : null;
      if (!key) return fail(400, `Option ${wanted} is not on screen, so nothing was set.`);
      await sendKeys(paneId, key);
      await new Promise((r) => setTimeout(r, MODEL_STEP_MS));
      continue;
    }
    // The row that was clicked must still be the row at that number.
    if (expectLabel && expectLabel !== target.label) {
      return fail(409, 'The picker changed, so nothing was set. Open it again.');
    }

    // `stepToward` answers null for "arrived" and for "no idea where it is". Only one of
    // those may be followed by a commit.
    const at = modelCursor(dialog);
    if (at == null) return fail(409, 'The panel lost the cursor in the picker, so nothing was set.');
    const key = stepToward(at, wanted);
    if (key) {
      await sendKeys(paneId, key);
      await new Promise((r) => setTimeout(r, MODEL_STEP_MS));
      continue;
    }

    if (!dialog.sessionOnly) {
      return fail(409, 'The picker did not offer to switch this session only, so nothing was set.');
    }
    await sendKeys(paneId, 's');

    // `s` is not always the last key. See `parseModelConfirm`: mid-conversation the
    // switch is held behind one more box, and until it is answered nothing has changed.
    let after = await afterCommit(paneId, 'model', parseModelConfirm);
    const confirm = after.next;
    if (confirm) {
      // The click already said "switch to this" — the box only warns what it costs. But
      // it is answered with a digit, so the model it names has to be the model that was
      // asked for; anything else and we are reading a screen we don't understand.
      if (!confirmNames(confirm.target, target)) {
        return fail(409, `The terminal asked about "${confirm.target}", not ${target.label}, so nothing was changed.`);
      }
      await sendKeys(paneId, String(confirm.yesIndex));
      after = await afterCommit(paneId, 'model');
    }
    // Still up means the key didn't take.
    if (!after.gone) return fail(502, 'The picker did not accept the change.');

    const footerModel = noteSwitched(paneId, target);
    registry.refresh().catch(() => {});
    return res.json({ ok: true, model: target.label, footerModel, ...(confirm ? { reread: true } : {}) });
  }
  return fail(500, 'The cursor would not settle on that row, so nothing was set.');
}

/* ------------------------------------------------------------- effort --- */

/*
 * The effort slider. See `effort.js`, and read what it says each key writes before you
 * touch anything here. Since Claude Code v2.1.296 the slider offers `s` for this session
 * only, and that is the key used here: it writes nothing to disk, the same as the model
 * picker's `s`. An older screen offers no `s`. There `Enter` is the only way to commit,
 * and it writes a default for every new session, so the response's `scope` says which of
 * the two happened. The menu reads the same flag off the open dialog and says so before
 * anything is picked.
 */

const EFFORT_STEPS = 10; // five stops today; a bound, not a count

app.post('/api/sessions/:id/effort/open', async (req, res) => {
  const session = registry.get(req.params.id);
  if (!session?.paneId) return res.status(404).json({ error: 'Unknown or read-only session.' });
  await inTurn(session.paneId, () => openEffortSlider(session.paneId, res)).catch(async (err) => {
    if (!res.headersSent) await failOwnBox(res, session.paneId, 'effort', 500, err.message);
  });
});

async function openEffortSlider(paneId, res) {
  const before = await readPaneState(paneId);
  if (before.prompt || before.plan || before.question || before.state === 'needs-decision') {
    return res.status(409).json({ error: 'Answer what is open in the terminal first.' });
  }
  const already = await capturePane(paneId, 40);
  const showing = parseEffortDialog(already);
  if (showing) return res.json({ ok: true, dialog: showing });
  if (holdsOwnBox(already, 'effort') === 'titled') {
    return failOwnBox(res, paneId, 'effort', 502, 'The effort slider was already open, in a shape the panel could not read.');
  }

  if (before.state === 'dialog') {
    return res.status(409).json({ error: `${before.dialog} is open in the terminal.` });
  }
  if (paneLock.held(paneId)) {
    return res.status(409).json({ error: 'The panel is typing into this session. Try again in a moment.' });
  }

  try {
    await sendText(paneId, '/effort');
  } catch (err) {
    return res.status(err instanceof PaneBlockedError ? 409 : 500).json({ error: err.message });
  }
  const got = await readOwnBox(paneId, 'effort', parseEffortDialog);
  if (!got.dialog) {
    registry.refresh().catch(() => {});
    return res.status(502).json({ error: unreadableBox('The effort slider', got) });
  }
  return res.json({ ok: true, dialog: got.dialog });
}

app.post('/api/sessions/:id/effort/cancel', async (req, res) => {
  const session = registry.get(req.params.id);
  if (!session?.paneId) return res.status(404).json({ error: 'Unknown or read-only session.' });
  const closed = await inTurn(session.paneId, () => closeOwnBox(session.paneId, 'effort')).catch(() => false);
  registry.refresh().catch(() => {});
  res.json({ ok: true, closed });
});

/**
 * Move the marker onto a level, set Ultracode if asked, and commit.
 *
 * Nudged one press at a time with the pane re-read after each, so a scale that changes
 * shape stops this rather than landing somewhere nobody chose. It has gone from five stops
 * to six and back to five. Arrow keys and `Tab` write nothing. Only the commit key at the
 * end does, and `commitKey` picks the one that writes least.
 *
 * `ultracode` is optional. Omitted, the toggle is left as the pane shows it. It is refused
 * on the older screen, where Ultracode is a stop on the track rather than a toggle.
 */
app.post('/api/sessions/:id/effort', async (req, res) => {
  const session = registry.get(req.params.id);
  if (!session?.paneId) return res.status(404).json({ error: 'Unknown or read-only session.' });

  const wanted = String(req.body?.level || '');
  const ultracode = req.body?.ultracode;
  if (ultracode !== undefined && typeof ultracode !== 'boolean') {
    return res.status(400).json({ error: 'ultracode must be true or false.' });
  }

  const { paneId } = session;
  await inTurn(paneId, () => setEffort(paneId, wanted, ultracode, res)).catch(async (err) => {
    if (!res.headersSent) await failOwnBox(res, paneId, 'effort', 500, err.message);
  });
});

async function setEffort(paneId, wanted, ultracode, res) {
  const fail = (status, error) => failOwnBox(res, paneId, 'effort', status, error);

  // One more press than the scale has stops, plus one for the toggle.
  for (let step = 0; step <= EFFORT_STEPS + 1; step += 1) {
    const text = await capturePane(paneId, 40);
    const dialog = parseEffortDialog(text);
    if (!dialog) {
      if (!holdsOwnBox(text, 'effort')) return res.status(409).json({ error: 'The effort slider is not open.' });
      return fail(409, 'The slider changed into something the panel could not read, so nothing was set.');
    }
    if (!dialog.levels.some((l) => l.id === wanted)) {
      return fail(400, `“${wanted}” is not on the scale, so nothing was set.`);
    }
    if (ultracode !== undefined && dialog.ultracode === null) {
      return fail(400, 'This slider has no Ultracode toggle, so nothing was set.');
    }

    const key =
      nudgeToward(dialog, wanted) ||
      (ultracode !== undefined && dialog.ultracode !== ultracode ? 'Tab' : null);
    if (key) {
      await sendKeys(paneId, key);
      await new Promise((r) => setTimeout(r, 160));
      continue;
    }

    const commit = commitKey(dialog);
    await sendKeys(paneId, commit.key);
    // The box closes when it takes the key. Still open means nothing was committed.
    const { gone } = await afterCommit(paneId, 'effort');
    if (!gone) return fail(502, 'The slider did not take the key, so nothing was set.');
    registry.refresh().catch(() => {});
    return res.json({ ok: true, effort: wanted, ultracode: dialog.ultracode, scope: commit.scope });
  }
  // Nothing was committed, so nothing was written. Say so plainly.
  return fail(500, 'The marker would not settle on that level, so nothing was set.');
}

/**
 * Show this session's folder in Finder.
 *
 * `paneCwd`, not `cwd`, for the reason it always is: the transcript's directory is
 * rewritten when a session changes directory mid-conversation, and the folder you mean by
 * "this project" is the one it was launched in — the one its rail heading is named after.
 */
app.post('/api/sessions/:id/reveal', async (req, res) => {
  const session = registry.get(req.params.id);
  if (!session?.paneCwd) return res.status(404).json({ error: 'No folder for this session.' });
  try {
    res.json({ ok: true, folder: await revealInFinder(session.paneCwd) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

/**
 * Put a Terminal window on a session that hasn't got one.
 *
 * The other half of `+ new`'s "Open a Terminal window" checkbox: unticked, the session is a
 * detached tmux session with nothing on the desktop to look at, and this is how you go and
 * look at it. It is also the answer for a session whose window you closed hours ago — the
 * roster's `attached` is read live off tmux, so the button comes back on its own.
 *
 * The name is re-checked against tmux rather than trusted from the roster, which is up to a
 * poll stale: attaching to a session that has since exited would open a Terminal window on
 * an error, and the point of the button is to save you typing `tmux attach` yourself.
 *
 * No guard on what the session is doing, unlike `/close` — attaching sends no keys. It is
 * the one control here that cannot land a keystroke in the wrong place.
 */
app.post('/api/sessions/:id/terminal', async (req, res) => {
  const session = registry.get(req.params.id);
  if (!session?.tmuxSession) {
    return res.status(404).json({ error: 'No tmux session to attach to.' });
  }
  try {
    const live = await liveSessionNames();
    if (!live.includes(session.tmuxSession)) {
      return res.status(409).json({ error: `${session.tmuxSession} is not running any more.` });
    }
    await attachTerminal(session.tmuxSession);
    res.json({ ok: true, tmuxSession: session.tmuxSession });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

/**
 * Close a session — `/exit`, typed the way you would type it.
 *
 * Verified in a scratch session rather than assumed: `/exit` ends Claude Code, the
 * `zsh -ilc claude` it was launched under exits with it, and tmux drops the session. It
 * works while the session is busy, so there is no "wait for it to finish" case. The
 * transcript stays on disk; `claude --resume` is what reads one back.
 *
 * It refuses while something owns the pane. A permission box, a question, a plan approval
 * or a picker would take `/exit` as *typing into itself* — six characters into a text
 * field, or worse, digits landing on options. `interrupt` — above the composer's box —
 * is the way out of those, and then this works.
 */
app.post('/api/sessions/:id/exit', async (req, res) => {
  const session = registry.get(req.params.id);
  if (!session?.paneId) return res.status(404).json({ error: 'Unknown or read-only session.' });

  // Every way a pane can be holding something, including the ones that read as
  // `needs-decision` without a parsed box behind them — the `Switch model?` confirm is one,
  // and the startup trust gate sets no `dialog` at all, so testing only for
  // `state === 'dialog'` would have walked straight past it. `sendText` refuses these too;
  // this is here to say *which* rather than to be the guard. `heldBy` is the one spelling
  // of the test, shared with both relaunches.
  const held = heldBy(await readPaneState(session.paneId));
  if (held) {
    return res.status(409).json({
      error: `Not closed: ${held}. Answer or interrupt it first, then close.`,
    });
  }

  try {
    await sendText(session.paneId, '/exit');
    // It takes a moment to go. Refresh after, so the row leaves the rail on this response
    // rather than at the next poll.
    await new Promise((r) => setTimeout(r, 700));
    await registry.refresh().catch(() => {});
    res.json({ ok: true });
  } catch (err) {
    res.status(err instanceof PaneBlockedError ? 409 : 500).json({ error: err.message });
  }
});

/* ---------------------------------------------------------- settings --- */

/*
 * `<STATE_DIR>/config.json`, seen and changed from the panel.
 *
 * Three keys are writable — `bindHost`, `allowedOrigins` and `launchModel` — and one,
 * `sessionPrefix`, is shown and refused. `settings-file.js` owns every rule; these two
 * handlers own only the HTTP shape and the one gate that is a property of the *request*
 * rather than of the value: `isLoopbackRemote`, which guards the two exposure keys and
 * deliberately not `launchModel` — what a session starts on is not who can reach the panel.
 *
 * **Why the read reports two sets of values.** `HOST` and `SESSION_PREFIX` are resolved
 * once at boot, and the host's top rung is `$FOREMAN_HOST` — which on a machine whose
 * LaunchAgent still carries that key beats the file every time. So a surface that showed
 * only the file would let somebody edit a value the running panel is ignoring, save it,
 * see it saved, and reach a phone that has stopped answering with nothing anywhere saying
 * why. `live` is that fact, `hostSource` is which rung answered, and the modal says so in
 * place. Same reasoning as the boot line, aimed at a browser instead of a log.
 *
 * There is no credentials field here and there never will be — the forge is *detected*
 * from the repo's own origin and from what is registered in `~/.claude.json`
 * (`forge.js`), never configured, because a token in a world-readable JSON behind an
 * unauthenticated LAN panel is a worse liability than any convenience it buys.
 */

/** The read is not gated to loopback, deliberately: the modal has to *load* on a phone in
 *  order to show its exposure controls disabled with the reason. What it exposes is the
 *  allowlist and the bind host, which anything that has already reached this port can
 *  infer from the fact that it reached this port. */
/** The settings box's account list: live signed-in accounts first, then nicknamed ones that
 *  are not running now. The email is there for the row's hover, never its text. */
function accountsForSettings(nicknames) {
  const rows = accountReader.known().map((a) => ({
    uuid: a.uuid,
    email: a.email,
    plan: a.plan,
    folder: a.folder,
    configDir: a.configDir,
    nickname: nicknames[a.uuid] ?? null,
    live: true,
  }));
  for (const [uuid, nickname] of Object.entries(nicknames)) {
    if (!rows.some((r) => r.uuid === uuid)) {
      rows.push({ uuid, email: null, plan: null, folder: null, configDir: null, nickname, live: false });
    }
  }
  return rows;
}

app.get('/api/config', (req, res) => {
  const { config, notes, exists } = readConfigFile(CONFIG_FILE);
  // Read at launch rather than boot, so this is the model the *next* launch would use — and
  // an unknown stored id is said here, where the picker that fixes it is drawn.
  const launch = resolveLaunchModel({ config, file: CONFIG_FILE });
  res.json({
    file: CONFIG_FILE,
    exists,
    // What this software *is*, read off `package.json` at boot. Here rather than in the
    // page because `web/` may not carry a second copy of a fact the manifest already
    // states — the rail's footer would otherwise go on naming last month's repository
    // after a fork, and its version would drift from the tag by exactly one forgotten
    // edit. Both are `null` when the manifest could not be read, and the footer then
    // draws what it has: the mark with no link, or no version.
    version: VERSION,
    repoUrl: REPO_URL,
    // What the file holds, `null` for a key it does not have — which is a different fact
    // from the default and is drawn differently: "not set, using X" rather than "X".
    bindHost: typeof config.bindHost === 'string' ? config.bindHost : null,
    allowedOrigins: allowedOriginsFrom(config),
    sessionPrefix: typeof config.sessionPrefix === 'string' ? config.sessionPrefix : null,
    launchModel: config.launchModel === undefined ? null : readStoredModel(config.launchModel),
    defaults: { bindHost: DEFAULT_BIND_HOST, sessionPrefix: DEFAULT_SESSION_PREFIX, launchModel: DEFAULT_LAUNCH_MODEL },
    // What this panel is actually running on, and which rung answered for the host.
    // `launchModel` is `null` when the stored id is one no launch would accept.
    live: { host: HOST, hostSource: HOST_SOURCE, sessionPrefix: SESSION_PREFIX, launchModel: launch.model, hibernateAfter },
    // The picker's rows, from the one list a worker's dispatch also validates against, and
    // their names — with the stored id named too, so a hand-edited value still draws.
    launchModels: WORKER_MODELS,
    launchModelNames: workerModelNames(typeof config.launchModel === 'string' ? readStoredModel(config.launchModel) : null),
    launchModelError: launch.error,
    // Hibernation: what the file holds (`null` when absent), what the loop is using, and the
    // picker's rows from the one list (`web/hibernate-choices.js`).
    hibernateAfter: config.hibernateAfter === undefined ? null : config.hibernateAfter,
    hibernateChoices: HIBERNATE_CHOICES,
    hibernateRule: HIBERNATE_RULE,
    // Resolved, never `null`: absent reads as on (`resolveAutoHandover`), and the box draws it.
    autoHandover: resolveAutoHandover({ config }),
    autoHandoverAt: resolveAutoHandoverAt({ config }),
    // Accounts the roster has seen signed in, plus any the file names a nickname for that
    // are not running now — so a nickname can be cleared for an account that has gone.
    accounts: accountsForSettings(readNicknames(config)),
    nicknameMax: NICKNAME_MAX,
    nicknameRule: NICKNAME_RULE,
    // Whether *this* request could have written the exposure keys. The modal disables its
    // controls on it; the PATCH re-decides it server-side, so a disabled control that
    // somebody re-enables by hand still gets the 403.
    canEditExposure: isLoopbackRemote(req),
    remoteAddress: remoteAddressOf(req),
    bindHostRule: BIND_HOST_RULE,
    notes,
  });
});

app.patch('/api/config', (req, res) => {
  const body = req.body ?? {};

  /*
   * The one place in this panel where a LAN peer is refused something the machine itself
   * may do — and it is checked on `req.socket.remoteAddress`, never on the `Origin`
   * header.
   *
   * That distinction is the whole guard. `origin.js` allows a request carrying **no**
   * `Origin` at all, by construction, so that curl, the status hook and `mcp/foreman.js` work
   * without an allowlist anybody maintains — which means a LAN peer holding curl passes
   * the origin guard trivially. A loopback *origin* would therefore prove nothing here.
   * The peer address is written by the kernel and cannot be spelled.
   *
   * It does not reintroduce authentication and must not be read as a step toward it. The
   * 2026-08-27 ruling stands: no auth, and a LAN peer keeps every other capability this
   * panel has. What it may not do is widen its own reach.
   */
  if (touchesExposure(body) && !isLoopbackRemote(req)) {
    const seen = remoteAddressOf(req) || 'an address the socket did not report';
    return res.status(403).json({
      error:
        `Refused: ${EXPOSURE_KEYS.join(' and ')} can only be changed from the machine the panel ` +
        `runs on. This request came from ${seen}. Open the panel at http://127.0.0.1:${PORT} on ` +
        `that machine, or edit ${CONFIG_FILE} there and restart. ` +
        `Everything else this panel does is open to you — this one setting decides who else it is open to.`,
      remoteAddress: remoteAddressOf(req),
    });
  }

  const check = validateConfigPatch(body, { normalizeOrigin });
  if (!check.ok) return res.status(check.status).json({ error: check.error });
  if (!Object.keys(check.patch).length) {
    return res.status(400).json({ error: 'Nothing to change — send bindHost, allowedOrigins, launchModel, hibernateAfter, autoHandover, autoHandoverAt or accountNicknames.' });
  }

  const written = writeConfigFile(CONFIG_FILE, check.patch);
  if (!written.ok) return res.status(written.status).json({ error: written.error });

  /*
   * Both writable keys are read **once at boot** — `bindHost` by `server.listen`, and
   * `allowedOrigins` by the closure `originGuard`/`verifyOrigin` were wired with. So a
   * change to either takes effect at the next restart and not before, and the response
   * says which. Making the origins live was considered and left alone: it is a
   * security-sensitive path, `currentAllowed` caches for thirty seconds anyway, and a
   * control that half-applies is worse than one that plainly waits.
   *
   * Only a value that actually *moved* counts. Re-saving the host it already had must not
   * tell somebody to restart for nothing.
   */
  //
  // `launchModel` is the exception and never asks for one: it is read at each launch
  // (`launchModelArgs`), so the next session started picks it up, and a session already
  // running keeps the model it has.
  const restartRequired = written.changed.some((key) => BOOT_READ_KEYS.includes(key));
  // `hibernateAfter` is read at every pass; this makes the frame say it at once.
  autoHandoverOn = resolveAutoHandover({ config: written.config });
  autoHandoverAt = resolveAutoHandoverAt({ config: written.config });
  if (written.changed.includes('hibernateAfter')) {
    hibernateAfter = resolveHibernateAfter({ config: written.config });
    broadcastRoster();
  }
  // A nickname changes every tag on that account at once; the poll re-decorates the rows
  // and its diff broadcasts them.
  accountNicknames = readNicknames(written.config);
  if (written.changed.includes('accountNicknames')) registry.refresh().catch(() => {});
  const reasons = [];
  if (written.changed.includes('bindHost')) reasons.push('the bind host is read when the panel starts');
  if (written.changed.includes('allowedOrigins')) reasons.push('the origin allowlist is read when the panel starts');

  res.json({
    ok: true,
    file: CONFIG_FILE,
    bindHost: typeof written.config.bindHost === 'string' ? written.config.bindHost : null,
    allowedOrigins: allowedOriginsFrom(written.config),
    sessionPrefix: typeof written.config.sessionPrefix === 'string' ? written.config.sessionPrefix : null,
    launchModel: written.config.launchModel === undefined ? null : written.config.launchModel,
    live: {
      host: HOST,
      hostSource: HOST_SOURCE,
      sessionPrefix: SESSION_PREFIX,
      launchModel: resolveLaunchModel({ config: written.config, file: CONFIG_FILE }).model,
      hibernateAfter: resolveHibernateAfter({ config: written.config }),
    },
    hibernateAfter: written.config.hibernateAfter === undefined ? null : written.config.hibernateAfter,
    autoHandover: resolveAutoHandover({ config: written.config }),
    autoHandoverAt: resolveAutoHandoverAt({ config: written.config }),
    accounts: accountsForSettings(readNicknames(written.config)),
    changed: written.changed,
    restartRequired,
    restartReason: reasons.join('; '),
  });
});

/* ------------------------------------------------- account installs --- */

/*
 * The status hook and the status-line wrapper, per Claude config dir (`account-install.js`).
 * A second account reads only its own `settings.json`, so until that file holds both entries
 * its sessions send the panel nothing. The settings box lists every known dir with what its
 * file holds, and **a human presses Install** — never automatic, by ruling (Q4), because the
 * write reaches that account's running sessions within seconds.
 *
 * `:key` is an index into `KnownConfigDirs` — the default first, then every dir seen on a
 * live pane's own process — and never a path: this port answers the LAN with no auth, so a
 * folder named by the request would be a settings file written wherever it said. A GET
 * creates nothing on disk.
 */
app.get('/api/accounts/install', (req, res) => {
  res.json({ port: PORT, dirs: installRows(registry.configDirs.list(), { port: PORT }) });
});

app.post('/api/accounts/:key/install', (req, res) => {
  const dirs = registry.configDirs.list();
  const pick = resolveInstallKey(req.params.key, req.body, dirs);
  if (!pick.ok) return res.status(pick.status).json({ error: pick.error });
  const target = installTarget(pick.dir);
  let out;
  try {
    out = installAccount(target, { port: PORT });
  } catch (err) {
    return res.status(500).json({ error: `Install failed: ${err.message}` });
  }
  if (!out.ok) return res.status(409).json({ error: out.message, code: out.code });
  console.log(`[accounts] installed into ${target.configDir}${out.changed ? '' : ' (already in place)'}`);
  const row = installRows(dirs, { port: PORT })[Number(req.params.key)];
  res.json({ ok: true, changed: out.changed, backup: shortPath(out.backup), wrote: out.wrote.map((f) => shortPath(f)), row });
});

/* ------------------------------------------------------------ groups --- */

/*
 * Folders filed under names you chose. The rail's own folder headings are derived and
 * unopinionated; these are the opinion.
 *
 * Every write ends with a roster broadcast rather than a bare response, because the rail
 * redraws from one frame and both windows should see the same shelf.
 */

app.get('/api/groups', (_req, res) => {
  res.json({ groups: groups.list() });
});

app.post('/api/groups', (req, res) => {
  try {
    const group = groups.create(req.body?.name);
    broadcastRoster();
    res.json({ ok: true, group, groups: groups.list() });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.patch('/api/groups/:id', (req, res) => {
  try {
    let group = null;
    if (req.body?.name !== undefined) group = groups.rename(req.params.id, req.body.name);
    if (req.body?.collapsed !== undefined) {
      group = groups.setCollapsed(req.params.id, req.body.collapsed);
    }
    /* The `⋯` menu's swatch row. A slot outside the ring throws, which is the 400 below —
     * `setColour` is the only validator, so the route cannot disagree with the store about
     * what a slot is. */
    if (req.body?.colour !== undefined) group = groups.setColour(req.params.id, req.body.colour);
    if (!group) return res.status(404).json({ error: 'No such group.' });
    broadcastRoster();
    res.json({ ok: true, group, groups: groups.list() });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

/** Delete the shelf, keep the books — its folders go back to standing on their own. */
app.delete('/api/groups/:id', (req, res) => {
  if (!groups.remove(req.params.id)) return res.status(404).json({ error: 'No such group.' });
  broadcastRoster();
  res.json({ ok: true, groups: groups.list() });
});

/** File a folder under a group, or pass `groupId: null` to take it back out. */
app.post('/api/groups/assign', (req, res) => {
  try {
    groups.assign(req.body?.folder, req.body?.groupId ?? null);
    broadcastRoster();
    res.json({ ok: true, groups: groups.list() });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

/* ---------------------------------------------------------- snapshot --- */

/*
 * The bench, saved and put back — see `snapshot.js` for what a snapshot holds and, more
 * to the point, what it deliberately doesn't (groups, which survive on their own; the
 * queue, which must not be replayed into a conversation that no longer exists).
 */

/** Small enough to ride every roster frame; the entries themselves come from GET. */
const snapshotSummary = (sessions = registry.list()) => {
  const snap = snapshot.get();
  return {
    savedAt: snap?.savedAt ?? null,
    count: snap?.sessions.length ?? 0,
    drift: snapshot.drift(sessions, { asleep: asleepNames() }),
  };
};

app.get('/api/snapshot', (_req, res) => {
  const snap = snapshot.get();
  res.json({
    savedAt: snap?.savedAt ?? null,
    sessions: snap?.sessions ?? [],
    live: registry.list().map((s) => s.tmuxSession).filter(Boolean),
    drift: snapshot.drift(registry.list(), { asleep: asleepNames() }),
  });
});

/**
 * Save the roster as it stands.
 *
 * Which rows count, and what gets recorded about each, is `benchEntries` in `snapshot.js`
 * — a lead is saved, a worker isn't, and the folder is the pane's rather than the
 * transcript's. All three have reasons worth reading before changing.
 */
app.post('/api/snapshot', (_req, res) => {
  try {
    // Sleepers are part of the bench (the plan's Q5); a restore skips them while they sleep.
    const saved = snapshot.save([...benchEntries(registry.list()), ...sleeperEntries(hibernation.asleep())]);
    broadcastRoster();
    res.json({ ok: true, savedAt: saved.savedAt, sessions: saved.sessions });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/snapshot', (_req, res) => {
  snapshot.clear();
  broadcastRoster();
  res.json({ ok: true });
});

/**
 * Start everything in the snapshot that isn't already running.
 *
 * The loop itself is `restoreSessions` in `snapshot.js` — serial, one entry's failure
 * costing only itself, each step reported over the socket as it lands because the whole
 * request runs about a minute. What lives here is the two launchers it is handed.
 */
let restoring = false;

app.post('/api/snapshot/restore', async (req, res) => {
  const snap = snapshot.get();
  if (!snap?.sessions.length) return res.status(400).json({ error: 'Nothing saved yet.' });
  // `relaunching` too: a restore landing mid-relaunch would start fresh the very sessions
  // the relaunch had just exited to resume, and the relaunch would then skip them as live.
  if (hibernator.sleeping) return res.status(409).json({ error: 'A session is being put to sleep right now — try again in a few seconds.' });
  if (restoring || relaunching) {
    return res.status(409).json({ error: 'A relaunch or restore is already running.' });
  }

  const terminal = req.body?.terminal !== false;
  restoring = true;
  let results = [];
  const toPin = [];
  // Where each pin goes back to: the saved bench lists sessions in roster order, which puts
  // the pinned ones first and in the pinned group's own order (`benchEntries`).
  const pinOrder = snap.sessions.filter((e) => e.pinned).map((e) => e.tmuxSession || null);
  const startedAs = new Map(); // pane started here -> the name its entry was saved under

  try {
    const reserved = asleepNames();
    results = await restoreSessions(snap.sessions, {
      liveNames: await liveSessionNames(),
      // A saved entry whose name is asleep is skipped — "wake it from its row" — and nothing
      // else here may mint one either (the plan's Q5).
      reserved,
      // The same flags `/api/launch` gives a session opened by hand, for the same reason a
      // lead goes through `launchLead` below: a restored session must be *this* panel's
      // session, not a replay of what one looked like before the feature existed.
      startSession: async (opts) =>
        createSession({ ...opts, terminal, reserved, extraArgs: await standaloneArgs(), knownDirs: registry.configDirs.list() }),
      // A lead is not `createSession` with a different label. The brief, the `foreman` tools
      // and the permission stance are launch flags and files under `teams/`, so a saved
      // lead started the ordinary way comes back as an ordinary session that happens to be
      // called `lead` — and the rail, which reads the role off the name, badges it as the
      // lead anyway. The one row you would trust most, lying.
      //
      // Note what `launchLead` regenerates on the way through: brief, MCP config and
      // settings, from today's code and today's `team.json`. That is the right thing and
      // not an accident of reuse — a restored lead should be *this* lead, not a replay of
      // the one that was running before the reboot. It is also where the git check and the
      // one-lead-per-project refusal live, which is why neither is repeated here.
      startLead: async (folder, resume, configDir) =>
        (await launchLead(folder, { terminal, resume, reserved, configDir, via: 'snapshot restore' })).created,
      onStep: (done, entry) => {
        // Pins: the lead is pinned from birth by `launchLead`, whatever the snapshot
        // says, so only the ordinary rows need replaying here.
        if (done.state === 'started' && done.paneId && entry.pinned && !done.lead) {
          toPin.push(done.paneId);
        }
        if (done.state === 'started' && done.paneId) startedAs.set(done.paneId, entry.tmuxSession || null);
        for (const ws of wss.clients) send(ws, 'restore', done);
      },
    });
  } finally {
    restoring = false;
  }

  // Pins are pane-keyed and carry the tmux birthday, so they need the panes that exist now.
  if (toPin.length) await repin(toPin, 'snapshot restore');
  await carryPins(pinOrder, startedAs, 'snapshot restore');

  await registry.refresh().catch(() => {});
  broadcastRoster();
  res.json({ ok: true, results });
});

/* -------------------------------------------------------- relaunch --- */

/*
 * How long to wait for a session to go after `/exit` (`EXIT_GONE_TIMEOUT_MS`), what to call
 * one that did not (`STILL_UP`) and the wait itself (`waitNamesGone`) live in
 * `server/exit-session.js`, because the task close waits the same way.
 */

/** Set while a relaunch is running, for the same reason `restoring` exists. */
let relaunching = false;

/** The pinned group as tmux session names, top first, or null where a pane has none. */
async function pinnedNames() {
  const nameOf = new Map((await listPanes().catch(() => [])).map((p) => [p.paneId, p.tmuxSession]));
  return pins.order().map((paneId) => nameOf.get(paneId) ?? null);
}

/**
 * Put the pins a relaunch or restore just made back where their names were.
 *
 * Every re-pin lands at the bottom of the group (`PinStore#set`), and a lead is pinned from
 * birth by `launchLead` partway through the loop, so without this every relaunch reshuffled
 * the group into launch order. `startedAs` is the panes this run started, each with the name
 * its entry carried — a pin the run did not make is never moved (`carryPinOrder`).
 *
 * @param {Array<string|null>} wanted the group's names, top first, from before the run
 * @param {Map<string, string|null>} startedAs pane id -> the entry's saved session name
 */
async function carryPins(wanted, startedAs, via) {
  if (!startedAs.size) return;
  const nameOf = new Map((await listPanes().catch(() => [])).map((p) => [p.paneId, p.tmuxSession]));
  const current = pins.order().map((paneId) => ({
    paneId,
    name: startedAs.has(paneId) ? startedAs.get(paneId) : (nameOf.get(paneId) ?? null),
  }));
  pins.reorder(carryPinOrder(wanted, current, new Set(startedAs.keys())), { why: `${via}: carried the order over by name` });
}

/** Pin again the ordinary rows a restore, relaunch, move or wake just started. */
async function repin(paneIds, via) {
  const panes = new Map((await listPanes().catch(() => [])).map((p) => [p.paneId, p]));
  for (const paneId of paneIds) {
    const pane = panes.get(paneId);
    pins.set(paneId, true, { paneCreatedMs: pane?.createdMs ?? null, name: pane?.tmuxSession, why: `${via}: re-pin` });
  }
}

/**
 * Start these entries and put their pins back — the restore half of a relaunch, and the
 * whole of a **wake**. A refactor, not a launcher: `restoreSessions` with the same two
 * launchers every restart uses, so a lead goes through `launchLead` (today's brief, MCP
 * config and settings) and an ordinary session through `createSession` with
 * `standaloneArgs()`, both on `--model <launchModel>`.
 *
 * `reserved` is the sleepers' names, which nothing here may start or mint. A relaunch passes
 * them; a wake passes an empty set, because the entry it starts *is* the sleeper.
 *
 * @param {Array<object>} entries
 * @param {{terminal: boolean, pinOrder: Array<string|null>, reserved: Set<string>, via: string,
 *          onStep?: (done: object, entry: object) => void}} opts
 */
async function startEntries(entries, { terminal, pinOrder, reserved, via, onStep = () => {} }) {
  const toPin = [];
  const startedAs = new Map(); // pane started here -> the name its entry carried
  const results = await restoreSessions(entries, {
    liveNames: await liveSessionNames(),
    reserved,
    // A relaunch is the control for "I updated Claude Code" or "I changed a setting", so
    // it is also the control that hands a session today's brief — the flags are regenerated
    // here, not replayed from whatever the session was launched with an hour ago.
    startSession: async (opts) =>
      createSession({ ...opts, terminal, reserved, extraArgs: await standaloneArgs(), knownDirs: registry.configDirs.list() }),
    startLead: async (folder, resume, configDir) =>
      (await launchLead(folder, { terminal, resume, reserved, configDir, via })).created,
    onStep: (done, entry) => {
      if (done.state === 'started' && done.paneId && entry.pinned && !done.lead) toPin.push(done.paneId);
      if (done.state === 'started' && done.paneId) startedAs.set(done.paneId, entry.tmuxSession || null);
      onStep(done, entry);
    },
  });

  // Pins are pane-keyed and carry the tmux birthday, so they need the panes that exist now.
  // The lead is pinned from birth by `launchLead`, so only the ordinary rows are replayed.
  if (toPin.length) await repin(toPin, via);
  await carryPins(pinOrder, startedAs, via);
  return results;
}

/**
 * Close these bench entries, wait for their names to free, and put them back — the one
 * relaunch loop, shared by **relaunch all** and the bin's **restart one**.
 *
 * Exit each → wait → `restoreSessions`, where the entries are `relaunchEntries` against the
 * live roster rather than the saved slot (see `snapshot.js`: a relaunch must not spend the
 * maintainer's bench save, and a session id from Tuesday resumes nothing useful on Friday).
 *
 * Two rules live here rather than in either caller, so the two cannot drift apart:
 *
 *   **A session holding something is skipped, never forced.** The pane is re-read now —
 *   not trusted from the roster, which is a poll behind — for every way it can be busy,
 *   through `heldBy`: `prompt || plan || question || needs-decision || dialog`, the list
 *   `assertNotBlocked` already keeps. A permission box or the startup trust gate would take
 *   `/exit` as six characters typed into itself. Left alone, still running, and named in
 *   the result — which is also why it needs no special case in the restore below: it is
 *   still in `liveNames`, so `restoreSessions` skips it.
 *
 *   **Everything is reported.** Exited, resumed, skipped and why, failed and why. A
 *   half-relaunched machine that says "done" is the failure mode here.
 *
 * The exits all happen before any relaunch, rather than interleaved one at a time. That
 * costs a window where the bench is down — the last session waits out every restore ahead
 * of it — and buys the thing that matters: `restoreSessions` is reused exactly as it is,
 * with its serial loop, its per-entry failure isolation and its skip-what-is-already-live
 * rule doing double duty as the handler for the sessions this refused to touch. A second
 * loop that exited and relaunched in step would be a second launcher path, which is the
 * one thing this file has learned not to grow — and a restart of one session is this same
 * loop over a list of one, for the same reason.
 *
 * The caller holds the `relaunching` flag and has made its own refusals first; this neither
 * refreshes the roster nor broadcasts it, because each caller does both once, afterwards.
 *
 * @param {Array<object>} entries from `relaunchEntries` (or `relaunchOne`)
 * @param {{terminal: boolean, emit?: (step: object) => void}} opts
 * @returns {Promise<Array<object>>} one result per entry, `reason` set on a row left alone
 */
async function relaunchBench(entries, { terminal, via, emit = () => {} }) {
  const skipped = new Map(); // tmux session name -> why it was left alone
  // The pinned group by name, read before anything exits: the panes holding these pins are
  // about to go, and with them the only thing the store knows them by.
  const pinOrder = await pinnedNames();

  /* ---- exit: every entry that isn't holding something ---- */
  const exiting = [];
  for (const entry of entries) {
    const step = { folder: entry.folder, slug: entry.slug, name: entry.tmuxSession, phase: 'exit' };
    // Its account (`relaunchEntries` marks the rows): a resume its account would not find, a
    // bypass warning nothing answers, or an account it can't name — left alone before
    // anything is read or typed. It is still running, so `restoreSessions` skips its live name below.
    if (entry.skip) {
      skipped.set(entry.tmuxSession, entry.skip);
      emit({ ...step, state: 'skipped', reason: entry.skip });
      continue;
    }
    if (!entry.paneId) {
      skipped.set(entry.tmuxSession, 'no pane to close');
      emit({ ...step, state: 'skipped', reason: 'no pane to close' });
      continue;
    }

    const held = heldBy(await readPaneState(entry.paneId).catch(() => ({})));
    if (held) {
      const reason = `${held} — answer or interrupt it first`;
      skipped.set(entry.tmuxSession, reason);
      emit({ ...step, state: 'skipped', reason });
      continue;
    }

    try {
      // `sendText` re-reads the pane a third time and refuses the same states — it is the
      // backstop under the check above, not a duplicate of it.
      await sendText(entry.paneId, '/exit');
      exiting.push(entry);
      emit({ ...step, state: 'exited' });
    } catch (err) {
      skipped.set(entry.tmuxSession, err.message);
      emit({ ...step, state: 'skipped', reason: err.message });
    }
  }

  /* ---- wait for the names to actually free up ---- */
  const stillUp = await waitNamesGone(
    exiting.map((e) => e.tmuxSession),
    { liveSessionNames, timeoutMs: EXIT_GONE_TIMEOUT_MS },
  );
  for (const name of stillUp) {
    // It never went. Relaunching now would mint a `-2`, so it doesn't: the name stays
    // live, `restoreSessions` skips it, and the report says which.
    skipped.set(name, STILL_UP);
  }

  /* ---- restore, the same loop the snapshot uses ---- */
  const results = await startEntries(entries, {
    terminal,
    pinOrder,
    reserved: asleepNames(),
    via,
    onStep: (done) => emit({ ...done, phase: 'start', reason: skipped.get(done.name) ?? done.reason ?? null }),
  });

  // A skipped row was never exited, so `restoreSessions` reporting it as "already running"
  // is true but not the useful half; the reason it was left alone is.
  return results.map((r) => ({ ...r, reason: skipped.get(r.name) ?? r.reason ?? null }));
}

/**
 * Relaunch every session on the bench — the control for "I updated Claude Code".
 *
 * Two modes, and neither is a default the caller can fall into — an absent `mode` is a 400,
 * because "fresh" and "resume" differ by whether seventeen conversations survive and that
 * is not a thing to decide on someone's behalf.
 *
 * One guard of its own on top of `relaunchBench`'s two, and it is the feature rather than
 * trim around it: **not while a worker is live.** `liveWorkers` is the whole roster minus
 * the bench, by the same two tests the snapshot uses. Refused outright, naming the workers.
 * It is this endpoint's and not the loop's, because it exists for the reason this endpoint
 * touches *everything*; the single restart below deliberately does not carry it.
 */
/**
 * What a relaunch would touch, without touching it.
 *
 * The dialog asks for this before it offers the two buttons, so the refusal and the count
 * are the server's answer rather than the browser's — the bench rule lives in one place
 * (`relaunchEntries`, off `benchEntries`) and a page that re-derived it could offer to
 * relaunch a worker the endpoint would then refuse.
 *
 * `resumable` rather than the id itself: the browser has no use for a session id, and the
 * one thing it could do with it is send it back.
 */
app.get('/api/relaunch', async (_req, res) => {
  const sessions = registry.list();
  res.json({
    workers: liveWorkers(sessions).map((w) => w.tmuxSession || w.title).filter(Boolean),
    sessions: relaunchEntries(sessions, { resume: true }).map((e) => ({
      folder: e.folder,
      slug: e.slug,
      tmuxSession: e.tmuxSession,
      lead: e.slug === 'lead',
      resumable: Boolean(e.resume),
      skip: e.skip ?? null,
    })),
  });
});

app.post('/api/relaunch', async (req, res) => {
  const mode = req.body?.mode;
  if (mode !== 'fresh' && mode !== 'resume') {
    return res.status(400).json({ error: 'Pick a mode: "fresh" or "resume".' });
  }
  if (hibernator.sleeping) return res.status(409).json({ error: 'A session is being put to sleep right now — try again in a few seconds.' });
  if (relaunching || restoring) {
    return res.status(409).json({ error: 'A relaunch or restore is already running.' });
  }

  const terminal = req.body?.terminal !== false;
  // Taken before the first `await`, so two presses a moment apart cannot both get past the
  // check above while the roster refresh is in flight.
  relaunching = true;
  let results = [];

  try {
    // The roster is up to a poll behind, and this reads it to decide what to end.
    await registry.refresh().catch(() => {});
    const sessions = registry.list();

    const workers = liveWorkers(sessions);
    if (workers.length) {
      const names = workers.map((w) => w.tmuxSession || w.title).filter(Boolean);
      return res.status(409).json({
        error:
          `${workers.length} worker${workers.length === 1 ? ' is' : 's are'} still running ` +
          `(${names.join(', ')}). A worker can't be put back — no brief, no tools, and its ` +
          'worktree may be swept. Close the tasks first, then relaunch.',
        workers: names,
      });
    }

    const entries = relaunchEntries(sessions, { resume: mode === 'resume' });
    if (!entries.length) return res.status(400).json({ error: 'Nothing on the bench to relaunch.' });

    results = await relaunchBench(entries, {
      terminal,
      via: 'relaunch all',
      emit: (step) => {
        for (const ws of wss.clients) send(ws, 'relaunch', step);
      },
    });
  } finally {
    relaunching = false;
  }

  await registry.refresh().catch(() => {});
  broadcastRoster();

  res.json({
    ok: true,
    mode,
    results,
    started: results.filter((r) => r.state === 'started').length,
    resumed: results.filter((r) => r.state === 'started' && r.resumed).length,
    skipped: results.filter((r) => r.state === 'skipped').length,
    failed: results.filter((r) => r.state === 'failed').length,
  });
});

/* ------------------------------------------------ restart one session --- */

/**
 * Whether the bin's confirm box may offer "restart" for this row, and what it would do.
 *
 * Asked before the choices are drawn, for relaunch-all's reason: the refusal is the
 * server's answer (`relaunchOne`, off the bench rule), so the box never offers a restart
 * the endpoint would then refuse — a worker row simply gets the old box, close and cancel.
 * The pane is **not** judged here; what it is holding changes by the second, so that is
 * read at the press, not at the open.
 *
 * `resumable` and not the id, as above: the browser has no use for a session id.
 */
app.get('/api/sessions/:id/relaunch', (req, res) => {
  const session = registry.get(req.params.id);
  const plan = relaunchOne(session, { mode: 'resume' });
  if (plan.why === 'unknown') return res.status(404).json({ error: plan.error });
  if (plan.error) return res.json({ offered: false, why: plan.why, reason: plan.error });
  res.json({
    offered: true,
    name: plan.entry.tmuxSession,
    lead: isLeadEntry(plan.entry),
    resumable: Boolean(plan.entry.resume),
    pinned: plan.entry.pinned,
    bypass: plan.entry.skipPermissions,
  });
});

/**
 * Restart one session — `/exit`, then the same launch again, from the bin's confirm box.
 *
 * For "I changed a setting and this one session needs to pick it up", which used to be the
 * bin and then `+ new` by hand. It is relaunch-all over a list of one: `relaunchOne` builds
 * the entry (`relaunchEntries`, so the folder is `paneCwd`, the slug is `slugFor`'s, and
 * bypass, pin and resume id come from the same place), and `relaunchBench` runs it —
 * `/exit`, wait for the *name* to free (or `uniqueSessionName` mints a `-2`, silently and
 * for good), `restoreSessions`, re-pin. A lead goes back through `launchLead` and so gets
 * today's brief, MCP config and settings; an ordinary session through `createSession` with
 * `standaloneArgs()`. A resumed one gets them too: the launch flags beat the replayed
 * conversation (`docs/traps/launch.md`).
 *
 * Refused, rather than skipped, for a worker, a name it could not come back under, and a
 * pane holding something — see `relaunchOne`. **Not** refused because workers are live:
 * that is relaunch-all's guard, for relaunch-all's reason, and restarting a lead while its
 * workers run is precisely the case this exists for.
 *
 * It shares the `relaunching` flag with relaunch all and the restore, so none of the three
 * can overlap. `terminal` follows the old session unless the caller says otherwise: a
 * session that had a Terminal window attached gets one again, and one that didn't is not
 * handed a window nobody asked for.
 *
 * The outcome is the status code, so nothing reads a half-finished restart as done: 200
 * only when it started again; 409 when it was left running (with why); 500 when it closed
 * and then failed to start — the one outcome where the session is gone, which the message
 * says in as many words.
 */
app.post('/api/sessions/:id/relaunch', async (req, res) => {
  const mode = req.body?.mode;
  if (hibernator.sleeping) return res.status(409).json({ error: 'A session is being put to sleep right now — try again in a few seconds.' });
  if (relaunching || restoring) {
    return res.status(409).json({ error: 'A relaunch or restore is already running — try again when it finishes.' });
  }
  relaunching = true;

  let plan;
  let result;
  let terminal;
  try {
    // The roster is up to a poll behind, and the pane is what `/exit` would be typed into.
    await registry.refresh().catch(() => {});
    const session = registry.get(req.params.id);
    const live = session?.paneId ? await readPaneState(session.paneId).catch(() => null) : null;
    plan = relaunchOne(session, { mode, live });
    if (plan.error) return res.status(plan.status).json({ error: plan.error, why: plan.why });

    terminal = typeof req.body?.terminal === 'boolean' ? req.body.terminal : Boolean(session.attached);
    [result] = await relaunchBench([plan.entry], { terminal, via: 'restart one' });
  } catch (err) {
    // Every step inside `relaunchBench` already catches its own failures, so this is a
    // safety net, and it does not know how far the restart got — so it does not guess.
    result = { state: 'broken', error: err.message };
  } finally {
    relaunching = false;
  }

  await registry.refresh().catch(() => {});
  broadcastRoster();

  const name = result?.name || plan?.entry?.tmuxSession || 'The session';
  if (result?.state === 'started') {
    const made = result.paneId ? registry.byPane(result.paneId) : null;
    return res.json({
      ok: true,
      mode,
      name,
      lead: Boolean(result.lead),
      resumed: Boolean(result.resumed),
      sessionId: made?.id ?? null,
    });
  }
  if (result?.state === 'skipped') {
    return res.status(409).json({
      error:
        result.reason === STILL_UP
          ? `${name} was sent /exit but had not closed after ${EXIT_GONE_TIMEOUT_MS / 1000} seconds, ` +
            'so it was not started again. Check its terminal.'
          : `Not restarted: ${result.reason || 'it was still running'}. ${name} was left as it is.`,
      name,
    });
  }
  if (result?.state === 'broken') {
    return res.status(500).json({
      error: `The restart stopped part-way: ${result.error}. Check the rail for whether ${name} is still running.`,
      name,
    });
  }
  res.status(500).json({
    error:
      `${name} closed, but did not start again: ${result?.error || 'no reason given'}. ` +
      'Start it again from + new.',
    name,
  });
});

/* ------------------------------------------------- move to another account --- */

/*
 * Moving one session to another Claude account (the multi-account plan's item 8). The steps
 * and every refusal are `server/move-session.js`'s; these two routes only fetch what it needs
 * — the live row, the pane as read now, the known dirs — and hand it the panel's own `/exit`,
 * relaunch and pin machinery. The account is always a **key** into the detected dirs, never a
 * path: the panel is LAN-reachable with no authentication, by ruling (the plan's T7).
 */

/** The accounts this row could move to, by key, each with why it can't when it can't. */
async function moveChoices(session) {
  const dirs = registry.configDirs.list();
  const choices = await launchAccountChoices(dirs, { nicknames: accountNicknames });
  return { dirs, targets: moveTargets(session, choices, dirs) };
}

/**
 * Whether the bin's box may offer **Move to <account>…** for this row. Asked before the box is
 * drawn, restart-one's rule, so it never offers a move the endpoint would then refuse. The pane
 * itself is judged at the press. `offered: false` with no targets means there is no other
 * signed-in account, and the box shows nothing at all.
 */
app.get('/api/sessions/:id/move', async (req, res) => {
  const session = registry.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'Unknown session.' });
  const { targets } = await moveChoices(session);
  const out = targets.map((t) => {
    const plan = planMove(session, { targetDir: t.dir, targetLabel: t.label });
    return { key: t.key, label: t.label, ok: !plan.error, why: plan.why ?? null, reason: plan.error ?? null };
  });
  res.json({
    offered: out.some((t) => t.ok),
    targets: out,
    from: session.account?.nickname || session.account?.folder || null,
    lead: session.team?.role === 'lead',
  });
});

/**
 * Move it: `/exit`, wait for the name, copy the conversation into the other account, check the
 * copy byte for byte, resume it there under the same name and pin, and say so. The original is
 * never touched (the maintainer's answer to Q2). Shares `relaunching` with relaunch, restore
 * and wake, so none of them can overlap.
 *
 * The status code is the outcome: 200 moved; 4xx refused with the session left as it was; 500
 * closed and then stopped part-way, with the message saying exactly where and how to get it
 * back on the old account.
 */
app.post('/api/sessions/:id/move', async (req, res) => {
  if (hibernator.sleeping) return res.status(409).json({ error: 'A session is being put to sleep right now — try again in a few seconds.' });
  if (relaunching || restoring) {
    return res.status(409).json({ error: 'A relaunch, restore, wake or move is already running — try again when it finishes.' });
  }
  relaunching = true;

  let out;
  try {
    await registry.refresh().catch(() => {});
    const session = registry.get(req.params.id);
    if (!session) {
      const asleep = hibernation.bySessionId(req.params.id);
      out = asleep
        ? { ok: false, status: 409, error: planMove(null, { asleep: true }).error }
        : { ok: false, status: 404, error: 'Unknown session.' };
    } else {
      const { targets } = await moveChoices(session);
      const target = targets.find((t) => t.key === Number(req.body?.account));
      if (!target) {
        out = { ok: false, status: 400, error: 'That isn’t an account this session can move to — reopen the box and pick again.' };
      } else {
        const live = await readPaneState(session.paneId).catch(() => null);
        const plan = planMove(session, { targetDir: target.dir, targetLabel: target.label, live });
        if (plan.error) {
          out = { ok: false, status: plan.status, error: plan.error, why: plan.why };
        } else {
          const terminal = typeof req.body?.terminal === 'boolean' ? req.body.terminal : Boolean(session.attached);
          out = await moveSession(
            plan,
            session,
            {
              pinnedNames,
              exit: (t) =>
                exitAndWait(t, {
                  sendText,
                  sendKeys,
                  capturePane: (paneId) => capturePane(paneId, 40),
                  readPaneState,
                  liveSessionNames,
                }),
              startEntries: (entries, opts) => startEntries(entries, { ...opts, via: 'move to another account' }),
              reserved: asleepNames,
              post: ({ text, lead, folder }) => {
                console.log(`move: ${text}`);
                if (lead) room.post(folder, { from: 'panel', to: 'lead', kind: 'system', event: 'moved', text });
              },
            },
            { terminal },
          );
        }
      }
    }
  } catch (err) {
    // Every step inside `moveSession` catches its own failures, so this is a safety net that
    // does not know how far the move got — so it does not guess.
    out = { ok: false, status: 500, error: `The move stopped part-way: ${err.message}. Check the rail for whether it is still running.` };
  } finally {
    relaunching = false;
  }

  await registry.refresh().catch(() => {});
  broadcastRoster();

  if (!out.ok) return res.status(out.status).json({ error: out.error, why: out.why ?? out.stage ?? null });
  const made = out.paneId ? registry.byPane(out.paneId) : null;
  res.json({ ok: true, name: out.name, lead: out.lead, from: out.from, to: out.to, sessionId: made?.id ?? null });
});

/* ------------------------------------------------------------ hibernation --- */

/*
 * The sleepers' routes. There is **no route that puts a session to sleep**: hibernation is
 * automatic only, by the maintainer's ruling of 2026-10-29, and the loop (`hibernator`) is
 * the one sleeper. What a person can do is wake one, forget one, and keep one awake — every
 * one of them keyed by **tmux session name**, because a sleeper has no pane and pane ids
 * reset anyway.
 */

/** Every sleeper, as the frame carries them — for anything that would rather not hold a socket. */
app.get('/api/asleep', (_req, res) => {
  res.json({
    asleep: hibernation.asleep().map((r) => ({ ...r, waiting: hibernation.heldCount(r.name) })),
    hibernation: { after: hibernateAfter, keepAwake: hibernation.keepAwake() },
  });
});

/**
 * Whether this live session would be put to sleep, and if not why — in words, for the pane
 * header's tooltip. Read fresh off the pane at the moment it is asked, which is why it is a
 * route asked on hover and never a field on the frame: a reason per row per poll would be a
 * tmux capture per row every two seconds.
 */
app.get('/api/sessions/:id/sleep', async (req, res) => {
  const session = registry.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'Unknown session.' });
  // `?beside=watched` is the header's own ask: it is on screen, so "open in a browser" is
  // always true there, and the reason worth reading is the one behind it. `watched` still
  // says that half, so nothing is hidden — it is just not the whole answer.
  const besideWatched = req.query.beside === 'watched';
  const verdict = await hibernator.verdict(session, { besideWatched });
  res.json({
    name: session.tmuxSession ?? null,
    after: hibernateAfter,
    keepAwake: session.tmuxSession ? hibernation.isKeepAwake(session.tmuxSession) : false,
    watched: watchedSessionIds().has(session.id),
    ok: verdict.ok,
    rule: verdict.ok ? null : verdict.rule,
    why: verdict.ok ? null : verdict.why,
  });
});

/**
 * Wake a sleeper: start it again in the same folder, under the same name and role, on
 * `--resume` of the same conversation, on the panel's launch model — the restore half of a
 * relaunch (`startEntries`), not a new launcher.
 *
 * It holds the `relaunching` flag, so a relaunch, a restore and the sleep loop all stand
 * aside while it runs, and it refuses while one of them holds it. It refuses a name
 * something else is now running under — a stranger took it, and a wake would come back as
 * `-2`, which is exactly what reserving the name exists to prevent. It passes **no**
 * reserved names: its own is the one it must be given.
 *
 * The body is `wakeSleeper`, below, which a group room's `wake N asleep` calls too.
 *
 * On success: the pin goes back exactly where its row is drawn (`drawnNames` →
 * `carryPinOrder`), the idle clock starts now (a resume does not move `lastActivity` —
 * measured), everything held for it moves into the new pane's queue **in order** (so it is
 * delivered by the ordinary flusher, through `PaneLock` → `assertNotBlocked`, as the session
 * goes idle), the record goes, and a lead's room says so. On failure the record **stays** —
 * the conversation is still on disk and Wake can be pressed again — and the error goes back
 * to the button.
 */
app.post('/api/asleep/:name/wake', async (req, res) => {
  const name = req.params.name;
  if (!hibernation.get(name)) return res.status(404).json({ error: 'That session is not asleep.' });
  const busy = wakeRefusal();
  if (busy) return res.status(409).json({ error: busy });
  relaunching = true;
  let out;
  try {
    out = await wakeSleeper(name);
  } finally {
    relaunching = false;
  }
  await finishWakes();
  if (!out.ok) return res.status(out.status).json({ error: out.error, name });
  const made = out.paneId ? registry.byPane(out.paneId) : null;
  res.json({
    ok: true,
    name: out.name,
    paneId: out.paneId,
    lead: out.lead,
    resumed: out.resumed,
    sessionId: made?.id ?? null,
    queued: out.queued,
  });
});

/** Why no wake may start right now, in words, or `null`. Asked once per press — a room's
 *  wake asks it once for the whole run and then holds the flag, so nothing can slip in
 *  between two of its wakes. */
function wakeRefusal() {
  if (hibernator.sleeping) return 'A session is being put to sleep right now — try again in a few seconds.';
  if (relaunching || restoring) return 'A relaunch, restore or wake is already running — try again when it finishes.';
  return null;
}

/** After one or more wakes: the roster read once and sent once, so the browser's next frame
 *  carries every woken row rather than the first of them. */
async function finishWakes() {
  await registry.refresh().catch(() => {});
  broadcastRoster();
}

/**
 * Wake one sleeper — **the** wake, the one function both the sleeper pane's Wake and a
 * room's `wake N asleep` call, so there is no second launcher. The caller has made the
 * refusals (`wakeRefusal`) and **holds `relaunching`** for as long as it is waking; this
 * neither takes nor releases it, and neither refreshes nor broadcasts the roster
 * (`finishWakes`, once, afterwards).
 *
 * @returns {Promise<{ok: true, name: string, paneId: string|null, lead: boolean,
 *   resumed: boolean, queued: number} | {ok: false, status: number, error: string}>}
 */
async function wakeSleeper(name) {
  const record = hibernation.get(name);
  if (!record) return { ok: false, status: 404, error: `${name} is not asleep any more.` };

  let result;
  try {
    if ((await liveSessionNames()).includes(name)) {
      return {
        ok: false,
        status: 409,
        error: `Something else is running under ${name} now, so it can’t wake under its own name. Close that session first.`,
      };
    }
    const entry = {
      folder: record.folder,
      slug: record.slug,
      tmuxSession: name,
      skipPermissions: Boolean(record.bypass),
      pinned: Boolean(record.pinned),
      resume: record.sessionId,
      // The account it slept on, and the file `restoreSessions` checks the resume against.
      configDir: recordConfigDir(record),
      transcriptPath: record.transcriptPath ?? null,
    };
    // The group as drawn, this sleeper included: `carryPinOrder` puts the woken pin back
    // below the live row nearest above where it is drawn now, which is exactly that place.
    const pinOrder = await drawnNames();
    // A Terminal window only if one was attached when it slept — restart-one's rule.
    [result] = await startEntries([entry], { terminal: Boolean(record.attached), pinOrder, reserved: new Set(), via: 'wake' });
  } catch (err) {
    result = { state: 'failed', error: err.message };
  }

  if (result?.state !== 'started') {
    const why = result?.error || (result?.state === 'skipped' ? 'its name was taken' : 'it did not start');
    return { ok: false, status: 500, error: `${name} did not wake: ${why}. It is still asleep — try Wake again.` };
  }

  hibernator.woke(result.name);
  if (record.pinned) {
    const rank = result.paneId ? pins.rank(result.paneId) : null;
    pins.note(
      'woke',
      result.paneId,
      result.name,
      rank == null ? 'wake: it slept pinned and was NOT re-pinned' : `wake: re-pinned at position ${rank + 1}`,
    );
  }
  const paneCreatedMs = result.paneId
    ? ((await listPanes().catch(() => [])).find((p) => p.paneId === result.paneId)?.createdMs ?? null)
    : null;
  const held = hibernation.takeHeld(name);
  let delivered = 0;
  for (const item of held) {
    if (!result.paneId) break;
    try {
      queue.add(result.paneId, item.text, { paneCreatedMs });
      delivered += 1;
    } catch (err) {
      console.warn(`hibernate: a message held for ${name} could not be queued — ${err.message}`);
    }
  }
  hibernation.remove(name);
  if (result.name !== name) console.warn(`hibernate: ${name} woke as ${result.name}`);
  if (record.lead) {
    room.post(record.folder, { from: 'panel', to: 'lead', kind: 'system', event: 'awake', text: 'The lead was woken.' });
  }
  console.log(`hibernate: ${name} woke${delivered ? `, ${delivered} held message${delivered === 1 ? '' : 's'} queued` : ''}`);
  return {
    ok: true,
    name: result.name,
    paneId: result.paneId ?? null,
    lead: Boolean(result.lead),
    resumed: Boolean(result.resumed),
    queued: delivered,
  };
}

/**
 * The members of a group room that are asleep, by tmux session name, in the room's own order
 * — decided exactly as the post fan-out decides whose copy is **held**: the member resolved
 * to no live row (`unknown`, never `not-a-participant`), and its stored tmux session name has
 * a sleep record. One question, one answer, so the button cannot wake somebody a post would
 * not have held for, nor miss somebody it would.
 */
function roomSleepers(room, sessions) {
  const names = [];
  for (const entry of resolveMembers(room?.members, sessions)) {
    const name = typeof entry.member?.tmuxSession === 'string' ? entry.member.tmuxSession.trim() : '';
    if (entry.row || entry.reason !== UNKNOWN || !name) continue;
    if (hibernation.has(name) && !names.includes(name)) names.push(name);
  }
  return names;
}

/**
 * `wake N asleep` in a group room's pane: wake every member of that room that is asleep,
 * **one after another**, each through `wakeSleeper` — the same function the sleeper pane's
 * Wake calls, so a room's wake is N ordinary wakes and never a second launcher. Each comes
 * back under its own name on `--resume` of its own conversation, on the launch model, with
 * everything held for it — this room's posts among them — moved into its new pane's queue in
 * order.
 *
 * A server route rather than N presses from the browser, for three reasons. **The flag is
 * held for the whole run**: `relaunching` is taken once and kept across every wake, so a
 * relaunch, a restore, the sleep loop or a second press cannot land *between* two of them —
 * a second press while one runs is a 409 here, not a browser-side courtesy. **Who is asleep is
 * the server's answer** (`roomSleepers`, the fan-out's own rule), not the browser's mirror of
 * it, which only decides whether the button is drawn. And **the run finishes if the tab
 * closes**, with one answer naming every member.
 *
 * One member failing does not stop the rest: every member gets a line, `woken` or `failed`
 * with the reason in words, and the answer is a 200 whenever the run itself ran. A human
 * press only — nothing calls this on a post, a timer or a member's arrival, and no `foreman`
 * tool reaches it.
 *
 *   404  no such room
 *   409  a wake, relaunch, restore or sleep is running; or nobody in the room is asleep
 */
app.post('/api/rooms/:id/wake-asleep', async (req, res) => {
  const room = rooms.get(req.params.id);
  if (!room) return res.status(404).json({ error: `There is no room ${req.params.id}.`, code: 'no-room' });
  const busy = wakeRefusal();
  if (busy) return res.status(409).json({ error: busy });
  const names = roomSleepers(room, registry.list());
  if (!names.length) return res.status(409).json({ error: `Nobody in “${room.name}” is asleep.` });

  relaunching = true;
  const results = [];
  try {
    for (const name of names) {
      let out;
      try {
        out = await wakeSleeper(name);
      } catch (err) {
        out = { ok: false, error: `${name} did not wake: ${err.message}. It is still asleep.` };
      }
      results.push(
        out.ok
          ? { name, state: 'woken', paneId: out.paneId, queued: out.queued }
          : { name, state: 'failed', error: out.error },
      );
    }
  } finally {
    relaunching = false;
  }
  await finishWakes();
  const woken = results.filter((r) => r.state === 'woken').length;
  console.log(`hibernate: room ${room.id} woke ${woken} of ${results.length}`);
  res.json({ ok: true, room: room.id, results });
});

/**
 * Forget a sleeper — the bin on a sleeping row (the plan's Q4). The row and anything held for
 * it go; the conversation stays on disk, where `claude --resume` can still reach it. Not a
 * sleep control, so ruling 1 is untouched.
 */
app.delete('/api/asleep/:name', async (req, res) => {
  if (hibernator.sleeping) return res.status(409).json({ error: 'A session is being put to sleep right now — try again in a few seconds.' });
  if (relaunching || restoring) {
    return res.status(409).json({ error: 'A relaunch, restore or wake is running — try again when it finishes.' });
  }
  // A pinned sleeper leaves the order with its record, so the sleepers anchored under it are
  // re-anchored from the order as drawn first — or they would drop to the bottom.
  const before = hibernation.get(req.params.name)?.pinned ? await drawnNames() : null;
  const gone = hibernation.forget(req.params.name);
  if (!gone?.record) return res.status(404).json({ error: 'That session is not asleep.' });
  if (before) {
    const why = `UI forgot a pinned sleeper (${uiFrom(req)})`;
    pins.note('unpinned', null, req.params.name, why);
    reanchorSleepers(before.filter((n) => n !== req.params.name), why);
  }
  res.json({ ok: true, name: req.params.name, dropped: gone.dropped, transcriptPath: gone.record.transcriptPath ?? null });
});

/**
 * Pin a sleeper, or let it go — the star on a sleeping row, by the maintainer's ruling of
 * 2026-10-31. Its pin is its record's (`pinned`, `pinAfter`), never `PinStore`'s, which is
 * keyed by a pane a sleeper does not have; a wake hands it over to the store.
 *
 * Absent `pinned` means "the other one", as the live row's star. A pin goes to the bottom of
 * the group as drawn, as a live row's new pin does; an unpin takes it out and re-anchors the
 * sleepers that sat under it, so it alone moves — back among its folder's rows. Refused while
 * a sleep, a wake, a relaunch or a restore runs, `forget`'s rule, because each of those reads
 * or writes this record's pin.
 *
 *   404  not asleep
 *   409  a sleep, wake, relaunch or restore is running
 */
app.post('/api/asleep/:name/pin', async (req, res) => {
  const name = req.params.name;
  const record = hibernation.get(name);
  if (!record) return res.status(404).json({ error: 'That session is not asleep.' });
  if (hibernator.sleeping) return res.status(409).json({ error: 'A session is being put to sleep right now — try again in a few seconds.', pinned: Boolean(record.pinned) });
  if (relaunching || restoring) {
    return res.status(409).json({ error: 'A relaunch, restore or wake is running — try again when it finishes.', pinned: Boolean(record.pinned) });
  }
  const pinned = req.body?.pinned === undefined ? !record.pinned : Boolean(req.body.pinned);
  if (pinned !== Boolean(record.pinned)) {
    const drawn = await drawnNames();
    if (pinned) {
      const bottom = drawn.filter(Boolean).at(-1) ?? null;
      hibernation.update(name, { pinned: true, pinAfter: bottom });
      pins.note('pinned', null, name, `UI pin of a sleeper (${uiFrom(req)})`);
    } else {
      const why = `UI unpin of a sleeper (${uiFrom(req)})`;
      hibernation.update(name, { pinned: false, pinAfter: null });
      pins.note('unpinned', null, name, why);
      reanchorSleepers(drawn.filter((n) => n !== name), why);
    }
  }
  res.json({ ok: true, name, pinned });
});

/**
 * Drop what is waiting for a sleeper — the `×` on its `waiting N` tag, by the maintainer's
 * ruling of 2026-10-31: one click, no confirm. Only the held messages go; the record stays,
 * so it is still asleep, still wakes, and keeps its keep-awake. Forget is unchanged. No
 * relaunch guard: a wake drains with `takeHeld` in one step, so a drop lands either before
 * it (and the wake delivers nothing) or after it (and finds nothing to drop).
 */
app.delete('/api/asleep/:name/held', (req, res) => {
  const dropped = hibernation.dropHeld(req.params.name);
  if (dropped === null) return res.status(404).json({ error: 'That session is not asleep.' });
  res.json({ ok: true, name: req.params.name, dropped });
});

/**
 * Keep a session awake, or let it sleep again — ruling 3, per session, by **name**. Accepted
 * for a live session or a sleeper, refused for a name the panel knows nothing about, because
 * a keep-awake for nobody is a setting that would quietly catch whoever is named that next.
 */
app.post('/api/asleep/keep-awake', (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const on = req.body?.on;
  if (!name) return res.status(400).json({ error: 'Which session? Send its tmux session name as `name`.' });
  if (typeof on !== 'boolean') return res.status(400).json({ error: '`on` must be true or false.' });
  const known = hibernation.has(name) || hibernation.isKeepAwake(name) || registry.list().some((s) => s.tmuxSession === name);
  if (!known) return res.status(404).json({ error: `No session is running or asleep under ${name}.` });
  hibernation.setKeepAwake(name, on);
  res.json({ ok: true, name, keepAwake: on });
});

/* -------------------------------------------------------- completion --- */

/** Slash commands this session accepts — built-ins, plugins, skills, project files. */
app.get('/api/sessions/:id/commands', async (req, res) => {
  const session = registry.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'Unknown session.' });
  try {
    // A session on another account has that account's commands, skills and plugins, not the
    // default's; the dir is the one detected off its process. Anything else reads `~/.claude`.
    res.json({ commands: await listCommands(session.cwd, rowConfigDir(session) || undefined) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/** Files under the session's working directory, for `@` mentions. */
app.get('/api/sessions/:id/files', async (req, res) => {
  const session = registry.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'Unknown session.' });
  try {
    res.json({ files: await findFiles(session.cwd, String(req.query.q || ''), 20) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/* ------------------------------------------------------------ websocket --- */

const server = http.createServer(app);

/*
 * The socket is checked at the handshake, and it is the reason `origin.js` exists.
 *
 * A WebSocket handshake is **not subject to CORS and triggers no preflight** — the browser
 * sends `Origin` and the server is expected to look at it. Nothing did. So any `http://`
 * page could open `ws://<this-mac>:<port>/ws`, be handed the full roster the moment it
 * connected (see `wss.on('connection')` below, which sends it unprompted), `subscribe` to
 * any transcript on this Mac, and send `markRead`. And the roster's `id` is the session
 * UUID `/hook` accepts, so the same page could then write false status for any session.
 *
 * `verifyClient` refuses the upgrade with a 403 before any of that: the socket never
 * opens, so the roster is never sent. Again — a browser guard, not authentication. A LAN
 * peer with a websocket client and no `Origin` header is allowed, exactly as ruled.
 */
const wss = new WebSocketServer({
  server,
  path: '/ws',
  verifyClient: verifyOrigin({ port: PORT, config: { allowedOrigins: ALLOWED_ORIGINS } }),
});

/**
 * Live transcript subscriptions, keyed by client and then by *slot*.
 *
 * A slot is one pane of the panel. There was exactly one before split view, and
 * subscribing simply replaced whatever the socket was watching; now a client can hold
 * two at once and every message is stamped with the slot it belongs to, so the browser
 * knows which half of the screen it is for.
 */
const subs = new WeakMap(); // ws -> Map(slot -> sub)

function send(ws, type, data) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type, ...data }));
}

function slotsOf(ws) {
  let map = subs.get(ws);
  if (!map) {
    map = new Map();
    subs.set(ws, map);
  }
  return map;
}

async function subscribe(ws, sessionId, slot = 'a') {
  unsubscribe(ws, slot);
  // A slot shows a session or a bot, never both — see `botSubs` below.
  botSubs.unsubscribe(ws, slot);
  // A sleeper is not in the roster, but its conversation is opened read-only — on the desktop
  // and on the phone — so a miss falls back to the sleep record by its `sessionId`
  // (`readableSession`, item 6's one lookup), and the path read is the one the panel wrote
  // down when it put the session to sleep, never one a client sent. A record carries no
  // `paneId`, which keeps the rebind loop below from following a pane the sleeper no longer
  // has. Every frame below still carries the `sessionId` that was asked for, and the slot.
  const session = readableSession(sessionId);
  if (!session) return send(ws, 'error', { message: 'Unknown session.', slot });

  const slots = slotsOf(ws);

  // A pane we've never seen speak has no transcript to tail — show it as empty
  // rather than attaching it to someone else's history.
  if (!session.transcriptPath) {
    slots.set(slot, { tailer: null, sessionId, path: null, paneId: session.paneId });
    return send(ws, 'transcript', { sessionId, session, messages: [], hasEarlier: false, slot });
  }

  const tailer = new Tailer(session.transcriptPath);
  const sub = { tailer, sessionId, path: session.transcriptPath, paneId: session.paneId };
  // Claim the slot *before* reading the file, not after. The read is a handful of awaits,
  // and a second subscribe landing inside that window used to find the slot empty: its
  // `unsubscribe` stopped nothing, this tailer was never recorded anywhere, and it went on
  // watching the same file and sending into the same slot for the life of the socket.
  // Every append then arrived twice and the browser, which appends without dedupe, drew it
  // twice — until the next full `transcript` frame replaced the list and hid the evidence.
  // A rotation makes that race routine: `/clear` fires two subscribes for one slot, one
  // from the rebound below and one from the client's own `adopt`.
  slots.set(slot, sub);

  tailer.on('messages', (messages) => {
    if (slots.get(slot) !== sub) return; // superseded — not ours to speak for any more
    rememberAgentFiles(messages);
    send(ws, 'messages', { sessionId, messages, slot });
  });
  tailer.on('error', () => {});

  try {
    const { messages, hasEarlier } = await tailer.start();
    // Someone else took the slot while we were reading. `unsubscribe` already stopped this
    // tailer once, but `start` has since attached a watcher and a poller of its own, so
    // stop it again and say nothing: the slot's real owner has its own frame to send.
    if (slots.get(slot) !== sub) return tailer.stop();
    rememberAgentFiles(messages);
    send(ws, 'transcript', { sessionId, session, messages, hasEarlier, slot });
  } catch (err) {
    tailer.stop();
    if (slots.get(slot) !== sub) return;
    slots.delete(slot);
    send(ws, 'error', { message: `Could not read transcript: ${err.message}`, slot });
  }
}

/** Drop one slot, or every slot when the socket goes. */
function unsubscribe(ws, slot) {
  const slots = subs.get(ws);
  if (!slots) return;
  for (const [key, sub] of slots) {
    if (slot !== undefined && key !== slot) continue;
    sub.tailer?.stop();
    slots.delete(key);
  }
}

/* ------------------------------------------------------- room subscriptions --- */

/**
 * Per-*team* frames beside the per-pane ones — the first subscription in the panel that
 * is not keyed by a pane. Same socket, its own registry: `ws -> Map(repo -> listener)`,
 * torn down with the socket exactly like slots are, and re-joined by the client's
 * `resubscribe()` (the "subscription dies with the socket" trap applies here verbatim).
 */
const roomSubs = new WeakMap(); // ws -> Map(repo -> {listener, slot})

function subscribeRoom(ws, repo, slot) {
  unsubscribeRoom(ws, repo);
  let map = roomSubs.get(ws);
  if (!map) {
    map = new Map();
    roomSubs.set(ws, map);
  }
  const listener = (postedRepo, entry) => {
    if (postedRepo === repo) send(ws, 'room-append', { repo, entry, slot });
  };
  room.on('post', listener);
  // The slot rides in the record beside the listener rather than only inside its closure:
  // `broadcastRoomSlate` has to name the slot a frame is for, and it reaches these from
  // outside. One record, one spelling of which pane this subscription is.
  map.set(repo, { listener, slot });
  // `slate` on the opening frame, so a window that has just connected draws the room the
  // same way as one that was already open when the button was pressed.
  send(ws, 'room', { repo, ...room.read(repo), slate: readTeam(repo)?.slate ?? null, slot });
}

function unsubscribeRoom(ws, repo) {
  const map = roomSubs.get(ws);
  if (!map) return;
  for (const [key, sub] of map) {
    if (repo !== undefined && key !== repo) continue;
    room.off('post', sub.listener);
    map.delete(key);
  }
}

/**
 * Tell every open client where this room now starts.
 *
 * Its own frame, `room-slate`, in the **team room's** `room-` family — not a `rooms-` or
 * `slate-` sibling. A frame the client does not switch on is swallowed in silence
 * (CLAUDE.md's `room_*`/`group_*` naming trap), and a name one letter from the group
 * rooms' would be a wrong call waiting to happen.
 *
 * It walks `wss.clients` rather than emitting on the store, because the slate is not the
 * room's own state: `room.js` is an append-only log and knows nothing about it. The socket
 * registry is a WeakMap keyed by `ws`, which cannot be enumerated, so the clients are the
 * way in — and every one of them that holds this repo hears it, which is the whole point
 * of the fact living on the server.
 */
function broadcastRoomSlate(repo, slate) {
  for (const ws of wss.clients) {
    const sub = roomSubs.get(ws)?.get(repo);
    if (sub) send(ws, 'room-slate', { repo, slate, slot: sub.slot });
  }
}

/* ----------------------------------------------- shared-room subscriptions --- */

/**
 * The machine-wide room's frames, beside the per-team ones.
 *
 * **One per socket, not one per repo.** A team room is subscribed by name because there is
 * one per repo; the shared room is the only one there is, so the registry is
 * `ws -> listener` and a second `subscribe-shared` on the same socket supersedes the first
 * rather than stacking a duplicate listener on the store — which is how the transcript
 * tailer once ended up sending every message twice.
 *
 * **`ws.onopen` must re-subscribe this**, exactly as it re-subscribes every open pane. A
 * subscription is server state and dies with the socket, while the roster keeps arriving
 * because that is broadcast to every client — so a dropped connection leaves a rail that
 * looks perfectly alive above a room that silently stopped minutes ago. That failure has
 * been shipped once already, in the transcript pane, and it is invisible from inside the
 * panel.
 */
const sharedSubs = new WeakMap(); // ws -> listener

function subscribeShared(ws, slot) {
  unsubscribeShared(ws);
  const listener = (entry) => send(ws, 'shared-append', { entry, slot });
  sharedRoom.on('post', listener);
  sharedSubs.set(ws, listener);
  send(ws, 'shared', { ...sharedRoom.read(), slot });
}

function unsubscribeShared(ws) {
  const listener = sharedSubs.get(ws);
  if (!listener) return;
  sharedRoom.off('post', listener);
  sharedSubs.delete(ws);
}

/* ------------------------------------------------ group-room subscriptions --- */

/**
 * One group room’s frames.
 *
 * **One per socket, not one per room** — `sharedSubs`’ shape rather than `roomSubs`’,
 * because only one room is open at a time (the pane model’s own rule: a room replaces
 * whatever held that slot — the peer-message log, or another room). A second
 * `subscribe-group-room` on the same socket supersedes the first rather than stacking a
 * listener on the store, which is how the transcript tailer once ended up sending every
 * message twice.
 *
 * The registry holds the room id beside the listener because the listener alone cannot be
 * asked what it was watching, and a client that re-subscribes to the room it already has
 * must not end up subscribed to two.
 *
 * **`ws.onopen` must re-subscribe this**, exactly as it re-subscribes every open pane. A
 * subscription is server state and dies with the socket while the roster keeps arriving,
 * so a dropped connection leaves a rail that looks perfectly alive above a room that
 * silently stopped minutes ago. That failure has been shipped once already, in the
 * transcript pane, and it is invisible from inside the panel.
 *
 * The frame names are `group-room` / `group-room-append` and not `room` / `room-append`:
 * see the group-rooms block above for why one word apart is the whole problem.
 */
const groupRoomSubs = new WeakMap(); // ws -> { roomId, listener }

function subscribeGroupRoom(ws, roomId, slot) {
  unsubscribeGroupRoom(ws);
  const listener = (postedId, entry) => {
    if (postedId === roomId) send(ws, 'group-room-append', { roomId, entry, slot });
  };
  rooms.on('post', listener);
  groupRoomSubs.set(ws, { roomId, listener });

  const room = rooms.get(roomId);
  if (!room) {
    // The tail is what a pane opens on, so a room that is not there has to say so rather
    // than send an empty log that reads as a room with nothing in it.
    send(ws, 'group-room', { roomId, room: null, entries: [], cursor: 0, truncated: false, slot });
    return;
  }
  try {
    send(ws, 'group-room', { roomId, room, ...rooms.read(roomId), slot });
  } catch {
    // A hand-edited id that cannot name a file. The record stands and its log is
    // unreachable — `rooms.js`’ own trade.
    send(ws, 'group-room', { roomId, room, entries: [], cursor: 0, truncated: false, slot });
  }
}

function unsubscribeGroupRoom(ws) {
  const held = groupRoomSubs.get(ws);
  if (!held) return;
  rooms.off('post', held.listener);
  groupRoomSubs.delete(ws);
}

/* ------------------------------------------------------- bot subscriptions --- */

/**
 * A bot pane's frames: `subscribe-bot` / `unsubscribe-bot` / `bot-load-earlier` in, `bot` /
 * `bot-messages` / `bot-earlier` / `bot-conversations` out (`server/bot-subs.js` has the
 * shapes).
 *
 * **A separate map, `ws -> Map(slot -> sub)`, and never a kind on `subs`.** The rebind loop
 * in `registry.on('update')` walks `subs` and would read a bot conversation as a session
 * that vanished; the `loadEarlier` handler walks it too and hands what it reads to
 * `rememberAgentFiles`, which must never see a bot's container paths. Neither is handed this
 * map, so neither can get it wrong. Per slot, like `subs` — split view can show a bot beside
 * a session — and a slot holds one or the other: each subscribe drops the other kind.
 *
 * **`ws.onopen` must re-subscribe this**, as it does every open pane: a subscription is
 * server state and dies with the socket while the roster keeps arriving.
 */
const botSubs = new BotSubs({ store: bots, send });

function unsubscribeBot(ws, slot) {
  botSubs.unsubscribe(ws, slot);
}

wss.on('connection', (ws) => {
  send(ws, 'sessions', rosterFrame());

  ws.on('message', async (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    const slot = typeof msg.slot === 'string' ? msg.slot : 'a';

    if (msg.type === 'subscribe') {
      await subscribe(ws, msg.sessionId, slot);
    } else if (msg.type === 'unsubscribe') {
      unsubscribe(ws, slot);
    } else if (msg.type === 'subscribe-room') {
      if (typeof msg.repo === 'string' && msg.repo) subscribeRoom(ws, msg.repo, slot);
    } else if (msg.type === 'unsubscribe-room') {
      unsubscribeRoom(ws, typeof msg.repo === 'string' ? msg.repo : undefined);
    } else if (msg.type === 'subscribe-shared') {
      subscribeShared(ws, slot);
    } else if (msg.type === 'unsubscribe-shared') {
      unsubscribeShared(ws);
    } else if (msg.type === 'subscribe-group-room') {
      if (typeof msg.roomId === 'string' && msg.roomId) subscribeGroupRoom(ws, msg.roomId, slot);
    } else if (msg.type === 'unsubscribe-group-room') {
      unsubscribeGroupRoom(ws);
    } else if (msg.type === 'subscribe-bot') {
      if (typeof msg.botId !== 'string' || !msg.botId) return;
      unsubscribe(ws, slot);
      await botSubs.subscribe(ws, { botId: msg.botId, cid: typeof msg.cid === 'string' ? msg.cid : null, slot });
    } else if (msg.type === 'unsubscribe-bot') {
      unsubscribeBot(ws, slot);
    } else if (msg.type === 'bot-load-earlier') {
      // Its own frame and its own map, never `loadEarlier`'s: that handler feeds
      // `rememberAgentFiles`, and a bot's transcript must not choose what this Mac reads.
      await botSubs.loadEarlier(ws, slot);
    } else if (msg.type === 'markGroupRoomRead') {
      // Per room, and it is the store that holds the mark — `rosterFrame` reads it out of
      // memory every couple of seconds and must never read a file to answer it.
      if (typeof msg.roomId === 'string' && msg.roomId && rooms.seen(msg.roomId)) broadcastRoster();
    } else if (msg.type === 'markSharedRead') {
      // The quiet counter on the rail footer, and it is deliberately not an inbox: the
      // room is a log of messages that have already been answered by the session they were
      // sent to, so nothing here reads as "needs you". Server-side and account-wide, the
      // same shape `markRead` already has for transcripts.
      markSharedRead();
    } else if (msg.type === 'markRead') {
      // The client only sends this when the transcript is actually scrolled to the
      // bottom — reading history shouldn't clear the badge.
      if (readState.mark(msg.sessionId, msg.ts)) registry.refresh().catch(() => {});
    } else if (msg.type === 'loadEarlier') {
      const sub = subs.get(ws)?.get(slot);
      if (!sub?.tailer) return;
      try {
        const { messages, hasEarlier } = await sub.tailer.loadEarlier();
        rememberAgentFiles(messages);
        send(ws, 'earlier', { sessionId: sub.sessionId, messages, hasEarlier, slot });
      } catch {
        send(ws, 'earlier', { sessionId: sub.sessionId, messages: [], hasEarlier: false, slot });
      }
    }
  });

  ws.on('close', () => {
    unsubscribe(ws);
    unsubscribeRoom(ws);
    unsubscribeShared(ws);
    unsubscribeGroupRoom(ws);
    unsubscribeBot(ws);
  });
  ws.on('error', () => {
    unsubscribe(ws);
    unsubscribeRoom(ws);
    unsubscribeShared(ws);
    unsubscribeGroupRoom(ws);
    unsubscribeBot(ws);
  });
});

/* ---------------------------------------------------------------- queue --- */

/**
 * When the pane this message is for was born.
 *
 * Stamped on every queued item so a restart can't misdeliver: tmux hands out `%0`, `%1`
 * … afresh with each new server, and yesterday's `%19` is today's someone else.
 */
async function paneBirthday(paneId) {
  try {
    return (await listPanes()).find((p) => p.paneId === paneId)?.createdMs ?? null;
  } catch {
    return null;
  }
}

/**
 * The one lock between a message and a pane. `server/claim.js` carries the ordering and
 * why the live pane read — not the roster snapshot — is what decides.
 */
const paneLock = new PaneLock(readPaneState);

const claim = (session) => paneLock.claim(session);

/** Type into a claimed pane, then hold it for a beat. */
async function deliver(paneId, text) {
  try {
    await sendText(paneId, text);
  } finally {
    paneLock.hold(paneId);
  }
}

/** Release queued messages as sessions become ready to hear them — `queue-flush.js`. */
const flushQueues = (sessions) =>
  flushQueuesWith(sessions, { queue, claim, deliver, onSettled: () => registry.refresh().catch(() => {}) });

/* Every poll, not just the ones where something changed — a message in backoff has to be
   retried while the rest of the roster sits still. */
registry.on('tick', (sessions) => {
  flushQueues(sessions).catch((err) => console.error('[queue]', err.message));
});

/**
 * One frame, three senders.
 *
 * The rail redraws from this and nothing else, so the shelving, the snapshot, the rooms and
 * the account's rate limits all go out with the sessions on them. It is a helper rather than
 * three object literals because it *was* three literals and they had already drifted — the
 * connect frame called `snapshotSummary()` with no argument while the other two passed the
 * roster they had just computed. A fourth field added by hand in three places gets forgotten
 * in one, and the symptom is a gauge that stays blank until something unrelated moves, which
 * reads as "the feature is broken".
 *
 * `rateLimits` is a **sibling of `sessions`**, like `snapshot`, `groups` and `rooms` — never
 * a field on a session row. It is one account-wide number, and a copy of it on every row
 * would make `sessions.js`'s `#diff` broadcast the whole roster every time it moved, for a
 * value that already has its own change signal.
 */
/*
 * The shared room's place in that frame is a **summary and nothing else** — a count and a
 * timestamp, never the entries.
 *
 * The rail's footer row has to repaint on the roster beat like everything else on the rail,
 * and this is a machine-wide log with a 4 MB ceiling: putting it on the frame would put it
 * on every roster broadcast, for a pane that is usually not even open. The log itself
 * arrives once on `subscribe-shared` and then one entry at a time.
 *
 * `lastAt` and `seen` are held in memory rather than read off the file, for the same
 * reason: `rosterFrame` runs every couple of seconds and a file read there would be a file
 * read every couple of seconds, forever, to answer a question the store already knows.
 *
 * `unseen` counts what has arrived since somebody last looked, and the mark starts at
 * whatever the log already held at boot — the room is a **log, not an inbox**. Its entries
 * were answered by the sessions they were sent to before the panel ever saw them, so a
 * counter that started at "everything ever said on this Mac" would be a badge asking for
 * attention nobody owes it.
 */
let sharedSeen = sharedRoom.seq;
let sharedLastAt = sharedRoom.read({ limit: 1 }).entries[0]?.ts ?? null;

function markSharedRead() {
  if (sharedSeen === sharedRoom.seq) return;
  sharedSeen = sharedRoom.seq;
  broadcastRoster();
}

/* One line in, one line out: the summary moves, so the rail is told. Traffic is a handful
   of messages a day, so a broadcast per entry is nothing — and without it the footer would
   sit still until something unrelated moved the roster, which reads as a broken feature. */
sharedRoom.on('post', (entry) => {
  sharedLastAt = entry.ts;
  broadcastRoster();
});

function sharedSummary() {
  return { unseen: Math.max(0, sharedRoom.seq - sharedSeen), lastAt: sharedLastAt };
}

/* One line in, one line out — `sharedRoom`’s own reason: without it a room’s unseen badge
   would sit still until something unrelated moved the roster, which reads as a broken
   feature. Traffic is a handful of messages a day and the limiter caps it at 30 per room
   per five minutes, so a broadcast per entry is nothing. */
rooms.on('post', () => broadcastRoster());

/* A bot row moved — a new conversation, a reply, the helper going quiet. The store emits
   `change` at most once a second per bot and only when something a reader sees moved, and
   its own liveness tick is what notices a helper that stopped saying hello. */
bots.on('change', () => broadcastRoster());

/**
 * The usage gauges, one entry per account: `[{uuid, nickname, folder, default, live,
 * windows, at}]`, the default dir's account first. A sibling of `rateLimits` rather than a
 * replacement — old tabs and an older phone read that field, and it still carries the default
 * account's record. `live` is "some roster row runs on this account", which is what lets the
 * rail draw a second account's row only while it has sessions; the default's always draws.
 * Which rows to draw and how to label them is `web/quota.js`'s (`accountRows`), not this.
 */
function rateLimitsByAccount(sessions) {
  const live = new Map();
  for (const s of sessions || []) if (s?.account?.uuid) live.set(s.account.uuid, s.account);
  return rateLimits.byAccount().map((r) => {
    const a = r.uuid ? live.get(r.uuid) : null;
    return {
      uuid: r.uuid,
      nickname: (r.uuid && accountNicknames[r.uuid]) || null,
      folder: a?.folder ?? r.folder ?? (r.default ? 'default' : null),
      default: r.default,
      live: Boolean(a),
      windows: r.windows,
      at: r.at,
    };
  });
}

function rosterFrame(sessions = registry.list()) {
  return {
    sessions,
    groups: groups.list(),
    snapshot: snapshotSummary(sessions),
    rateLimits: rateLimits.get(),
    rateLimitsByAccount: rateLimitsByAccount(sessions),
    sharedRoom: sharedSummary(),
    /*
     * Every room, open and archived, from **memory only** — `list()` folds `unseen`,
     * `lastAt` and `memberCount` off the store’s own Map and reads no file, which is what
     * a frame that runs every two seconds and is broadcast to every client requires (a
     * file read here is a file read forever).
     *
     * All of them, open and archived, and that is deliberate: the rail’s rooms band draws
     * open rooms as rows *and* folds the archived ones into a collapsed `archived (N)`
     * group, so it needs the count. A room record is a name, a handful of members and
     * four numbers.
     *
     * The client tests `'rooms' in msg`, never truth: **an empty array is the ordinary
     * answer** — most people are in no rooms — and a truth test reads that as "the frame
     * did not mention it". `rateLimits` learned this the expensive way.
     */
    rooms: rooms.list(),
    /*
     * Every registered bot, from **memory only** — `rooms.list()`'s rule, for its reason.
     * A sibling of `sessions` and never a row in it: a bot is not a session, has no pane,
     * and nothing that reads `sessions` (snapshot, relaunch, `/exit`, the queue, pins, the
     * inbox, notifications, read state) is handed one. The client tests `'bots' in msg`; an
     * empty array is the ordinary answer.
     */
    bots: bots.list(),
    /*
     * Hibernation's two siblings, the `rooms`/`bots` precedent. A sleeper is **never** a row
     * in `sessions` — it has no pane, and everything that reads that list (the inbox,
     * notifications, the queue, pins, snapshot, relaunch, `/exit`, read state) must never be
     * handed one, which keeps "only sessions with a live pane make the roster" literally
     * true. From memory only. The client tests `'asleep' in msg`; an empty array is the
     * ordinary answer, and with the setting off it is the only one.
     */
    asleep: hibernation.asleep().map((r) => ({ ...r, waiting: hibernation.heldCount(r.name) })),
    hibernation: { after: hibernateAfter, keepAwake: hibernation.keepAwake() },
    /*
     * The Handover button's phase per pane (`handover.js`), a sibling for `rateLimits`'
     * reason: a field on a row would join `#diff`, and this moves on its own beat. From
     * memory only; `{}` is the ordinary answer, so the client tests `'handovers' in msg`.
     */
    handovers: handovers.views(),
  };
}

function broadcastRoster() {
  const frame = rosterFrame();
  for (const ws of wss.clients) send(ws, 'sessions', frame);
}

/* Broadcast roster changes, and re-attach any client whose session rotated. */
registry.on('update', (sessions) => {
  const frame = rosterFrame(sessions);
  for (const ws of wss.clients) {
    send(ws, 'sessions', frame);
    const slots = subs.get(ws);
    if (!slots) continue;

    for (const [slot, sub] of [...slots]) {
      const current = registry.get(sub.sessionId);
      if (current) {
        // The session rotated its transcript (/clear, compaction) — follow it.
        if (current.transcriptPath !== sub.path) subscribe(ws, sub.sessionId, slot);
        continue;
      }

      // The id vanished. A pane-only session earns a real one the moment it first
      // speaks, so follow the pane rather than dumping the viewer back to nothing.
      if (sub.paneId) {
        const successor = sessions.find((s) => s.paneId === sub.paneId);
        if (successor) {
          send(ws, 'rebound', { from: sub.sessionId, to: successor.id, slot });
          subscribe(ws, successor.id, slot);
        }
      }
    }
  }
});

registry.on('error', (err) => console.error('[roster]', err.message));

/* Hook traffic beats the 2s poll; refresh immediately so dots feel instant. */
status.on('changed', () => registry.refresh().catch(() => {}));
status.on('binding', () => registry.refresh().catch(() => {}));

/* ----------------------------------------------------------------- boot --- */

/**
 * Is somebody already answering on this port, on loopback?
 *
 * **Loopback always, never `HOST`** — the collision this exists to catch is invisible on
 * every other interface. Two node servers bind 48770 at the same time with no error, one
 * on `0.0.0.0` and one on `127.0.0.1`, in either order: node sets `SO_REUSEADDR` and macOS
 * lets a specific bind sit beside a wildcard one. Measured. They then split the traffic —
 * `curl 127.0.0.1` reaches one, `curl 192.0.2.10` reaches the other, and `lsof` shows
 * two LISTEN rows. So a bind attempt is precisely the check that does not work, and an
 * HTTP probe is.
 *
 * A connection that is *accepted* counts, not just one that answers in HTTP. The
 * maintainer's ruling on what makes a second panel: anything that answers on the port.
 * Nothing else can be listening on 127.0.0.1:PORT without being a conflict, and "something
 * else has your port, here's what" is a message worth seeing regardless — which is also why
 * there is no identity endpoint to ask. That was considered and declined: fewer moving
 * parts.
 *
 * Refusing to answer is not the same as refusing the connection, so a timeout, a parse
 * error, anything that isn't a completed TCP handshake resolves `false` and the boot goes
 * ahead. A probe must never be the reason the panel didn't start.
 */
function portAnswering(port) {
  return new Promise((resolve) => {
    let connected = false;
    try {
      const req = http.get({ host: '127.0.0.1', port, path: '/', agent: false }, (res) => {
        res.resume();
        resolve(true);
      });
      req.on('socket', (s) => s.on('connect', () => { connected = true; }));
      req.setTimeout(1000, () => req.destroy());
      req.on('error', () => resolve(connected));
      req.on('close', () => resolve(connected));
    } catch {
      // `http.get` validates the port and throws synchronously on a bad one. A nonsense
      // `FOREMAN_PORT` should fail where it always did, at `server.listen`, and not turn into
      // a boot the guard killed.
      resolve(false);
    }
  });
}

/*
 * Which install this is, asked once.
 *
 * It changes nothing the panel *does* — only the commands it prints, in the two places a
 * boot prints any: the stand-down block below and the hook line further down. Both are
 * printed by both installs, and `npm run …` is advice you cannot follow without a
 * checkout. Everything else in `install-agent.js` that prints `npm run` lines is right as
 * it is: those only ever run from one.
 */
const IS_HOMEBREW = panelIsHomebrew();

/*
 * Stand down rather than become the second panel.
 *
 * First thing in the boot block, before the roster starts and — the part that matters —
 * before `gcFailedWorktrees`, which would otherwise sweep real worktrees and branches
 * belonging to real tasks and post the receipt into a real team's room, entirely within
 * its rights.
 *
 * **Exit 0 is a contract.** The LaunchAgent sets `KeepAlive: {SuccessfulExit: false}`, so
 * exit 0 makes launchd stand down instead of crash-looping; a genuine crash is a non-zero
 * exit or a signal and still gets restarted. There is no other `process.exit` in
 * `server/` bar the SIGTERM flush below, so 0 here means exactly one thing: I deliberately
 * declined to start.
 *
 * This is not a loopback guard. It refuses a *second panel*, never a wide bind —
 * `FOREMAN_HOST=0.0.0.0` is the maintainer's standing ruling and nothing here touches it.
 */
if (await portAnswering(PORT)) {
  console.error(`Port ${PORT} already answers on 127.0.0.1 — a panel is already running there.`);
  console.error('Two panels on one port is not an error macOS reports: one binds 0.0.0.0, one');
  console.error('binds 127.0.0.1, both succeed, and they split traffic by interface — hooks and');
  console.error('lead tool calls to one, your phone to the other. So this one is standing down.');
  console.error('');
  console.error(`  restart the panel:  ${IS_HOMEBREW ? `brew services restart ${FORMULA}` : 'npm run restart-panel'}`);
  console.error(`  a scratch panel:    FOREMAN_PORT=${PORT + 1} FOREMAN_STATE_DIR=/tmp/scratch ${IS_HOMEBREW ? `${FORMULA} serve` : 'npm start'}`);
  process.exit(0);
}

/*
 * Trim the launchd logs, if they need it.
 *
 * **After the stand-down probe, before anything this boot prints.** Both halves of that
 * are load-bearing. A panel that is about to decline to start must not touch the logs of
 * the panel already running — they are the *same two files*, and the loser of that race
 * would rotate the winner's history out from under it. And a rotation that ran after the
 * boot lines would copy them into `.1` and then truncate them away, so the one boot you
 * were watching is the one that leaves no trace.
 *
 * Nothing is printed here: the report is collected now and read out with the boot lines
 * below, where a human is looking. Nothing at all when nothing rotated.
 */
const { rotated: rotatedLogs, notes: logNotes } = rotateLogs();

/*
 * Seed `<STATE_DIR>/config.json` if there isn't one, recording the host this boot is
 * actually binding.
 *
 * **After the stand-down probe** for the same reason the rotation above is: a panel that
 * has declined to start should not write into the running panel's state dir. Only when the
 * file is absent — an existing one is somebody's answer and is never rewritten.
 *
 * Why it exists at all is in `settings-file.js`'s header and it is worth the two minutes:
 * the bind host used to live only in the LaunchAgent's job environment, the environment
 * rename killed the key that plist spells, and only a *reinstall* writes the replacement.
 * This file is what carries the answer across that gap without anyone having to remember
 * to.
 *
 * Collected now, printed with the boot lines below where somebody is looking.
 */
const configSeed = seedConfigFile(CONFIG_FILE, { bindHost: HOST, sessionPrefix: SESSION_PREFIX });

/*
 * Write the standalone brief, MCP config and permission stance, so `<STATE_DIR>` holds
 * today's three files from the moment the panel is up rather than from the first launch
 * after it.
 *
 * Best-effort here and never a refusal to boot: `standaloneArgs()` rewrites all three files
 * before every launch anyway, so the only thing a failure here costs is the three files
 * being absent until somebody starts a session — and a panel that would not start because it
 * could not write a brief would be a worse trade than one that says so and carries on. It is
 * also **after the stand-down probe**, like the rotation and the config seed above and for
 * the same reason: a panel about to decline to start does not write into the running
 * panel's state dir.
 *
 * Collected now, printed with the boot lines below where somebody is looking.
 */
const sessionFiles = await writeSessionFiles().then(
  () => ({ ok: true, error: null }),
  (error) => ({ ok: false, error }),
);

/*
 * Flush every store, then go.
 *
 * Each store is a Map behind a 2-second debounced write, so any stop loses up to two
 * seconds of task records, queued messages, pins, group filings, read marks, the session
 * bench and the account's rate-limit record. That was already true — but `launchctl kickstart -k`, the restart
 * command, sends SIGTERM, and `KeepAlive` adds restarts nobody asked for, so it stops
 * being theoretical. `queue.js`'s public `flush()` has said "(tests, shutdown)" in its
 * comment since it was written; this is the shutdown half finally wired up.
 *
 * Synchronous, and nothing else: no draining of in-flight requests, no SIGINT handler
 * (Ctrl-C on a scratch server keeps behaving exactly as it does today). A flush that
 * throws must not stop the four after it.
 */
process.on('SIGTERM', () => {
  // The shared room has nothing to flush — every append is synchronous, which is what makes
  // its rotation a `rename` rather than a rewrite — so what it has to stop is its sweep. A
  // sweep firing into a process that is on its way out would read transcripts nobody is
  // going to be told about.
  clearInterval(sharedSweep);
  for (const store of [queue, tasks, pins, rateLimits, groups, readState, snapshot, rooms, bots, hibernation, compactions]) {
    try {
      store.flush();
    } catch {
      /* best-effort, and one bad store must not take the others down with it */
    }
  }
  process.exit(0);
});

const tmuxOk = await isAvailable();
if (!tmuxOk) {
  console.warn('tmux not found — sessions will be read-only.');
}

// The sleep loop's heartbeat. Every tick teaches the idle clock who was busy; a pass runs at
// most once a minute, and not at all until `hibernator.start()` below — after the
// single-instance probe, so a panel that is standing down never `/exit`s anything.
registry.on('tick', (sessions) => {
  hibernator.tick(sessions)?.catch((err) => console.warn(`hibernate: pass failed — ${err.message}`));
});

registry.start();

/*
 * The shared room's backstop: the first roster poll, then every 60 seconds.
 *
 * `once('tick')` rather than a call right here, because `registry.start()` has not read
 * tmux yet — a sweep on this line would be handed an empty roster, join nothing, and write
 * nothing. `tick` fires on **every** poll rather than only on a change, which is what makes
 * it the right first beat: the boot sweep's whole job is to catch messages that landed
 * while the panel was down or restarting, and nothing about the roster has to have changed
 * for that to be true. The interval is unreffed so a scratch panel still exits on its own.
 */
registry.once('tick', (sessions) => observer.sweep(sessions).catch(() => {}));
sharedSweep = setInterval(() => observer.sweep().catch(() => {}), 60_000);
sharedSweep.unref?.();

pruneImages(Date.now()).catch(() => {});
// The bots' retention run and their timers. Constructed with `timers: false` above and
// started only here, past the stand-down probe and the log rotation, because the first
// thing `start()` does is delete copies older than 90 days and print a line saying so —
// neither of which a panel that is about to stand down may do to the one already running.
bots.start();
// Hibernation's loop, past the probe for the bots' reason: its first act could be an `/exit`.
// With `hibernateAfter` off — the default — every pass ends at its first line.
hibernator.start();
// Worktree housekeeping, boot-only by design: prune stale bookkeeping everywhere the
// task store knows, then sweep failed worktrees old enough to stop being evidence —
// each with a room line first, so nothing disappears unannounced.
pruneAllWorktrees(tasks).catch(() => {});
gcFailedWorktrees({ tasks, room, groups })
  // …and then the filings those worktrees left on the rail. Last, because the sweep above
  // makes more of them: a group is only reaped once the final worktree in it has gone.
  .then(() => gcGroupFilings({ tasks, groups }))
  .then(({ removed }) => removed.length && broadcastRoster())
  .catch(() => {});

server.listen(PORT, HOST, () => {
  console.log(`Foreman  →  http://${HOST}:${PORT}`);
  // The one command a fresh install still has to be told to run — and the only reason it
  // is conditional is that there is no `npm run` to type when there is no checkout.
  console.log(`Register the status hook once with:  ${IS_HOMEBREW ? `${FORMULA} install-hook` : 'npm run install-hook'}`);

  // Which directory this panel is reading, and which rung of the resolver answered.
  // Printed rather than derived for the same reason the origins below are: the resolver
  // has a rung that only fires on a machine carrying a populated directory under the name
  // this project used to have, and a panel that quietly picked the other one looks exactly
  // like a panel whose tasks, room and rulings have vanished.
  console.log(`State: ${STATE_DIR} (${STATE_DIR_SOURCE})`);

  // …and where its output goes, in the same breath and for the same reason. These two
  // paths are already the answer to "where do I look when this misbehaves", and under a
  // service manager whose plist this repository cannot read they are the one fact the
  // service definition could get wrong silently: `FOREMAN_LOG_DIR` is what the plist uses
  // to tell the process, and this line is where the two are seen to agree. Printed on
  // every boot, including `npm start`, where they are simply the files that would be used
  // if launchd were the one starting this.
  console.log(`Logs: ${LOG_OUT}`);
  console.log(`      ${LOG_ERR}`);

  // Who owns the tmux server. Async, so it lands a beat after the block — that is fine for
  // a line whose job is to be found in the log the day somebody's `git` to the LAN fails:
  // a server that is not the tmux job's is that machine (`tmux-server.js`).
  tmuxServerLine()
    .then((r) => r && (r.warn ? console.warn(r.line) : console.log(r.line)))
    .catch(() => {});

  // What the boot did to its own logs, in the same breath as `Triggers:` below and for
  // the same reason: the state of the environment, at the one moment somebody is reading
  // it. Silent when nothing was over its threshold, which is nearly every boot, and
  // silent under `npm start`, where there are no launchd logs to rotate at all.
  for (const note of logNotes) console.warn(note);
  for (const line of rotationLines(rotatedLogs)) console.log(line);
  // What the settings file said, and whether this boot created it. `CONFIG_NOTES` first:
  // "there is no file" and "there is a file I could not parse" produce the same silence
  // and mean opposite things, and the second one means the host below came from a default
  // rather than from the file somebody edited.
  for (const note of CONFIG_NOTES) console.warn(note);
  if (configSeed.error) {
    console.warn(`Config: could not seed ${CONFIG_FILE} (${configSeed.error.code || configSeed.error.message}) — using ${HOST} this boot only.`);
  } else if (configSeed.seeded) {
    console.log(`Config: seeded ${CONFIG_FILE} with bindHost ${HOST}, sessionPrefix ${SESSION_PREFIX}`);
  } else {
    // Name the source when the environment won, so a file saying one thing over a panel
    // doing another is never two lines that quietly disagree. The prefix is on the same
    // line for the same reason and one more: an existing `config.json` is never seeded
    // into, so a machine that upgraded into this code has no `sessionPrefix` key at all
    // and is silently minting under the default — this line is where that shows up.
    const from = HOST_SOURCE === 'config.json' ? '' : ` from ${HOST_SOURCE === 'default' ? 'the default' : HOST_SOURCE}`;
    const prefixFrom = SESSION_PREFIX_SOURCE === 'config.json' ? '' : ' from the default';
    console.log(
      `Config: ${CONFIG_FILE} (bindHost ${HOST}${from}, sessionPrefix ${SESSION_PREFIX}${prefixFrom})`,
    );
  }

  // The three files every ordinary session is launched with. Named on every boot for the
  // reason the state dir above is: they are appended to the system prompt, registered as the
  // one tool server, and layered onto the permission stance of every session the panel
  // opens, and a reader who wants to know what their sessions were told should not have to
  // find out from this file. A failure is a warning, never a refusal to boot —
  // `standaloneArgs()` rewrites all three before each launch and will say so there instead.
  if (sessionFiles.ok) {
    console.log(`Sessions: ${SESSION_BRIEF_FILE}`);
    console.log(`          ${SESSION_MCP_FILE}`);
    console.log(`          ${SESSION_SETTINGS_FILE}`);
  } else {
    const err = sessionFiles.error;
    console.warn(`Sessions: could not write ${SESSION_BRIEF_FILE} (${err?.code || err?.message}) — the next launch will try again.`);
  }

  // Whatever the token read had to say — a file that exists but can't be read, one that's
  // readable beyond you — before the verdict, so the verdict has its reason above it.
  for (const note of TRIGGER_NOTES) console.warn(note);

  // "no token" when there is genuinely no file; "no usable token" when there is one and
  // the note above says what is wrong with it. Two adjacent lines that appear to
  // contradict each other are a small version of the ambiguity this line exists to end.
  const missing = TRIGGER_NOTES.length ? 'no usable token' : 'no token';

  // Never the token itself — not truncated, not hashed, not a prefix. This lands in
  // ~/Library/Logs/foreman.log on every boot and nothing rotates that file. On or
  // off, and *where from*, because a file edited while $FOREMAN_TRIGGER_TOKEN is still set in
  // the shell is a rotation that silently didn't happen.
  console.log(TRIGGER_TOKEN
    ? `Triggers: on — token from ${TRIGGER_SOURCE}`
    : `Triggers: off — ${missing} at ${TRIGGER_SOURCE}`);

  // The origins this boot resolved, one line each with the interface and the reason.
  // This is printed rather than merely derived because the exclusion filter in `origin.js`
  // was first written from a *description* of `os.networkInterfaces()` instead of its
  // output on a real machine — and a derived list nobody ever looks at is how that comes
  // back. Six lines a boot, and a human can check the whole rule in a second.
  for (const line of originBootLines({ port: PORT, config: { allowedOrigins: ALLOWED_ORIGINS } })) {
    console.log(line);
  }
});
