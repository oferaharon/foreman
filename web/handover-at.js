/*
 * The `ctx` percentage automatic handover starts at — its default and its range, spelled once.
 *
 * A leaf with no imports, under `web/` so the settings box can load it as it is, and imported
 * by `server/settings-file.js` for the resolver and the validator (the `hibernate-choices.js`
 * shape; `docs/traps/one-spelling.md` is why there is no second literal).
 *
 * It is a share of the point where Claude Code compacts, not of the model's full window. Under
 * 50 a session fresh from a handover could already be over the line; over 90 Claude Code
 * compacts first (about 92%).
 */

export const DEFAULT_HANDOVER_AT = 80;
export const HANDOVER_AT_MIN = 50;
export const HANDOVER_AT_MAX = 90;

/** Whether a value is a threshold: a whole number in range, and a number rather than a string. */
export const isHandoverAt = (v) => Number.isInteger(v) && v >= HANDOVER_AT_MIN && v <= HANDOVER_AT_MAX;

/** The sentence a refused value comes back with, in the box and from the server alike. */
export const HANDOVER_AT_RULE = `The automatic handover percentage must be a whole number from ${HANDOVER_AT_MIN} to ${HANDOVER_AT_MAX}.`;
