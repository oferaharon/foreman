import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { awakeFirst, byAwakeThenName, isAwake } from '../web/m/leads-order.js';

/*
 * The phone's Leads tab: awake leads first, then the rest, each half by name — the
 * maintainer's ruling of 2026-12-04. `web/m/app.js` cannot be imported here, so the sort is
 * driven for real out of its own module and the wiring is held against the source.
 */

const row = (name, state, repo = `/sandbox/${name}`) => ({
  team: { name, repo },
  lead: state === 'awake' ? { id: `${name}-lead` } : null,
  asleep: state === 'asleep' ? { name: `${name}-lead` } : null,
});
const names = (rows) => rows.map((r) => r.team.name);

test('awake leads go to the top, the rest below, each half by name', () => {
  const rows = [
    row('alpha', 'asleep'),
    row('gamma', 'awake'),
    row('beta', 'none'),
    row('delta', 'awake'),
    row('Alpha2', 'asleep'),
  ];
  assert.deepEqual(names(awakeFirst(rows)), ['delta', 'gamma', 'alpha', 'Alpha2', 'beta']);
});

test('a sleeper and a lead-less team are both "not awake" and sort together by name', () => {
  assert.equal(isAwake(row('a', 'asleep')), false);
  assert.equal(isAwake(row('a', 'none')), false);
  assert.equal(isAwake(row('a', 'awake')), true);
  assert.deepEqual(names(awakeFirst([row('beta', 'asleep'), row('alpha', 'none')])), ['alpha', 'beta']);
});

test('waking and falling asleep move a row; nothing else does', () => {
  const before = awakeFirst([row('alpha', 'asleep'), row('beta', 'awake'), row('gamma', 'awake')]);
  assert.deepEqual(names(before), ['beta', 'gamma', 'alpha']);
  const woke = awakeFirst([row('alpha', 'awake'), row('beta', 'awake'), row('gamma', 'awake')]);
  assert.deepEqual(names(woke), ['alpha', 'beta', 'gamma']);
  const slept = awakeFirst([row('alpha', 'awake'), row('beta', 'asleep'), row('gamma', 'awake')]);
  assert.deepEqual(names(slept), ['alpha', 'gamma', 'beta']);
});

test('a shared name breaks on the repo, so two rows cannot swap between frames', () => {
  const a = row('alpha', 'awake', '/sandbox/a');
  const b = row('alpha', 'awake', '/sandbox/b');
  assert.deepEqual(awakeFirst([b, a]), [a, b]);
  assert.deepEqual(awakeFirst([a, b]), [a, b]);
});

test('the input is not mutated, and junk does not throw', () => {
  const rows = [row('beta', 'asleep'), row('alpha', 'awake')];
  const copy = rows.slice();
  awakeFirst(rows);
  assert.deepEqual(rows, copy);
  assert.deepEqual(awakeFirst(null), []);
  assert.equal(typeof byAwakeThenName({}, {}), 'number');
});

test('web/m/app.js sorts the drawn Leads list with it, from live state', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const src = fs.readFileSync(path.join(here, '../web/m/app.js'), 'utf8');
  assert.match(src, /import \{ awakeFirst \} from '\.\/leads-order\.js';/);
  const part = src.slice(src.indexOf('function partitionTeams()'));
  assert.match(part.slice(0, part.indexOf('\n}\n')), /live: awakeFirst\(/);
});
