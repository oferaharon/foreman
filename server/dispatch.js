import fsp from 'node:fs/promises';
import path from 'node:path';
import { STATE_DIR } from './config.js';
import { trustOption } from '../web/trust-gate.js';
import {
  WORKER_MODELS,
  DEFAULT_WORKER_MODEL,
  isKnownModel,
  readStoredModel,
  WORKER_EFFORTS,
  DEFAULT_WORKER_EFFORT,
  isKnownEffort,
  takesEffort,
  modelLabel,
} from './worker-models.js';
import { capturePane, confirmGateOption, gatePrompt } from './tmux.js';
import { mcpServerRule } from './project-mcp.js';
import { handoverRules } from './team.js';
import { checkedLaunchDir, rowConfigDir, sameConfigDir } from './account.js';

/**
 * The pieces of dispatching a worker that aren't worktree or task bookkeeping: the
 * per-session settings file, and the trust gate.
 */

export const WORKER_SETTINGS_DIR = path.join(STATE_DIR, 'worker-settings');

/*
 * The model list and the default live one file down, in `worker-models.js`, and are
 * re-exported here so every existing importer of `dispatch.js` is unchanged. They moved
 * because `mcp/foreman.js` needs the same list for its `task_dispatch` description and
 * cannot import this file — that would drag `tmux.js` and the pane parsers into a stdio
 * MCP child. One spelling, imported at both ends; see `docs/traps/one-spelling.md`.
 */
export {
  WORKER_MODELS,
  DEFAULT_WORKER_MODEL,
  WORKER_MODEL_NAMES,
  modelLabel,
  workerModelNames,
  WORKER_EFFORTS,
  DEFAULT_WORKER_EFFORT,
} from './worker-models.js';

const validModel = (id) => isKnownModel(String(id));

/**
 * The one answer to "what model does this worker launch with".
 *
 * Explicit beats the team default beats `DEFAULT_WORKER_MODEL`. Both the request and the
 * stored default are validated — a team.json hand-edited into an unknown id must fail
 * loudly here, not launch whatever the CLI makes of the string — and the default is
 * checked even when an explicit choice would mask it, so a corrupted file surfaces on the
 * next dispatch rather than on the one unlucky enough to omit `model`.
 *
 * @param {string|null|undefined} requested  the lead's choice, if any
 * @param {string|null|undefined} teamDefault  team.json's `defaultModel`
 * @returns {{model: string, defaultModel: string, isDefault: boolean}}
 *          isDefault: the worker gets what the default would have given it anyway —
 *          the room only hears about departures.
 */
export function resolveWorkerModel(requested, teamDefault) {
  // A stored default naming a retired model reads as its successor (worker-models.js).
  const fallback = readStoredModel(String(teamDefault ?? '').trim()) || DEFAULT_WORKER_MODEL;
  if (!validModel(fallback)) {
    throw new Error(
      `team.json's defaultModel "${fallback}" is not a model this panel knows — fix it in the team panel.`,
    );
  }
  const asked = String(requested ?? '').trim();
  if (asked && !validModel(asked)) {
    throw new Error(
      `Unknown model "${asked}" — this panel launches workers only on: ${WORKER_MODELS.join(', ')} (optionally with a [1m] suffix).`,
    );
  }
  const model = asked || fallback;
  return { model, defaultModel: fallback, isDefault: model === fallback };
}

/**
 * The one answer to "what effort does this worker launch at" — `resolveWorkerModel`'s
 * twin, by the maintainer's ruling of 2026-11-10, and deliberately the same shape so the
 * dispatch reads the two the same way.
 *
 * Explicit beats team.json's `defaultEffort` beats `DEFAULT_WORKER_EFFORT`; both are
 * validated, the stored one even when an explicit choice masks it, so a hand-edited
 * team.json surfaces on the next dispatch. The validation is the whole wall: the CLI
 * itself warns about a bad `--effort` and launches on the global default anyway.
 *
 * `model` is the *resolved* model, because one kind of model takes no effort at all
 * (`takesEffort`, measured): there the answer is `effort: null` — launch without the
 * flag, record nothing — and an explicit level is refused, since humouring it would put
 * a level on the record that the session never ran at. Omitting `model` skips that
 * question, which is what the team-settings write wants: a default is stored whatever
 * the default model is.
 *
 * @param {string|null|undefined} requested  the lead's choice, if any
 * @param {string|null|undefined} teamDefault  team.json's `defaultEffort`
 * @param {string|null} [model]  the model this worker launches on
 * @returns {{effort: string|null, defaultEffort: string, isDefault: boolean}}
 *          isDefault: no departure for the room to hear about — true for a model that
 *          takes no effort, since nothing was departed from.
 */
export function resolveWorkerEffort(requested, teamDefault, model = null) {
  const fallback = String(teamDefault ?? '').trim() || DEFAULT_WORKER_EFFORT;
  if (!isKnownEffort(fallback)) {
    throw new Error(
      `team.json's defaultEffort "${fallback}" is not an effort level this panel knows — fix it in the team panel.`,
    );
  }
  const asked = String(requested ?? '').trim();
  if (asked && !isKnownEffort(asked)) {
    throw new Error(`Unknown effort "${asked}" — a worker's effort is one of: ${WORKER_EFFORTS.join(', ')}.`);
  }
  if (model && !takesEffort(model)) {
    if (asked) {
      throw new Error(
        `${modelLabel(model)} takes no effort level (measured: Claude Code accepts --effort for it and runs without one) — omit effort for this model.`,
      );
    }
    return { effort: null, defaultEffort: fallback, isDefault: true };
  }
  const effort = asked || fallback;
  return { effort, defaultEffort: fallback, isDefault: effort === fallback };
}

/**
 * Which Claude account a worker runs on: its lead's, read live off the lead's roster row at
 * dispatch (the maintainer's ruling, Q3 of the multi-account plan — not a team setting and
 * not a per-task choice, so nothing can disagree with the running lead).
 *
 * `leads` is every lead row in the repo's folder (`leadRowsFor`), `knownDirs` the panel's
 * `KnownConfigDirs` list, and `hookOf(dir)` the status-hook state of one config dir
 * (`installStatus(...).hook`). Answers one of:
 *
 *   `{configDir: null}`                      — the default account. Byte-identical to a dispatch
 *                                              before accounts existed: no field, no line.
 *   `{configDir: '/abs/dir', name}`          — another account; `name` is its nickname, else its
 *                                              folder name, **never an email or uuid**.
 *   `{configDir: null, note}`                — no lead row at all (a dispatch with no lead
 *                                              running, from the API or a test): there is no
 *                                              account to inherit, so the default — which is
 *                                              what every dispatch did — and a line saying so,
 *                                              but only once the panel knows of another
 *                                              account, because with one there is nothing to
 *                                              be wrong about.
 *   `{error, status}`                        — refused, before any worktree exists.
 *
 * **The safer side wins where the answer is not known.** A lead positively on another account
 * whose dir cannot be read, two lead rows that disagree, or a dir the panel never saw a live
 * pane on is *refused*: defaulting would quietly spend the other subscription's quota on a
 * worker the maintainer thinks is on the lead's. "No lead row" is the one default, because
 * it is not a doubt about an account — there is no account in question.
 *
 * **The status hook is required.** A session on a config dir whose `settings.json` lacks the
 * panel's hook reports nothing — no transitions, no stuck detection, no exact binding — which
 * for a worker nobody is watching in a terminal is a worker that looks idle forever. So the
 * dispatch refuses and says which button fixes it. `outdated` is refused too: its entry
 * posts to a port nothing listens on.
 */
export function resolveWorkerAccount({ leads = [], knownDirs = [], hookOf, home } = {}) {
  if (!leads.length) {
    return {
      configDir: null,
      note: knownDirs.length > 1
        ? 'No lead row was found for this folder, so the worker started on the default Claude account.'
        : null,
    };
  }
  const dirs = leads.map((row) => rowConfigDir(row, home));
  if (dirs.some((d) => d === undefined)) {
    return {
      status: 409,
      error: 'The lead runs on another Claude account, and which one can’t be read — the worker was not started. Nothing was created.',
    };
  }
  if (dirs.some((d) => (d === null) !== (dirs[0] === null) || (d && !sameConfigDir(d, dirs[0])))) {
    return {
      status: 409,
      error: 'More than one lead is running in this folder and they are not on the same Claude account, so the worker has no account to follow. Nothing was created.',
    };
  }
  const dir = dirs[0];
  if (dir === null) return { configDir: null };

  let checked;
  try {
    checked = checkedLaunchDir(dir, knownDirs, home);
  } catch (err) {
    return { status: 409, error: `${err.message} The worker was not started. Nothing was created.` };
  }
  const row = leads.find((r) => r?.account?.nickname);
  const name = row?.account?.nickname || path.basename(checked);
  const hook = typeof hookOf === 'function' ? hookOf(checked) : 'missing';
  if (hook !== 'installed') {
    return {
      status: 409,
      error:
        `The lead runs on the ${name} account, and that account's settings ${hook === 'outdated' ? 'carry an out-of-date' : 'have no'} ` +
        'panel status hook — a worker there would report nothing (no status, no stuck detection). ' +
        'Press Install in settings → Account tags, then dispatch again. Nothing was created.',
    };
  }
  return { configDir: checked, name };
}

/** Every lead row in `repo`'s folder — all of them, so a doubt about two can be told apart from none. */
export function leadRowsFor(sessions, repo) {
  if (typeof repo !== 'string' || !path.isAbsolute(repo) || !Array.isArray(sessions)) return [];
  const want = path.resolve(repo);
  return sessions.filter(
    (s) => s && s.isLead && typeof s.paneCwd === 'string' && path.isAbsolute(s.paneCwd) && path.resolve(s.paneCwd) === want,
  );
}

/**
 * Destructive git, denied for every worker regardless of anything else in its file.
 *
 * A worktree isolates *files*, not history — it shares the parent's `.git`, so any of
 * these reaches the real repository from inside one. A floor, not a ceiling: per-repo
 * config can add to it, nothing may subtract. Per-session `permissions.deny` in a
 * `--settings` file is measured to fire (Wave A.0 — the same command shape the classifier
 * allowed was refused by the entry).
 */
export const GIT_DENY = [
  'Bash(git push --force:*)',
  'Bash(git push -f:*)',
  'Bash(git push --force-with-lease:*)',
  'Bash(git push --delete:*)',
  'Bash(git push origin --delete:*)',
  'Bash(git gc:*)',
  'Bash(git reflog expire:*)',
  'Bash(git worktree remove:*)',
  'Bash(git branch -D:*)',
];

/**
 * Write the settings file a worker launches with (`--settings <file>`).
 *
 * Push notifications off — the lead is the single notifying entity, three blocked
 * workers must not be three phone buzzes. `allow` is the repo's own build/test commands
 * plus `mcp__foreman`, unconditionally — a build worker's whole tool surface there is
 * `room_post` and `task_report` (`WORKER_TOOLS`), and a planner's is identical, so there is
 * nothing to gate the rule behind and no reason it should ever be missing from either. The
 * deny floor rides along always.
 *
 * The bare server form (never a per-tool list) is the same choice `leadSettings` makes and
 * for the same two reasons: it is confirmed to match every tool a `foreman` role exposes
 * (`### MCP`, the installed Claude Code's own permissions docs, v2.1.257 — "`mcp__puppeteer`
 * matches any tool provided by the `puppeteer` server"), and it needs no update if
 * `WORKER_TOOLS` ever grows. It is an allow rule and nothing more: `assertNotBlocked`,
 * `PaneLock`, and every other guard behind these tools are untouched by it.
 *
 * `deny` is the per-kind stance on top of that floor — for a planner, the rules that
 * make "cannot write code" a wall rather than a request (`plannerStance` in team.js
 * builds them; this only guarantees the floor underneath, which is why the two live
 * apart). A build worker passes none and gets exactly what it always got.
 *
 * `projectServers` is the repo's own project MCP servers this worker's MCP config actually
 * carries (`resolveProjectMcp`, `server/project-mcp.js`) — each gets the bare server rule,
 * for the same classifier reason `mcp__foreman` does. Only a build worker is ever handed
 * any; a planner's dispatch passes none, so its file is exactly what it was.
 *
 * @returns {Promise<string>} the file path, for `extraArgs`
 */
export async function writeWorkerSettings({ repo, label, allow = [], deny = [], projectServers = [] }) {
  await fsp.mkdir(WORKER_SETTINGS_DIR, { recursive: true });
  const file = path.join(WORKER_SETTINGS_DIR, `${path.basename(repo)}-${label}.json`);
  const settings = {
    agentPushNotifEnabled: false,
    permissions: {
      // Skips the auto-mode classifier for every `foreman` tool call — see the doc
      // comment. First, so the file reads as "the panel's own tools, then this kind's own".
      // Then the Handover button's folder (`handoverRules`, team.js) — every worker, both kinds.
      allow: ['mcp__foreman', ...handoverRules(), ...projectServers.map(mcpServerRule), ...allow],
      // The floor first, so reading the file top-down reads as "never these, plus
      // whatever this kind of worker also may not do".
      deny: [...GIT_DENY, ...deny],
    },
  };
  await fsp.writeFile(file, JSON.stringify(settings, null, 2));
  return file;
}

/**
 * Answer the startup trust gate — for a worktree this dispatch just created, and for
 * nothing else.
 *
 * The gate fires once per fresh folder (measured, Wave 0), and every worktree is a fresh
 * folder, so dispatch eats it once per task. Since the 2026-09-19 ruling this is no longer
 * the *only* place the panel answers a security gate — the cards and `/answer` do too —
 * but it is still the only place it answers one **unattended**, which is why the guard is
 * stricter here than anywhere else: the capture must read as the gate through `gatePrompt`,
 * it must carry the *worktree's* own name (so a gate for some other folder is never
 * confirmed), and the row that grants must name itself. Seeding `hasTrustDialogAccepted`
 * into `~/.claude.json` was rejected: every live session rewrites that file, and racing
 * them risks all of it.
 *
 * **It used to require `❯ 1.` and so it stopped working entirely.** Claude Code v2.1.257
 * draws this box with unnumbered options and the cursor on **No**, so the old test could
 * never pass and every dispatched worker sat on an unanswered gate. The answer is now the
 * cursor walk — press, re-read, confirm the `❯` is on the trust row, then `Enter` — which
 * `confirmGateOption` owns and which reads both layouts. See `web/trust-gate.js`.
 *
 * @returns {Promise<'answered'|'absent'|'unrecognised'>}
 */
export async function answerTrustGate(paneId, worktreeDir, { tries = 10, delayMs = 1000, sleep } = {}) {
  const wait = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const base = path.basename(worktreeDir);
  for (let i = 0; i < tries; i += 1) {
    const text = await capturePane(paneId, 60).catch(() => '');
    const flat = text.replace(/\s+/g, ' ');
    const prompt = gatePrompt(text);
    if (prompt) {
      if (!flat.includes(base)) return 'unrecognised'; // a gate, but not ours — never answer it
      const yes = trustOption(prompt);
      if (!yes) return 'unrecognised'; // no row says it grants — don't guess which does
      try {
        await confirmGateOption(paneId, yes.label, { sleep });
      } catch {
        return 'unrecognised'; // the cursor would not land on it; nothing was confirmed
      }
      return 'answered';
    }
    // No gate. If the composer is up, the folder was already trusted and there is
    // nothing to answer; keep polling briefly otherwise — the gate takes a few seconds.
    if (/bypass permissions|mode on|\bctx:\s*\d+%/.test(flat)) return 'absent';
    await wait(delayMs);
  }
  return 'absent';
}
