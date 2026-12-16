/**
 * Reading Claude Code's permission box off the pane.
 *
 * These prompts never reach the transcript, so the rendered TUI is the only source.
 * They matter more than the rest of the scraping: answering one blindly can approve
 * something — v1 sent `Down, Enter` for "deny", which lands on option 2, and option 2
 * is reliably a *broader* yes ("Yes, and don't ask again", "Yes, allow all edits").
 *
 * So nothing here guesses. We parse the real options, and answer by typing the option's
 * own digit — which Claude Code accepts directly, with no cursor assumptions. If the box
 * cannot be parsed with confidence, we report that instead of offering buttons.
 *
 * Shape (verified against v2.1.232, Bash and Edit prompts):
 *
 *   ────────────────────────────────
 *    Bash command                     <- title
 *    Tip: auto mode handles these…    <- Claude Code's own advice; dropped, see `dropTip`
 *      chmod 755 sample.txt           <- subject / detail
 *      Set permissions on sample.txt
 *    This command requires approval
 *    Do you want to proceed?          <- question
 *    ❯ 1. Yes                         <- options, ❯ marks the cursor
 *      2. Yes, and don't ask again for: chmod 755 *
 *      3. No
 *    Esc to cancel · Tab to amend     <- footer
 */

import { isExitBox } from './exit-box.js';

/**
 * Boxes that have a reader of their own, by heading. `Switch model?` had no key hints until
 * Claude Code v2.1.350 gave it `enter to confirm · esc to cancel`, and from then on it parsed
 * here as a permission prompt whose yes was "broader". It is `model.js`'s box.
 */
const NOT_A_PERMISSION_RE = /^(?:Switch model\?|Select model|Effort)$/i;

/** The footer is the only reliable "a prompt is open right now" marker — on most boxes. */
const FOOTER_RE = /(Esc to cancel|Enter to confirm|esc to reject)/i;

/**
 * The one box that draws no footer, and what stands in for it.
 *
 * Claude in Chrome's permission box (v2.1.296, `test/fixtures/prompt-chrome*.txt`) is its
 * own component, not the `Tool use … (MCP)` box every other MCP tool gets — and it has no
 * question line and **no key-hint footer at all**. Its escape hint rides on its last option
 * instead:
 *
 *   ──────────────────────────────────────────
 *    Claude in Chrome wants to navigate on 127.0.0.1:48796   <- title
 *   ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
 *    http://127.0.0.1:48796/                                <- subject, fenced
 *   ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
 *    ❯ 1. Allow
 *      2. Allow all actions on 127.0.0.1:48796 for this session
 *      3. Deny (esc)                                        <- the footer's stand-in
 *
 * (or `1. Allow` / `2. Deny (esc)` under a bare title, when the action names no page.)
 * With nothing matching `FOOTER_RE`, `parsePrompt` returned null at its first test and the
 * panel named the box a dialog it could only point at the terminal for.
 *
 * So this row is accepted as the end of a box, on three conditions that keep it as narrow
 * as the footer it replaces: it is the **last** non-empty line on screen (a footer may sit
 * anywhere in the last three; this may not, because nothing is drawn below it), it is a
 * numbered row in exactly `OPTION_RE`'s shape, and its label is exactly `Deny (esc)`. The
 * shared `OPTION_RE` is untouched. Every other screen here — question, plan, model, effort,
 * trust gate — draws a footer or a key hint below its last option, so none of them can end
 * on this line; the cross-refusal tests pin that against the real captures.
 */
const ESC_ROW_RE = /^\s*(?:❯\s*)?\d{1,2}\.\s+Deny \(esc\)\s*$/;

/** ` ❯ 1. Yes` / `   3. No` */
const OPTION_RE = /^\s*(❯)?\s*(\d{1,2})\.\s+(.+?)\s*$/;

/**
 * Two kinds of rule, and the difference matters: a solid rule is the top of the box,
 * a dashed one only separates sections inside it (an Edit prompt fences its diff that
 * way). Stopping at a dashed rule would throw away the title.
 */
const BOX_EDGE_RE = /^\s*[─━╭╰│╮╯]{3,}/;
const INNER_RULE_RE = /^\s*[╌┄]{3,}/;
const RULE_RE = /^\s*[─╌━┄╭╰│╮╯]{3,}/;

/** Lines that belong to the transcript above the box, not the box itself. */
const TRANSCRIPT_RE = /^\s*[⏺✻✳✽❯⎿⚠]/;

/**
 * The box is taller than the pane, and Claude Code has scrolled its top off screen.
 *
 * MEASURED on v2.1.332, in the sandbox, on a Bash box whose command is thirteen lines long
 * (`test/fixtures/prompt-bash-dangerous-rm-*.txt`): the box keeps its question, options and
 * footer on screen and gives up its *top* instead, drawing one row between the last option
 * and the footer that counts what it hid:
 *
 *    Do you want to proceed?
 *    ❯ 1. Yes
 *      2. No
 *    ↑ 4 more lines                   <- the rule, the title, the subject, a divider
 *    Esc to cancel · Tab to amend
 *
 * The count is exactly the box lines above the first visible one — 4 at 220×24, 7 at 80×23
 * — so it is a function of height, not width: 220×50 draws the whole box and no row at all.
 * The option walk broke on it, handed back an empty run and returned null, so the panel
 * offered nothing and the lead's answer was refused as "not on a permission prompt" while
 * the box counted down to blocking itself.
 *
 * Only the `↑` form, and only directly under the run. `↑` says what is missing is *above*
 * the options — the box's own head — so every option is on screen and the 1..N check still
 * proves the run is whole. A `↓` twin was not seen (`PageUp` and the arrows scroll nothing;
 * the arrows move the cursor), and if one ever appears it would say something is missing
 * *below* the run, which could be an option; that box stays unread. `OPTION_RE` is not
 * touched — this row is skipped, never read as part of a label.
 */
const SCROLLED_RE = /^\s*↑\s+\d+\s+more lines?\s*$/;

/**
 * Claude Code's countdown for an unattended session, drawn inside the box between the body
 * and the question — MEASURED on v2.1.332:
 *
 *    │ Dangerous rm operation on statically-unresolvable target: command substitution output
 *    ⚠ Claude Code will automatically block this request in 1:31, to avoid holding up an unattended session
 *
 * It starts with `⚠`, which `TRANSCRIPT_RE` reads as the transcript above the box, so the
 * body walk stopped there and the title, subject and command were all lost — on a box that
 * otherwise parsed. It is chrome, not content: it changes every second, it wraps at 80
 * columns (`up an unattended session` flush beneath it), and it vanishes at the first key
 * pressed into the pane. So it is dropped the way `dropTip` drops the tip, and matched as
 * narrowly — the literal sentence, anchored.
 */
const COUNTDOWN_RE = /^⚠\s+Claude Code will automatically block this request\b/;

/**
 * A yes that changes the session's *mode* rather than granting one more rule. `switch to
 * auto mode` is the one seen in the wild; `bypass permissions` is the plan box's row of
 * the same shape, matched here so the day it appears on a permission box it is not a
 * surprise.
 */
const MODE_RE = /switch to .+ mode|bypass permissions/;

/**
 * The bare yes: `Yes` — or `Allow`, the Chrome box's word for it — and nothing after it but
 * punctuation or a key hint. This is the only approval that grants exactly the call in front
 * of you.
 */
const NARROW_YES_RE = /^(?:yes|allow)[\s.!]*(\([^)]*\))?[\s.!]*$/;

/** The trust gate's own yes — see the carve-out in `classify`. */
const TRUST_RE = /^yes,?\s+i trust\b/;

/**
 * How much does this option grant?
 *
 * The rule is **structural, not a phrase list**, and that inversion is the fix. The plain
 * `Yes` is the only narrow approval; every yes that qualifies itself is saying out loud
 * what more it grants. v1 of this function tested five phrases — `ask again|allow
 * all|always|this session|add.*allowlist` — and a real four-option Bash prompt walked
 * straight past all of them (`test/fixtures/prompt-bash-broad.txt`, captured live):
 *
 *     1. Yes
 *     2. Yes, allow reading from /private/tmp from this project      <- a standing rule
 *     3. Yes, and switch to auto mode · auto mode handles these…     <- stops the asking
 *     4. No
 *
 * Both came back plain `approve`, and `buildDecisionBar` therefore drew them as ordinary,
 * unstyled, one-tap buttons. A phrase list can only know the phrases it has already met,
 * and this box was the sixth. Appending two more regexes would leave the seventh.
 *
 * **Which way the rule errs is the whole argument.** A yes wrongly called broad costs one
 * extra click. A yes wrongly called narrow is a standing rule — or, on option 3, permission
 * prompts switched off for the rest of the session — bought with one click on a button that
 * looked like the safe default, from anything that can reach the panel on the LAN. So the
 * qualifier is read as the warning it is, and the burden of proof sits on being narrow.
 *
 * **Three kinds, not two**, because these are not one risk:
 *
 *   | kind             | what a click buys                                     |
 *   | ---------------- | ----------------------------------------------------- |
 *   | `approve`        | this call, and nothing else                           |
 *   | `approve-always` | a rule that outlives the call — a path, a project, a session, a tool |
 *   | `approve-mode`   | the session stops asking at all                       |
 *
 * `approve-always` keeps exactly the meaning it had; nothing that was already broad has
 * been loosened to make room. The third exists because "you may read this tree from now on"
 * and "never ask me anything again" want to be drawn differently, and folding the second
 * into the first would have been the same mistake one level up.
 *
 * **The same rule in a second vocabulary.** Claude in Chrome's box (see `ESC_ROW_RE`) says
 * `Allow` / `Allow all actions on <host> for this session` / `Deny (esc)` where every other
 * box says Yes and No. The words are new and the structure is not, so the rule is extended
 * rather than added to: bare `Allow` is the narrow approval, an `Allow` that qualifies
 * itself is broad — that row is a standing grant for every action on a site, option 2 as
 * ever — and `Deny` refuses. Left as `other`, the broad row would be armed by neither
 * client; the burden of proof still sits on being narrow.
 *
 * **One carve-out**: the trust gate's `Yes, I trust this folder`. It is a qualified yes and
 * it is a standing decision, and it stays `approve` all the same, because that screen is
 * routed away from this card entirely rather than classified for it. `web/trust-gate.js` is
 * the witness — `parsePane`, the desktop composer, the phone's cards, the answer endpoint
 * and the dispatch all ask it — and it reads labels and copy, never a `kind`, so nothing
 * here decides how that box is drawn or answered. Its card arms the Yes on its own account
 * (`gateButton`), which is why a `kind` of `approve` on that row is not the loophole it
 * looks like. What a `kind` still decides is what `test/pane.test.js` pins as the parser's
 * measured output on those captures, and moving it would be changing a recorded measurement
 * to no purpose.
 *
 * (An earlier draft of this paragraph credited the panel's stance on that screen to
 * `paneStartupPrompt`. That function has never existed in this repo — it is the other
 * launcher's, and the claim travelled through `CLAUDE.md` as prose until the trust-gate work
 * found a one-tap grant still being drawn. Cite `web/trust-gate.js`, which is code.)
 */
function classify(label) {
  const l = label.toLowerCase();
  if (/^no\b|^don'?t|^cancel|^deny\b/.test(l)) return 'deny';
  if (!/^(?:yes|allow)\b/.test(l)) return 'other';
  if (MODE_RE.test(l)) return 'approve-mode';
  if (TRUST_RE.test(l)) return 'approve';
  return NARROW_YES_RE.test(l) ? 'approve' : 'approve-always';
}

/**
 * Claude Code's own advice, printed *inside* the box between the title and the subject:
 *
 *     Bash command
 *     Tip: auto mode handles these prompts for you — choose "switch to auto mode" below
 *
 *       cat /private/tmp/probe.txt
 *       Read the probe file
 *
 * The body walk took the first line under the title as `subject`, so the tip won the slot
 * and the command was demoted into `detail`. The card's header then read `Bash command ·
 * Tip: auto mode handles these prompts for you — choose "switch to` — truncated mid-word,
 * with the command pushed below — and it happened **only** on the prompts that offer the
 * auto-mode row, which are exactly the prompts that grant something broad. The loudest slot
 * on the card showed advice instead of the command where reading it matters most.
 *
 * Anchored and narrow on purpose. `classify` above argues at length that a phrase list is
 * the wrong shape for deciding *how broad a yes is*, and it is — but the asymmetry here
 * runs the other way. A tip we fail to recognise costs one wrong header line, the bug we
 * already have; a body line wrongly taken for a tip loses the command from the card
 * entirely. So this matches the literal label Claude Code prints, at the start of the
 * line, and nothing else.
 */
const TIP_RE = /^Tip:\s/;

/**
 * The tip, and the lines it wrapped onto, removed from the body.
 *
 * **Dropped rather than kept as a field**, which is the one design call in this change.
 * Nothing is lost by it: the tip's whole sentence is already on the card, carried by the
 * option it is advice about — `3. Yes, and switch to auto mode · auto mode handles these
 * prompts for you` — where it sits against the button that acts on it. And the panel
 * classes that option `approve-mode`, the broadest thing on the box, and arms it behind a
 * second click; repeating Claude Code's nudge toward it in the card's own voice would be
 * the panel arguing for the thing it guards against. A `tip` field nobody renders is dead
 * weight that invites a later reader to render it.
 *
 * Two independent stops for the block, either of which ends it — measured on v2.1.257 at
 * 220, 70 and 40 columns, where the tip is one, two and three lines:
 *
 *   - **a blank line.** The box puts one between the tip and the subject at every width.
 *   - **a deeper indent.** The tip and its wrap sit flush at the title's own column (1);
 *     the subject and detail are indented past it (3). A wrap never indents itself.
 *
 * Plus a cap, so a body that somehow satisfies both cannot be eaten wholesale — the same
 * belt the option walk's `carry` wears one loop up.
 *
 * The honest limit: a tip immediately followed, with no blank, by a subject at the tip's
 * own column would be indistinguishable from a wrap, and both guards would miss it. No
 * prompt shape produces that today. Bash prompts — the only ones that carry a tip at all;
 * Edit and Create prompts offer `switch to accept edits` and get no tip — have the blank.
 */
function dropTip(body) {
  // The countdown (`COUNTDOWN_RE`) is the same kind of thing — Claude Code's own notice,
  // flush at the title's column, wrapping flush — and leaves by the same rule.
  return dropNotice(dropNotice(body, TIP_RE), COUNTDOWN_RE);
}

/** One notice — its first line matching `re` — and its flush wrap, out of the body. */
function dropNotice(body, re) {
  const at = body.findIndex((e) => re.test(e.text));
  if (at < 0) return body;
  let end = at + 1;
  while (
    end < body.length &&
    end - at <= 4 &&
    !body[end].gapAbove &&
    body[end].indent <= body[at].indent
  ) {
    end += 1;
  }
  return [...body.slice(0, at), ...body.slice(end)];
}

/**
 * The footerless box's title, rejoined where it wrapped.
 *
 * Its title is a sentence that names the site — `Claude in Chrome wants to navigate on
 * <host>` — and at 70 columns a long host pushes it onto a second line at the title's own
 * column (`test/fixtures/prompt-chrome-wrapped.txt`). Read the ordinary way, the host
 * became the `subject` and the URL slid into `detail`, so the card's header said *what*
 * without *where*. Unlike the Bash and Edit boxes, nothing below this title sits at its
 * column by design: the body is the fenced URL (behind a `╌` divider) or nothing, and
 * Claude Code's own notices under it come after a blank. So the title is every line from
 * the first down to the first blank, divider or change of indent — at most four, the same
 * belt `dropTip` wears — and only on this box; the Edit box's `Edit file` / `sample.txt`
 * share a column and are two fields.
 */
function joinTitle(body) {
  if (!body.length) return body;
  let end = 1;
  while (
    end < body.length &&
    end < 4 &&
    !body[end].gapAbove &&
    !body[end].ruleAbove &&
    body[end].indent === body[0].indent
  ) {
    end += 1;
  }
  const title = { ...body[0], text: body.slice(0, end).map((e) => e.text).join(' ') };
  return [title, ...body.slice(end)];
}

/**
 * @param {string} text  raw `capture-pane` output
 * @returns {null | {title, subject, detail, question, options, cursor, raw}}
 */
export function parsePrompt(text) {
  // The box `/exit` raises over running background work is numbered rows over an
  // `Enter to confirm · Esc to cancel` footer, and read as a permission prompt here until it
  // had a reader of its own. It is not one — a digit on it commits, and none of its rows is
  // a yes — so it is refused by its witness rather than classified (`server/exit-box.js`).
  if (isExitBox(text)) return null;

  const lines = text.split('\n').map((l) => l.replace(/\s+$/, ''));

  // Find the footer among the last few non-empty lines. Anything older is scrollback
  // from a prompt that has already been answered. Failing that, the Chrome box's own last
  // row, which is its footer's stand-in and must be the very last line (`ESC_ROW_RE`).
  // `footerIdx` is where the option walk starts upward from — one past that row, then,
  // so the row itself is walked as the box's last option.
  const nonEmptyIdx = lines.map((l, i) => (l.trim() ? i : -1)).filter((i) => i >= 0);
  const tail = nonEmptyIdx.slice(-3);
  const lastIdx = nonEmptyIdx.at(-1);
  let footerIdx = tail.find((i) => FOOTER_RE.test(lines[i]));
  const footerless = footerIdx === undefined && lastIdx !== undefined && ESC_ROW_RE.test(lines[lastIdx]);
  if (footerless) footerIdx = lastIdx + 1;
  if (footerIdx === undefined) return null;

  /*
   * Walk up from the footer collecting the contiguous run of numbered options — and join
   * the tail of any label that wrapped.
   *
   * Pane width is an input to every parser here, and at 70 columns the same box reads
   * (`test/fixtures/prompt-bash-broad-narrow.txt`):
   *
   *     3. Yes, and switch to auto mode · auto mode handles these prompts
   *        for you
   *     4. No
   *
   * The walk used to break on `for you`, hand back a one-option "run", fail the two-option
   * floor and return null — so on a narrow terminal the panel drew "the prompt could not
   * be read" over a perfectly ordinary box. `question.js` learned this from the other end
   * ("A question wraps, and so do its options"); this is the same lesson, one box over.
   *
   * A tail is joined onto the option *above* it — we meet it first, walking up, so it is
   * carried until that option arrives — and only when it is indented at least as far as
   * that option's own label. A line that doesn't line up is body text, and a box we can't
   * line up is one we decline to read rather than one we guess at. The window is wide
   * enough for a five-option box that wraps twice a row; what makes the run safe is the
   * contiguity, the alignment and the 1..N check below, never the window.
   */
  const indentOf = (line) => line.length - line.trimStart().length;
  const options = [];
  let carry = []; // a wrapped tail, waiting for the option it belongs to
  let scrolled = false; // the box's top is off screen — see `SCROLLED_RE`
  let i = footerIdx - 1;
  for (; i >= 0 && footerIdx - i < 24; i -= 1) {
    const line = lines[i];
    if (!scrolled && !options.length && !carry.length && SCROLLED_RE.test(line)) {
      scrolled = true;
      continue;
    }
    if (!line.trim()) {
      // A blank line between a tail and an option means it was never that option's tail.
      if (carry.length) break;
      continue;
    }
    const m = OPTION_RE.exec(line);
    if (!m) {
      const wrapped =
        options.length > 0 &&
        carry.length < 4 &&
        indentOf(line) >= 4 &&
        !line.trim().endsWith('?') && // the question, not a tail
        !RULE_RE.test(line) &&
        !TRANSCRIPT_RE.test(line);
      if (!wrapped) break;
      carry.unshift(line);
      continue;
    }
    // Lines are right-trimmed above and OPTION_RE takes the rest of the line, so the
    // label's column is exact rather than searched for.
    const labelCol = line.length - m[3].length;
    if (carry.some((c) => indentOf(c) < labelCol)) break;
    const label = [m[3], ...carry.map((c) => c.trim())].join(' ');
    carry = [];
    options.unshift({
      index: Number(m[2]),
      label,
      kind: classify(label),
      selected: Boolean(m[1]),
    });
  }

  // Two options minimum, and they must be a clean 1..N run — otherwise we've matched
  // something that merely looks like a list and must not offer buttons for it.
  if (options.length < 2) return null;
  if (options.some((o, n) => o.index !== n + 1)) return null;

  // The question is the nearest line above the options that reads as one. The footerless
  // box asks none — its title is the question — so nothing there is searched for one: a
  // fenced URL that happens to end in `?` is the subject, not a question.
  let question = null;
  let bodyEnd = i;
  for (let j = i; !footerless && j >= 0 && i - j < 8; j -= 1) {
    const line = lines[j];
    if (!line.trim() || RULE_RE.test(line)) continue;
    if (line.trim().endsWith('?')) {
      question = line.trim();
      bodyEnd = j - 1;
    }
    break;
  }

  // Everything from the box's top edge down to the question is the body — collected with
  // the two facts `dropTip` needs about each line: its own indent, and whether a blank
  // line sits above it. Walking upward, a blank marks the entry unshifted most recently,
  // which is the one directly below it.
  //
  // A divider is recorded the same way, as `ruleAbove` on the line below it: the footerless
  // box fences its subject with one, and that is how its title knows where it ends.
  const bodyLines = [];
  for (let j = bodyEnd; j >= 0 && bodyEnd - j < 24; j -= 1) {
    const line = lines[j];
    if (INNER_RULE_RE.test(line)) {
      if (bodyLines.length) bodyLines[0].ruleAbove = true;
      continue; // a section divider, keep walking
    }
    if (BOX_EDGE_RE.test(line)) break;
    if (TRANSCRIPT_RE.test(line) && !COUNTDOWN_RE.test(line.trim())) break;
    if (line.trim()) {
      bodyLines.unshift({ text: line.trim(), indent: indentOf(line), gapAbove: false });
    } else if (bodyLines.length) {
      bodyLines[0].gapAbove = true;
    }
  }

  const body = (footerless ? joinTitle(bodyLines) : dropTip(bodyLines)).map((e) => e.text);

  // A scrolled box's head is off screen, so its first visible line is whatever the scroll
  // left at the top — a line of the command, as often as not. Naming that the title would
  // be showing something wrong; every visible line goes to `detail` and both cards fall
  // back to their own word for the head.
  const title = scrolled ? null : body[0] || null;
  if (title && NOT_A_PERMISSION_RE.test(title)) return null;
  const subject = scrolled ? null : body[1] || null;

  return {
    title,
    subject,
    detail: scrolled ? body : body.slice(2),
    question,
    options,
    cursor: options.find((o) => o.selected)?.index ?? null,
    raw: lines.slice(Math.max(0, bodyEnd - 20), footerIdx + 1).filter((l) => l.trim()),
  };
}

/**
 * The keystroke that selects an option. Typing the digit is exact — it needs no
 * knowledge of where the cursor currently sits, which is the whole point.
 */
export function keyForOption(prompt, index) {
  const opt = prompt?.options?.find((o) => o.index === index);
  if (!opt) return null;
  return String(index);
}
