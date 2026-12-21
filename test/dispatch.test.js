import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

/*
 * WORKER_SETTINGS_DIR is derived from STATE_DIR at import time — scratch dir before the
 * module loads, same as the other store tests. The model resolver is pure; the settings
 * writer is not, and the settings-file tests below read what actually landed on disk,
 * because that file is what enforces a planner's "cannot write code".
 */
process.env.FOREMAN_STATE_DIR = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'foreman-dispatch-'));
const { resolveWorkerModel, WORKER_MODELS, DEFAULT_WORKER_MODEL, writeWorkerSettings, WORKER_SETTINGS_DIR, GIT_DENY } =
  await import('../server/dispatch.js');
const { WORKER_MODEL_NAMES, modelLabel, workerModelNames } = await import('../server/worker-models.js');
const { plannerStance, pathRule } = await import('../server/team.js');

test.after(() => {
  fs.rmSync(process.env.FOREMAN_STATE_DIR, { recursive: true, force: true });
});

test('no choice anywhere → Opus 5.6, marked as the default', () => {
  // The maintainer's ruling of 2026-09-22, replacing the 2026-08-26 default of Opus 5;
  // Opus 5.6 since 2026-12-21, when 5.6 replaced 5.5.
  const r = resolveWorkerModel(undefined, undefined);
  assert.equal(r.model, 'claude-opus-5-6');
  assert.equal(r.model, DEFAULT_WORKER_MODEL);
  assert.equal(r.isDefault, true, 'the room hears nothing about a default launch');
});

test('Opus 5.6 validates, plain and [1m]', () => {
  assert.equal(resolveWorkerModel('claude-opus-5-6', null).model, 'claude-opus-5-6');
  assert.equal(resolveWorkerModel('claude-opus-5-6[1m]', null).model, 'claude-opus-5-6[1m]');
  assert.equal(resolveWorkerModel(null, 'claude-opus-5-6[1m]').model, 'claude-opus-5-6[1m]');
});

test('Opus 5 is retired: a stored default reads as Opus 5.6, an explicit request is refused', () => {
  // Retired 2026-11-10. A team.json that still stores it must not fail every default
  // dispatch (a refusal for a file nobody edited), so the stored default reads as its
  // successor; naming it in a request is refused. `test/model-names.test.js` has the rest.
  assert.ok(!WORKER_MODELS.includes('claude-opus-5'));
  assert.equal(resolveWorkerModel(null, 'claude-opus-5').model, 'claude-opus-5-6');
  assert.throws(() => resolveWorkerModel('claude-opus-5', 'claude-opus-5-6'), /Unknown model/);
});

test('Sonnet 5.6 validates, plain and [1m]', () => {
  assert.ok(WORKER_MODELS.includes('claude-sonnet-5-6'));
  assert.equal(resolveWorkerModel('claude-sonnet-5-6', null).model, 'claude-sonnet-5-6');
  assert.equal(resolveWorkerModel('claude-sonnet-5-6[1m]', null).model, 'claude-sonnet-5-6[1m]');
  assert.equal(resolveWorkerModel(null, 'claude-sonnet-5-6').model, 'claude-sonnet-5-6');
});

test('Sonnet 5 is retired the same way', () => {
  assert.ok(!WORKER_MODELS.includes('claude-sonnet-5'));
  assert.equal(resolveWorkerModel(null, 'claude-sonnet-5').model, 'claude-sonnet-5-6');
  assert.throws(() => resolveWorkerModel('claude-sonnet-5', 'claude-sonnet-5-6'), /Unknown model/);
});

test('Opus 5.5 and Sonnet 5.5 are retired: a stored default reads as 5.6, an explicit request is refused', () => {
  // The maintainer's ruling of 2026-12-21: 5.6 replaces 5.5, as Fable 5.2 replaced 5.1.
  for (const [old, next] of [['claude-opus-5-5', 'claude-opus-5-6'], ['claude-sonnet-5-5', 'claude-sonnet-5-6']]) {
    assert.ok(!WORKER_MODELS.includes(old), `${old} is off the list`);
    assert.equal(resolveWorkerModel(null, old).model, next);
    assert.equal(resolveWorkerModel(null, `${old}[1m]`).model, `${next}[1m]`);
    assert.throws(() => resolveWorkerModel(old, next), /Unknown model/);
    assert.throws(() => resolveWorkerModel(`${old}[1m]`, null), /Unknown model/);
  }
});

test('the team default fills in when the lead names nothing', () => {
  const r = resolveWorkerModel('', 'claude-sonnet-5-6');
  assert.equal(r.model, 'claude-sonnet-5-6');
  assert.equal(r.isDefault, true);
});

test('an explicit model wins, and is not the default', () => {
  const r = resolveWorkerModel('claude-sonnet-5-6', 'claude-opus-5-6');
  assert.equal(r.model, 'claude-sonnet-5-6');
  assert.equal(r.defaultModel, 'claude-opus-5-6');
  assert.equal(r.isDefault, false, 'a departure — the room gets a line');
});

test('Fable 5.2 is accepted, with and without [1m]; Fable 5.1 is refused', () => {
  const r = resolveWorkerModel('claude-fable-5-2', 'claude-opus-5-6');
  assert.equal(r.model, 'claude-fable-5-2');
  assert.equal(r.isDefault, false);
  assert.equal(resolveWorkerModel('claude-fable-5-2[1m]', null).model, 'claude-fable-5-2[1m]');
  assert.throws(() => resolveWorkerModel('claude-fable-5-1', null), /Unknown model/);
});

test('naming the default explicitly is not a departure', () => {
  // The room line exists so the maintainer sees the lead's judgment calls; a lead that spelled
  // out the default made no call worth a line.
  const r = resolveWorkerModel('claude-opus-5-6', 'claude-opus-5-6');
  assert.equal(r.isDefault, true);
});

test('the [1m] suffix rides on any known id', () => {
  assert.equal(resolveWorkerModel('claude-fable-5-2[1m]', null).model, 'claude-fable-5-2[1m]');
  assert.equal(resolveWorkerModel(null, 'claude-sonnet-5-6[1m]').model, 'claude-sonnet-5-6[1m]');
});

test('an unknown model fails the dispatch, naming the list', () => {
  // The value becomes a --model launch flag — this refusal is the wall between "the
  // lead picks a model" and "the lead picks launch flags".
  assert.throws(() => resolveWorkerModel('gpt-5', null), /Unknown model "gpt-5"/);
  assert.throws(() => resolveWorkerModel('gpt-5', null), new RegExp(WORKER_MODELS[0]));
  assert.throws(() => resolveWorkerModel('claude-opus-5-6 --dangerously-skip-permissions', null), /Unknown model/);
  assert.throws(() => resolveWorkerModel('[1m]', null), /Unknown model/, 'a bare suffix is not a model');
});

test('a corrupted stored default fails loudly, even under an explicit choice', () => {
  // Only a hand-edit can store one (the PATCH endpoint validates) — surface it on the
  // next dispatch, whichever dispatch that is, not on the one unlucky enough to omit
  // `model`.
  assert.throws(() => resolveWorkerModel(null, 'claude-nonsense'), /defaultModel "claude-nonsense"/);
  assert.throws(() => resolveWorkerModel('claude-opus-5-6', 'claude-nonsense'), /defaultModel/);
});

test('every id on the list resolves, plain and [1m]', () => {
  for (const id of WORKER_MODELS) {
    assert.equal(resolveWorkerModel(id, null).model, id);
    assert.equal(resolveWorkerModel(`${id}[1m]`, null).model, `${id}[1m]`);
  }
});

test('the default is on the list it is the default of', () => {
  // A default the list would refuse is a panel that cannot dispatch at all, and the
  // failure is at dispatch time rather than at boot.
  assert.ok(WORKER_MODELS.includes(DEFAULT_WORKER_MODEL));
});

test('every id on the list has a name a human can read', () => {
  // The picker draws these. An id with no name falls back to the id, which is fine for a
  // hand-edited team.json and wrong for a model the panel ships — `claude-opus-5-6` and
  // `claude-opus-5` are one character apart in a dropdown.
  for (const id of WORKER_MODELS) {
    assert.ok(WORKER_MODEL_NAMES[id], `${id} has no display name`);
    assert.notEqual(modelLabel(id), id, `${id} renders as its raw id`);
  }
  assert.equal(modelLabel('claude-opus-5-6'), 'Opus 5.6');
  assert.equal(modelLabel('claude-opus-5'), 'Opus 5', 'a retired id still draws');
  assert.equal(modelLabel('claude-sonnet-5-6'), 'Sonnet 5.6');
});

test('Sonnet 5.6 [1m] is named', () => {
  assert.equal(modelLabel('claude-sonnet-5-6[1m]'), 'Sonnet 5.6 (1M context)');
});

test('a [1m] variant is named, and an unknown id is not invented', () => {
  assert.equal(modelLabel('claude-opus-5-6[1m]'), 'Opus 5.6 (1M context)');
  assert.equal(modelLabel('claude-nonsense'), 'claude-nonsense', 'showable, never a lie');
  assert.equal(modelLabel(null), '');
});

test('the served name map covers the list, plus whatever default it is asked about', () => {
  // What `GET /api/team/config` hands the picker. The extra id is a stored `[1m]` default:
  // the row still has to be drawn, and drawn as what it is.
  const plain = workerModelNames();
  assert.deepEqual(Object.keys(plain), [...WORKER_MODELS]);
  const withStored = workerModelNames('claude-sonnet-5[1m]');
  assert.equal(withStored['claude-sonnet-5[1m]'], 'Sonnet 5 (1M context)');
  assert.deepEqual(workerModelNames(null, undefined, ''), plain, 'no default, no extra row');
});

/* ------------------------------------------------- the settings file itself --- */

const readSettings = async (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

test('a build worker\'s settings are the floor, the repo\'s own commands, and the foreman tools', async () => {
  const file = await writeWorkerSettings({ repo: '/Users/x/Code/Api', label: 'build-one', allow: ['Bash(npm test:*)'] });
  const s = await readSettings(file);
  assert.equal(s.agentPushNotifEnabled, false, 'the lead is the single notifying entity');
  assert.deepEqual(s.permissions.allow, ['mcp__foreman', 'Bash(npm test:*)']);
  assert.deepEqual(s.permissions.deny, GIT_DENY, 'nothing extra — a builder writes code');
  assert.ok(!s.permissions.deny.some((r) => r.startsWith('Edit(')), 'a builder may edit its worktree');
});

test('the foreman allow rule is present even with no other allow entries, and is the bare server form', async () => {
  const file = await writeWorkerSettings({ repo: '/Users/x/Code/Api', label: 'bare' });
  const s = await readSettings(file);
  assert.deepEqual(s.permissions.allow, ['mcp__foreman'], 'unconditional — a worker\'s whole tool surface is room_post and task_report');
});

test('a planner is denied the checkout and every worktree, and allowed exactly the plans dir', async () => {
  // This file is the enforcement. The brief tells the planner it cannot write code; this
  // is what makes that true, so it is checked against the file on disk, not the object.
  const repo = '/Users/x/Code/Api';
  const worktree = '/Users/x/state/worktrees/Api-plan-it';
  const plans = '/Users/x/state/teams/Users-x-Code-Api/plans';
  const stance = plannerStance({ repo, worktree, plans, worktreesRoot: '/Users/x/state/worktrees' });
  const file = await writeWorkerSettings({
    repo, label: 'plan-it', allow: ['Bash(npm test:*)', ...stance.allow], deny: stance.deny,
  });
  const s = await readSettings(file);

  for (const rule of [pathRule('Edit', repo), pathRule('Edit', worktree), pathRule('Edit', '/Users/x/state/worktrees')]) {
    assert.ok(s.permissions.deny.includes(rule), `denied: ${rule}`);
  }
  assert.ok(s.permissions.deny.includes('Bash(git commit:*)'), 'a planner produces a document, not a branch');
  assert.ok(s.permissions.deny.includes('Bash(git push:*)'));
  for (const floor of GIT_DENY) {
    assert.ok(s.permissions.deny.includes(floor), `the destructive-git floor survives: ${floor}`);
  }
  assert.ok(s.permissions.allow.includes(pathRule('Edit', plans)), 'the one place it may write');
  assert.ok(s.permissions.allow.includes('Bash(npm test:*)'), 'reading a repo means running its tests');
  assert.ok(s.permissions.allow.includes('mcp__foreman'), 'a planner gets the same classifier-skipping rule as a build worker');

  // Deny beats allow, so the allow has to be narrower than the team dir — a planner that
  // could reach one level up could rewrite decisions.md, which is the maintainer's own memory.
  assert.ok(
    !s.permissions.allow.some((r) => r === pathRule('Edit', '/Users/x/state/teams/Users-x-Code-Api')),
    'never the team dir itself',
  );
  assert.ok(!s.permissions.deny.some((r) => r.startsWith('Write(')), 'Write rules are dead — Edit only');
  assert.ok(
    s.permissions.deny.concat(s.permissions.allow).every((r) => !/\((?!\/\/)\//.test(r)),
    'every path rule double-slashes — a single slash silently matches nothing',
  );
});

test('the settings file lands under the worker-settings dir, named for repo and label', async () => {
  const file = await writeWorkerSettings({ repo: '/Users/x/Code/Api', label: 'named' });
  assert.equal(file, path.join(WORKER_SETTINGS_DIR, 'Api-named.json'));
});
