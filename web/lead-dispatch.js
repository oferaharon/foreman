/*
 * A team's dispatch switch — "Lead starts workers without asking" — its key and the one
 * reading of it, spelled once.
 *
 * A leaf with no imports, under `web/` for the reason `web/task-tags.js` is: the team panel
 * draws the switch, and `web/` cannot import `server/`. `server/team.js` seeds it,
 * `server/index.js` gates on it, `server/lead-brief.js` names it to the lead, and all of
 * them import it from here (`docs/traps/one-spelling.md`).
 */

/** The key in `team.toggles`. Off by default, and absent reads as off. */
export const LEAD_DISPATCHES = 'leadDispatches';

/**
 * Is the switch on? Exactly `true` and nothing else: `PATCH /api/team/config` refuses a
 * non-boolean, but `team.json` is a file people edit by hand, and the string `"false"` is
 * truthy.
 *
 * @param {{toggles?: Record<string, unknown>}|null|undefined} team
 */
export function leadMayDispatch(team) {
  return team?.toggles?.[LEAD_DISPATCHES] === true;
}
