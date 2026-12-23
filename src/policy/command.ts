import { EXIT, type ExitCode } from '../exit-codes.ts';
import { repoRoot, shortId } from '../git.ts';
import type { Io } from '../main.ts';
import { readOptions } from '../options.ts';
import { knownTarget, policyInCommit } from './committed.ts';
import { policyId } from './hash.ts';
import { loadPolicy } from './load.ts';
import { alwaysProtected, checksForLevel, GIT_ATTRIBUTES_FILE, POLICY_FILE_NAME, protectedPatterns, type Policy } from './policy.ts';

export const POLICY_USAGE = [
  'Usage: gotreceipts policy [options]',
  '',
  'Reads a policy, checks it, and shows what the gate will do.',
  '',
  'Which policy:',
  '  (no option)     gotreceipts.json in the folder, as it is now. This is how a policy is tried',
  '                  out while it is being written',
  '  --for <branch>  The policy that is already on this branch, as this clone last saw it.',
  '                  A commit that wants to enter the branch is judged by this one',
  '  --file <file>   This policy file',
  '',
  'Options:',
  '  -h, --help      Show this help',
  '',
  'Exit codes: 0 = the policy is valid, 2 = it is missing or has errors.',
].join('\n');

/** The longest of some names, so that what follows them can be lined up. */
function widthOf(names: readonly string[]): number {
  return Math.max(...names.map((name) => name.length));
}

function levelLines(policy: Policy): string[] {
  const width = widthOf(policy.levels.map((level) => level.name));
  return [
    'Levels (each level also runs every check of the levels above it in this list)',
    ...policy.levels.map((level) => {
      const checks = checksForLevel(policy, level.name) ?? [];
      return `  ${level.name.padEnd(width)}  ${checks.length} checks: ${checks.map((check) => check.name).join(', ')}`;
    }),
  ];
}

/** The pattern that fits every branch. */
const EVERY_BRANCH = '*';

/**
 * A note for the tiers that stand below a bare "*". The first tier that fits a branch decides,
 * and "*" fits every branch, so a tier after it is never asked. It is a note and not an error:
 * an error would make a policy that is already on a branch invalid.
 */
function neverUsedNote(policy: Policy): string[] {
  const catchAll = policy.tiers.findIndex((tier) => tier.branch === EVERY_BRANCH);
  const below = catchAll === -1 ? [] : policy.tiers.slice(catchAll + 1).map((tier) => `"${tier.branch}"`);
  if (below.length === 0) return [];
  const [names, verb, they] =
    below.length === 1 ? [below[0], 'is', 'It stands'] : [`${below.slice(0, -1).join(', ')} and ${below.at(-1)}`, 'are', 'They stand'];
  return [
    `  Note: ${names} ${verb} never used. ${they} below "${EVERY_BRANCH}", which fits every branch,`,
    `  and the first line that fits a branch decides. Move "${EVERY_BRANCH}" to the end.`,
  ];
}

function branchLines(policy: Policy): string[] {
  const width = widthOf(policy.tiers.map((tier) => tier.branch));
  return [
    'Branches (the level a commit needs before it may enter the branch)',
    ...policy.tiers.map((tier) => `  ${tier.branch.padEnd(width)}  ${tier.level}${tier.needsApproval === true ? ', and a signed approval' : ''}`),
    ...neverUsedNote(policy),
  ];
}

/** Where the checks run, when the policy says that they run in a Docker image. Nothing otherwise: then it is the machine. */
function imageLines(policy: Policy): string[] {
  const { docker } = policy;
  if (docker === undefined) return [];
  const onTheMachine = policy.levels.flatMap((level) => level.checks.filter((check) => check.where === 'machine').map((check) => check.name));
  return [
    'Where the checks run',
    `  inside a Docker image, which the gate builds from the commit under test: ${docker.file}`,
    `  the build may take ${docker.buildTimeoutMinutes} minutes`,
    ...(onTheMachine.length === 0 ? [] : [`  on the machine itself, as the policy says for them: ${onTheMachine.join(', ')}`]),
  ];
}

function protectedLines(policy: Policy): string[] {
  const always = alwaysProtected(policy);
  const why = (pattern: string): string => {
    if (pattern === POLICY_FILE_NAME) return '   (always, listed or not)';
    if (!always.includes(pattern)) return '';
    return pattern.endsWith(GIT_ATTRIBUTES_FILE)
      ? '   (always: it can keep files of the commit out of the image)'
      : '   (always: it decides what is in the image the checks run in)';
  };
  return [
    'Protected files (a change to one of these is a change to the gate itself)',
    ...protectedPatterns(policy).map((pattern) => `  ${pattern}${why(pattern)}`),
  ];
}

function approvalLines(policy: Policy): string[] {
  if (policy.approval === undefined) {
    return [
      'Approval: NOT LOCKED. The policy lists no signer, so nothing asks for a signature:',
      '  a change to a protected file, the policy file included, gets in like any other change.',
      '  To list a signer: gotreceipts signer <name>',
    ];
  }
  return [
    'Approval (a signature that only an owner can make)',
    `  signers: ${policy.approval.signers.map((signer) => signer.name).join(', ')}`,
    '  asked for: a change to a protected file, on every branch with a level',
    ...policy.tiers.filter((tier) => tier.needsApproval === true).map((tier) => `  asked for: every commit that enters ${tier.branch}`),
    `  an approval counts for ${policy.approval.maxAgeHours} hours, for one commit and one branch`,
  ];
}

function closingLines(policy: Policy): string[] {
  return [
    `A record counts for ${policy.record.maxAgeHours} hours.`,
    policy.travel === true
      ? 'Records and approvals travel: a push, "approve" and "merge" send them to the remote, and "merge" asks the remote for them. On a public repository they are public.'
      : 'Records and approvals stay in this clone, unless someone runs "gotreceipts send".',
  ];
}

/**
 * Shows what the gate will do under a policy: one block per section, with an empty line between them.
 * "init" shows the policy it wrote the same way.
 */
export function showPolicy(io: Io, policy: Policy): void {
  const blocks = [
    [`Policy id: ${policyId(policy)}`],
    levelLines(policy),
    imageLines(policy),
    branchLines(policy),
    protectedLines(policy),
    approvalLines(policy),
    closingLines(policy),
  ].filter((block) => block.length > 0);
  for (const [index, block] of blocks.entries()) {
    if (index > 0) io.out('');
    for (const line of block) io.out(line);
  }
}

export async function policyCommand(args: readonly string[], io: Io): Promise<ExitCode> {
  const start = readOptions({ command: 'policy', usage: POLICY_USAGE, values: ['file', 'for'] }, args, io);
  if (start.done) return start.code;
  const { options, cannotRun } = start;

  if (options.file !== undefined && options.for !== undefined) return cannotRun('give --file or --for, not both');

  // The policy that is already on a branch: the one a commit entering it is judged by.
  if (options.for !== undefined) {
    const root = repoRoot(process.cwd());
    if (root === undefined) return cannotRun('this folder is not inside a git repository');
    const target = knownTarget(root, options.for);
    if (target.commit === undefined) return cannotRun(`this clone knows no branch "${options.for}"`);
    const committed = policyInCommit(root, target.commit);
    if (committed.kind === 'none') return cannotRun(`${target.shown} holds no policy file (${POLICY_FILE_NAME})`);
    if (committed.kind === 'invalid') {
      return cannotRun(...committed.errors.map((error) => `the policy on ${target.shown} is not valid: ${POLICY_FILE_NAME}: ${error}`));
    }
    io.out(`The policy on ${target.shown}, at commit ${shortId(target.commit)}, is valid.`);
    io.out(`A commit that wants to enter "${options.for}" is judged by it.`);
    showPolicy(io, committed.policy);
    return EXIT.PASS;
  }

  // The policy file in the folder, or the one that was named.
  const loaded = loadPolicy(process.cwd(), options.file);
  if (!loaded.ok) return cannotRun(...loaded.errors);

  io.out('The policy is valid.');
  showPolicy(io, loaded.policy);
  return EXIT.PASS;
}
