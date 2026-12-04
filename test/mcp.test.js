import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { FALLBACK, humanName } from '../server/human-name.js';
import { WORKER_MODELS, DEFAULT_WORKER_MODEL, WORKER_EFFORTS, MODELS_WITHOUT_EFFORT } from '../server/worker-models.js';
import { TAG_MEANINGS, WHAT_TAGS, parseTags } from '../web/task-tags.js';

// The tags by position, imported rather than retyped — the one-spelling rule
// `test/task-tags.test.js` holds every script to, kept here too.
const [BUG, FEATURE, RESEARCH, CHORE] = WHAT_TAGS;

/*
 * The real process, the real protocol, both roles. A stub panel answers the HTTP side,
 * so what's under test is exactly what a Claude Code session sees: JSON-RPC lines over
 * stdio — and the role split, which is a security boundary, not a convenience.
 */

const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'mcp', 'foreman.js');
const REPO = '/Users/x/Code/Fake';

// 25 room entries, seq 1..25 — enough to exercise the tail cap (20) and prove a real
// cursor still gets everything after it, unbounded by the tail.
const ROOM_ENTRIES = Array.from({ length: 25 }, (_, i) => ({
  seq: i + 1, ts: i + 1, from: 'lead', to: 'all', kind: 'status', text: `entry ${i + 1}`,
}));

/*
 * Group rooms, from the session's side of the wire.
 *
 * The panes are the three sandbox projects, and the pane id is the whole identity: an MCP
 * stdio child inherits `TMUX_PANE` from tmux (measured, the plan's §5.1), so `%11` here is
 * what a real `group_post` would carry. `gamma` is on `master`, which is why its label
 * reads that way and not `-main`.
 */
const ALPHA_PANE = '%11';
const BETA_PANE = '%12';
const GAMMA_PANE = '%13';

const ALPHA = { tmuxSession: 'foreman-alpha-main', name: 'alpha-main', paneId: ALPHA_PANE, addedAt: 1 };
const BETA = { tmuxSession: 'foreman-beta-main', name: 'beta-main', paneId: BETA_PANE, addedAt: 1 };
const GAMMA = { tmuxSession: 'foreman-gamma-master', name: 'gamma-master', paneId: GAMMA_PANE, addedAt: 1 };

/*
 * Three rooms, and each one is a case. `rm-1` holds all three sessions and is what a post
 * and a read run against; `rm-2` holds beta and gamma only, which is what proves
 * `group_list`'s filter is a filter and `group_read`'s scoping is a scoping; `rm-3` is
 * archived, which `group_list` must leave out and `group_read` must still answer — a room
 * archived an hour ago still has a conversation this session was part of.
 */
const ROOMS = [
  {
    id: 'rm-1', name: 'the parser split', description: 'alpha and beta share one parser now',
    members: [ALPHA, BETA, GAMMA], memberCount: 3,
    createdAt: 1, archivedAt: null, lastAt: 25, lastFrom: 'beta-main',
    // The panel's own badge — the maintainer's seen mark, never a session's.
    seq: 25, unseen: 3, seenAt: 12,
  },
  {
    id: 'rm-2', name: 'beta and gamma', members: [BETA, GAMMA], memberCount: 2,
    createdAt: 1, archivedAt: null, lastAt: 9, lastFrom: 'gamma-master', seq: 9, unseen: 0, seenAt: 9,
  },
  {
    id: 'rm-3', name: 'an archived one', members: [ALPHA, BETA], memberCount: 2,
    createdAt: 1, archivedAt: 40, lastAt: 4, lastFrom: 'alpha-main', seq: 4, unseen: 0, seenAt: 4,
  },
];

// 25 entries in `rm-1`, seq 1..25 — the same shape as ROOM_ENTRIES above and for the same
// reason: enough to exercise the tail cap (20) against a cursor that is not bounded by it.
const GROUP_ENTRIES = Array.from({ length: 25 }, (_, i) => ({
  seq: i + 1, ts: i + 1, from: 'beta-main', kind: 'peer', text: `group entry ${i + 1}`, handed: [],
}));

/*
 * A second repo, sized like the production bug report: a handful of open/pending tasks
 * beside a pile of closed ones, each closed record carrying the plumbing (`selfMerge`,
 * `changed`) that made the old, untrimmed `team_status` unusable at scale. `updatedAt` is
 * strictly increasing so "the last 10" has one deterministic answer.
 */
const BIG_REPO = '/Users/x/Code/Big';

const BIG_OPEN_TASKS = [
  { id: 'p1', repo: BIG_REPO, state: 'pending', kind: 'build', tags: [BUG], body: 'Add a retry to the sync job.', updatedAt: 100 },
  {
    id: 'o1', repo: BIG_REPO, state: 'working', kind: 'build', tags: [FEATURE], branch: 'agent/o1',
    body: 'Migrate the queue store.', updatedAt: 101, live: { sessionId: 'sess-3', status: 'working' },
  },
  // Recorded before tags existed: no field at all, which must read as `[]`, never be left out.
  { id: 'o2', repo: BIG_REPO, state: 'review', kind: 'build', branch: 'agent/o2', body: 'Tighten the retry backoff.', updatedAt: 102 },
];

// 25 done, 3 failed, 2 abandoned — 30 closed tasks in all.
const CLOSED_MIX = [
  ...Array.from({ length: 25 }, () => 'done'),
  ...Array.from({ length: 3 }, () => 'failed'),
  ...Array.from({ length: 2 }, () => 'abandoned'),
];
const BIG_CLOSED_TASKS = CLOSED_MIX.map((state, i) => ({
  id: `c${i + 1}`,
  repo: BIG_REPO,
  state,
  kind: 'build',
  // The store keeps whatever is on disk, a hand-edited word included (T2), so every fourth
  // closed record carries one beside its real tag — the reader must drop it.
  tags: i % 4 === 3 ? [CHORE, 'nonsense'] : [WHAT_TAGS[i % WHAT_TAGS.length]],
  branch: `agent/c${i + 1}`,
  pr: 200 + i,
  // Every real brief opens with a heading — the measured shape of the bug, not a
  // contrived one (see the `## Why` fixture on task 'one' above).
  body: `## Why\n\n${'Real work happened here. '.repeat(20)}`,
  selfMerge: {
    mergeable: true,
    checks: 'green',
    reason: 'x'.repeat(300),
    evidence: 'y'.repeat(300),
    suiteQuote: 'z'.repeat(300),
  },
  changed: ['server/index.js', 'web/app.js', 'test/mcp.test.js'],
  updatedAt: 200 + i,
}));

/**
 * A minimal mirror of `mcp/foreman.js`'s own `briefOf`/`summarizeTask` — unexported, since
 * that file is a script over stdio, not a library — kept only so the size test below can
 * compute what the OLD, untrimmed `team_status` shape would have cost without duplicating
 * the fix's own code path. Same spirit as `memberMatches` below.
 */
function briefOfMirror(body) {
  const lines = String(body || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const isStructural = (l) =>
    /^#{1,6}(\s|$)/.test(l) || /^(-{3,}|\*{3,}|_{3,})$/.test(l) || /^(?:[-*+]|\d+[.)])$/.test(l);
  const line = (lines.find((l) => !isStructural(l)) ?? lines[0] ?? '')
    .replace(/^(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)+/, '');
  return line.length > 120 ? `${line.slice(0, 119)}…` : line;
}
function summarizeTaskMirror(t) {
  return {
    id: t.id, kind: t.kind, tags: t.tags, state: t.state, branch: t.branch, pr: t.pr, model: t.model,
    modelReason: t.modelReason, effort: t.effort, effortReason: t.effortReason,
    startedBy: t.startedBy, staleBase: t.staleBase,
    brief: briefOfMirror(t.body), selfMerge: t.selfMerge, live: t.live,
    deploy: t.deploy && { state: t.deploy.state, deployed: t.deploy.deployed },
  };
}

/** A stand-in for the panel's membership decision. The real one is `callerMember`
 *  (`server/rooms-line.js`), which resolves the caller's pane against the live roster —
 *  this stub has no roster, so it compares stored ids, which is enough for what is under
 *  test here: that the tools ask the panel and hand its answer back unchanged. Whether a
 *  restarted member is still a member is `test/rooms-line.test.js`'s and
 *  `test/rooms-api.test.js`'s. */
const memberMatches = (m, key) => m.tmuxSession === key || m.paneId === key || m.name === key;

let stub;
let port;
const stubState = {
  toggles: { answerDesignQuestions: false, answerPermissionPrompts: false, approvePlans: false },
  roomPosts: [],
  questionAnswers: [],
  dispatches: [],
  capacity: { leadDispatches: false, maxWorkers: 3, activeWorkers: 1 },
  capacityReads: [],
  added: [],
  groupPosts: [],
  groupReads: [],
  // Ordered, because the *order* is the whole point of `worker_interrupt`: a stop that
  // arrives after its own follow-up message has been typed has stopped nothing.
  paneCalls: [],
  sendQueued: false,
  // A panel from before `/key` took `text`: it answers `{ok}` and nothing else, and the
  // tool must fall back to `/send` rather than drop the message.
  oldKey: false,
  queueItems: [],
  queueFrozen: null,
  // A panel from before tags: it reads only the fields it knows, so its answer carries no
  // `tags` even though the request did (T6).
  staleTags: false,
  retags: [],
};

/** What the stub's record of a request looks like — tags echoed back, as the real routes
 *  store them, unless the stub is playing a panel from before tags. */
const echoTags = (parsed) => (stubState.staleTags || parsed.tags === undefined ? {} : { tags: parsed.tags });

/** The two recording routes' tag check — absent passes, present goes through the leaf the
 *  real routes call, so a refusal reaches the tool in the panel's own words. A panel from
 *  before tags checks nothing. */
const tagRefusal = (parsed) =>
  (stubState.staleTags || parsed.tags === undefined ? null : parseTags(parsed.tags).error ?? null);

function makeChild(env) {
  const child = spawn(process.execPath, [SERVER], {
    /*
     * `TMUX_PANE` is set explicitly rather than inherited: a test run that happens to be
     * inside tmux would otherwise hand every child the *runner's* pane, and one that is
     * not would hand it none — the same file passing or failing on where it was started.
     * A key given `undefined` is deleted, which is how a child gets no repo or no pane.
     */
    env: (() => {
      const merged = {
        ...process.env,
        FOREMAN_PORT: String(port),
        FOREMAN_REPO: REPO,
        TMUX_PANE: ALPHA_PANE,
        ...env,
      };
      for (const [k, v] of Object.entries(merged)) if (v === undefined) delete merged[k];
      return merged;
    })(),
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const lineQueue = [];
  const waiters = [];
  let buf = '';
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (!line.trim()) continue;
      const w = waiters.shift();
      if (w) w(line);
      else lineQueue.push(line);
    }
  });
  const nextLine = () =>
    lineQueue.length ? Promise.resolve(lineQueue.shift()) : new Promise((r) => waiters.push(r));
  const rpc = async (msg) => {
    child.stdin.write(`${JSON.stringify(msg)}\n`);
    return JSON.parse(await nextLine());
  };
  return { child, rpc };
}

let lead;
let worker;
let session;

test.before(async () => {
  stub = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const parsed = body ? JSON.parse(body) : {};
      if (req.url === '/api/team/tasks' && req.method === 'GET') {
        res.end(
          JSON.stringify({
            tasks: [
              {
                id: 'one', repo: REPO, state: 'working', kind: 'build', branch: 'agent/one',
                // Every brief in this repo opens with a `## Why` heading — this is the
                // real shape of the bug, not a contrived one.
                body: `## Why\n\n${'A'.repeat(140)}\nMore detail nobody will ever read here.`,
                worktree: '/somewhere/deep', createdAt: 1, updatedAt: 2, source: 'lead',
                live: { sessionId: 'sess-1', status: 'needs-decision' },
              },
              { id: 'other-repo', repo: '/elsewhere', state: 'working', live: null },
              ...BIG_OPEN_TASKS,
              ...BIG_CLOSED_TASKS,
            ],
          }),
        );
      } else if (req.url.startsWith('/api/team/room') && req.method === 'GET') {
        const since = Number(new URL(req.url, 'http://x').searchParams.get('since')) || 0;
        const after = since > 0 ? ROOM_ENTRIES.filter((e) => e.seq > since) : ROOM_ENTRIES;
        const LIMIT = 200; // mirrors room.js's own default — the stub is the real contract
        res.end(
          JSON.stringify({
            entries: after.slice(-LIMIT),
            cursor: ROOM_ENTRIES.at(-1).seq,
            truncated: after.length > LIMIT,
          }),
        );
      } else if (req.url === '/api/sessions' && req.method === 'GET') {
        res.end(
          JSON.stringify({
            sessions: [
              {
                id: 'sess-1',
                question: {
                  kind: 'question',
                  multiSelect: false,
                  options: [
                    { index: 1, label: 'Use tabs' },
                    { index: 2, label: 'Use spaces' },
                  ],
                },
              },
            ],
          }),
        );
      } else if (req.url.startsWith('/api/sessions/sess-1/tail')) {
        res.end(JSON.stringify({ messages: [{ role: 'assistant', text: 'tail!' }], truncated: false }));
      } else if (req.url.startsWith('/api/team/dispatch?') && req.method === 'GET') {
        if (!stubState.capacity) {
          res.statusCode = 404; // a panel from before the route
          res.end(JSON.stringify({ error: 'no such route' }));
        } else {
          stubState.capacityReads.push(new URL(req.url, 'http://x').searchParams.get('folder'));
          res.end(JSON.stringify(stubState.capacity));
        }
      } else if (req.url.startsWith('/api/team/config')) {
        res.end(JSON.stringify({ repo: REPO, toggles: stubState.toggles }));
      } else if (req.url === '/api/team/room' && req.method === 'POST') {
        stubState.roomPosts.push(parsed);
        res.end(JSON.stringify({ ok: true, entry: parsed }));
      } else if (req.url === '/api/sessions/sess-1/key' && req.method === 'POST') {
        stubState.paneCalls.push({ what: 'key', body: parsed });
        if (stubState.oldKey) {
          res.end(JSON.stringify({ ok: true }));
        } else {
          const text = Boolean(parsed.text);
          res.end(JSON.stringify({
            ok: true, frozen: Boolean(stubState.queueFrozen), waiting: stubState.queueItems.length,
            delivered: text ? !stubState.sendQueued : null, queued: text ? stubState.sendQueued : null,
          }));
        }
      } else if (req.url === '/api/sessions/sess-1/queue' && req.method === 'GET') {
        stubState.paneCalls.push({ what: 'queue-list' });
        res.end(JSON.stringify({ queued: stubState.queueItems, frozen: stubState.queueFrozen }));
      } else if (req.url === '/api/sessions/sess-1/queue/release' && req.method === 'POST') {
        stubState.paneCalls.push({ what: 'queue-release' });
        const released = Boolean(stubState.queueFrozen);
        stubState.queueFrozen = null;
        res.end(JSON.stringify({ ok: true, released, queued: stubState.queueItems, frozen: null }));
      } else if (req.url === '/api/sessions/sess-1/queue' && req.method === 'DELETE') {
        stubState.paneCalls.push({ what: 'queue-clear' });
        const dropped = stubState.queueItems.length;
        stubState.queueItems = [];
        stubState.queueFrozen = null;
        res.end(JSON.stringify({ ok: true, dropped, queued: [], frozen: null }));
      } else if (req.url.startsWith('/api/sessions/sess-1/queue/') && req.method === 'DELETE') {
        const item = decodeURIComponent(req.url.split('/').pop());
        stubState.paneCalls.push({ what: 'queue-delete', item });
        const at = stubState.queueItems.findIndex((i) => i.id === item);
        if (at < 0) {
          res.statusCode = 404;
          res.end(JSON.stringify({ error: 'That message is no longer queued — it may have just gone.' }));
        } else {
          stubState.queueItems.splice(at, 1);
          if (!stubState.queueItems.length) stubState.queueFrozen = null;
          res.end(JSON.stringify({ ok: true, queued: stubState.queueItems, frozen: stubState.queueFrozen }));
        }
      } else if (req.url === '/api/sessions/sess-1/send' && req.method === 'POST') {
        stubState.paneCalls.push({ what: 'send', body: parsed });
        res.end(JSON.stringify({ ok: true, queued: stubState.sendQueued }));
      } else if (req.url === '/api/sessions/sess-1/question' && req.method === 'POST') {
        stubState.questionAnswers.push(parsed);
        res.end(JSON.stringify({ ok: true }));
      } else if (req.url === '/api/team/dispatch' && req.method === 'POST' && tagRefusal(parsed)) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: tagRefusal(parsed) }));
      } else if (req.url === '/api/team/tasks' && req.method === 'POST' && tagRefusal(parsed)) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: tagRefusal(parsed) }));
      } else if (req.url === '/api/team/dispatch' && req.method === 'POST') {
        stubState.dispatches.push(parsed);
        // A promotion carries `id` and no `label` — the record's own id is the name.
        res.end(JSON.stringify({ ok: true, task: { id: parsed.id || parsed.label, kind: parsed.kind || 'build', ...echoTags(parsed) } }));
      } else if (req.url === '/api/team/tasks' && req.method === 'POST') {
        stubState.added.push(parsed);
        res.end(JSON.stringify({ ok: true, id: parsed.label, task: { id: parsed.label, state: 'pending', ...echoTags(parsed) } }));
      } else if (/^\/api\/team\/tasks\/[^/]+\/tags$/.test(req.url) && req.method === 'POST') {
        // The real route's three refusals, worded by the real code where there is real code
        // to word them: `parseTags` is the leaf the route itself calls.
        const id = decodeURIComponent(req.url.split('/')[4]);
        stubState.retags.push({ id, body: parsed });
        const task = id === 'c5' ? { id, repo: BIG_REPO, state: 'done' } : id === 'one' ? { id, repo: REPO, state: 'working' } : null;
        const checked = parseTags(parsed.tags);
        if (!task) {
          res.statusCode = 404;
          res.end(JSON.stringify({ error: `Unknown task: ${id}` }));
        } else if (parsed.folder && parsed.folder !== task.repo) {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: `${id} belongs to ${task.repo}, not ${parsed.folder}.` }));
        } else if (checked.error) {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: checked.error }));
        } else {
          res.end(JSON.stringify({ ok: true, task: { ...task, body: 'x'.repeat(500), tags: checked.tags, updatedAt: 1 } }));
        }
      } else if (req.url === '/api/team/plans/one' && req.method === 'GET') {
        res.end(JSON.stringify({ ok: true, id: 'one', state: 'review', path: '/t/plans/one.md', text: '# Plan\n\nDo the thing.' }));
      } else if (req.url === '/api/team/tasks/w-task' && req.method === 'PATCH') {
        res.end(JSON.stringify({ ok: true, task: { id: 'w-task', state: parsed.state } }));
      } else if (req.url === '/api/team/tasks/one' && req.method === 'PATCH') {
        res.end(JSON.stringify({ ok: true, task: { id: 'one', pr: parsed.pr } }));
      } else if (req.url.startsWith('/api/rooms/') && req.url.endsWith('/post') && req.method === 'POST') {
        const id = req.url.slice('/api/rooms/'.length, -'/post'.length);
        stubState.groupPosts.push({ id, body: parsed });
        const room = ROOMS.find((r) => r.id === id);
        if (!room) {
          res.statusCode = 404;
          res.end(JSON.stringify({ error: `There is no room ${id}.`, code: 'no-room' }));
        } else if (room.archivedAt) {
          // The endpoint's own sentence, verbatim — what is under test is that the tool
          // hands it back untouched rather than restating it in its own words.
          res.statusCode = 409;
          res.end(JSON.stringify({
            error: `"${room.name}" is archived. It is still readable; nothing more can be posted to it.`,
            code: 'archived',
          }));
        } else if (!room.members.some((m) => memberMatches(m, parsed.paneId))) {
          res.statusCode = 409;
          res.end(JSON.stringify({ error: `${parsed.paneId} is not in "${room.name}".`, code: 'not-a-member' }));
        } else {
          const handed = room.members
            .filter((m) => !memberMatches(m, parsed.paneId))
            .map((m) => ({ name: m.name, tmuxSession: m.tmuxSession, state: 'typed', reason: null }));
          res.end(JSON.stringify({ ok: true, entry: { seq: 26, from: 'alpha-main', text: parsed.text, handed }, handed }));
        }
      } else if (req.url.startsWith('/api/rooms/') && req.method === 'GET') {
        const url = new URL(req.url, 'http://x');
        const id = url.pathname.slice('/api/rooms/'.length);
        stubState.groupReads.push(id);
        const room = ROOMS.find((r) => r.id === id);
        if (!room) {
          res.statusCode = 404;
          res.end(JSON.stringify({ error: `There is no room ${id}.`, code: 'no-room' }));
        } else {
          const since = Number(url.searchParams.get('since')) || 0;
          const all = id === 'rm-1' ? GROUP_ENTRIES : [];
          const after = since > 0 ? all.filter((e) => e.seq > since) : all;
          const LIMIT = 200; // the store's own default cap, mirrored
          res.end(JSON.stringify({
            room,
            entries: after.slice(-LIMIT),
            cursor: all.length ? all.at(-1).seq : 0,
            truncated: after.length > LIMIT,
          }));
        }
      } else if (req.url.startsWith('/api/rooms') && req.method === 'GET') {
        // The caller's rooms when a pane is named, `list` when one is not — the real route's
        // own split, so a tool that forgot to name itself would read as "every room on the
        // machine" here exactly as it would against the panel. And, like the real route, the
        // member the caller is comes back marked `you: true`.
        const q = new URL(req.url, 'http://x').searchParams;
        const key = q.get('paneId') || '';
        const open = q.get('open') === '1';
        const rows = ROOMS.filter(
          (r) => (!open || !r.archivedAt) && (!key || r.members.some((m) => memberMatches(m, key))),
        ).map((r) => (key ? { ...r, members: r.members.map((m) => (memberMatches(m, key) ? { ...m, you: true } : m)) } : r));
        res.end(JSON.stringify({ rooms: rows, maxMembers: 8 }));
      } else {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: `stub has no ${req.method} ${req.url}` }));
      }
    });
  });
  await new Promise((r) => stub.listen(0, '127.0.0.1', r));
  port = stub.address().port;

  lead = makeChild({ FOREMAN_ROLE: 'lead' });
  // A worker with a perfectly good pane, on purpose: what keeps the group tools off a
  // worker is its *role*, not a missing id, and a worker without one would prove nothing.
  worker = makeChild({ FOREMAN_ROLE: 'worker', FOREMAN_TASK: 'w-task' });
  // A standalone, launched the way item 5 launches one: a role, a port and a pane, and no
  // FOREMAN_REPO at all — rooms are machine-wide.
  session = makeChild({ FOREMAN_ROLE: 'session', FOREMAN_REPO: undefined });
});

test.after(() => {
  lead?.child.kill();
  worker?.child.kill();
  session?.child.kill();
  stub?.close();
});

test('the lead surface: dispatch, status, read, send, close, the room, and the gated answers', async () => {
  const res = await lead.rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.deepEqual(
    res.result.tools.map((t) => t.name).sort(),
    [
      'group_list', 'group_post', 'group_read',
      'plan_read', 'room_post', 'room_read', 'task_add', 'task_close', 'task_dispatch',
      'task_merge_check', 'task_set_pr', 'task_set_tags', 'task_start', 'team_status',
      'worker_answer_permission', 'worker_answer_question', 'worker_approve_plan',
      'worker_interrupt', 'worker_queue', 'worker_read', 'worker_send',
    ],
  );
});

test('the worker surface is exactly two tools', async () => {
  const res = await worker.rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.deepEqual(res.result.tools.map((t) => t.name).sort(), ['room_post', 'task_report']);
});

test('a worker cannot call a lead tool', async () => {
  const res = await worker.rpc({
    jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: { name: 'task_dispatch', arguments: { label: 'x', body: 'y' } },
  });
  assert.ok(res.error, 'refused at the protocol layer — the tool does not exist for this role');
});

test('team_status is scoped to FOREMAN_REPO', async () => {
  const res = await lead.rpc({
    jsonrpc: '2.0', id: 4, method: 'tools/call',
    params: { name: 'team_status', arguments: {} },
  });
  const bodyOut = JSON.parse(res.result.content[0].text);
  assert.deepEqual(bodyOut.tasks.map((t) => t.id), ['one'], 'the other repo is invisible');
});

test('team_status strips full briefs and dispatch plumbing, keeping what a lead decides on', async () => {
  const res = await lead.rpc({
    jsonrpc: '2.0', id: 45, method: 'tools/call',
    params: { name: 'team_status', arguments: {} },
  });
  const [row] = JSON.parse(res.result.content[0].text).tasks;
  assert.equal(row.body, undefined, 'the full brief never rides along');
  assert.equal(row.brief, `${'A'.repeat(119)}…`, 'first line only, capped around 120 chars');
  assert.ok(!row.brief.includes('More detail'), 'the second line is dropped, not just the overflow');
  assert.equal(row.repo, undefined, 'already at the top level of the response');
  assert.equal(row.worktree, undefined, 'dispatch plumbing, not a lead decision');
  assert.equal(row.createdAt, undefined);
  assert.equal(row.source, undefined);
  // What a lead actually decides on survives.
  assert.equal(row.id, 'one');
  assert.equal(row.kind, 'build');
  assert.equal(row.state, 'working');
  assert.equal(row.branch, 'agent/one');
  assert.deepEqual(row.live, { sessionId: 'sess-1', status: 'needs-decision' });
});

test('team_status brief skips a leading heading instead of previewing it verbatim', async () => {
  // The measured bug: every brief here opens `## Why`, so an un-skipped preview reads as
  // that heading literally, for every task, forever.
  const res = await lead.rpc({
    jsonrpc: '2.0', id: 49, method: 'tools/call',
    params: { name: 'team_status', arguments: {} },
  });
  const [row] = JSON.parse(res.result.content[0].text).tasks;
  assert.notEqual(row.brief, '## Why', 'a body opening with a heading must not preview as the heading');
  assert.ok(!row.brief.startsWith('#'), 'the heading marker is gone too, not just skipped past');
});

test('team_status trims closed tasks to counts + a recent tail, and keeps open/pending in full', async () => {
  const bigLead = makeChild({ FOREMAN_ROLE: 'lead', FOREMAN_REPO: BIG_REPO });
  try {
    const res = await bigLead.rpc({
      jsonrpc: '2.0', id: 900, method: 'tools/call',
      params: { name: 'team_status', arguments: {} },
    });
    const out = JSON.parse(res.result.content[0].text);

    // Open + pending: present, in full, exactly as before this task existed.
    assert.deepEqual(out.tasks.map((t) => t.id).sort(), ['o1', 'o2', 'p1'], 'the 3 open/pending tasks, and only them');
    assert.equal(out.tasks.find((t) => t.id === 'p1').state, 'pending');
    assert.deepEqual(
      out.tasks.find((t) => t.id === 'o1').live,
      { sessionId: 'sess-3', status: 'working' },
      'an open task keeps its live status',
    );

    // Closed: counted, not carried — none of the 30 `cN` ids leak into `tasks`.
    assert.ok(!out.tasks.some((t) => t.id.startsWith('c')), 'closed tasks are not in the full list');
    assert.equal(out.closed.total, 30);
    assert.equal(out.closed.done, 25);
    assert.equal(out.closed.failed, 3);
    assert.equal(out.closed.abandoned, 2);
    assert.equal(out.closed.recent.length, 10, 'the last 10, not all 30');
    assert.deepEqual(
      out.closed.recent.map((r) => r.id),
      ['c30', 'c29', 'c28', 'c27', 'c26', 'c25', 'c24', 'c23', 'c22', 'c21'],
      'newest by updatedAt first',
    );
    for (const r of out.closed.recent) {
      assert.deepEqual(
        Object.keys(r).sort(), ['id', 'pr', 'state', 'tags', 'updatedAt'],
        'a recent record carries exactly these five fields — no brief, no selfMerge, no changed',
      );
    }

    // Size: what the OLD shape (every one of the 33 scoped tasks mapped through the full
    // per-task trim) would have cost, versus what the new one actually sends. A quarter is
    // a generous bound — measured, the real ratio here is over 15x — chosen so a regression
    // back to "map everything" trips it while leaving room for incidental field changes.
    const oldShapeSize = JSON.stringify({
      repo: BIG_REPO,
      tasks: [...BIG_OPEN_TASKS, ...BIG_CLOSED_TASKS].map(summarizeTaskMirror),
    }).length;
    const actualSize = JSON.stringify(out).length;
    assert.ok(
      actualSize < oldShapeSize / 4,
      `expected the trimmed shape (${actualSize} chars) under a quarter of the untrimmed one (${oldShapeSize} chars)`,
    );
  } finally {
    bigLead.child.kill();
  }
});

test('room_read with no cursor returns a tail, not the whole room', async () => {
  const res = await lead.rpc({
    jsonrpc: '2.0', id: 50, method: 'tools/call',
    params: { name: 'room_read', arguments: {} },
  });
  const out = JSON.parse(res.result.content[0].text);
  assert.equal(out.entries.length, 20, 'the tail, not all 25');
  assert.equal(out.entries[0].text, 'entry 6', 'the newest 20, not the oldest 20');
  assert.equal(out.entries.at(-1).text, 'entry 25');
  assert.equal(out.cursor, 25, 'the cursor is still the room\'s newest seq');
  assert.equal(out.truncated, true, 'entries were left out');
});

test('room_read with a cursor returns everything after it, unbounded by the tail', async () => {
  const res = await lead.rpc({
    jsonrpc: '2.0', id: 51, method: 'tools/call',
    params: { name: 'room_read', arguments: { since: 10 } },
  });
  const out = JSON.parse(res.result.content[0].text);
  assert.equal(out.entries.length, 15, 'all 15 entries after seq 10, not clipped to 20 or fewer');
  assert.equal(out.entries[0].text, 'entry 11');
  assert.equal(out.entries.at(-1).text, 'entry 25');
  assert.equal(out.cursor, 25);
  assert.equal(out.truncated, false);
});

test('room_read with an explicit since:0 is a real cursor, not "no cursor"', async () => {
  // Deliberate choice: since:0 means "everything from the start" (subject to the
  // endpoint's own 200 cap), the same as any other explicit cursor — it does not fall
  // back to the ~20-entry tail the way an omitted `since` does.
  const res = await lead.rpc({
    jsonrpc: '2.0', id: 52, method: 'tools/call',
    params: { name: 'room_read', arguments: { since: 0 } },
  });
  const out = JSON.parse(res.result.content[0].text);
  assert.equal(out.entries.length, 25, 'the whole room, not trimmed to the tail');
  assert.equal(out.cursor, 25);
  assert.equal(out.truncated, false);
});

/*
 * `worker_interrupt`, and the reason it is not `worker_send` with a shorter message.
 *
 * A "stop" sent the ordinary way is handed to `sendOrQueue`, which refuses a working pane
 * and queues — behind the very turn it was meant to end. So the key has to go first, and
 * these pin the order rather than merely pinning that both calls happened: a stop that
 * lands after its own follow-up has stopped nothing.
 */
test('worker_interrupt hands its message to the key press, so the panel keeps the order', async () => {
  stubState.paneCalls.length = 0;
  stubState.roomPosts.length = 0;
  stubState.sendQueued = false;
  const res = await lead.rpc({
    jsonrpc: '2.0', id: 90, method: 'tools/call',
    params: { name: 'worker_interrupt', arguments: { id: 'one', text: 'stop — that scope was cancelled' } },
  });
  // One call, not a key and then a send: a separate `/send` lands behind whatever was
  // already waiting, which is the bug this replaced. The panel freezes the pile, presses
  // Escape, and puts this text ahead of it (`test/queue-flush.test.js` pins that order).
  assert.deepEqual(stubState.paneCalls.map((c) => c.what), ['key'], 'no separate send');
  assert.deepEqual(stubState.paneCalls[0].body, { action: 'interrupt', text: 'stop — that scope was cancelled' });
  const out = JSON.parse(res.result.content[0].text);
  assert.equal(out.interrupted, true);
  assert.equal(out.delivered, true);
  assert.equal(out.queued, false, 'typed, not queued — the lead is told which');
});

test('every interrupt writes one machinery line to the room, stamped with its own event', () => {
  const posts = stubState.roomPosts.filter((p) => p.event === 'interrupt');
  assert.equal(posts.length, 1, 'one line per call, no more');
  const [post] = posts;
  assert.equal(post.from, 'lead');
  assert.equal(post.to, 'one');
  assert.equal(post.about, 'one');
  // `system`, not `chat`: pulling a cord is machinery, and the room colours a line on what
  // the poster said it *is* rather than on how the sentence reads.
  assert.equal(post.kind, 'system');
  assert.match(post.text, /stop — that scope was cancelled/);
});

test('a follow-up that had to wait is reported as first in line, and a frozen pile is named', async () => {
  stubState.paneCalls.length = 0;
  stubState.roomPosts.length = 0;
  stubState.sendQueued = true;
  stubState.queueItems = [{ id: 'a', text: 'old one', at: Date.now() }, { id: 'b', text: 'old two', at: Date.now() }];
  stubState.queueFrozen = { at: Date.now() };
  const res = await lead.rpc({
    jsonrpc: '2.0', id: 91, method: 'tools/call',
    params: { name: 'worker_interrupt', arguments: { id: 'one', text: 'hold there' } },
  });
  const out = JSON.parse(res.result.content[0].text);
  assert.equal(out.queued, true);
  assert.equal(out.frozen, true);
  assert.equal(out.waiting, 2);
  const line = stubState.roomPosts.find((p) => p.event === 'interrupt').text;
  assert.match(line, /first in line/);
  assert.match(line, /2 messages waiting, frozen until released/);
  stubState.sendQueued = false;
  stubState.queueItems = [];
  stubState.queueFrozen = null;
});

test('against a panel whose /key ignores text, the message still goes — by /send', async () => {
  stubState.paneCalls.length = 0;
  stubState.oldKey = true;
  try {
    const res = await lead.rpc({
      jsonrpc: '2.0', id: 95, method: 'tools/call',
      params: { name: 'worker_interrupt', arguments: { id: 'one', text: 'still reaches it' } },
    });
    assert.deepEqual(stubState.paneCalls.map((c) => c.what), ['key', 'send']);
    assert.equal(stubState.paneCalls[1].body.text, 'still reaches it');
    assert.equal(JSON.parse(res.result.content[0].text).delivered, true);
  } finally {
    stubState.oldKey = false;
  }
});

/*
 * `worker_queue` — a lead seeing what it already stacked on a worker, and changing it.
 * Listing writes nothing to the room; every change does, the way an interrupt does.
 */
test('worker_queue lists what is waiting: id, age, a capped preview, and the frozen flag', async () => {
  stubState.paneCalls.length = 0;
  stubState.roomPosts.length = 0;
  stubState.queueItems = [
    { id: 'q1', text: `x${'y'.repeat(300)}`, at: Date.now() - 65_000 },
    { id: 'q2', text: 'short\nand two lines', at: Date.now() },
  ];
  stubState.queueFrozen = { at: Date.now() };
  const res = await lead.rpc({
    jsonrpc: '2.0', id: 96, method: 'tools/call',
    params: { name: 'worker_queue', arguments: { id: 'one' } },
  });
  const out = JSON.parse(res.result.content[0].text);
  assert.equal(out.frozen, true);
  assert.equal(out.waiting, 2);
  assert.equal(out.items[0].item, 'q1');
  assert.equal(out.items[0].text.length, 120, 'first 120 characters, no more');
  assert.ok(out.items[0].ageSec >= 64 && out.items[0].ageSec <= 70);
  assert.equal(out.items[1].text, 'short and two lines', 'one line');
  assert.equal(stubState.roomPosts.length, 0, 'reading is not an action');
});

test('worker_queue release, delete and clear each change the queue and say so in the room', async () => {
  stubState.roomPosts.length = 0;
  const call = async (args, id) =>
    JSON.parse((await lead.rpc({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'worker_queue', arguments: { id: 'one', ...args } } })).result.content[0].text);

  const del = await call({ action: 'delete', item: 'q2' }, 97);
  assert.equal(del.waiting, 1);
  assert.match(stubState.roomPosts.at(-1).text, /Deleted a waiting message for one: short and two lines/);

  const rel = await call({ action: 'release' }, 98);
  assert.equal(rel.released, true);
  assert.equal(rel.frozen, false);
  assert.match(stubState.roomPosts.at(-1).text, /Released one's queue — 1 message now delivered one per idle turn/);

  stubState.queueFrozen = { at: Date.now() };
  const clr = await call({ action: 'clear' }, 99);
  assert.equal(clr.dropped, 1);
  assert.equal(clr.waiting, 0);
  assert.match(stubState.roomPosts.at(-1).text, /Cleared one's queue — 1 message dropped/);

  assert.equal(stubState.roomPosts.length, 3, 'one line per change');
  for (const p of stubState.roomPosts) {
    assert.equal(p.event, 'queue');
    assert.equal(p.kind, 'system');
    assert.equal(p.to, 'one');
  }
});

test('worker_queue delete without an item is refused before anything is touched', async () => {
  stubState.paneCalls.length = 0;
  const res = await lead.rpc({
    jsonrpc: '2.0', id: 100, method: 'tools/call',
    params: { name: 'worker_queue', arguments: { id: 'one', action: 'delete' } },
  });
  assert.ok(res.result?.isError || res.error, 'refused');
  assert.equal(stubState.paneCalls.length, 0);
});

test('worker_queue is scoped to the lead\'s own repo, like every worker tool', async () => {
  const res = await lead.rpc({
    jsonrpc: '2.0', id: 101, method: 'tools/call',
    params: { name: 'worker_queue', arguments: { id: 'c5' } },
  });
  assert.ok(res.result?.isError || res.error);
  assert.match(res.result?.content?.[0]?.text || res.error?.message || '', /No such task: c5/);
});

test('an interrupt with no message stops the turn and types nothing', async () => {
  stubState.paneCalls.length = 0;
  stubState.roomPosts.length = 0;
  const res = await lead.rpc({
    jsonrpc: '2.0', id: 92, method: 'tools/call',
    params: { name: 'worker_interrupt', arguments: { id: 'one' } },
  });
  assert.deepEqual(stubState.paneCalls.map((c) => c.what), ['key'], 'no send at all');
  const out = JSON.parse(res.result.content[0].text);
  assert.equal(out.delivered, false);
  assert.equal(out.queued, null, 'nothing was sent, so there is nothing to say about queueing');
  assert.equal(stubState.roomPosts.filter((p) => p.event === 'interrupt').length, 1, 'still audited');
});

test('a worker cannot interrupt anything — worker_interrupt is the lead\'s alone', async () => {
  stubState.paneCalls.length = 0;
  const res = await worker.rpc({
    jsonrpc: '2.0', id: 93, method: 'tools/call',
    params: { name: 'worker_interrupt', arguments: { id: 'one' } },
  });
  assert.ok(res.error, 'refused at the protocol layer — the tool does not exist for this role');
  assert.equal(stubState.paneCalls.length, 0, 'and no key reached any pane');
});

test('the tool says plainly that it is not /exit, so it is never read as a softer kill', async () => {
  const res = await lead.rpc({ jsonrpc: '2.0', id: 94, method: 'tools/list' });
  const tool = res.result.tools.find((t) => t.name === 'worker_interrupt');
  assert.match(tool.description, /NOT `\/exit`/);
  assert.match(tool.description, /written to the room/);
});

test('task_dispatch names exactly the models the dispatch will accept', async () => {
  // The list used to be typed out here a second time, which is the shape
  // `docs/traps/one-spelling.md` is about: a lead told about a model the dispatch would
  // refuse, or never told about one it would accept — and nothing on either side fails at
  // the moment they part. It is imported now, and this runs over the real stdio boundary,
  // so it also proves the import survives into the child process rather than throwing it.
  const res = await lead.rpc({ jsonrpc: '2.0', id: 95, method: 'tools/list' });
  const tool = res.result.tools.find((t) => t.name === 'task_dispatch');
  for (const id of WORKER_MODELS) assert.ok(tool.description.includes(id), `${id} is not offered`);
  assert.ok(tool.description.includes(DEFAULT_WORKER_MODEL), 'the default among them');
  // The whole list, in the list's own order and spelling — a hand-typed copy that happened
  // to contain every id would still fail this, which is the point.
  assert.ok(tool.description.includes(WORKER_MODELS.join(', ')), 'interpolated, not retyped');
});

test('task_dispatch and task_add offer the effort levels from the leaf, with a reason beside them', async () => {
  // The 2026-11-10 ruling: a team default, and a rare departure with a reason. The enum is
  // the leaf's list — imported into the child, which this proves survives the stdio
  // boundary — so the schema cannot offer a level the dispatch would refuse.
  const res = await lead.rpc({ jsonrpc: '2.0', id: 96, method: 'tools/list' });
  for (const name of ['task_dispatch', 'task_add']) {
    const tool = res.result.tools.find((t) => t.name === name);
    assert.deepEqual(tool.inputSchema.properties.effort.enum, WORKER_EFFORTS, `${name}: the leaf's levels, in order`);
    assert.match(tool.inputSchema.properties.effort.description, /Omit for the team default/);
    assert.match(tool.inputSchema.properties.effortReason.description, /Required when effort departs from the default/);
    assert.ok(!tool.inputSchema.required.includes('effort'), `${name}: omitting it is the normal case`);
  }
  const dispatch = res.result.tools.find((t) => t.name === 'task_dispatch');
  assert.ok(dispatch.description.includes(WORKER_EFFORTS.join(', ')), 'interpolated, not retyped');
  assert.match(dispatch.description, /omit it and the worker starts on the team default/);
  for (const id of MODELS_WITHOUT_EFFORT) assert.ok(dispatch.description.includes(`${id} takes no effort level`), id);
});

test('effort and its reason ride both recording tools through to the panel', async () => {
  await call(lead, 97, 'task_dispatch', {
    label: 'effortful', body: 'b', what: BUG, effort: 'xhigh', effortReason: 'a race nobody has pinned',
  });
  assert.equal(stubState.dispatches.at(-1).effort, 'xhigh');
  assert.equal(stubState.dispatches.at(-1).effortReason, 'a race nobody has pinned');

  await call(lead, 98, 'task_add', { label: 'effort-later', body: 'b', what: CHORE, effort: 'low', effortReason: 'docs' });
  assert.equal(stubState.added.at(-1).effort, 'low');
  assert.equal(stubState.added.at(-1).effortReason, 'docs');

  // Omitted means absent, so the endpoint owns the default — as for the model.
  await call(lead, 99, 'task_dispatch', { label: 'effortless', body: 'b', what: BUG });
  assert.equal(stubState.dispatches.at(-1).effort, undefined);
});

test('team_status carries the dispatch switch and the cap, read at each call', async () => {
  const first = out(await call(lead, 400, 'team_status'));
  assert.equal(first.leadDispatches, false);
  assert.equal(first.maxWorkers, 3);
  assert.equal(first.activeWorkers, 1);
  assert.equal(stubState.capacityReads.at(-1), REPO, 'asked about its own repo');

  // Flipped between two calls of one running child: no relaunch, no cache.
  stubState.capacity = { leadDispatches: true, maxWorkers: 5, activeWorkers: 2 };
  const second = out(await call(lead, 401, 'team_status'));
  assert.deepEqual(
    [second.leadDispatches, second.maxWorkers, second.activeWorkers],
    [true, 5, 2],
  );

  // A panel from before the route costs the answer, not the status — and null is not true.
  stubState.capacity = null;
  const blind = out(await call(lead, 402, 'team_status'));
  assert.deepEqual([blind.leadDispatches, blind.maxWorkers, blind.activeWorkers], [null, null, null]);
  assert.ok(blind.tasks.length, 'the tasks still came');
  stubState.capacity = { leadDispatches: false, maxWorkers: 3, activeWorkers: 1 };
});

test('task_dispatch offers `unasked` and its reason, and neither is required', async () => {
  const { tools } = (await lead.rpc({ jsonrpc: '2.0', id: 403, method: 'tools/list' })).result;
  const dispatch = tools.find((t) => t.name === 'task_dispatch');
  assert.equal(dispatch.inputSchema.properties.unasked.type, 'boolean');
  assert.equal(dispatch.inputSchema.properties.unaskedReason.type, 'string');
  assert.match(dispatch.inputSchema.properties.unaskedReason.description, /Required with unasked: true/);
  assert.deepEqual(dispatch.inputSchema.required, ['label', 'body', 'what']);
  assert.doesNotMatch(dispatch.description, /never dispatch unconfirmed work/);
  assert.match(dispatch.description, /has confirmed the task in conversation, unless this team's `leadDispatches` switch is on/);
  assert.match(dispatch.description, /it never starts a pending task, approves a plan or merges anything/);

  // Recording keeps its requirement, and starting a pending task keeps its own yes.
  const add = tools.find((t) => t.name === 'task_add');
  assert.match(add.description, /Only after the human has confirmed the task in conversation/);
  assert.match(add.description, /`leadDispatches` switch does not cover recording/);
  const start = tools.find((t) => t.name === 'task_start');
  assert.deepEqual(start.inputSchema.required, ['id', 'confirmation']);
  for (const tool of [add, start]) assert.equal(tool.inputSchema.properties.unasked, undefined, tool.name);
});

test('`unasked` rides through as given, and omitted it is not in the request at all', async () => {
  await call(lead, 404, 'task_dispatch', {
    label: 'went-ahead', body: 'b', what: BUG, unasked: true, unaskedReason: 'the crash they reported',
  });
  assert.equal(stubState.dispatches.at(-1).unasked, true);
  assert.equal(stubState.dispatches.at(-1).unaskedReason, 'the crash they reported');

  await call(lead, 405, 'task_dispatch', { label: 'said-yes', body: 'b', what: BUG });
  const keys = Object.keys(stubState.dispatches.at(-1)).sort();
  assert.deepEqual(keys, ['body', 'folder', 'label', 'source', 'tags'], 'byte for byte what it always sent');
});

test('worker_read resolves a task id to its session', async () => {
  const res = await lead.rpc({
    jsonrpc: '2.0', id: 5, method: 'tools/call',
    params: { name: 'worker_read', arguments: { id: 'one' } },
  });
  assert.match(res.result.content[0].text, /tail!/);
});

test('answering a question is gated on the toggle', async () => {
  stubState.toggles.answerDesignQuestions = false;
  const refused = await lead.rpc({
    jsonrpc: '2.0', id: 6, method: 'tools/call',
    params: {
      name: 'worker_answer_question',
      arguments: { id: 'one', options: ['Use spaces'], grounds: 'CLAUDE.md says spaces' },
    },
  });
  assert.equal(refused.result.isError, true);
  assert.match(refused.result.content[0].text, /toggle is off/);

  stubState.toggles.answerDesignQuestions = true;
  const ok = await lead.rpc({
    jsonrpc: '2.0', id: 7, method: 'tools/call',
    params: {
      name: 'worker_answer_question',
      arguments: { id: 'one', options: ['Use spaces'], grounds: 'CLAUDE.md says spaces' },
    },
  });
  assert.notEqual(ok.result.isError, true, ok.result.content?.[0]?.text);
  const answered = stubState.questionAnswers.at(-1);
  assert.deepEqual(answered.options, [2], 'label resolved to the on-screen index');
  assert.deepEqual(answered.expect, [{ index: 2, label: 'Use spaces' }], 'guard payload built');
  const audit = stubState.roomPosts.at(-1);
  assert.equal(audit.kind, 'answer');
  assert.match(audit.grounds, /CLAUDE.md/);
});

test('answering without grounds is refused even with the toggle on', async () => {
  stubState.toggles.answerDesignQuestions = true;
  const res = await lead.rpc({
    jsonrpc: '2.0', id: 8, method: 'tools/call',
    params: { name: 'worker_answer_question', arguments: { id: 'one', options: [2], grounds: '  ' } },
  });
  assert.equal(res.result.isError, true);
  assert.match(res.result.content[0].text, /No grounds/);
});

test('a worker posts as itself, addressed to the lead', async () => {
  const res = await worker.rpc({
    jsonrpc: '2.0', id: 9, method: 'tools/call',
    params: { name: 'room_post', arguments: { kind: 'status', text: 'halfway there' } },
  });
  assert.notEqual(res.result.isError, true);
  const post = stubState.roomPosts.at(-1);
  assert.equal(post.from, 'w-task');
  assert.equal(post.to, 'lead');
});

test('task_report reaches the task PATCH', async () => {
  const res = await worker.rpc({
    jsonrpc: '2.0', id: 10, method: 'tools/call',
    params: { name: 'task_report', arguments: { state: 'review', summary: 'done, committed' } },
  });
  assert.match(res.result.content[0].text, /review/);
});

test('a failing tool is a result the model sees, not a protocol error', async () => {
  const res = await lead.rpc({
    jsonrpc: '2.0', id: 11, method: 'tools/call',
    params: { name: 'worker_read', arguments: { id: 'no-such-task' } },
  });
  assert.equal(res.result.isError, true);
  assert.match(res.result.content[0].text, /No such task/);
  assert.equal(res.error, undefined);
});

test('task_set_pr records the URL through the PATCH path', async () => {
  const res = await lead.rpc({
    jsonrpc: '2.0', id: 12, method: 'tools/call',
    params: { name: 'task_set_pr', arguments: { id: 'one', url: 'http://192.0.2.10:3002/x/y/pulls/7' } },
  });
  assert.notEqual(res.result.isError, true, res.result.content?.[0]?.text);
});

test('task_close carries the outcome', async () => {
  const res = await lead.rpc({
    jsonrpc: '2.0', id: 13, method: 'tools/call',
    params: { name: 'task_close', arguments: { id: 'one', outcome: 'done' } },
  });
  // The stub 404s this route — what matters here is the tool sent the outcome and
  // surfaced the failure as a result, not that the stub implements closing.
  assert.equal(res.result.isError, true);
  assert.match(res.result.content[0].text, /stub has no POST \/api\/team\/tasks\/one\/close/);
});

test('kind rides the dispatch through to the panel, and defaults to nothing at all', async () => {
  // Absent rather than 'build': the endpoint owns the default, so a lead that says
  // nothing and a lead that says "build" reach the same place by the same route.
  await lead.rpc({
    jsonrpc: '2.0', id: 20, method: 'tools/call',
    params: { name: 'task_dispatch', arguments: { label: 'ordinary', body: 'fix it', what: BUG } },
  });
  assert.equal(stubState.dispatches.at(-1).kind, undefined);

  await lead.rpc({
    jsonrpc: '2.0', id: 21, method: 'tools/call',
    params: { name: 'task_dispatch', arguments: { label: 'shape-it', body: 'plan it', kind: 'plan', what: FEATURE } },
  });
  const sent = stubState.dispatches.at(-1);
  assert.equal(sent.kind, 'plan');
  assert.equal(sent.source, 'lead');
  assert.equal(sent.folder, REPO, 'still pinned to this lead\'s repo');
});

test('task_add records a task and starts nothing — a different route from task_dispatch', async () => {
  const res = await lead.rpc({
    jsonrpc: '2.0', id: 30, method: 'tools/call',
    params: { name: 'task_add', arguments: { label: 'Search Index!', body: 'index the transcripts', what: FEATURE } },
  });
  assert.notEqual(res.result.isError, true, res.result.content?.[0]?.text);

  const sent = stubState.added.at(-1);
  assert.equal(sent.label, 'Search Index!', 'the tool sends what the lead typed — the endpoint tidies it');
  assert.equal(sent.body, 'index the transcripts');
  assert.equal(sent.source, 'lead');
  assert.equal(sent.folder, REPO, 'pinned to this lead\'s repo, like everything else');
  assert.equal(sent.kind, undefined, 'the endpoint owns the default kind, here as in dispatch');

  // The whole point of the tool: recording is not starting. Nothing reached the dispatch
  // route, which is the one that cuts a worktree and spends money.
  assert.ok(
    !stubState.dispatches.some((d) => /search/i.test(d.label || '')),
    'task_add must never reach /api/team/dispatch',
  );
});

test('a planner can be recorded pending too, and the model rides along', async () => {
  await lead.rpc({
    jsonrpc: '2.0', id: 31, method: 'tools/call',
    params: {
      name: 'task_add',
      arguments: {
        label: 'shape-search', body: 'plan the index', kind: 'plan', what: FEATURE,
        model: 'claude-sonnet-5-5', modelReason: 'mechanical survey',
      },
    },
  });
  const sent = stubState.added.at(-1);
  assert.equal(sent.kind, 'plan');
  assert.equal(sent.model, 'claude-sonnet-5-5');
  assert.equal(sent.modelReason, 'mechanical survey');
});

test('task_start promotes by id, and the confirmation reaches both the record and the room', async () => {
  const before = stubState.dispatches.length;
  const res = await lead.rpc({
    jsonrpc: '2.0', id: 40, method: 'tools/call',
    params: {
      name: 'task_start',
      arguments: { id: 'search-index', confirmation: 'zzq-testname: "yes, start search-index now"' },
    },
  });
  assert.notEqual(res.result.isError, true, res.result.content?.[0]?.text);

  // The whole dispatch path, addressed by id. No `label`: re-tidying a stored id is a
  // rename waiting to happen, so the endpoint takes the name off the record.
  const sent = stubState.dispatches.at(-1);
  assert.equal(stubState.dispatches.length, before + 1);
  assert.equal(sent.id, 'search-index');
  assert.equal(sent.label, undefined);
  assert.equal(sent.folder, REPO, 'still pinned to this lead\'s repo');
  assert.equal(sent.body, undefined, 'omitted means "start it on the brief it was recorded with"');
  assert.equal(sent.startedBy, 'zzq-testname: "yes, start search-index now"', 'stamped on the record');

  // The audit line: the claim about that second yes, in front of the person who gave it.
  const audit = stubState.roomPosts.at(-1);
  assert.equal(audit.from, 'lead');
  assert.equal(audit.to, 'search-index');
  assert.equal(audit.kind, 'status');
  assert.equal(audit.text, 'Started search-index — zzq-testname: "yes, start search-index now"');
});

test('starting without a confirmation fails at the protocol layer, and dispatches nothing', async () => {
  const before = stubState.dispatches.length;
  const res = await lead.rpc({
    jsonrpc: '2.0', id: 41, method: 'tools/call',
    params: { name: 'task_start', arguments: { id: 'search-index' } },
  });
  // Not an `isError` result the model can shrug at: a required argument is a promise
  // about the call, and here the required argument *is* the guard.
  assert.ok(res.error, 'refused at the protocol layer');
  assert.match(res.error.message, /confirmation/);
  assert.equal(stubState.dispatches.length, before, 'nothing started');

  // And the whitespace string that satisfies `required` is refused a layer down, the
  // way `grounds` already is.
  const blank = await lead.rpc({
    jsonrpc: '2.0', id: 42, method: 'tools/call',
    params: { name: 'task_start', arguments: { id: 'search-index', confirmation: '   ' } },
  });
  assert.equal(blank.result.isError, true);
  assert.match(blank.result.content[0].text, /fresh, per-task yes/);
  assert.equal(stubState.dispatches.length, before, 'still nothing started');
});

test('a replacement brief rides along, because the last moment to change it is now', async () => {
  await lead.rpc({
    jsonrpc: '2.0', id: 43, method: 'tools/call',
    params: {
      name: 'task_start',
      arguments: { id: 'brief-modal', body: 'narrower than recorded: modal only', confirmation: 'go' },
    },
  });
  const sent = stubState.dispatches.at(-1);
  assert.equal(sent.id, 'brief-modal');
  assert.equal(sent.body, 'narrower than recorded: modal only');
});

test('a worker cannot start tasks — task_start is the lead\'s alone', async () => {
  const before = stubState.dispatches.length;
  const res = await worker.rpc({
    jsonrpc: '2.0', id: 44, method: 'tools/call',
    params: { name: 'task_start', arguments: { id: 'search-index', confirmation: 'I said so' } },
  });
  assert.ok(res.error, 'refused at the protocol layer — a worker starts nothing');
  assert.equal(stubState.dispatches.length, before, 'and nothing reached the panel');
});

test('a worker cannot record tasks — task_add is the lead\'s alone', async () => {
  const res = await worker.rpc({
    jsonrpc: '2.0', id: 32, method: 'tools/call',
    params: { name: 'task_add', arguments: { label: 'sneaky', body: 'nope' } },
  });
  assert.ok(res.error, 'refused at the protocol layer — a worker records nothing');
  assert.equal(stubState.added.at(-1)?.label, 'shape-search', 'and nothing reached the panel');
});

/* ------------------------------------------------------------- task tags --- */

/*
 * What a task is — one of four, named by the lead when it records or dispatches a task,
 * changeable later, and never `kind`: `kind` is build or plan on the same two tools (T4).
 * The tool takes one string and the route takes a list, on purpose (T15).
 */

test('task_add and task_dispatch require `what`, offered as exactly the leaf\'s list', async () => {
  const tools = await toolsOf(lead, 300);
  for (const name of ['task_add', 'task_dispatch', 'task_set_tags']) {
    const tool = tools.find((t) => t.name === name);
    assert.ok(tool.inputSchema.required.includes('what'), `${name} requires what`);
    assert.deepEqual(tool.inputSchema.properties.what.enum, [...WHAT_TAGS], `${name}: the leaf's list, in its order`);
    assert.equal(tool.inputSchema.properties.what.type, 'string', `${name}: one word, never a list of them`);
    for (const tag of WHAT_TAGS) {
      assert.ok(
        tool.inputSchema.properties.what.description.includes(`${tag} (${TAG_MEANINGS[tag]})`),
        `${name}: ${tag} is offered with its meaning`,
      );
    }
    // T4: `kind` is build or plan on these same tools, and the two must never share a word.
    const kinds = tool.inputSchema.properties.kind?.enum ?? [];
    assert.ok(!kinds.some((k) => WHAT_TAGS.includes(k)), `${name}: the tag is never kind`);
  }
  const start = tools.find((t) => t.name === 'task_start');
  assert.equal(start.inputSchema.properties.what, undefined, 'task_start takes no tag — task_set_tags changes one');
  assert.equal(start.inputSchema.properties.tags, undefined);
});

test('a task_add or task_dispatch without `what` is refused at the protocol layer, and sends nothing', async () => {
  const added = stubState.added.length;
  const dispatched = stubState.dispatches.length;
  const add = await call(lead, 301, 'task_add', { label: 'untagged', body: 'no tag' });
  assert.ok(add.error, 'refused at the protocol layer');
  assert.match(add.error.message, /task_add needs: what/);
  const dispatch = await call(lead, 302, 'task_dispatch', { label: 'untagged', body: 'no tag' });
  assert.ok(dispatch.error);
  assert.match(dispatch.error.message, /task_dispatch needs: what/);
  assert.equal(stubState.added.length, added, 'nothing recorded');
  assert.equal(stubState.dispatches.length, dispatched, 'nothing dispatched');
});

test('the tag rides as a one-word list on both recording tools, and task_start sends none', async () => {
  const add = await call(lead, 303, 'task_add', { label: 'tagged-add', body: 'b', what: RESEARCH });
  assert.notEqual(add.result.isError, true, add.result.content?.[0]?.text);
  assert.deepEqual(stubState.added.at(-1).tags, [RESEARCH]);
  assert.equal(stubState.added.at(-1).what, undefined, 'the route reads tags, never what');
  assert.equal(stubState.added.at(-1).kind, undefined, 'and the tag is not sent as kind');
  assert.equal(out(add).warning, undefined, 'a panel that stored it says nothing more');

  const dispatch = await call(lead, 304, 'task_dispatch', { label: 'tagged-go', body: 'b', what: CHORE });
  assert.notEqual(dispatch.result.isError, true, dispatch.result.content?.[0]?.text);
  assert.deepEqual(stubState.dispatches.at(-1).tags, [CHORE]);
  assert.equal(out(dispatch).warning, undefined);

  await call(lead, 305, 'task_start', { id: 'tagged-add', confirmation: 'yes, start it' });
  const started = stubState.dispatches.at(-1);
  assert.equal(started.id, 'tagged-add');
  assert.equal(started.tags, undefined, 'a start carries the recorded tag; it never sends one');
});

test('a word off the list is refused in the panel\'s own sentence', async () => {
  const added = stubState.added.length;
  const res = await call(lead, 306, 'task_add', { label: 'bad-tag', body: 'b', what: 'blocked' });
  assert.equal(res.result.isError, true);
  assert.equal(res.result.content[0].text, `Error: ${parseTags(['blocked']).error}`, 'verbatim, not restated');
  assert.equal(stubState.added.length, added, 'and nothing was recorded');

  const go = await call(lead, 307, 'task_dispatch', { label: 'bad-tag', body: 'b', what: 'idea' });
  assert.equal(go.result.isError, true);
  assert.match(go.result.content[0].text, /No such tag: "idea"/);
});

test('a panel from before tags drops the tag silently, and the tool says so rather than trusting the 200', async () => {
  stubState.staleTags = true;
  try {
    const add = await call(lead, 308, 'task_add', { label: 'stale-add', body: 'b', what: BUG });
    assert.notEqual(add.result.isError, true, 'the task was recorded — this is not a failure');
    const added = out(add);
    assert.equal(added.id, 'stale-add', 'the panel\'s answer is all still there');
    assert.match(added.warning, new RegExp(`did not store its tag \\(${BUG}\\)`));
    assert.match(added.warning, /needs a restart/);
    assert.match(added.warning, /task_set_tags/, 'and names how to put it right afterwards');

    const go = await call(lead, 309, 'task_dispatch', { label: 'stale-go', body: 'b', what: FEATURE });
    assert.notEqual(go.result.isError, true, 'the worker is running — this is not a failure either');
    assert.match(out(go).warning, new RegExp(`did not store its tag \\(${FEATURE}\\)`));
  } finally {
    stubState.staleTags = false;
  }
});

test('team_status carries the tag on open, pending and recent closed rows, through the tolerant reader', async () => {
  const bigLead = makeChild({ FOREMAN_ROLE: 'lead', FOREMAN_REPO: BIG_REPO });
  try {
    const status = out(await call(bigLead, 310, 'team_status'));
    const byId = Object.fromEntries(status.tasks.map((t) => [t.id, t]));
    assert.deepEqual(byId.p1.tags, [BUG], 'pending');
    assert.deepEqual(byId.o1.tags, [FEATURE], 'open');
    assert.deepEqual(byId.o2.tags, [], 'a record from before tags reads as untagged, and is not left out');
    const recent = Object.fromEntries(status.closed.recent.map((r) => [r.id, r]));
    assert.deepEqual(recent.c30.tags, [FEATURE], 'recent closed');
    assert.deepEqual(recent.c29.tags, [BUG]);
    assert.deepEqual(recent.c28.tags, [CHORE], 'a word the store kept and this build does not know is dropped');
  } finally {
    bigLead.child.kill();
  }
});

test('task_set_tags replaces the tag through its own route, pinned to this repo, and answers trimmed', async () => {
  const res = await call(lead, 311, 'task_set_tags', { id: 'one', what: RESEARCH });
  assert.notEqual(res.result.isError, true, res.result.content?.[0]?.text);
  assert.deepEqual(stubState.retags.at(-1), { id: 'one', body: { folder: REPO, tags: [RESEARCH] } });
  assert.deepEqual(
    out(res), { ok: true, id: 'one', state: 'working', tags: [RESEARCH] },
    'the change and nothing else — never the whole record back',
  );
});

test('task_set_tags hands back every refusal in the panel\'s words', async () => {
  const bad = await call(lead, 312, 'task_set_tags', { id: 'one', what: 'deadline' });
  assert.equal(bad.result.isError, true);
  assert.match(bad.result.content[0].text, /No such tag: "deadline"/);

  const theirs = await call(lead, 313, 'task_set_tags', { id: 'c5', what: BUG });
  assert.equal(theirs.result.isError, true, 'another team\'s task is refused, not retagged');
  assert.match(theirs.result.content[0].text, /c5 belongs to \/Users\/x\/Code\/Big, not \/Users\/x\/Code\/Fake/);

  const missing = await call(lead, 314, 'task_set_tags', { id: 'nope', what: BUG });
  assert.equal(missing.result.isError, true);
  assert.match(missing.result.content[0].text, /Unknown task: nope/);

  const none = await call(lead, 315, 'task_set_tags', { id: 'one' });
  assert.ok(none.error, 'no tag is refused at the protocol layer');
  assert.match(none.error.message, /task_set_tags needs: what/);
});

test('a worker cannot tag anything — task_set_tags is the lead\'s alone', async () => {
  const before = stubState.retags.length;
  const res = await call(worker, 316, 'task_set_tags', { id: 'w-task', what: BUG });
  assert.ok(res.error, 'refused at the protocol layer — the tool does not exist for this role');
  assert.equal(stubState.retags.length, before, 'and nothing reached the panel');
});

test('the lead reads a plan as a document, not as a room post', async () => {
  const res = await lead.rpc({
    jsonrpc: '2.0', id: 22, method: 'tools/call',
    params: { name: 'plan_read', arguments: { id: 'one' } },
  });
  assert.notEqual(res.result.isError, true, res.result.content?.[0]?.text);
  const plan = JSON.parse(res.result.content[0].text);
  assert.match(plan.text, /Do the thing/);
  assert.equal(plan.path, '/t/plans/one.md');
  // Reading a plan is not posting one — the room is a log a human scans, a plan is a page.
  assert.ok(!stubState.roomPosts.some((p) => /Do the thing/.test(p.text || '')), 'never dumped into the room');
});

test('plan_read is repo-scoped like everything else', async () => {
  const res = await lead.rpc({
    jsonrpc: '2.0', id: 23, method: 'tools/call',
    params: { name: 'plan_read', arguments: { id: 'other-repo' } },
  });
  assert.equal(res.result.isError, true);
  assert.match(res.result.content[0].text, /No such task/);
});

test('a worker still cannot read plans — the surface is two tools', async () => {
  const res = await worker.rpc({
    jsonrpc: '2.0', id: 24, method: 'tools/call',
    params: { name: 'plan_read', arguments: { id: 'one' } },
  });
  assert.ok(res.error, 'refused at the protocol layer');
});

// The fail-closed guard: an absent or unrecognised FOREMAN_ROLE must refuse to serve, never
// fall back to the more powerful surface. Both spawn the real process with no stub
// interaction — the refusal happens before the server would ever read a request.
function spawnWithEnv(role, { pane = ALPHA_PANE } = {}) {
  return new Promise((resolve) => {
    const env = { ...process.env, FOREMAN_PORT: String(port), FOREMAN_REPO: REPO, TMUX_PANE: pane };
    if (pane === null) delete env.TMUX_PANE;
    if (role === undefined) delete env.FOREMAN_ROLE;
    else env.FOREMAN_ROLE = role;
    const child = spawn(process.execPath, [SERVER], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (c) => (stderr += c));
    child.on('close', (code) => resolve({ code, stderr }));
  });
}

test('no FOREMAN_ROLE at all refuses to start, rather than defaulting to lead', async () => {
  const { code, stderr } = await spawnWithEnv(undefined);
  assert.notEqual(code, 0, 'must not exit clean — it did not start serving');
  assert.match(stderr, /FOREMAN_ROLE is not set/);
  assert.match(stderr, /lead, worker/);
});

test('an unrecognised FOREMAN_ROLE refuses to start, naming the value and the valid ones', async () => {
  const { code, stderr } = await spawnWithEnv('banana');
  assert.notEqual(code, 0, 'must not exit clean');
  assert.match(stderr, /"banana"/);
  assert.match(stderr, /lead, worker, session/, 'and the third role is offered, not hidden');
});

/* ------------------------------------------ whose team is this, in the tools --- */

/*
 * The tool descriptions are prose a lead reads on every call, and they used to name one
 * person 13 times. The name is detected once at startup from the repo this process is
 * pinned to (`FOREMAN_REPO` → `human-name.js`), so what is pinned here is the substitution:
 * a repo with a `user.name` puts it in the descriptions, and one without reads
 * "the human". `REPO` above is a path that does not exist, which is the no-name case.
 */

const descriptions = async (child) => {
  const res = await child.rpc({ jsonrpc: '2.0', id: 900 + Math.floor(Math.random() * 90), method: 'tools/list' });
  return res.result.tools.map((t) => `${t.description} ${JSON.stringify(t.inputSchema)}`).join('\n');
};

test('with no name on the repo, no tool description names anybody', async () => {
  for (const child of [lead, worker]) {
    const text = await descriptions(child);
    assert.match(text, /the human/, 'the fallback is what stands in');
    // The regression this guards is precise: `REPO` does not exist, and reading the
    // *global* `user.name` from wherever this process happens to be sitting would put
    // whoever owns the machine into the descriptions instead.
    const me = humanName(process.cwd());
    if (me !== FALLBACK) assert.ok(!text.includes(me), 'and nobody real is named');
  }
});

test('a repo with a user.name puts that name in the descriptions instead', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foreman-mcp-repo-'));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'zzq-testname'], { cwd: dir });
  const named = makeChild({ FOREMAN_ROLE: 'lead', FOREMAN_REPO: dir });
  try {
    const text = await descriptions(named);
    assert.match(text, /zzq-testname has confirmed the task in conversation/, 'task_dispatch reads with it');
    assert.match(text, /bring it to zzq-testname for approval/, 'and so does plan_read');
    assert.doesNotMatch(text, /the human/, 'the fallback is gone, not sitting beside it');
  } finally {
    named.child.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------------ group rooms --- */

/*
 * Three tools on two roles and never on the third. What is under test here is mostly the
 * *shape* of the surface rather than any one call: which role sees what, that the pane a
 * post carries is this process's own and not the caller's, and that a refusal reaches the
 * model in the panel's words rather than in the tool's.
 */

const toolsOf = async (child, id) => {
  const res = await child.rpc({ jsonrpc: '2.0', id, method: 'tools/list' });
  return res.result.tools;
};

const call = (child, id, name, args = {}) =>
  child.rpc({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });

const out = (res) => JSON.parse(res.result.content[0].text);

test('the session surface is exactly the three room tools', async () => {
  const names = (await toolsOf(session, 100)).map((t) => t.name).sort();
  assert.deepEqual(names, ['group_list', 'group_post', 'group_read']);
});

test('a worker has no room tools at all — not in its list, and not callable', async () => {
  const names = (await toolsOf(worker, 101)).map((t) => t.name).sort();
  assert.deepEqual(names, ['room_post', 'task_report'], 'still exactly two');
  for (const name of ['group_list', 'group_post', 'group_read']) {
    // The lock that matters: refused at the protocol layer because the tool does not
    // exist for this role, not by a check inside a handler that could be reordered away.
    // A worker's channel is its lead; the panel refusing it by role is the second lock.
    const res = await call(worker, 102, name, { id: 'rm-1', text: 'let me in' });
    assert.ok(res.error, `${name} must not exist for a worker`);
  }
  assert.equal(stubState.groupPosts.length, 0, 'and nothing reached the panel');
});

test('a lead is in rooms as a peer: the same three tools, not a second copy of them', async () => {
  const leadTools = (await toolsOf(lead, 103)).filter((t) => t.name.startsWith('group_'));
  const sessionTools = await toolsOf(session, 104);
  const byName = (list) => Object.fromEntries(list.map((t) => [t.name, t]));
  // Identical, field for field — one array registered on two roles. Two definitions would
  // be free to drift, and the drift is a lead and a standalone in one room reading two
  // descriptions of one tool.
  assert.deepEqual(byName(leadTools), byName(sessionTools));
});

test('no role can create a room, join one, or add anyone — and the tool says who can', async () => {
  for (const [child, id] of [[lead, 105], [session, 106]]) {
    const names = (await toolsOf(child, id)).map((t) => t.name);
    for (const absent of ['group_create', 'group_new', 'group_join', 'group_add', 'group_invite', 'group_archive']) {
      assert.ok(!names.includes(absent), `${absent} must not exist — only the maintainer sets membership`);
    }
  }
  const list = (await toolsOf(session, 107)).find((t) => t.name === 'group_list');
  assert.match(list.description, /cannot create a room, join one, or add anyone/i);
  assert.match(list.description, /ask them in conversation/i, 'with what to do instead');
});

test('no room tool takes a pane, a speaker, or anything else', async () => {
  for (const tool of await toolsOf(session, 108)) {
    const props = Object.keys(tool.inputSchema.properties || {});
    for (const forbidden of ['paneId', 'pane', 'from', 'speaker', 'member', 'tmuxSession']) {
      // A pane id a caller could type is a caller that can post to a room as somebody
      // else. There is no `speaker` either: which of the two shapes a post takes is
      // decided by the endpoint that composed it, never by the caller.
      assert.ok(!props.includes(forbidden), `${tool.name} must not take \`${forbidden}\``);
    }
    assert.equal(tool.inputSchema.additionalProperties, false, `${tool.name} takes nothing else either`);
  }
});

test('group_list answers the rooms this pane is in, and leaves archived ones out', async () => {
  const res = await call(session, 110, 'group_list');
  assert.notEqual(res.result.isError, true, res.result.content?.[0]?.text);
  const body = out(res);
  assert.deepEqual(body.rooms.map((r) => r.id), ['rm-1'], 'rm-2 is not this pane’s; rm-3 is archived');
  assert.equal(body.you, ALPHA_PANE, 'and the pane comes back');
  assert.equal(body.rooms[0].memberCount, 3);
  assert.deepEqual(body.rooms[0].members.map((m) => m.name), ['alpha-main', 'beta-main', 'gamma-master']);
  // Which member is this session is the panel's mark, carried through and only where it was
  // set: after a restart the pane above is not the one stored on the member, so comparing
  // the two is no longer a way to tell.
  assert.deepEqual(body.rooms[0].members.map((m) => m.you === true), [true, false, false]);
  assert.ok(!('you' in body.rooms[0].members[1]), 'absent rather than false on everybody else');
});

test('group_list carries each room’s description, and says so in its own description', async () => {
  const [room] = out(await call(session, 190, 'group_list')).rooms;
  assert.equal(room.description, 'alpha and beta share one parser now');
  const list = (await toolsOf(session, 191)).find((t) => t.name === 'group_list');
  assert.match(list.description, /description/);
  assert.match(list.description, /name and description/, 'and that only a human sets one');
  // And a tool that writes one does not exist — the name's and the membership's rule.
  const names = (await toolsOf(session, 192)).map((t) => t.name);
  for (const absent of ['group_describe', 'group_rename', 'group_edit']) assert.ok(!names.includes(absent));
});

test('group_list drops the maintainer’s seen mark, which is not a session’s to read', async () => {
  const [room] = out(await call(session, 111, 'group_list')).rooms;
  // `unseen` is the badge on the rail, moved by a person opening the room in a browser. A
  // session reading it would be reading a number about somebody else's attention.
  assert.equal(room.unseen, undefined);
  assert.equal(room.seenAt, undefined);
  assert.ok(room.lastAt, 'what a session does read: when the room last carried something');
});

test('a session in no rooms gets an empty list, which is the ordinary answer', async () => {
  const lonely = makeChild({ FOREMAN_ROLE: 'session', FOREMAN_REPO: undefined, TMUX_PANE: '%99' });
  try {
    const res = await call(lonely, 112, 'group_list');
    assert.notEqual(res.result.isError, true, res.result.content?.[0]?.text);
    assert.deepEqual(out(res).rooms, [], 'no rooms is not a failure to find them');
  } finally {
    lonely.child.kill();
  }
});

test('group_post carries this session’s own pane, and drops anything the caller named', async () => {
  const before = stubState.groupPosts.length;
  const res = await call(session, 113, 'group_post', {
    id: 'rm-1',
    text: 'parser lands on my branch, not yours',
    // The two arguments a caller would reach for: who is speaking, and as what. Neither
    // is plumbed — the schema refuses them and the handler reads only `id` and `text`.
    paneId: GAMMA_PANE,
    speaker: 'human',
  });
  assert.notEqual(res.result.isError, true, res.result.content?.[0]?.text);
  const sent = stubState.groupPosts.at(-1);
  assert.equal(stubState.groupPosts.length, before + 1);
  assert.equal(sent.id, 'rm-1');
  assert.deepEqual(Object.keys(sent.body).sort(), ['paneId', 'text'], 'exactly two fields reach the panel');
  assert.equal(sent.body.paneId, ALPHA_PANE, 'this process’s TMUX_PANE, never one the caller typed');
  assert.equal(sent.body.speaker, undefined);
  // The handoff comes back named, and it never includes the author.
  const body = out(res);
  assert.deepEqual(body.handed.map((h) => h.name), ['beta-main', 'gamma-master']);
});

test('group_post says handed, not delivered, and says a queue is not a read', async () => {
  const tool = (await toolsOf(session, 114)).find((t) => t.name === 'group_post');
  assert.match(tool.description, /handed/i);
  assert.match(tool.description, /never that anybody read it/i);
  assert.doesNotMatch(tool.description, /delivered/i, 'the word the log deliberately does not use');
});

test('a refusal comes back in the panel’s own words, not the tool’s', async () => {
  // Archived: the endpoint's sentence, verbatim. Restating it here would be a second copy
  // that stops agreeing with the first the day one is reworded.
  const archived = await call(session, 115, 'group_post', { id: 'rm-3', text: 'anyone still here?' });
  assert.equal(archived.result.isError, true);
  assert.equal(
    archived.result.content[0].text,
    'Error: "an archived one" is archived. It is still readable; nothing more can be posted to it.',
  );

  // Not a member: the pane the panel refused is named in the sentence, which is only
  // possible because the tool sent the pane rather than asserting membership itself.
  const outsider = await call(session, 116, 'group_post', { id: 'rm-2', text: 'hello?' });
  assert.equal(outsider.result.isError, true);
  assert.equal(outsider.result.content[0].text, `Error: ${ALPHA_PANE} is not in "beta and gamma".`);
});

test('group_read with no cursor returns a tail, not the whole room', async () => {
  const body = out(await call(session, 117, 'group_read', { id: 'rm-1' }));
  assert.equal(body.entries.length, 20, 'the tail, not all 25');
  assert.equal(body.entries[0].text, 'group entry 6', 'the newest 20, not the oldest 20');
  assert.equal(body.entries.at(-1).text, 'group entry 25');
  assert.equal(body.cursor, 25, 'the cursor is still the room’s newest seq');
  assert.equal(body.truncated, true, 'entries were left out');
  assert.equal(body.room.name, 'the parser split', 'and the record rides along');
});

test('group_read with a cursor returns everything after it, unbounded by the tail', async () => {
  const body = out(await call(session, 118, 'group_read', { id: 'rm-1', since: 10 }));
  assert.equal(body.entries.length, 15, 'all 15 after seq 10, not clipped to 20 or fewer');
  assert.equal(body.entries[0].text, 'group entry 11');
  assert.equal(body.cursor, 25);
  assert.equal(body.truncated, false);
});

test('group_read with an explicit since:0 is a real cursor, not "no cursor"', async () => {
  // `room_read`'s scar, copied verbatim: `args.since || 0` collapses the two, which is how
  // an omitted cursor once read a whole log into a lead's context.
  const body = out(await call(session, 119, 'group_read', { id: 'rm-1', since: 0 }));
  assert.equal(body.entries.length, 25, 'the whole room, not trimmed to the tail');
  assert.equal(body.cursor, 25);
  assert.equal(body.truncated, false);
});

test('group_read refuses a room this session is not in, and reads nothing', async () => {
  const before = stubState.groupReads.filter((id) => id === 'rm-2').length;
  const res = await call(session, 120, 'group_read', { id: 'rm-2' });
  assert.equal(res.result.isError, true);
  // One sentence for "no such room" and for "not yours to read": told apart, the refusal
  // tells a session that a room it is not in exists.
  assert.match(res.result.content[0].text, /No room rm-2 that you are in/);
  assert.equal(stubState.groupReads.filter((id) => id === 'rm-2').length, before, 'the log was never fetched');

  const missing = await call(session, 121, 'group_read', { id: 'rm-nope' });
  assert.equal(missing.result.isError, true);
  assert.match(missing.result.content[0].text, /No room rm-nope that you are in/);
});

test('group_read still answers on an archived room — the conversation was this session’s too', async () => {
  const res = await call(session, 122, 'group_read', { id: 'rm-3' });
  assert.notEqual(res.result.isError, true, res.result.content?.[0]?.text);
  assert.equal(out(res).room.name, 'an archived one');
});

test('a session with no TMUX_PANE refuses to start, rather than serving three tools it cannot use', async () => {
  const { code, stderr } = await spawnWithEnv('session', { pane: null });
  assert.notEqual(code, 0, 'must not exit clean — it did not start serving');
  assert.match(stderr, /TMUX_PANE is not set/);
  assert.match(stderr, /a room member is a pane/i, 'and the reason is named, not just the variable');
});

test('a lead with no TMUX_PANE keeps its other tools and refuses per call, naming the same reason', async () => {
  // The asymmetry is deliberate: a session is *nothing but* the room tools, so a missing
  // pane is a refusal to start; a lead has fifteen that never touch a pane, and the same
  // fact must not take task_dispatch down with it.
  const blind = makeChild({ FOREMAN_ROLE: 'lead', TMUX_PANE: undefined });
  try {
    const names = (await toolsOf(blind, 123)).map((t) => t.name);
    assert.ok(names.includes('task_dispatch'), 'the lead surface is intact');
    assert.ok(names.includes('group_post'), 'the room tools are still listed');

    const refused = await call(blind, 124, 'group_list');
    assert.equal(refused.result.isError, true);
    assert.match(refused.result.content[0].text, /TMUX_PANE is not set/);

    const before = stubState.groupPosts.length;
    const post = await call(blind, 125, 'group_post', { id: 'rm-1', text: 'from nowhere' });
    assert.equal(post.result.isError, true);
    assert.equal(stubState.groupPosts.length, before, 'an unidentified caller never reaches the panel');

    const still = await call(blind, 126, 'team_status');
    assert.notEqual(still.result.isError, true, 'and the rest of the surface still works');
  } finally {
    blind.child.kill();
  }
});
