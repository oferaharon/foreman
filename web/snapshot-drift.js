/*
 * The snapshot box's drift, as rows a reader can recognise.
 *
 * `snapshot.drift()` on the server answers by tmux session **name** and nothing else —
 * `{missing, extra}`, two arrays of strings — because a name is what it compares. A name
 * alone is usually enough, but two checkouts of one repo can mint near-identical ones, so
 * each row also carries the folder it belongs to when one is known:
 *
 *   - `missing` (saved, not running) is looked up in the saved entries, whose `folder` is
 *     the one a restore would launch into;
 *   - `extra` (running, not saved) is looked up in the live roster, by `paneCwd` first —
 *     the same field `benchEntries` saves, so the folder shown is the folder a save would
 *     record — and the transcript's `cwd` only when the pane has none.
 *
 * A name found in neither still gets its row, with `folder: null`: the server said it
 * drifted, and leaving it out would make the list disagree with the count above it.
 *
 * `snapshotPrimary` below reads the same answer for one more thing: which of the box's two
 * bench buttons is the primary one. `restorePlan`, `asleepNote` and `stepWord` are the
 * `restore…` view's half: what a press would really do with each saved entry.
 *
 * DOM-free, the way `web/files-new.js` and `web/group-summary.js` are, so
 * `test/snapshot-drift.test.js` runs it in plain Node.
 */

const byName = (rows, folderOf) => {
  const out = new Map();
  for (const r of rows || []) {
    if (r && r.tmuxSession && !out.has(r.tmuxSession)) out.set(r.tmuxSession, folderOf(r) || null);
  }
  return out;
};

/**
 * @param {{missing?: string[], extra?: string[]}} drift  what the server sent
 * @param {{saved?: Array<{tmuxSession?: string, folder?: string}>,
 *          live?: Array<{tmuxSession?: string, paneCwd?: string, cwd?: string}>}} sources
 * @returns {{extra: Array<{name: string, folder: string|null}>,
 *            missing: Array<{name: string, folder: string|null}>}}
 */
export function driftRows(drift, { saved = [], live = [] } = {}) {
  const savedFolder = byName(saved, (e) => e.folder);
  const liveFolder = byName(live, (s) => s.paneCwd || s.cwd);
  const rows = (names, folders) =>
    (Array.isArray(names) ? names : [])
      .filter((n) => typeof n === 'string' && n)
      .map((name) => ({ name, folder: folders.get(name) ?? null }));
  return {
    extra: rows(drift?.extra, liveFolder),
    missing: rows(drift?.missing, savedFolder),
  };
}

/**
 * Which of the summary view's two bench buttons is the primary one, if either.
 *
 * The box is opened for one of two reasons and the emphasis follows whichever the facts
 * point at; most of the time they point at neither, and then nothing is primary — an
 * outlined button on a box that wants nothing done is a nudge towards pressing it.
 *
 *   - `restore` when there is something saved to put back **and** either nothing is
 *     running or some saved session isn't. It wins over `save` whenever both hold, and
 *     that order is the point: after a reboot the bench is empty, which is drift, and a
 *     `save now` pressed then would replace the only record of the bench with an empty one.
 *   - `save` when nothing has been saved yet, or what is running has drifted from the save
 *     (in practice, sessions running that the save doesn't have — a missing one has
 *     already gone to `restore`).
 *
 * `live` is every tmux name the roster holds, `GET /api/snapshot`'s own field; `drift` is
 * `snapshot.drift()`'s `{missing, extra}`, which already leaves workers out.
 *
 * @param {{savedAt?: number|null, sessions?: unknown[], live?: string[],
 *          drift?: {missing?: string[], extra?: string[]}}} snap
 * @returns {'save'|'restore'|null}
 */
export function snapshotPrimary(snap) {
  const saved = Array.isArray(snap?.sessions) ? snap.sessions.length : 0;
  const running = Array.isArray(snap?.live) ? snap.live.length : 0;
  const missing = Array.isArray(snap?.drift?.missing) ? snap.drift.missing.length : 0;
  const extra = Array.isArray(snap?.drift?.extra) ? snap.drift.extra.length : 0;
  if (saved && (!running || missing)) return 'restore';
  if (!snap?.savedAt || missing || extra) return 'save';
  return null;
}

/**
 * What `restore…` would do with each saved entry, in the save's order — the same three-way
 * split `restoreSessions` makes on the server, in the same precedence: a name already up is
 * left alone, a name that belongs to a sleeper is left alone, anything else is started.
 *
 * The sleepers are why this exists. A restore skips them (only Wake restarts one), so a box
 * that knew only `live` offered to start every one of them and then started nothing — after
 * a reboot with most of the bench asleep, that was the whole list.
 *
 * @param {Array<{tmuxSession?: string|null}>} entries the saved bench
 * @param {{live?: string[], asleep?: Array<{name?: string}>}} now `GET /api/snapshot`'s
 *        `live`, and the roster frame's `asleep` records
 * @returns {{rows: Array<{entry: object, state: 'live'|'asleep'|'start'}>,
 *            start: number, asleep: number}}
 */
export function restorePlan(entries, { live = [], asleep = [] } = {}) {
  const up = new Set(Array.isArray(live) ? live : []);
  const sleeping = new Set((Array.isArray(asleep) ? asleep : []).map((r) => r?.name).filter(Boolean));
  const rows = (Array.isArray(entries) ? entries : []).filter(Boolean).map((entry) => {
    const name = entry.tmuxSession;
    return { entry, state: name && up.has(name) ? 'live' : name && sleeping.has(name) ? 'asleep' : 'start' };
  });
  const count = (state) => rows.filter((r) => r.state === state).length;
  return { rows, start: count('start'), asleep: count('asleep') };
}

/**
 * The line under the list about the sleepers in it, or `''` when there are none. `hidden` is
 * the rail's awake-only toggle: with it on, "wake it from its row" points at rows that are
 * not drawn, so the line says where they went.
 */
export function asleepNote(count, hidden = false) {
  if (!(count > 0)) return '';
  const one = count === 1;
  return (
    `${count} ${one ? 'is' : 'are'} asleep, not lost — a restore leaves ${one ? 'it' : 'them'} alone. ` +
    `Wake ${one ? 'it from its row' : 'each from its row'} and it comes back with its conversation.` +
    (hidden ? ' The rail is hiding sleeping sessions: the crossed-out moon at its top shows them.' : '')
  );
}

/** A restore step's word in its row. A skip with a reason is a sleeper (`ASLEEP_SKIP`). */
export function stepWord(step) {
  if (step?.state === 'started') return 'started';
  if (step?.state === 'skipped') return step.reason ? 'asleep' : 'already running';
  return 'failed';
}
