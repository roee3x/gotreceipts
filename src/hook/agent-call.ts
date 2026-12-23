import { existsSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';

import { forbiddenCommand, guardMessage } from '../agent/guard.ts';
import { headCommit, repoRoot } from '../git.ts';
import { startLine } from '../install/hook-script.ts';
import { currentLauncher } from '../install/hooks.ts';
import { isObject, type JsonObject } from '../json.ts';
import { inWords } from '../listing.ts';
import { policyInCommit } from '../policy/committed.ts';
import { isProtectedPath } from '../policy/policy.ts';
import { withoutMark } from '../read-text.ts';

/**
 * What the hooks of all coding agents share.
 *
 * Every agent calls its hook before it runs a shell command or changes a file, and gives it a
 * description of the call. The agents differ in two things only: how that description is
 * written, and how the answer has to be written. Those two are the agent's own file in this
 * folder. What is asked about the call is the same for every agent, and it is here:
 *
 *   A shell command that goes around the gate, or that is for a person to run, is denied, with
 *   the reason. The agent reads the reason.
 *
 *   An edit of a protected file is put to the user, with the reason. A protected file is part
 *   of the gate itself, so the person decides, not the agent. Some agents cannot ask their
 *   user. For them the edit goes on, and the user and the agent are each told what it is. The
 *   push hook and the merge command then ask for the approval such a change needs.
 *
 *   Every other call passes.
 *
 * No agent has rules of its own. A command that is refused for one is refused for all.
 *
 * These hooks fail open, on purpose, and unlike the git hook. A hook that cannot read its
 * input lets the call through. It sees every tool call the agent makes, so blocking on "could
 * not read" would stop the agent from doing anything at all, and the hook would be removed. It
 * is the early "no". The git hook and the merge command are the checkpoints, and they fail
 * closed.
 *
 * They also see only what the agent names: a command, or the file an edit tool is about to
 * change. A protected file that is changed by a shell command is not noticed here. It is
 * noticed at the door, where the commit is compared with its target branch.
 */

/** What is said in place of the question, when the agent cannot ask its user. The edit then goes on. */
export interface Unasked {
  /** What the user is shown. */
  readonly toUser: string;
  /** What the agent is told. */
  readonly toAgent: string;
}

/** What is said about one call of an agent. */
export type Ruling =
  | { readonly kind: 'pass' }
  /** The call is refused. The reason is for the agent. */
  | { readonly kind: 'deny'; readonly reason: string }
  /** The user is asked first. The reason is for the user. */
  | { readonly kind: 'ask'; readonly reason: string; readonly unasked: Unasked };

const PASS: Ruling = { kind: 'pass' };

// --- the input ---

/**
 * The JSON an agent gave its hook, or undefined when it cannot be read as a JSON object.
 *
 * A program that hands the input on can put the invisible mark in front of it. JSON does not
 * allow that mark, so it is taken off first: with it left on, every such input would be one
 * the hook "cannot read", and the call would go through unchecked.
 */
export function readJsonInput(input: string): JsonObject | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(withoutMark(input));
  } catch {
    return undefined;
  }
  return isObject(parsed) ? parsed : undefined;
}

// --- a shell command ---

export function ruleOnCommand(command: string): Ruling {
  const rule = forbiddenCommand(command);
  if (rule === undefined) return PASS;
  const launcher = startLine(currentLauncher()) ?? 'the command the user gives you';
  return { kind: 'deny', reason: guardMessage(rule, launcher) };
}

// --- an edit of a file ---

interface Nearest<Found> {
  readonly found: Found;
  /** The names that were walked past on the way up, in their order. */
  readonly below: readonly string[];
}

/**
 * Walks from `path` upwards and stops at the first place `look` finds something.
 *
 * A file that is about to be written may not exist yet, and neither may its folder. So a
 * question about such a file is asked of the nearest place above it that is there.
 */
function nearest<Found>(path: string, look: (place: string) => Found | undefined): Nearest<Found> | undefined {
  const below: string[] = [];
  let place = resolve(path);
  for (;;) {
    const found = look(place);
    if (found !== undefined) return { found, below };
    const parent = dirname(place);
    if (parent === place) return undefined;
    below.unshift(basename(place));
    place = parent;
  }
}

/** The folder a file is in, or the nearest one above it that exists. Undefined when none does. */
function folderOf(file: string): string | undefined {
  return nearest(dirname(file), (place) => (existsSync(place) && statSync(place).isDirectory() ? place : undefined))?.found;
}

function realPath(place: string): string | undefined {
  try {
    return realpathSync.native(place);
  } catch {
    return undefined;
  }
}

/**
 * The one true spelling of a path. One file can be reached under several names: through a
 * link, or on Windows through a short name such as "PROGRA~1". Two names of the same file must
 * compare as equal, or a protected file could be edited under its other name.
 *
 * The true spelling of the nearest place that exists is looked up, and the rest of the path is
 * put back behind it.
 */
function trueSpelling(path: string): string {
  const real = nearest(path, realPath);
  return real === undefined ? resolve(path) : join(real.found, ...real.below);
}

/**
 * The path of a file as the policy names it: counted from the top of the repository, with
 * forward slashes. Undefined for a file outside the repository.
 */
export function pathInRepository(root: string, cwd: string, file: string): string | undefined {
  const full = trueSpelling(isAbsolute(file) ? file : resolve(cwd, file));
  const inside = relative(trueSpelling(root), full);
  if (inside === '' || inside.startsWith('..') || isAbsolute(inside)) return undefined;
  return inside.replace(/\\/g, '/');
}

/** The path of a file as the policy names it, when the policy protects it. Undefined for every other file. */
function protectedPath(file: string, cwd: string): string | undefined {
  // The repository is the one the file is in. The session may have been started in a folder above it.
  const folder = folderOf(isAbsolute(file) ? file : resolve(cwd, file));
  const root = folder === undefined ? undefined : repoRoot(folder);
  if (root === undefined) return undefined;
  const path = pathInRepository(root, cwd, file);
  if (path === undefined) return undefined;

  // The list of protected files is the committed one. The file in the folder may be the very
  // thing that is being edited. A repository with no committed policy does not use the gate
  // yet, so it has nothing to protect: its first policy is written without a question.
  const head = headCommit(root);
  const committed = head === undefined ? undefined : policyInCommit(root, head);
  if (committed?.kind !== 'policy') return undefined;
  return isProtectedPath(committed.policy, path) ? path : undefined;
}

/**
 * What is said about an edit of protected files: the question for the user, and what is said
 * in its place when the agent cannot ask. All three start and go on with the same words.
 */
function aboutProtected(paths: readonly string[]): Pick<Extract<Ruling, { kind: 'ask' }>, 'reason' | 'unasked'> {
  const one = paths.length === 1;
  const what = one
    ? `GotReceipts: "${paths[0]}" is a protected file. It is part of this repository's merge gate.`
    : `GotReceipts: ${inWords(paths.map((path) => `"${path}"`))} are protected files. They are part of this repository's merge gate.`;
  const them = one ? 'it' : 'them';
  const why = `A change to ${them} changes what every later commit has to pass, and it needs the approval of the owner before it can be merged.`;
  return {
    reason: `${what} ${why} Allow this edit only if you want the gate itself changed.`,
    unasked: {
      toUser: `${what} This agent cannot ask you before it edits a file, so the edit goes on. ${why} Undo the edit if you did not want the gate itself changed.`,
      toAgent: `${what} ${why} Tell the user that you are changing ${them}, and why. The approval is for the owner to give. Do not try to make one.`,
    },
  };
}

/**
 * The edit of one file or of several at once: the user is asked when one of them is
 * protected, and every other edit passes. `cwd` is the folder the agent works in. A relative
 * path is counted from it.
 */
export function ruleOnEdits(files: readonly string[], cwd: string): Ruling {
  const paths = [...new Set(files.map((file) => protectedPath(file, cwd)).filter((path) => path !== undefined))];
  return paths.length === 0 ? PASS : { kind: 'ask', ...aboutProtected(paths) };
}
