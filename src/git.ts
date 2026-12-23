import { spawnSync } from 'node:child_process';

import { plainToShow } from './shown-text.ts';

/**
 * Everything this tool asks of git, through git's own command line.
 * One place starts git on its own, because it needs what git prints as a stream: the build of
 * the image hands "git archive" to Docker (docker/image.ts).
 *
 * Git is started by its bare name. On Windows that is safe only because the tool first makes
 * Windows look on the search path alone (program-lookup.ts).
 *
 * No function here throws. A git that is missing, or that fails, comes back as "not ok" or as
 * undefined, and the caller says what that means for its question.
 */

/** The most git may print in one call. The list of files of a large commit is long. */
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

export interface GitResult {
  /** True only when git started and exited with 0. */
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

export interface GitBytes {
  readonly ok: boolean;
  readonly stdout: Buffer;
  readonly stderr: string;
}

/**
 * Runs one git command with bytes in and bytes out.
 * A record is text, but a signature is checked byte for byte, so its file must not pass through a text.
 */
export function gitBytes(args: readonly string[], cwd: string, input?: Buffer, env?: NodeJS.ProcessEnv): GitBytes {
  const result = spawnSync('git', args, { cwd, input, env, maxBuffer: MAX_OUTPUT_BYTES, windowsHide: true });
  if (result.error !== undefined) return { ok: false, stdout: Buffer.alloc(0), stderr: result.error.message };
  return { ok: result.status === 0, stdout: result.stdout, stderr: result.stderr.toString('utf8') };
}

/** Runs one git command and returns what it printed, as text. */
export function git(args: readonly string[], cwd: string): GitResult {
  const result = gitBytes(args, cwd);
  return { ok: result.ok, stdout: result.stdout.toString('utf8'), stderr: result.stderr };
}

// --- names and ids ---

const FULL_ID = /^[0-9a-f]{40,64}$/;

/** True for a full id as git writes it, of a commit or of a file tree: 40 digits, or 64 in a repository that uses SHA-256. */
export function isFullId(text: string): boolean {
  return FULL_ID.test(text);
}

/** True for what git writes in place of a commit id when there is none: a branch that is new, or one that is being deleted. */
export function isNoCommit(id: string): boolean {
  return /^0+$/.test(id);
}

/** A commit id as it is shown: its first seven digits. */
export function shortId(commit: string): string {
  return commit.slice(0, 7);
}

/** What the full name of every branch starts with. A tag, or any other kind of ref, starts differently. */
export const BRANCH_PREFIX = 'refs/heads/';

/** The full name of a branch, as git keeps it. */
export function branchRef(branch: string): string {
  return `${BRANCH_PREFIX}${branch}`;
}

/** The id an expression stands for, such as "HEAD^{commit}", or undefined when it stands for nothing. */
function idOf(root: string, expression: string): string | undefined {
  const result = git(['rev-parse', '--verify', '--quiet', expression], root);
  if (!result.ok) return undefined;
  const id = result.stdout.trim();
  return id === '' ? undefined : id;
}

// --- the repository as it is here ---

/** The top folder of the repository that contains `cwd`, or undefined when there is none. */
export function repoRoot(cwd: string): string | undefined {
  const result = git(['rev-parse', '--show-toplevel'], cwd);
  if (!result.ok) return undefined;
  const root = result.stdout.trim();
  return root === '' ? undefined : root;
}

/** The full id of the commit that is checked out, or undefined when there is no commit yet. */
export function headCommit(root: string): string | undefined {
  return idOf(root, 'HEAD^{commit}');
}

/** The full id of the commit a name points to (a branch, a tag, a short id), or undefined when there is none. */
export function resolveCommit(root: string, name: string): string | undefined {
  // A name that starts with "-" would be read by git as an option, so it is refused here.
  if (name.startsWith('-')) return undefined;
  return idOf(root, `${name}^{commit}`);
}

/** The id of the file tree of a commit. Two commits with the same tree hold exactly the same files. */
export function treeOf(root: string, commit: string): string | undefined {
  return idOf(root, `${commit}^{tree}`);
}

/** True when the repository holds this commit. */
export function hasCommit(root: string, commit: string): boolean {
  return git(['cat-file', '-e', `${commit}^{commit}`], root).ok;
}

/**
 * The commit a ref points to, by its full name, for example "refs/heads/main".
 * Only an exact name counts. A name is never read as an expression such as "main~1".
 */
export function refCommit(root: string, fullName: string): string | undefined {
  if (!fullName.startsWith('refs/')) return undefined;
  const result = git(['show-ref', '--verify', '--hash', fullName], root);
  if (!result.ok) return undefined;
  const commit = result.stdout.trim();
  return isFullId(commit) && hasCommit(root, commit) ? commit : undefined;
}

/** The name of the branch that is checked out, or undefined when no branch is (a detached HEAD). */
export function currentBranch(root: string): string | undefined {
  const result = git(['branch', '--show-current'], root);
  if (!result.ok) return undefined;
  const branch = result.stdout.trim();
  return branch === '' ? undefined : branch;
}

/**
 * Everything that differs from the last commit: changed, staged, deleted and new files.
 * Ignored files do not count. Returns undefined when git could not tell.
 *
 * Each entry is a line the way "git status" writes it in its short form: two marks, a space,
 * and the name of the file.
 *
 * "git status" answers fast, and for one kind of file its fast answer can be wrong. So a file
 * that it calls changed, and only changed in the folder, is asked about exactly: sameForGit.
 */
export function uncommittedChanges(root: string): string[] | undefined {
  const result = git(['status', '--porcelain', '-z', '--untracked-files=all'], root);
  if (!result.ok) return undefined;
  const entries = statusEntries(result.stdout);
  const same = sameForGit(
    root,
    entries.filter((entry) => entry.marks === CHANGED_IN_THE_FOLDER).map((entry) => entry.path),
  );
  return entries.filter((entry) => !same.has(entry.path)).map((entry) => entry.line);
}

/** The marks of "git status" for a file git knows, with nothing staged, whose state in the folder differs. */
const CHANGED_IN_THE_FOLDER = ' M';

interface StatusEntry {
  /** The two marks "git status" puts in front of a name. */
  readonly marks: string;
  readonly path: string;
  /** The entry as one line to show. A name is shown so that it cannot add a line of its own. */
  readonly line: string;
}

/** Reads what "git status --porcelain -z" printed: entries that end with a zero byte, with names as they are. */
function statusEntries(output: string): StatusEntry[] {
  const pieces = output.split('\0');
  const entries: StatusEntry[] = [];
  for (let index = 0; index < pieces.length; index += 1) {
    const piece = pieces[index] ?? '';
    // Two marks, a space, and a name of at least one character. The piece after the last zero byte is empty.
    if (piece.length < 4) continue;
    const marks = piece.slice(0, 2);
    const path = piece.slice(3);
    // A file that was renamed or copied has its old name in the piece that follows.
    const from = /[RC]/.test(marks) ? pieces[(index += 1)] : undefined;
    const shown = from === undefined ? plainToShow(path) : `${plainToShow(from)} -> ${plainToShow(path)}`;
    entries.push({ marks, path, line: `${marks} ${shown}` });
  }
  return entries;
}

/** An ordinary file, as git names its kind: one that may be run as a program, or one that may not. */
const ORDINARY_FILE = /^100(644|755)$/;

/**
 * Of the files "git status" calls changed, the ones that are not changed for git itself: a
 * commit made now would store for them exactly what the last commit holds.
 *
 * "git status" is built to be fast. For a file whose size on the disk is not the size git
 * noted, it says "changed" without reading the file. Where git translates line endings, as
 * git for Windows does when it is installed, one text has two sizes: one inside git, one on
 * the disk. A tool that writes such a file again, with the same text and other line endings,
 * changes its size and nothing else.
 *
 * So git is asked the exact question for these files: which id would the file get if it were
 * stored now, and is its kind still the same? The id is git's own measure of "the same
 * content", and git works it out by the project's own settings. Where a project says that
 * line endings are content, other line endings give another id.
 *
 * Every doubt falls on "changed": a name that cannot be asked about, a kind that is not an
 * ordinary file, or an answer that does not fit the question.
 */
function sameForGit(root: string, paths: readonly string[]): ReadonlySet<string> {
  const none = new Set<string>();
  // The names are handed over one on a line, and a name that starts with a quote is read as a quoted one.
  const askable = paths.filter((path) => !/[\n\r]/.test(path) && !path.startsWith('"'));
  if (askable.length === 0) return none;

  // What git holds for each file, and whether its kind changed: a file that may suddenly be run as a program, for one.
  // Each entry is two pieces: ":<kind before> <kind now> <id git holds> <id now, not worked out> M", and the name.
  const held = git(['diff-files', '--raw', '--no-abbrev', '-z'], root);
  if (!held.ok) return none;
  const idHeld = new Map<string, string>();
  const pieces = held.stdout.split('\0');
  for (let index = 0; index + 1 < pieces.length; index += 2) {
    const [kindBefore, kindNow, id] = (pieces[index] ?? '').replace(/^:/, '').split(' ');
    const path = pieces[index + 1] ?? '';
    if (kindBefore !== undefined && kindBefore === kindNow && ORDINARY_FILE.test(kindBefore) && id !== undefined && isFullId(id)) {
      idHeld.set(path, id);
    }
  }
  const asked = askable.filter((path) => idHeld.has(path));
  if (asked.length === 0) return none;

  // The id each file would get if it were stored now, with the line endings translated the way git would.
  const now = gitBytes(['hash-object', '--stdin-paths'], root, Buffer.from(`${asked.join('\n')}\n`));
  const ids = now.stdout
    .toString('utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  if (!now.ok || ids.length !== asked.length) return none;
  return new Set(asked.filter((path, index) => ids[index] === idHeld.get(path)));
}

/**
 * The files git would commit: tracked files, plus new files that are not ignored.
 * Paths are relative to the repository root and use forward slashes.
 */
export function committableFiles(root: string): string[] | undefined {
  const result = git(['ls-files', '--cached', '--others', '--exclude-standard', '-z'], root);
  if (!result.ok) return undefined;
  return result.stdout.split('\0').filter((path) => path !== '');
}

// --- two commits compared ---

/**
 * The files that are not the same in two commits: changed, added or removed.
 * Paths are counted from the top of the repository and use forward slashes.
 * A renamed file shows up under both names. Returns undefined when git could not compare.
 */
export function differingFiles(root: string, from: string, to: string): string[] | undefined {
  const result = git(['diff', '--name-only', '--no-renames', '-z', from, to, '--'], root);
  if (!result.ok) return undefined;
  return result.stdout.split('\0').filter((path) => path !== '');
}

/** True when `older` is `newer` itself or part of its history. */
export function isAncestor(root: string, older: string, newer: string): boolean {
  return git(['merge-base', '--is-ancestor', older, newer], root).ok;
}

/**
 * True when a branch whose newest commit is `tip` once pointed to `commit`: the commit is on
 * the branch's own line, the chain of first parents.
 *
 * A commit that only came in from the side, through a merge, is part of the history and is
 * not on that line. The branch never pointed to it, so its files were never what the branch held.
 */
export function isOnOwnLine(root: string, commit: string, tip: string): boolean {
  if (commit === tip) return true;
  // The cheap question first: most branches do not hold the commit at all.
  if (!isAncestor(root, commit, tip)) return false;
  const line = git(['rev-list', '--first-parent', tip], root);
  return line.ok && line.stdout.split('\n').includes(commit);
}

export type MergedTree =
  | { readonly kind: 'clean'; readonly tree: string }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'error'; readonly message: string };

/**
 * Works out the file tree that merging `head` into `base` would produce.
 * Nothing is checked out and no branch moves: git computes the result in its own storage.
 */
export function mergedTree(root: string, base: string, head: string): MergedTree {
  const result = git(['merge-tree', '--write-tree', '--no-messages', base, head], root);
  const firstLine = result.stdout.split('\n')[0]?.trim() ?? '';
  const isTree = isFullId(firstLine);
  if (result.ok && isTree) return { kind: 'clean', tree: firstLine };
  // With a conflict, git still prints a tree and then names the files that conflict.
  if (!result.ok && isTree) return { kind: 'conflict' };
  return { kind: 'error', message: result.stderr.trim().split('\n')[0] ?? 'git merge-tree failed' };
}

// --- the remote ---

/** The names of the remotes of this repository, with the address of each. */
export function remotes(root: string): { readonly name: string; readonly url: string }[] {
  const result = git(['remote'], root);
  if (!result.ok) return [];
  return result.stdout
    .split('\n')
    .map((name) => name.trim())
    .filter((name) => name !== '')
    .map((name) => ({ name, url: git(['remote', 'get-url', name], root).stdout.trim() }));
}

/** The commit a ref points to on the remote right now, asked from the remote itself. Undefined when it holds no such ref. */
export function remoteRefCommit(root: string, remote: string, ref: string): { readonly ok: true; readonly commit: string | undefined } | { readonly ok: false; readonly stderr: string } {
  const result = git(['ls-remote', remote, ref], root);
  if (!result.ok) return { ok: false, stderr: result.stderr };
  const commit = result.stdout.trim().split(/\s+/)[0] ?? '';
  return { ok: true, commit: isFullId(commit) ? commit : undefined };
}

/** Downloads what a ref of the remote points to. No local branch moves. */
export function fetchRef(root: string, remote: string, ref: string): boolean {
  return git(['fetch', '--quiet', '--no-tags', remote, ref], root).ok;
}

/** True when the clone holds the commit. When it does not yet, the commit is first downloaded from a ref of the remote. */
export function obtainCommit(root: string, remote: string, ref: string, commit: string): boolean {
  return hasCommit(root, commit) || (fetchRef(root, remote, ref) && hasCommit(root, commit));
}

/**
 * Every branch the remote holds right now, with the commit it points to, asked from the remote
 * itself. Undefined when the remote did not answer. Nothing is downloaded.
 */
export function remoteBranches(root: string, remote: string): { readonly name: string; readonly commit: string }[] | undefined {
  const result = git(['ls-remote', '--heads', remote], root);
  if (!result.ok) return undefined;
  const branches: { name: string; commit: string }[] = [];
  for (const line of result.stdout.split('\n')) {
    // Each line is a commit, a tab, and the full name of the branch.
    const [commit, ref] = line.trim().split(/\s+/);
    if (commit !== undefined && isFullId(commit) && ref?.startsWith(BRANCH_PREFIX) === true) {
      branches.push({ name: ref.slice(BRANCH_PREFIX.length), commit });
    }
  }
  return branches;
}

export type RemoteBranch =
  | { readonly kind: 'found'; readonly commit: string }
  /** The remote holds no such branch, or did not answer. */
  | { readonly kind: 'unknown' }
  /** The remote named the commit, and it could not be downloaded. */
  | { readonly kind: 'not-downloaded' };

/**
 * Where a branch is on the remote right now, with that commit downloaded.
 *
 * It is asked from the remote itself, and not taken from what this clone remembers of it. A
 * clone that has not fetched for a while remembers an older state, and the policy on a branch
 * is read from the commit this gives.
 */
export function remoteBranch(root: string, remote: string, branch: string): RemoteBranch {
  const asked = remoteRefCommit(root, remote, branchRef(branch));
  if (!asked.ok || asked.commit === undefined) return { kind: 'unknown' };
  if (!obtainCommit(root, remote, branchRef(branch), asked.commit)) return { kind: 'not-downloaded' };
  return { kind: 'found', commit: asked.commit };
}
