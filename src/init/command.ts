import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { EXIT, type ExitCode } from '../exit-codes.ts';
import { repoRoot } from '../git.ts';
import type { Io } from '../main.ts';
import { readOptions } from '../options.ts';
import { showPolicy } from '../policy/command.ts';
import { loadPolicy } from '../policy/load.ts';
import { parsePolicy } from '../policy/parse.ts';
import { DEFAULT_DOCKER_FILE, POLICY_FILE_NAME, type Policy } from '../policy/policy.ts';
import { readVersion } from '../version.ts';
import { AUDIT_FILE, auditBranches, DOOR_FILE, githubNotes, NO_BRANCH_FOR_THE_AUDIT, writeGithubFiles } from './github.ts';
import { readStacks, recognised, stacksFolder, type Stack } from './stacks.ts';

/**
 * "init": writes the first policy file of a project, from one of the stacks.
 *
 * It decides one thing, which stack, and it never guesses. A stack that was asked for is
 * used. Otherwise the project is looked at, and a stack is used only when it is the one stack
 * that recognises the project. The policy is then written as it ships, letter for letter.
 *
 * With --docker, one section is added to that text, and nothing else in it changes: the stack
 * says which checks run, the section says that they run inside the project's Docker image.
 *
 * With --github, two workflow files are written as well: see github.ts. A project that has
 * its policy already gets the two files alone.
 *
 * It never overwrites. A file that is already there is the user's, whatever is in it.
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
  '  --docker        The checks run inside the Docker image of the project: the one that the',
  `                  ${DEFAULT_DOCKER_FILE} at its top builds. The policy of the stack gets one more`,
  '                  section, "docker", and the gate then builds the image from each commit',
  '  --github        Also write two workflow files for GitHub:',
  `                    ${DOOR_FILE}   judges every pull request. GitHub`,
  '                      takes it from the default branch, so a pull request cannot change it',
  `                    ${AUDIT_FILE}  looks back after a push to a`,
  '                      branch the policy names exactly',
  '                  The command then says what GitHub has to be told before the door counts.',
  '                  In a project that has its policy file already, only these two are written',
  '  --list          List the stacks and what each is recognised by. Writes nothing',
  '  -h, --help      Show this help',
  '',
  'A file that is already there is never overwritten: not the policy, and not a workflow file.',
  'The policy that is written lists no signer. Until a key is added to it, nothing asks for a',
  'signature. "gotreceipts signer <name>" adds one.',
  '',
  'Exit codes: 0 = a file was written, or the list was shown, 1 = nothing was written, 2 = the command could not run.',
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

/** What a user has to know before the first run when the checks run in an image. Shown after the notes of the stack. */
const DOCKER_NOTES = [
  'Because of --docker, the checks run inside the image. A tool that a check starts has to be in the image, not on this machine.',
  'Docker has to be running when the gate runs. "gotreceipts doctor" says whether it answers.',
  `${DEFAULT_DOCKER_FILE}, .dockerignore and every .gitattributes file are protected files from now on, like the policy file: they decide what the checks run in.`,
  'A check for known security problems stays a check of the policy. As a step of the image build, Docker would run it once and then keep the result.',
];

/**
 * The text of a policy with the "docker" section added, in front of its tiers. Everything
 * else stays as it ships, letter for letter. Undefined when the text has no tiers to put it
 * in front of.
 */
export function withDockerSection(policyText: string): string | undefined {
  const at = policyText.search(/^ {2}"tiers":/m);
  if (at === -1) return undefined;
  return `${policyText.slice(0, at)}  "docker": { "file": "${DEFAULT_DOCKER_FILE}" },\n${policyText.slice(at)}`;
}

/**
 * Writes the two workflow files for GitHub, and says what happened to each. `alreadyWrote`
 * says whether this run wrote the policy file before: when it did not, and both files are
 * there too, the run wrote nothing at all, and that is a refusal like every "nothing was
 * written" of this command.
 */
function writeForGithub(root: string, io: Io, policy: Pick<Policy, 'tiers'>, alreadyWrote: boolean): ExitCode {
  const version = readVersion();
  const branches = auditBranches(policy.tiers);
  const outcomes = writeGithubFiles(root, version, branches);
  for (const { path, is } of outcomes) {
    if (is === 'written') io.out(`Written: ${path}`);
    if (is === 'there') io.out(`Already there, and left as it is: ${path}`);
    if (is === 'no branch') {
      io.out(`Not written: ${path}`);
      for (const line of NO_BRANCH_FOR_THE_AUDIT) io.out(line);
    }
  }
  if (outcomes.some(({ is }) => is === 'there')) {
    io.out('"init" never overwrites a file. To get a file as this version of the tool writes it, delete it and run this again.');
  }

  const wrote = outcomes.filter(({ is }) => is === 'written');
  if (wrote.length > 0) {
    const auditWritten = wrote.some(({ path }) => path === AUDIT_FILE);
    io.out('');
    for (const line of githubNotes(version, auditWritten ? branches : undefined)) io.out(line);
    return EXIT.PASS;
  }
  if (alreadyWrote) return EXIT.PASS;
  io.out('Nothing was written.');
  return EXIT.REFUSED;
}

export async function initCommand(args: readonly string[], io: Io): Promise<ExitCode> {
  const start = readOptions({ command: 'init', usage: INIT_USAGE, values: ['stack'], switches: ['list', 'docker', 'github'] }, args, io);
  if (start.done) return start.code;
  const { options, cannotRun } = start;

  if (options.list === true && options.stack !== undefined) return cannotRun('give --list or --stack, not both');
  if (options.list === true && options.docker === true) return cannotRun('give --list or --docker, not both');
  if (options.list === true && options.github === true) return cannotRun('give --list or --github, not both');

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
  if (existsSync(path) && options.github === true) {
    // A project that has its policy gets the two files alone. The audit is written for the
    // branches that policy names, so it has to be one the tool can read.
    const own = loadPolicy(root);
    if (!own.ok) return cannotRun(...own.errors, 'the audit is written for the branches the policy names, so the policy has to be right first');
    io.out(`gotreceipts init: ${POLICY_FILE_NAME} is already there, and is left as it is.`);
    return writeForGithub(root, io, own.policy, false);
  }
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

  // With --docker, the policy of the stack gets one more section: the checks run in the image
  // that the project's Dockerfile builds. The stack says what runs, this section says where.
  let policyText = chosen.policyText;
  if (options.docker === true) {
    if (!existsSync(join(root, DEFAULT_DOCKER_FILE))) {
      io.out(`gotreceipts init: REFUSED: --docker is for a project with a ${DEFAULT_DOCKER_FILE} at its top, and this one has none.`);
      io.out('The gate builds the image the checks run in from that file. Write it first, or leave --docker out.');
      io.out('Nothing was written.');
      return EXIT.REFUSED;
    }
    const withSection = withDockerSection(policyText);
    if (withSection === undefined) return cannotRun(`the policy of the stack "${chosen.name}" has no place for a "docker" section`);
    policyText = withSection;
  }

  // The stacks were read strictly, so this policy is known to be valid.
  const parsed = parsePolicy(policyText);
  if (!parsed.ok) return cannotRun(...parsed.errors);

  writeFileSync(path, policyText);
  io.out(`Written: ${POLICY_FILE_NAME}`);
  io.out('');
  showPolicy(io, parsed.policy);
  io.out('');
  io.out('What this policy checks, and what it does not:');
  io.out(`  ${chosen.page}`);
  const notes = options.docker === true ? [...chosen.notes, ...DOCKER_NOTES] : chosen.notes;
  if (notes.length > 0) {
    io.out('');
    io.out('Before the first run:');
    for (const note of notes) io.out(`  ${note}`);
  }
  io.out('');
  io.out('Next:');
  io.out(`  1. Make ${POLICY_FILE_NAME} fit the project, then commit it. "gotreceipts policy" shows what the gate will do.`);
  io.out('  2. gotreceipts install   puts the hooks into this clone');
  io.out('  3. gotreceipts gate      runs the checks and writes the record');
  if (options.github !== true) return EXIT.PASS;

  io.out('');
  return writeForGithub(root, io, parsed.policy, true);
}
