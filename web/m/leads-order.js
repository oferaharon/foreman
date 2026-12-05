/*
 * The Leads tab's order, on the phone and only on the phone: **every awake lead at the top,
 * then the rest, each half by name.**
 *
 * The maintainer's ruling of **2026-12-04**: *put every awake lead at the top of the list, and
 * keep the rest sorted as today.* "Awake" is one fact — the team's lead has a live pane in
 * the roster right now (`homeRow`'s `lead` field, which `leadFor` fills from the roster) —
 * and everything else goes below: a lead the panel hibernated, and a team with no lead
 * session at all. Never decided from transcript freshness: a sleeper's `/exit` record makes
 * its transcript the newest file in its folder (docs/traps/binding.md), so a freshness test
 * would call the sleeper awake.
 *
 * **The cost, stated because it is real and was accepted:** this list used to be ordered by
 * name alone, because a list that reorders under a thumb is how you tap the wrong row. The
 * maintainer accepted that cost for this one fact and no other — a row moves when its lead
 * wakes or falls asleep, never on an activity tick. Nothing here reads a stamp, so it cannot.
 *
 * Pure, and in its own module rather than inside `web/m/app.js`, which cannot be imported in
 * `node --test` (it reaches for `document` at module scope) — the same reason `./recent.js`
 * exists.
 */

/** Is this row's lead live right now? `lead` is the roster row, or null. */
export function isAwake(row) {
  return row?.lead != null;
}

/**
 * Awake first, then by team name — `localeCompare(…, 'en')`, the way every other sort in
 * `web/m/` spells it — with the repo path breaking a tie so two teams sharing a name cannot
 * swap places between frames.
 */
export function byAwakeThenName(a, b) {
  return (
    Number(isAwake(b)) - Number(isAwake(a)) ||
    String(a?.team?.name ?? '').localeCompare(String(b?.team?.name ?? ''), 'en') ||
    String(a?.team?.repo ?? '').localeCompare(String(b?.team?.repo ?? ''), 'en')
  );
}

/** A sorted copy; the input is left alone. */
export function awakeFirst(rows) {
  return (Array.isArray(rows) ? rows : []).slice().sort(byAwakeThenName);
}
