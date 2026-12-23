/**
 * The policy: what the gate runs, which branch needs which level, which files are part of the
 * gate itself, and who may approve. It lives in gotreceipts.json at the top of the repository.
 */

/** A number the output must show, for example the count of tests that ran. */
export interface ExpectCount {
  /** A regular expression whose first group captures the number. */
  readonly pattern: string;
  /** The smallest number that passes. */
  readonly atLeast: number;
}

/** What a check's output must show, on top of exit code 0. */
export interface Expect {
  /** A regular expression the output must contain, for example a verdict line. */
  readonly output?: string;
  readonly count?: ExpectCount;
}

/** One command the gate runs. */
export interface Check {
  readonly name: string;
  /** The command line, run through the system shell. */
  readonly run: string;
  /** A check that runs longer than this fails. */
  readonly timeoutMinutes: number;
  readonly expect: Expect;
  /**
   * Set when the check runs on the machine itself although the policy has a "docker" section.
   * Left out otherwise, so that writing the usual place changes nothing.
   */
  readonly where?: 'machine';
}

/** The image the checks run in: which file builds it, and how long the build may take. */
export interface DockerSettings {
  /** The Dockerfile, as a path from the top of the repository. */
  readonly file: string;
  /** A build that runs longer than this fails. */
  readonly buildTimeoutMinutes: number;
}

/**
 * A gate level. Levels are ordered, and each level includes every check of the levels before it.
 * `checks` holds only the checks this level adds.
 */
export interface Level {
  readonly name: string;
  readonly checks: readonly Check[];
}

/** A branch pattern and the level a commit needs before it may enter that branch. */
export interface Tier {
  /** A branch name. `*` stands for any run of characters. */
  readonly branch: string;
  readonly level: string;
  /**
   * Set when every commit that enters the branch needs a signed approval, on top of its record.
   * Left out otherwise, so that writing "false" changes nothing.
   */
  readonly needsApproval?: true;
}

/** Someone whose signature counts as an approval. */
export interface Signer {
  readonly name: string;
  /** The public half of an SSH key: its type and its body, without the comment at the end. */
  readonly key: string;
}

export interface Policy {
  readonly schema: 1;
  readonly levels: readonly Level[];
  readonly tiers: readonly Tier[];
  readonly record: {
    /** A record older than this no longer counts. */
    readonly maxAgeHours: number;
  };
  /**
   * Files that are part of the gate itself, as paths from the top of the repository.
   * `*` stands for any run of characters, and a folder stands for everything in it.
   * The policy file is always protected, whether it is listed or not.
   * Left out when the policy lists none, so that writing an empty list changes nothing.
   */
  readonly protected?: readonly string[];
  /**
   * Who may approve, and for how long an approval counts.
   * Left out when the policy lists no signer. Then nothing can ask for an approval:
   * the lock is open until a first key is listed.
   */
  readonly approval?: {
    readonly signers: readonly Signer[];
    /** An approval older than this no longer counts. */
    readonly maxAgeHours: number;
  };
  /**
   * Set when records and approvals travel: the push hook, "approve" and "merge" send them to
   * the remote, and "merge" asks the remote for them. Left out otherwise, so that writing
   * "false" changes nothing. Without it nothing leaves the clone unless a person runs "send".
   */
  readonly travel?: true;
  /**
   * Set when the checks run inside a Docker image that the gate builds from the commit.
   * Left out otherwise: then every check runs on the machine itself.
   */
  readonly docker?: DockerSettings;
}

export const POLICY_FILE_NAME = 'gotreceipts.json';
export const DEFAULT_DOCKER_FILE = 'Dockerfile';
/** The file that says what a Docker build leaves out. It decides what is in the image, like the Dockerfile. */
export const DOCKER_IGNORE_FILE = '.dockerignore';
/** The file in which git is told, among other things, which files it leaves out of an archive. */
export const GIT_ATTRIBUTES_FILE = '.gitattributes';
export const DEFAULT_BUILD_TIMEOUT_MINUTES = 30;
export const DEFAULT_TIMEOUT_MINUTES = 30;
export const DEFAULT_MAX_AGE_HOURS = 24;
export const DEFAULT_APPROVAL_HOURS = 24;

// --- levels ---

/** The position of a level in the order, or -1 when there is no such level. */
export function levelRank(policy: Policy, levelName: string): number {
  return policy.levels.findIndex((level) => level.name === levelName);
}

/** Every check a level runs: its own, and those of every level before it, in order. */
export function checksForLevel(policy: Policy, levelName: string): readonly Check[] | undefined {
  const rank = levelRank(policy, levelName);
  if (rank === -1) return undefined;
  return policy.levels.slice(0, rank + 1).flatMap((level) => level.checks);
}

// --- patterns ---

/**
 * A pattern as a test. In a pattern, `*` stands for any run of characters, and every other
 * character stands for itself.
 *
 * A branch pattern has to fit the whole name of the branch.
 *
 * A file pattern also fits everything inside what it names, so that a folder stands for its
 * files. And it does not tell upper and lower case apart: on Windows and macOS two spellings
 * name one file, and a guard that can be passed by changing a capital letter is no guard. Too
 * wide is the safe side there.
 */
function matcher(pattern: string, names: 'a branch' | 'a file'): RegExp {
  const body = pattern
    .split('*')
    .map((literal) => literal.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  // With "s", the dot also fits a line break. Git allows one in a name, and without the flag
  // such a name would fit no pattern: a new file in a protected folder would not be protected.
  return names === 'a branch' ? new RegExp(`^${body}$`, 's') : new RegExp(`^${body}(?:/.*)?$`, 'is');
}

// --- branches ---

/** The first tier whose pattern matches the branch, or undefined when no tier covers it. */
export function tierForBranch(policy: Policy, branch: string): Tier | undefined {
  return policy.tiers.find((tier) => matcher(tier.branch, 'a branch').test(branch));
}

// --- protected files ---

/**
 * The files that are protected without being listed: the policy file, and with a "docker"
 * section the files that decide what is in the image the checks run in.
 */
export function alwaysProtected(policy: Pick<Policy, 'docker'>): readonly string[] {
  if (policy.docker === undefined) return [POLICY_FILE_NAME];
  return [
    POLICY_FILE_NAME,
    policy.docker.file,
    // Docker reads the ignore file that is named after the Dockerfile first, and the general one after it.
    `${policy.docker.file}${DOCKER_IGNORE_FILE}`,
    DOCKER_IGNORE_FILE,
    // The image is built from an archive of the commit that git makes, and git leaves out of it
    // what such a file marks as "export-ignore". Git reads one in every folder.
    GIT_ATTRIBUTES_FILE,
    `*/${GIT_ATTRIBUTES_FILE}`,
  ];
}

/** Every pattern of protected files: the ones that are always protected first, then what the policy lists. */
export function protectedPatterns(policy: Pick<Policy, 'protected' | 'docker'>): readonly string[] {
  const always = alwaysProtected(policy);
  return [...always, ...(policy.protected ?? []).filter((pattern) => !always.includes(pattern))];
}

/** True when a file is protected. `path` is counted from the top of the repository, with forward slashes. */
export function isProtectedPath(policy: Pick<Policy, 'protected' | 'docker'>, path: string): boolean {
  return protectedPatterns(policy).some((pattern) => matcher(pattern, 'a file').test(path));
}
