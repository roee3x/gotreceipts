import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The two workflow files that "init --github" writes: the door that judges every pull
 * request, and the audit that looks back after every push.
 *
 * Three choices shape the door, and each was tried in a real repository on GitHub before
 * this was written:
 *
 * - Its trigger is "pull_request_target". GitHub takes a workflow of that kind from the
 *   default branch, never from the pull request. A pull request that edits the file is
 *   still judged by the file of the default branch.
 * - It checks out nothing of the pull request and runs nothing of it. The commit is
 *   downloaded and read, as data. A workflow of this kind runs with the rights of the
 *   repository, so code of a stranger must never run in it.
 * - The tool comes from npm at one fixed version: the version that writes the file. The door
 *   then does not change by itself, and it does not depend on what the repository holds.
 *
 * The door holds nothing of the policy: it asks "verify", and "verify" reads the policy from
 * the target branch. So a change of the policy never asks for a change of the door.
 *
 * The audit holds one thing of it: the names of the branches it runs for. Those are the
 * branches the policy names exactly, like "main". A pattern of the policy, like "*" or
 * "version/*", is written into the file as a comment, switched off. The reason was seen in
 * the trial: the audit is stricter than the push hook about a branch that is new. The hook
 * has nothing to compare a new branch with, and the audit compares with the commit before.
 * So on a branch that people push to themselves, the first push that changes a protected
 * file would show red in the audit, on a push that the hook let through. A check that is
 * red for no fault teaches people to look away from it.
 *
 * Nothing here is ever overwritten. A file that is there is the user's, whatever is in it.
 */

/** Where the door is written, from the top of the repository. */
export const DOOR_FILE = '.github/workflows/gotreceipts-door.yml';
/** Where the audit is written, from the top of the repository. */
export const AUDIT_FILE = '.github/workflows/gotreceipts-audit.yml';

/** The name of the door's check. It is what GitHub is told to require. */
export const DOOR_CHECK = 'GotReceipts door';
const AUDIT_CHECK = 'GotReceipts audit';

// The actions, each named by the id of one commit: a name like "v7" can be moved to other
// code by whoever owns the action, and a commit id cannot.
const CHECKOUT = 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1';
const SETUP_NODE = 'actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0';

const WRITTEN_BY = '# Written by "gotreceipts init --github". It is yours now: read it, and change it when you need to.';

/** The steps that both files start with, after their checkout: Node, and the tool at one version. */
function toolSteps(version: string, otherFile: string): string[] {
  return [
    '      - name: Set up Node',
    `        uses: ${SETUP_NODE}`,
    '        with:',
    '          node-version: 24',
    '',
    '      # One fixed version, so that this file does not change what it does by itself. To move',
    `      # to a newer one, change the number here and in ${otherFile}.`,
    '      - name: Install the tool, at one fixed version',
    `        run: npm install --global --ignore-scripts gotreceipts@${version}`,
  ];
}

/** The text of the door, for one version of the tool. */
export function doorText(version: string): string {
  return [
    `name: ${DOOR_CHECK}`,
    '',
    WRITTEN_BY,
    '#',
    '# It asks one question about every pull request: does its commit have what the target branch',
    '# asks for? That is a record of the gate at the level of that branch, and a signed approval',
    '# where the policy asks for one.',
    '#',
    '# The trigger is "pull_request_target". GitHub takes a workflow of that kind from the default',
    '# branch, never from the pull request. So a pull request cannot change the door that judges',
    '# it. For the same reason this file does nothing until it is on the default branch.',
    '#',
    '# Nothing of the pull request is checked out, and nothing of it is run. Its commit is',
    '# downloaded and read, as data. Keep it that way: a step that runs the code of a pull',
    '# request here would run it with the rights of this repository.',
    '#',
    '# GitHub has to be told three things before this door counts. "gotreceipts init --github"',
    '# printed them, and the README of the tool has the commands, in "On the remote\'s side".',
    '#',
    '# "edited" is in the list because the target branch of a pull request can be changed after',
    '# it was opened, and the answer of the door depends on the target.',
    'on:',
    '  pull_request_target:',
    '    types: [opened, synchronize, reopened, edited]',
    '',
    '# The workflow can read the code and nothing else.',
    'permissions:',
    '  contents: read',
    '',
    '# A newer run for the same pull request stops the older one.',
    'concurrency:',
    '  group: gotreceipts-door-${{ github.event.pull_request.number }}',
    '  cancel-in-progress: true',
    '',
    'jobs:',
    '  door:',
    `    name: ${DOOR_CHECK}`,
    '    runs-on: ubuntu-latest',
    '    timeout-minutes: 10',
    '    steps:',
    '      # The default branch, with the whole history and every branch: the door reads the',
    '      # policy from the target branch, and compares the commit with it.',
    '      # The checkout keeps its sign-in for this job, so that the next steps can also ask a',
    '      # private repository. That sign-in can only read: see "permissions" above.',
    '      - name: Check out the default branch, with its history',
    `        uses: ${CHECKOUT}`,
    '        with:',
    '          fetch-depth: 0',
    '',
    ...toolSteps(version, 'the audit'),
    '',
    '      # The values come in through the environment, and are never written into the command',
    '      # itself: a branch name is text that someone else chose.',
    '      - name: Download the commit of the pull request, as data',
    '        env:',
    '          PR_NUMBER: ${{ github.event.pull_request.number }}',
    '        run: git fetch --no-tags origin "refs/pull/${PR_NUMBER}/head"',
    '',
    '      - name: Fetch the records and approvals of the commit',
    '        env:',
    '          HEAD_SHA: ${{ github.event.pull_request.head.sha }}',
    '        run: gotreceipts fetch "$HEAD_SHA"',
    '',
    '      - name: Ask the door',
    '        env:',
    '          HEAD_SHA: ${{ github.event.pull_request.head.sha }}',
    '          BASE_REF: ${{ github.event.pull_request.base.ref }}',
    '        run: gotreceipts verify "$HEAD_SHA" --for "$BASE_REF"',
    '',
  ].join('\n');
}

/** The branches of a policy, sorted by what the audit file does with each. */
export interface AuditBranches {
  /** Named exactly in the policy. The audit runs after a push to each of them. */
  readonly named: readonly string[];
  /** The patterns of the policy, in GitHub's spelling. They are written as comments, switched off. */
  readonly patterns: readonly string[];
  /** Names and patterns with a character that GitHub may read in its own way. They are not written at all. */
  readonly leftOut: readonly string[];
}

/** What a name may be made of to be written into the file as it is: nothing that GitHub reads as part of a pattern. */
const PLAIN = /^[A-Za-z0-9._/-]+$/;

/**
 * Sorts the branches of the tiers of a policy. In the policy "*" stands for any text, a
 * slash included. GitHub writes that as "**": its single "*" stops at a slash.
 */
export function auditBranches(tiers: readonly { readonly branch: string }[]): AuditBranches {
  const named: string[] = [];
  const patterns = new Set<string>();
  const leftOut: string[] = [];
  for (const { branch } of tiers) {
    const literals = branch.split('*').filter((part) => part !== '');
    if (!literals.every((part) => PLAIN.test(part))) leftOut.push(branch);
    else if (branch.includes('*')) patterns.add(branch.replace(/\*+/g, '**'));
    else named.push(branch);
  }
  return { named, patterns: [...patterns], leftOut };
}

/** The lines of the audit file that say which branches it runs for. */
function branchLines({ named, patterns }: AuditBranches): string[] {
  const switchedOff =
    patterns.length === 0
      ? []
      : [
          '      # The policy also sets a level for the patterns below. They are switched off, because',
          '      # the audit is stricter than the push hook about a branch that is new: its first push',
          '      # shows red here when it changes a protected file. Take the "#" away where branches',
          '      # only take merges, like version branches.',
          ...patterns.map((pattern) => `      # - '${pattern}'`),
        ];
  return [...named.map((name) => `      - '${name}'`), ...switchedOff];
}

/** The text of the audit, for one version of the tool and the branches of one policy. */
export function auditText(version: string, branches: AuditBranches): string {
  return [
    `name: ${AUDIT_CHECK}`,
    '',
    WRITTEN_BY,
    '#',
    '# Runs after a push to a guarded branch. It asks, afterwards, what the doors ask before: did',
    '# the commit that entered have its record, and its signed approval where the policy asked',
    '# for one?',
    '#',
    '# It stops nothing, because the push has already happened. An entry that went around the',
    '# tool, for example a merge on GitHub where no rule asks for the door, turns this run red.',
    '#',
    '# The audit knows a merge commit and a push, and nothing else. A squash or rebase merge makes',
    '# new commits that do not name the commit that was tested. So it shows here as a push',
    '# without a record, also when "gotreceipts merge" made it.',
    '#',
    '# The branches below are the ones the policy named exactly when this file was written. When',
    '# the policy gets another guarded branch, add a line for it here.',
    'on:',
    '  push:',
    '    branches:',
    ...branchLines(branches),
    '',
    '# The workflow can read the code and nothing else.',
    'permissions:',
    '  contents: read',
    '',
    '# No "concurrency" here, on purpose: every push keeps its own run, so no entry is skipped.',
    '',
    'jobs:',
    '  audit:',
    `    name: ${AUDIT_CHECK}`,
    '    runs-on: ubuntu-latest',
    '    timeout-minutes: 10',
    '    steps:',
    '      # The whole history, because the audit looks at the commits that came in. Nothing of',
    '      # the code is run: the audit reads commits, records and approvals.',
    '      - name: Check out the code, with its history',
    `        uses: ${CHECKOUT}`,
    '        with:',
    '          fetch-depth: 0',
    '',
    ...toolSteps(version, 'the door'),
    '',
    '      # "before" is the commit the branch pointed to before this push. The audit judges the',
    '      # move from there to here, by the policy the branch held before.',
    '      - name: Audit what entered the branch',
    '        env:',
    '          BRANCH: ${{ github.ref_name }}',
    '          BEFORE: ${{ github.event.before }}',
    '        run: gotreceipts audit "$BRANCH" --since "$BEFORE"',
    '',
  ].join('\n');
}

/**
 * What happened to one of the two files. "written": it is new. "there": it was there, and was
 * left alone. "no branch": the audit was not written, because the policy names no branch for it.
 */
export interface FileOutcome {
  readonly path: string;
  readonly is: 'written' | 'there' | 'no branch';
}

/**
 * Writes the two files into a repository, each only when it is not there yet. The answer says
 * for each of them what happened, in the order door, audit.
 */
export function writeGithubFiles(root: string, version: string, branches: AuditBranches): FileOutcome[] {
  const files = [
    { path: DOOR_FILE, text: doorText(version) },
    // With no branch to run for, the audit would be a file that GitHub cannot read.
    { path: AUDIT_FILE, text: branches.named.length === 0 ? undefined : auditText(version, branches) },
  ];
  return files.map(({ path, text }): FileOutcome => {
    const full = join(root, path);
    if (existsSync(full)) return { path, is: 'there' };
    if (text === undefined) return { path, is: 'no branch' };
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
    return { path, is: 'written' };
  });
}

/** What is said under an audit that was not written, because the policy names no branch for it. */
export const NO_BRANCH_FOR_THE_AUDIT = [
  '  The audit is written for the branches the policy names exactly, like "main", and this policy',
  '  names none: it sets every level by a pattern. Give the branch that takes your merges a tier',
  '  of its own in the policy, and run this again.',
];

/** The lines that say which branches the audit that was just written runs for, and which it leaves out. */
function branchNotes({ named, patterns, leftOut }: AuditBranches): string[] {
  return [
    `The audit runs after a push to: ${named.join(', ')}.`,
    ...(patterns.length === 0
      ? []
      : [
          `The patterns of the policy are in the file as comments, switched off: ${patterns.map((pattern) => `'${pattern}'`).join(', ')}.`,
          '  On a branch that people push to themselves, the first push of a new branch that changes a',
          '  protected file would show red there. Take the "#" away where branches only take merges.',
        ]),
    ...(leftOut.length === 0
      ? []
      : [
          `Not in the file, because of a character that GitHub may read in its own way: ${leftOut.map((branch) => `"${branch}"`).join(', ')}.`,
          '  Add a line for it by hand, in the way GitHub writes it.',
        ]),
  ];
}

/** The README that ships with the tool. It sits next to the code, in the source tree and in the package. */
function readmeFile(): string {
  return fileURLToPath(new URL('../../README.md', import.meta.url));
}

/** The short name of a file, as the lines below show it. */
function shortName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

/**
 * What a user has to know once the files are written: what each does, and the three things
 * GitHub has to be told before the door counts. The files alone stop nothing, and a user who
 * is not told so would believe they are guarded.
 *
 * `auditBranchesWritten` are the branches of the audit that this run wrote. It is undefined
 * when this run wrote no audit: then there is nothing to say about its branches.
 */
export function githubNotes(version: string, auditBranchesWritten: AuditBranches | undefined): string[] {
  const door = shortName(DOOR_FILE);
  const audit = shortName(AUDIT_FILE);
  const width = Math.max(door.length, audit.length);
  const under = ' '.repeat(width + 4);
  return [
    'What the two files do:',
    `  ${door.padEnd(width)}  Asks about every pull request: does its commit have its record, and its`,
    `${under}signed approval where the policy asks for one? GitHub takes this file from`,
    `${under}the default branch, never from the pull request. So a pull request cannot`,
    `${under}change the door that judges it. It runs nothing of the pull request.`,
    `  ${audit.padEnd(width)}  Runs after a push to a guarded branch, and says whether what entered had`,
    `${under}what the policy asked for. It stops nothing. It knows a merge commit and a`,
    `${under}push: a squash or rebase merge shows there as a push without a record, also`,
    `${under}when "gotreceipts merge" made it.`,
    `Both install gotreceipts ${version} from npm. To move to a newer version, change that number in both.`,
    ...(auditBranchesWritten === undefined ? [] : branchNotes(auditBranchesWritten)),
    '',
    'Commit them. In a policy that protects .github/workflows, that commit needs a signed approval,',
    'like every change to a protected file.',
    '',
    'The door does nothing until its file is on the default branch, and until GitHub is told three',
    'things. An owner of the repository sets each of them once:',
    '  1. Allow the door to run. In a public repository, GitHub blocks a workflow of the kind',
    '     "pull_request_target" until an owner allows it. It can be allowed for this one file.',
    '     Until then the door does not start, and a pull request shows no check of it at all.',
    '  2. Require the door. In the rules of each guarded branch: changes come in through a pull',
    `     request, and the check "${DOOR_CHECK}" has to pass. Without that rule the door is a red`,
    '     mark, and the merge button still works.',
    '  3. Forbid deleting your guarded branches on the host, and forced pushes to them. A guarded',
    '     branch that is deleted and pushed again counts as new, and brings its own rules.',
    '',
    'How to set each of them, with the commands: the part "On the remote\'s side" of',
    `  ${readmeFile()}`,
  ];
}
