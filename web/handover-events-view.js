/*
 * How a row of the Events table reads (`server/handover-events.js` pairs them): its type, its
 * outcome in words, and the count line above. Pure, so the wording is tested without a page.
 */

/** "Handover" — the panel or a person pressed it; "Compaction" — Claude Code's own. */
export const eventType = (r) => (r?.type === 'compaction' ? 'Compaction' : 'Handover');

/** `[text, class]` for the Outcome cell. */
export function eventOutcome(r) {
  if (r.type === 'compaction') {
    const how = r.off
      ? ' (handover was off)'
      : r.during
        ? ' during a handover'
        : r.afterFailure
          ? ' after a failed handover'
          : ' before a pause';
    return [`Claude compacted${how}`, 'is-compacted'];
  }
  if (r.outcome === 'done') return [r.unsettled ? 'done (unsettled)' : 'done', 'is-done'];
  if (r.outcome === 'failed') return [`failed${r.reason ? ` — ${r.reason}` : ''}`, 'is-failed'];
  if (r.outcome === 'pending') return ['in progress, or no end logged', ''];
  return ['no end logged', ''];
}

/** "14 handovers · 13 done · 1 failed · 9 compactions" */
export function eventCounts(c = {}) {
  const n = (v, word) => `${v || 0} ${word}${v === 1 ? '' : 's'}`;
  return [
    n(c.handovers, 'handover'),
    `${c.done || 0} done`,
    `${c.failed || 0} failed`,
    c.pending ? `${c.pending} in progress` : '',
    c.unknown ? `${c.unknown} no end logged` : '',
    n(c.compactions, 'compaction'),
  ]
    .filter(Boolean)
    .join(' · ');
}
