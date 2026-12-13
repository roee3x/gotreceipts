import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { isObject } from '../json.ts';
import { parsePolicy } from '../policy/parse.ts';

/**
 * The stacks. A stack is a ready-made policy for one kind of project. Each is a folder of its
 * own in "stacks", which ships with the tool, and all of it is data:
 *
 *   stack.json    what it is for, the files a project of that kind has, and what to know first
 *   policy.json   the policy "gotreceipts init" writes, letter for letter
 *   README.md     the page: what the policy checks, and what it does not
 *
 * A stack holds no code. A new kind of project is a new folder, and nothing here changes.
 *
 * The folder is read strictly, like the policy file. A stack with a mistake in it is an error
 * for every stack: "init" must not write a policy from a folder it could only half read.
 */

export interface Stack {
  /** The name of its folder. */
  readonly name: string;
  /** One line for the list of stacks. */
  readonly summary: string;
  /**
   * Files a project of this kind has, as paths from its top. A project is recognised when it
   * has all of them. A stack that names none is never recognised, only asked for.
   */
  readonly recognisedBy: readonly string[];
  /** What a user has to know before the first run. One line each, shown after the policy was written. */
  readonly notes: readonly string[];
  /** The text of its policy file. */
  readonly policyText: string;
  /** The file of its page. */
  readonly page: string;
}

export type StacksResult =
  | { readonly ok: true; readonly stacks: readonly Stack[] }
  | { readonly ok: false; readonly errors: readonly string[] };

/** The folder of the stacks that ship with this tool. It sits next to the code, in the source tree and in the package. */
export function stacksFolder(): string {
  return fileURLToPath(new URL('../../stacks', import.meta.url));
}

const STACK_NAME = /^[a-z0-9][a-z0-9-]*$/;
const SETTINGS = ['summary', 'recognisedBy', 'notes'];

/** Reads every stack in a folder, in the order of their names. */
export function readStacks(folder: string): StacksResult {
  if (!existsSync(folder)) {
    return { ok: false, errors: [`the stacks that ship with the tool could not be found (looked in ${folder})`] };
  }
  const names = readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  if (names.length === 0) return { ok: false, errors: [`the folder of the stacks holds no stack (${folder})`] };

  const errors: string[] = [];
  const stacks: Stack[] = [];
  for (const name of names) {
    const stack = readStack(folder, name, (file, problem) => errors.push(`stacks/${name}${file === '' ? '' : `/${file}`}: ${problem}`));
    if (stack !== undefined) stacks.push(stack);
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, stacks };
}

/** Reports one problem of a stack: the file it is in, or '' for the folder itself, and what is wrong. */
type Fail = (file: string, problem: string) => void;

function readStack(folder: string, name: string, fail: Fail): Stack | undefined {
  if (!STACK_NAME.test(name)) {
    fail('', 'the name of a stack must be made of small letters, digits and -');
    return undefined;
  }
  const settings = readSettings(readText(join(folder, name, 'stack.json')), (problem) => fail('stack.json', problem));
  const policyText = readPolicyText(readText(join(folder, name, 'policy.json')), (problem) => fail('policy.json', problem));
  const page = join(folder, name, 'README.md');
  if (!existsSync(page)) fail('README.md', 'is missing');

  if (settings === undefined || policyText === undefined || !existsSync(page)) return undefined;
  return { name, ...settings, policyText, page };
}

/** The text of a file with the line ends of every system made the same, or undefined when the file is not there. */
function readText(path: string): string | undefined {
  return existsSync(path) ? readFileSync(path, 'utf8').replace(/\r\n/g, '\n') : undefined;
}

// --- policy.json ---

function readPolicyText(text: string | undefined, fail: (problem: string) => void): string | undefined {
  if (text === undefined) {
    fail('is missing');
    return undefined;
  }
  const parsed = parsePolicy(text);
  if (!parsed.ok) {
    for (const error of parsed.errors) fail(error);
    return undefined;
  }
  return text;
}

// --- stack.json ---

type Settings = Pick<Stack, 'summary' | 'recognisedBy' | 'notes'>;

function readSettings(text: string | undefined, fail: (problem: string) => void): Settings | undefined {
  if (text === undefined) {
    fail('is missing');
    return undefined;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    fail(`not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
  if (!isObject(raw)) {
    fail('must be a JSON object');
    return undefined;
  }

  let sound = true;
  const wrong = (where: string, problem: string): void => {
    fail(`${where}: ${problem}`);
    sound = false;
  };
  for (const key of Object.keys(raw)) {
    if (!SETTINGS.includes(key)) wrong(key, `unknown setting (allowed: ${SETTINGS.join(', ')})`);
  }

  const summary = raw['summary'];
  if (!isOneLine(summary)) wrong('summary', 'must be one line of text');

  const recognisedBy = raw['recognisedBy'];
  if (!Array.isArray(recognisedBy)) {
    wrong('recognisedBy', 'must be a list of files. An empty list for a stack that is only asked for');
  } else {
    recognisedBy.forEach((entry: unknown, index) => {
      const problem = pathProblem(entry);
      if (problem !== undefined) wrong(`recognisedBy[${index}]`, problem);
    });
  }

  const notes = raw['notes'] ?? [];
  if (!Array.isArray(notes)) {
    wrong('notes', 'must be a list of lines');
  } else {
    notes.forEach((entry: unknown, index) => {
      if (!isOneLine(entry)) wrong(`notes[${index}]`, 'must be one line of text');
    });
  }

  // Each value was checked above. The compiler cannot follow that through the callbacks.
  return sound ? { summary: summary as string, recognisedBy: recognisedBy as string[], notes: notes as string[] } : undefined;
}

function isOneLine(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '' && !/[\r\n]/.test(value);
}

/** What is wrong with a path a stack is recognised by, or undefined when it is a path from the top of a project. */
function pathProblem(entry: unknown): string | undefined {
  if (typeof entry === 'string' && entry.includes('\\')) return 'use forward slashes (/), also on Windows';
  const parts = typeof entry === 'string' ? entry.split('/') : [''];
  if (parts.some((part) => part.trim() === '' || part === '.' || part === '..' || part.includes(':'))) {
    return 'must be a path from the top of the project, such as "turbo.json" or "config/app.json"';
  }
  return undefined;
}

// --- recognising a project ---

/**
 * The stacks that recognise a project. `hasFile` answers whether the project has a file, by its
 * path from the top. It can be none, one or several: the caller decides, and does not guess.
 */
export function recognised(stacks: readonly Stack[], hasFile: (path: string) => boolean): Stack[] {
  return stacks.filter((stack) => stack.recognisedBy.length > 0 && stack.recognisedBy.every(hasFile));
}
