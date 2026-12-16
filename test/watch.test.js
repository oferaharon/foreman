import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

// RoomStore derives its paths at module load, so the scratch dir must exist first —
// same dance as test/room.test.js, and for the same reason.
process.env.FOREMAN_STATE_DIR = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'foreman-watch-'));
const { RoomStore } = await import('../server/room.js');
const { TaskStore } = await import('../server/tasks.js');
const { MessageQueue } = await import('../server/queue.js');
const { createTeamWatch, NUDGE_MARK } = await import('../server/watch.js');
const { HibernateStore } = await import('../server/hibernate.js');

test.after(() => {
  fs.rmSync(process.env.FOREMAN_STATE_DIR, { recursive: true, force: true });
});

const T0 = 1_756_200_000_000;
const MIN = 60_000;
let n = 0;

/**
 * A harness per test: real stores on scratch files, a stub registry (it fronts tmux —
 * the one genuine stub), and a distinct repo so rooms never bleed between tests.
 */
function harness({ team = null, human = null, asleep = null } = {}) {
  n += 1;
  const repo = `/scratch/watch-${n}`;
  if (typeof asleep === 'function') asleep = asleep(repo);
  const dir = path.join(process.env.FOREMAN_STATE_DIR, `files-${n}`);
  fs.mkdirSync(dir, { recursive: true });
  const tasks = new TaskStore(path.join(dir, 'tasks.json'));
  const queue = new MessageQueue(path.join(dir, 'queue.json'));
  const room = new RoomStore();
  const rows = [
    { isLead: true, paneCwd: repo, paneId: '%L', tmuxSession: `voice-w${n}-lead`, status: 'idle' },
  ];
  const watch = createTeamWatch({
    registry: { list: () => rows },
    tasks,
    room,
    queue,
    readTeam: () => team,
    // The name in a room line is detected per repo (`human-name.js`). Injected here so
    // these tests never depend on the git identity of whatever machine runs them; the
    // default is the real reader, and `/scratch/watch-N` does not exist, so it answers
    // the fallback — which is also what a repo with no `user.name` gets.
    ...(human ? { human: () => human } : {}),
    ...(asleep ? { asleep } : {}),
  });
  const worker = (id, state, live, kind = 'build') => {
    tasks.create({ id, repo, kind }, { now: T0 });
    tasks.update(id, { state, tmuxSession: `voice-w${n}-${id}` }, { now: T0 });
    if (live) rows.push({ tmuxSession: `voice-w${n}-${id}`, status: 'working', ...live });
    return rows[rows.length - 1];
  };
  const roomTexts = () => room.read(repo).entries.map((e) => e.text);
  const roomEvents = () => room.read(repo).entries.map((e) => e.event);
  const nudges = () => queue.list('%L').filter((i) => i.text.startsWith(NUDGE_MARK));
  return { repo, tasks, queue, room, rows, watch, worker, roomTexts, roomEvents, nudges };
}

test('dispatched → working advances the task, posts, and nudges the lead', () => {
  const h = harness();
  const live = h.worker('t1', 'dispatched', { status: 'idle' });
  h.watch.tick({ now: T0 }); // first sighting announces nothing
  assert.deepEqual(h.roomTexts(), []);
  live.status = 'working';
  h.watch.tick({ now: T0 + 5_000 });
  assert.deepEqual(h.roomTexts(), ['Worker t1 started working.']);
  assert.equal(h.tasks.get('t1').state, 'working');
  assert.equal(h.nudges().length, 1);

  // The keyword the room draws beside `panel` comes off this field and off nothing else.
  // `about` cannot separate this line from the dispatch line that precedes it — both carry
  // the task id — and the sentence is a message to a human that will be reworded, at which
  // point a text-matched keyword turns off in silence. This is what makes that a failure.
  assert.deepEqual(h.roomEvents(), ['started']);
});

test('every other transition is left unlabelled — a keyword is a category, not a caption', () => {
  // `postSystem` says a great many one-off things and only one of them is a shape the room
  // has a word for. An `event` on all of them would be a second spelling of the sentence,
  // and the room would grow a keyword per phrasing — which is the sentence-matching this
  // whole design refuses, arrived at from the other end.
  const h = harness();
  const live = h.worker('t2', 'working', { status: 'working' });
  h.watch.tick({ now: T0 });
  live.status = 'needs-decision';
  h.watch.tick({ now: T0 + 1_000 });
  live.status = 'working';
  h.watch.tick({ now: T0 + 2_000 });
  live.status = 'idle';
  h.watch.tick({ now: T0 + 3_000 });
  assert.deepEqual(h.roomTexts(), [
    'Worker t2 is blocked on a permission prompt.',
    'Worker t2 is unblocked and running again.',
    'Worker t2 went idle — possibly finished, and it has not reported. Check its tail.',
  ]);
  assert.deepEqual(h.roomEvents(), [undefined, undefined, undefined]);
});

test('a question box and a bare needs-decision both read as blocked', () => {
  const h = harness();
  h.worker('q', 'working', { status: 'dialog', question: { text: 'which?' } });
  h.worker('p', 'working', { status: 'needs-decision' });
  h.watch.tick({ now: T0 });
  // Blocked is the boot-rule exception: first sighting still announces it.
  assert.deepEqual(h.roomTexts(), [
    'Worker q is blocked on a question.',
    'Worker p is blocked on a permission prompt.',
  ]);
});

test('a box nobody can read is a block too, and the room never quotes it', () => {
  const h = harness();
  h.worker('b', 'working', { status: 'dialog', dialog: 'Secret heading', box: { id: 'a', lines: ['Secret heading'] } });
  h.watch.tick({ now: T0 });
  assert.deepEqual(h.roomTexts(), ['Worker b is blocked on a box only a person can answer.']);
});

test('the same status never posts twice, and unblocking posts once', () => {
  const h = harness();
  const live = h.worker('t1', 'working', { status: 'needs-decision' });
  h.watch.tick({ now: T0 });
  h.watch.tick({ now: T0 + 5_000 });
  assert.equal(h.roomTexts().length, 1);
  live.status = 'idle';
  delete live.question;
  h.watch.tick({ now: T0 + 10_000 });
  assert.deepEqual(h.roomTexts().at(-1), 'Worker t1 is unblocked and running again.');
});

test('working → idle posts unless the task is already in review', () => {
  const h = harness();
  const a = h.worker('a', 'working', { status: 'working' });
  const b = h.worker('b', 'review', { status: 'working' });
  h.watch.tick({ now: T0 });
  a.status = 'idle';
  b.status = 'idle';
  h.watch.tick({ now: T0 + 5_000 });
  assert.deepEqual(h.roomTexts(), [
    'Worker a went idle — possibly finished, and it has not reported. Check its tail.',
  ]);
});

test('a task with no live roster row is skipped entirely', () => {
  const h = harness();
  h.worker('ghost', 'working', null); // task exists, no pane
  h.watch.tick({ now: T0 });
  h.watch.tick({ now: T0 + 5_000 });
  assert.deepEqual(h.roomTexts(), []);
});

test('nudges coalesce: 60s floor, and one queued marker at a time', () => {
  const h = harness();
  h.watch.postSystem(h.repo, 't1', 'one', { now: T0 });
  h.watch.postSystem(h.repo, 't1', 'two', { now: T0 + 10_000 });
  assert.equal(h.roomTexts().length, 2, 'the room keeps every line');
  assert.equal(h.nudges().length, 1, 'the floor holds the second nudge');
  // Past the floor but the first marker is still queued — skip-if-queued.
  h.watch.postSystem(h.repo, 't1', 'three', { now: T0 + 2 * MIN });
  assert.equal(h.nudges().length, 1);
});

/* --------------------------------------------- the floor owes, it does not drop --- */

/** The queue's flusher, in one line: the lead takes every waiting item. */
function deliver(h) {
  const taken = h.queue.list('%L');
  for (const item of taken) h.queue.remove('%L', item.id);
  return taken.filter((i) => i.text.startsWith(NUDGE_MARK)).length;
}

test('an event inside the floor after a delivered nudge is owed, and tick pays it once', () => {
  const h = harness();
  h.watch.postSystem(h.repo, 't1', 'conflict', { now: T0 });
  assert.equal(deliver(h), 1, 'event A nudges, and the lead takes it');
  h.watch.postSystem(h.repo, 't1', 'done report', { now: T0 + 5_000 });
  assert.deepEqual(h.nudges(), [], 'event B is inside the floor');
  assert.equal(h.watch.owes(h.repo), true, 'and is owed, not forgotten');
  h.watch.tick({ now: T0 + 30_000 });
  assert.deepEqual(h.nudges(), [], 'the floor still holds at +30 s');
  h.watch.tick({ now: T0 + MIN });
  assert.equal(h.nudges().length, 1, 'the floor expired: exactly one nudge');
  assert.equal(h.watch.owes(h.repo), false);
  h.watch.tick({ now: T0 + MIN + 5_000 });
  h.watch.tick({ now: T0 + 3 * MIN });
  assert.equal(h.nudges().length, 1, 'a paid debt is not paid twice');
});

test('the live miss: a done-report 5.454 s after a status line that nudged', () => {
  // Measured in a team room: a worker's status line nudged the lead, its `report: review`
  // line landed 5,454 ms later and produced nothing, and a human had to say the worker was
  // idle. Both lines arrive the way a worker's posts do — room.post, then nudgeLead.
  const h = harness();
  const A = T0;
  const B = A + 5_454;
  h.room.post(h.repo, { from: 't1', to: 'lead', kind: 'status', text: 'halfway' }, { now: A });
  h.watch.nudgeLead(h.repo, { now: A });
  assert.equal(deliver(h), 1, 'the status line nudged, and the lead took it');
  h.room.post(h.repo, { from: 't1', to: 'lead', kind: 'status', report: 'review', text: 'done' }, { now: B });
  h.watch.nudgeLead(h.repo, { now: B });
  assert.deepEqual(h.nudges(), [], 'inside the floor');
  assert.equal(h.watch.owes(h.repo), true, 'the done-report is owed');
  // The 5 s poll: the first tick at or past A + 60 s pays it.
  for (let t = B + 5_000; t < A + MIN; t += 5_000) h.watch.tick({ now: t });
  assert.deepEqual(h.nudges(), [], 'not before the floor expires');
  h.watch.tick({ now: A + MIN + 4_000 });
  assert.equal(h.nudges().length, 1, 'one nudge for the done-report');
});

test('several events inside one floor owe one nudge between them', () => {
  const h = harness();
  h.watch.postSystem(h.repo, 't1', 'a', { now: T0 });
  deliver(h);
  for (let i = 1; i <= 5; i += 1) h.watch.postSystem(h.repo, 't1', `e${i}`, { now: T0 + i * 5_000 });
  h.watch.tick({ now: T0 + MIN });
  assert.equal(h.nudges().length, 1);
  assert.equal(h.roomTexts().length, 6, 'the room keeps every line');
});

test('an event behind a marker still waiting owes nothing — the marker covers it', () => {
  const h = harness();
  h.watch.postSystem(h.repo, 't1', 'a', { now: T0 });
  h.watch.postSystem(h.repo, 't1', 'b', { now: T0 + 5_000 });
  assert.equal(h.watch.owes(h.repo), false, 'A is still queued, and covers B');
  assert.equal(deliver(h), 1, 'A lands');
  h.watch.tick({ now: T0 + 2 * MIN });
  assert.deepEqual(h.nudges(), [], 'no second nudge for B');
});

test('a debt with a marker waiting by payday is forgiven, not doubled', () => {
  const h = harness();
  h.watch.postSystem(h.repo, 't1', 'a', { now: T0 });
  deliver(h);
  h.watch.postSystem(h.repo, 't1', 'b', { now: T0 + 5_000 });
  assert.equal(h.watch.owes(h.repo), true);
  // Something else puts a marker in the queue before the tick gets there.
  h.queue.add('%L', `${NUDGE_MARK} placed by hand`, { now: T0 + 10_000 });
  h.watch.tick({ now: T0 + MIN });
  assert.equal(h.nudges().length, 1, 'the waiting marker is the one nudge');
  assert.equal(h.watch.owes(h.repo), false);
});

test('no lead means nothing is owed, ever', () => {
  const h = harness();
  const lead = h.rows[0];
  h.watch.postSystem(h.repo, 't1', 'a', { now: T0 });
  deliver(h);
  h.rows.length = 0; // the lead exits
  h.watch.postSystem(h.repo, 't1', 'b', { now: T0 + 5_000 });
  assert.equal(h.watch.owes(h.repo), false, 'no lead to owe it to');
  h.watch.tick({ now: T0 + MIN });
  h.rows.push(lead); // a lead comes back hours later
  h.watch.tick({ now: T0 + 5 * 60 * MIN });
  assert.deepEqual(h.nudges(), [], 'nothing turns up from before it existed');
  assert.equal(h.roomTexts().length, 2, 'the room kept both lines');
});

test('a lead that leaves while a debt stands takes the debt with it', () => {
  const h = harness();
  const lead = h.rows[0];
  h.watch.postSystem(h.repo, 't1', 'a', { now: T0 });
  deliver(h);
  h.watch.postSystem(h.repo, 't1', 'b', { now: T0 + 5_000 });
  assert.equal(h.watch.owes(h.repo), true);
  h.rows.length = 0;
  h.watch.tick({ now: T0 + MIN });
  assert.equal(h.watch.owes(h.repo), false);
  h.rows.push(lead);
  h.watch.tick({ now: T0 + 2 * MIN });
  assert.deepEqual(h.nudges(), []);
});

test('no lead in the roster means no nudge, but the room line lands', () => {
  const h = harness();
  h.rows.length = 0; // the lead is gone
  h.watch.postSystem(h.repo, 't1', 'orphan line', { now: T0 });
  assert.deepEqual(h.roomTexts(), ['orphan line']);
});

/* ------------------------------------------------------ a sleeping lead --- */

/** The hibernation store on a scratch file, holding one sleeping lead for `repo`. */
function sleepingLead(repo) {
  const store = new HibernateStore(path.join(process.env.FOREMAN_STATE_DIR, `hibernate-${n}.json`));
  store.put({ name: `voice-sleep-${n}-lead`, folder: repo, slug: 'lead', lead: true, sessionId: 'x', sleptAt: T0 });
  return store;
}

test('a sleeping lead holds one nudge, not one per event, however long it sleeps', () => {
  let store;
  const h = harness({ asleep: (repo) => (store = sleepingLead(repo)) });
  h.rows.length = 0; // the lead went to sleep — no live row
  // Twenty events an hour apart: far past the 60 s floor every time, so only the held
  // list's marker check can coalesce them.
  for (let i = 0; i < 20; i += 1) h.watch.postSystem(h.repo, 't1', `event ${i}`, { now: T0 + i * 60 * MIN });
  assert.equal(h.roomTexts().length, 20, 'the room keeps every line');
  const held = store.held(store.leadFor(h.repo).name);
  assert.equal(held.length, 1, 'one nudge held, not twenty');
  assert.ok(held[0].text.startsWith(NUDGE_MARK));
  assert.deepEqual(h.nudges(), [], 'nothing reached a pane queue');
  store.stop();
});

test('a sleeping lead with a debt still holds at most one nudge', () => {
  let store;
  const h = harness({ asleep: (repo) => (store = sleepingLead(repo)) });
  h.rows.length = 0;
  const { name } = store.leadFor(h.repo);
  h.watch.postSystem(h.repo, 't1', 'a', { now: T0 });
  assert.equal(store.takeHeld(name).length, 1, 'held, then drained');
  h.watch.postSystem(h.repo, 't1', 'b', { now: T0 + 5_000 });
  assert.equal(h.watch.owes(h.repo), true, 'inside the floor: owed');
  h.watch.postSystem(h.repo, 't1', 'c', { now: T0 + 10_000 });
  for (let i = 1; i <= 30; i += 1) h.watch.tick({ now: T0 + i * 5_000 + 10_000 });
  for (let i = 0; i < 10; i += 1) h.watch.postSystem(h.repo, 't1', `late ${i}`, { now: T0 + (5 + i) * MIN });
  assert.equal(store.heldCount(name), 1, 'the debt was paid into the held list once, and the marker check held the rest');
  assert.equal(h.watch.owes(h.repo), false);
  assert.deepEqual(h.nudges(), [], 'nothing reached a pane queue');
  store.stop();
});

test('a held nudge leaves room for the next one once the wake has taken it', () => {
  let store;
  const h = harness({ asleep: (repo) => (store = sleepingLead(repo)) });
  h.rows.length = 0;
  h.watch.nudgeLead(h.repo, { now: T0 });
  const { name } = store.leadFor(h.repo);
  assert.equal(store.takeHeld(name).length, 1, 'the wake drains it');
  h.watch.nudgeLead(h.repo, { now: T0 + 2 * MIN });
  assert.equal(store.heldCount(name), 1, 'and the next event holds a fresh one');
  store.stop();
});

test('a live lead is nudged through its queue even with a sleeper store wired in', () => {
  const store = new HibernateStore(path.join(process.env.FOREMAN_STATE_DIR, `hibernate-live-${n}.json`));
  const h = harness({ asleep: store });
  h.watch.postSystem(h.repo, 't1', 'one', { now: T0 });
  assert.equal(h.nudges().length, 1);
  store.stop();
});

/* ------------------------------------------------------------------ stuck --- */

test('blocked past the threshold fires one alert, and only one', () => {
  const h = harness({ team: { toggles: { stuckAfterMinutes: 1 } } });
  h.worker('t1', 'working', { status: 'needs-decision' });
  h.watch.tick({ now: T0 }); // announces blocked, clock starts
  h.watch.tick({ now: T0 + 30_000 });
  assert.equal(h.roomTexts().length, 1, 'under the threshold — silence');
  h.watch.tick({ now: T0 + 61_000 });
  const texts = h.roomTexts();
  assert.equal(texts.length, 2);
  assert.match(texts[1], /blocked on a permission prompt for 1 minutes.*Surface this to the human/);
  assert.equal(h.room.read(h.repo).entries[1].alert, true);
  h.watch.tick({ now: T0 + 10 * MIN });
  assert.equal(h.roomTexts().length, 2, 'one alert per episode');
  assert.equal(h.watch.flags('t1').stuck, true);
});

test('unblock and re-block restarts the stuck clock', () => {
  const h = harness({ team: { toggles: { stuckAfterMinutes: 1 } } });
  const live = h.worker('t1', 'working', { status: 'needs-decision' });
  h.watch.tick({ now: T0 });
  h.watch.tick({ now: T0 + 61_000 }); // first stuck alert
  live.status = 'working';
  h.watch.tick({ now: T0 + 70_000 }); // unblocked
  assert.equal(h.watch.flags('t1').stuck, false, 'a state change clears the flag');
  live.status = 'needs-decision';
  h.watch.tick({ now: T0 + 80_000 }); // blocked again — new episode
  h.watch.tick({ now: T0 + 100_000 });
  assert.equal(h.roomTexts().filter((t) => /Surface this to the human/.test(t)).length, 1, 'fresh clock, not yet due');
  h.watch.tick({ now: T0 + 80_000 + 61_000 });
  assert.equal(h.roomTexts().filter((t) => /Surface this to the human/.test(t)).length, 2, 'second episode fires on its own clock');
});

test('idle-and-silent fires once; a room post from the worker restarts the clock', () => {
  const h = harness({ team: { toggles: { stuckAfterMinutes: 1 } } });
  h.worker('t1', 'working', { status: 'idle' });
  h.watch.tick({ now: T0 }); // first sighting — silent boot rule, clock starts
  // The worker speaks 30s in: not silent, clock restarts from its post.
  h.room.post(h.repo, { from: 't1', kind: 'status', text: 'still going' }, { now: T0 + 30_000 });
  h.watch.tick({ now: T0 + 61_000 });
  assert.ok(!h.roomTexts().some((t) => /idle and silent/.test(t)), 'the post reset the clock');
  h.watch.tick({ now: T0 + 30_000 + 61_000 });
  const texts = h.roomTexts();
  assert.ok(texts.some((t) => /idle and silent for 1 minutes.*Poke it once/.test(t)));
  h.watch.tick({ now: T0 + 10 * MIN });
  assert.equal(texts.filter((t) => /idle and silent/.test(t)).length, 1, 'once per episode');
});

test('a task in review never reads as idle-stuck', () => {
  const h = harness({ team: { toggles: { stuckAfterMinutes: 1 } } });
  h.worker('t1', 'review', { status: 'idle' });
  h.watch.tick({ now: T0 });
  h.watch.tick({ now: T0 + 10 * MIN });
  assert.deepEqual(h.roomTexts(), []);
});

/* ------------------------------------------------------------------- loop --- */

test('three identical posts flag a loop, once, and different text resets', () => {
  const h = harness();
  h.worker('t1', 'working', { status: 'working' });
  h.room.post(h.repo, { from: 't1', kind: 'status', text: 'running tests' }, { now: T0 });
  h.room.post(h.repo, { from: 't1', kind: 'status', text: 'running tests' }, { now: T0 + MIN });
  assert.ok(!h.roomTexts().some((t) => /looping/.test(t)), 'two is not a loop');
  h.room.post(h.repo, { from: 't1', kind: 'status', text: 'running tests' }, { now: T0 + 2 * MIN });
  const flagged = h.roomTexts().filter((t) => /may be looping/.test(t));
  assert.equal(flagged.length, 1);
  assert.match(flagged[0], /posted the same message 3 times/);
  // The flag line itself is from the panel and must not feed the streak.
  h.room.post(h.repo, { from: 't1', kind: 'status', text: 'running tests' }, { now: T0 + 3 * MIN });
  assert.equal(h.roomTexts().filter((t) => /may be looping/.test(t)).length, 1, 'flagged once per streak');
  h.room.post(h.repo, { from: 't1', kind: 'status', text: 'done now' }, { now: T0 + 4 * MIN });
  h.room.post(h.repo, { from: 't1', kind: 'status', text: 'done now' }, { now: T0 + 5 * MIN });
  h.room.post(h.repo, { from: 't1', kind: 'status', text: 'done now' }, { now: T0 + 6 * MIN });
  assert.equal(h.roomTexts().filter((t) => /may be looping/.test(t)).length, 2, 'a new streak can flag again');
});

test('lead and panel posts never count toward a streak', () => {
  const h = harness();
  h.worker('t1', 'working', { status: 'working' });
  for (const from of ['lead', 'panel']) {
    for (let i = 0; i < 4; i++) {
      h.room.post(h.repo, { from, kind: 'status', text: 'same words every time' }, { now: T0 + i * MIN });
    }
  }
  assert.ok(!h.roomTexts().some((t) => /looping/.test(t)));
});

test('a planner is called a planner in the room', () => {
  // The two want different reactions: a worker that went idle without reporting has lost
  // a branch, a planner has lost a document. A line that calls both "Worker" hides that.
  const h = harness();
  const live = h.worker('shape-it', 'dispatched', { status: 'idle' }, 'plan');
  h.watch.tick({ now: T0 });
  live.status = 'working';
  h.watch.tick({ now: T0 + MIN });
  assert.deepEqual(h.roomTexts(), ['Planner shape-it started working.']);

  live.status = 'needs-decision';
  h.watch.tick({ now: T0 + 2 * MIN });
  assert.match(h.roomTexts().at(-1), /^Planner shape-it is blocked on/);
});

/* ------------------------------------------------- who the lines name --- */

/*
 * Every line the watcher posts used to name one person. The name is detected per repo
 * now, so what is pinned is the substitution: a team whose repo has a `user.name` gets
 * that name in the stuck line and the nudge, and one with none gets "the human". A test
 * asserting a literal name would be the defect in test form.
 */
test('the detected name reaches the stuck line and the nudge', () => {
  const h = harness({ team: { toggles: { stuckAfterMinutes: 1 } }, human: 'zzq-testname' });
  h.worker('t1', 'working', { status: 'needs-decision' });
  h.watch.tick({ now: T0 });
  h.watch.tick({ now: T0 + 61_000 });
  const stuck = h.roomTexts()[1];
  assert.match(stuck, /Surface this to zzq-testname even if you could answer it/);
  assert.doesNotMatch(stuck, /the human/);
  assert.match(h.nudges()[0].text, /surface to zzq-testname only what needs them/);
});

test('with no name on the repo, the same lines read as the fallback', () => {
  const h = harness({ team: { toggles: { stuckAfterMinutes: 1 } } });
  h.worker('t1', 'working', { status: 'needs-decision' });
  h.watch.tick({ now: T0 });
  h.watch.tick({ now: T0 + 61_000 });
  assert.match(h.roomTexts()[1], /Surface this to the human even if you could answer it/);
  assert.match(h.nudges()[0].text, /surface to the human only what needs them/);
});
