/*
 * The word that means every other member of a room — `@all` — spelled once.
 *
 * Two readers: `addressing` in `server/rooms-line.js`, the one parse of who a post names,
 * and `mentionMatches` in `web/rooms-pane.js`, the composer's menu that puts the word in
 * the box. A menu offering a spelling the parse no longer reads would insert plain text
 * that reaches nobody in particular, silently — the one-spelling lesson
 * (`docs/traps/one-spelling.md`). `web/` cannot import `server/`, so the word lives here
 * and **`server/rooms-line.js` imports it from here**, the way `server/tasks.js` imports
 * `web/task-tags.js`. A leaf with no imports, so the browser loads it as it is.
 *
 * A word of the parse, never a member: a member labelled `all` cannot be named alone
 * (`server/rooms-line.js`'s header, part three).
 */
export const ALL_MENTION = 'all';

/** The menu's hint beside the word, so it reads as "everyone" rather than as a member. */
export const ALL_MENTION_HINT = 'everyone';
