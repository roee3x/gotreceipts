import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { EXIT, type ExitCode } from '../exit-codes.ts';
import { repoRoot } from '../git.ts';
import type { Io } from '../main.ts';
import { readOptions } from '../options.ts';
import { showPolicy } from '../policy/command.ts';
import { parsePolicy } from '../policy/parse.ts';
import { POLICY_FILE_NAME } from '../policy/policy.ts';
import { readStacks, recognised, stacksFolder, type Stack } from './stacks.ts';

/**
 * "init": writes the first policy file of a project, from one of the stacks.
 *
 * It decides one thing, which stack, and it never guesses. A stack that was asked for is
 * used. Otherwise the project is looked at, and a stack is used only when it is the one stack
 * that recognises the project. The policy is then written as it ships, letter for letter.
 *
 * It never overwrites. A policy that is already there is the user's, whatever is in it.
 */

export const INIT_USAGE = [
  'Usage: gotreceipts init [options]',
  '',
  `Writes the first policy file, ${POLICY_FILE_NAME}, at the top of this repository.`,
  'The policy comes from a stack: a ready-made policy for one kind of project.',
  '',
  'Which stack:',
  '  (no option)     The project is looked at. When exactly one stack recognises it, that one',
  '                  is used. When none does, or more than one, nothing is written and the',
  '                  stacks are listed: "init" does not guess',
  '  --stack <name>  This stack',
  '',
  'Options:',
  '  --list          List the stacks and what each is recognised by. Writes nothing',
  '  -h, --help      Show this help',
  '',
  'A policy file that is already there is never overwritten.',
  'The policy that is written lists no signer. Until a key is added to it, nothing asks for a',
  'signature.',
  '',
  'Exit codes: 0 = the policy file was written, or the list was shown, 1 = nothing was written, 2 = the command could not run.',
].join('\n');

/** The list of stacks: each with its summary, and under it what it is recognised by. */
function listLines(stacks: readonly Stack[]): string[] {
  const width = Math.max(...stacks.map((stack) => stack.name.length));
  const under = ' '.repeat(width + 4);
  return [
    'The stacks (a stack is a ready-made policy for one kind of project):',
    ...stacks.flatMap((stack) => [
      `  ${stack.name.padEnd(width)}  ${stack.summary}`,
      stack.recognisedBy.length === 0
        ? `${under}recognised by: nothing. It is only used when asked for`
        : `${under}recognised by: ${stack.recognisedBy.join(', ')}`,
    ]),
  ];
}

/** The stack to use, with the words for why. No stack when there is not exactly one, with the words for that. */
interface Choice {
  readonly chosen: Stack | undefined;
  readonly why: string;
}

function choose(stacks: readonly Stack[], asked: Stack | undefined, root: string): Choice {
  if (asked !== undefined) return { chosen: asked, why: `the stack "${asked.name}", as asked.` };

  const found = recognised(stacks, (file) => existsSync(join(root, file)));
  const [only, ...more] = found;
  if (only === undefined) return { chosen: undefined, why: 'no stack recognises this project.' };
  if (more.length > 0) {
    return { chosen: undefined, why: `more than one stack recognises this project: ${found.map((stack) => stack.name).join(', ')}.` };
  }
  return { chosen: only, why: `this is a ${only.name} project (it has ${only.recognisedBy.join(' and ')}).` };
}

export async function initCommand(args: readonly string[], io: Io): Promise<ExitCode> {
  const start = readOptions({ command: 'init', usage: INIT_USAGE, values: ['stack'], switches: ['list'] }, args, io);
  if (start.done) return start.code;
  const { options, cannotRun } = start;

  if (options.list === true && options.stack !== undefined) return cannotRun('give --list or --stack, not both');

  const shipped = readStacks(stacksFolder());
  if (!shipped.ok) return cannotRun(...shipped.errors);
  const { stacks } = shipped;

  if (options.list === true) {
    for (const line of listLines(stacks)) io.out(line);
    return EXIT.PASS;
  }

  const asked = stacks.find((stack) => stack.name === options.stack);
  if (options.stack !== undefined && asked === undefined) {
    return cannotRun(`there is no stack "${options.stack}". The stacks: ${stacks.map((stack) => stack.name).join(', ')}`);
  }

  const root = repoRoot(process.cwd());
  if (root === undefined) return cannotRun('this folder is not inside a git repository. Make it one first: git init');

  const path = join(root, POLICY_FILE_NAME);
  if (existsSync(path)) {
    io.out(`gotreceipts init: REFUSED: ${POLICY_FILE_NAME} is already there, and "init" never overwrites a policy.`);
    io.out('To see what it says: gotreceipts policy');
    io.out('Nothing was written.');
    return EXIT.REFUSED;
  }

  const { chosen, why } = choose(stacks, asked, root);
  io.out(`gotreceipts init: ${why}`);
  if (chosen === undefined) {
    io.out('"init" does not guess. Say which one: gotreceipts init --stack <name>');
    io.out('');
    for (const line of listLines(stacks)) io.out(line);
    io.out('');
    io.out('Nothing was written.');
    return EXIT.REFUSED;
  }

  // The stacks were read strictly, so this policy is known to be valid.
  const parsed = parsePolicy(chosen.policyText);
  if (!parsed.ok) return cannotRun(...parsed.errors);

  writeFileSync(path, chosen.policyText);
  io.out(`Written: ${POLICY_FILE_NAME}`);
  io.out('');
  showPolicy(io, parsed.policy);
  io.out('');
  io.out('What this policy checks, and what it does not:');
  io.out(`  ${chosen.page}`);
  if (chosen.notes.length > 0) {
    io.out('');
    io.out('Before the first run:');
    for (const note of chosen.notes) io.out(`  ${note}`);
  }
  io.out('');
  io.out('Next:');
  io.out(`  1. Make ${POLICY_FILE_NAME} fit the project, then commit it. "gotreceipts policy" shows what the gate will do.`);
  io.out('  2. gotreceipts install   puts the hooks into this clone');
  io.out('  3. gotreceipts gate      runs the checks and writes the record');
  return EXIT.PASS;
}
