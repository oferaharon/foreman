/**
 * The two things that take messages *out* of the queue: the per-tick flusher, and an
 * interrupt.
 *
 * Out of `index.js` so the ordering between them can be tested against the real
 * `MessageQueue` and the real `PaneLock`, with only the pane read and the typing stubbed.
 * Both still type only through `claim()` then `deliver()` — nothing here types on its own.
 */

/**
 * How long an interrupt waits between Escape and its own text.
 *
 * Measured, not chosen: after the Escape is sent the pane goes on parsing as `working` for
 * 57–76ms while the TUI redraws its composer (9 runs on a scratch panel against a working
 * session in the sandbox's `alpha`, at 220 columns and at 70). This is that window with
 * room over it, and nothing depends on it being enough: a slower redraw is retried a few
 * times below, and after that the text waits at the front of the queue, where the flusher
 * delivers it before anything else.
 */
export const INTERRUPT_SETTLE_MS = 250;
const RETRY_GAP_MS = 150;
const RETRIES = 4;

const nap = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Release queued messages as sessions become ready to hear them.
 *
 * One per pass, deliberately: the moment a message lands the session starts working
 * again, so the next one has to wait anyway. Sending the whole queue at once would just
 * paste them all into the same prompt. A frozen queue gives `due` nothing but an
 * interrupt's own text, so it is skipped here without a special case.
 *
 * @returns {Promise<Promise[]>} the deliveries started — fire-and-forget for the caller,
 *   awaitable for a test
 */
export async function flushQueues(sessions, { queue, claim, deliver, onSettled = () => {} }) {
  const started = [];
  for (const session of sessions) {
    const pane = session.paneId;
    if (!pane || !session.interactive) continue;

    const item = queue.due(pane);
    if (!item) continue;
    if (!(await claim(session))) continue;

    started.push(
      deliver(pane, item.text)
        .then(() => queue.settle(pane, item.id))
        .catch((err) => queue.fail(pane, item.id, err.message))
        .finally(onSettled),
    );
  }
  return started;
}

/**
 * Press Escape, freeze what was waiting, and put this interrupt's text ahead of all of it.
 *
 * The freeze goes **before** the key, synchronously: the flusher runs on every roster tick,
 * and the instant the Escape lands the pane reads as a free composer — so a freeze taken
 * after an `await` is a freeze the flusher can beat. If the key never reaches the pane, a
 * freeze this call took is given back; one that was already there is left alone.
 *
 * Then the text, if any. Typed straight away when the pane can be claimed — it is not in
 * the queue at all, so the frozen items cannot be ahead of it. When the pane cannot be
 * claimed in the settle window (a slow redraw, a box the Escape left up) it goes into the
 * queue as **urgent**: in front of every ordinary item, and exempt from the freeze, so the
 * flusher delivers it first and then delivers nothing else until someone releases the rest.
 *
 * @returns {Promise<{frozen: boolean, waiting: number, delivered: boolean|null, queued: boolean|null}>}
 *   `delivered`/`queued` are null when there was no text
 */
export async function interruptPane(
  session,
  text,
  { queue, claim, deliver, sendKeys, paneCreatedMs = async () => null, settleMs = INTERRUPT_SETTLE_MS, retries = RETRIES, retryGapMs = RETRY_GAP_MS },
) {
  const pane = session.paneId;
  const froze = queue.freeze(pane);
  try {
    await sendKeys(pane, 'Escape');
  } catch (err) {
    if (froze) queue.release(pane);
    throw err;
  }

  const body = String(text || '').trim();
  let delivered = null;
  let queued = null;
  if (body) {
    delivered = false;
    await nap(settleMs);
    for (let i = 0; i <= retries && !delivered; i += 1) {
      if (i) await nap(retryGapMs);
      if (!(await claim(session))) continue;
      try {
        await deliver(pane, body);
        delivered = true;
      } catch {
        break; // a box opened under it — the queue is exactly for that
      }
    }
    if (!delivered) {
      queue.add(pane, body, { urgent: true, paneCreatedMs: await paneCreatedMs(pane) });
      queued = true;
    } else {
      queued = false;
    }
  }

  return { frozen: Boolean(queue.frozen(pane)), waiting: queue.size(pane), delivered, queued };
}
