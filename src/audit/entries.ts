import { git, shortId } from '../git.ts';

/**
 * What last entered a branch, read from its history.
 *
 * A branch has a line of its own: the commit it points to, the commit it pointed to before
 * that, and so on. In git this is the chain of first parents. Everything else in the history
 * came in from the side, through a merge.
 *
 * An entry is one move of the branch: from the commit it pointed to before, to the commit it
 * points to now. One push makes one move, and so does one merge on the remote.
 *
 * Git keeps no list of the moves. So where a move started has to be told from outside: CI
 * knows which commit the branch pointed to before the push. Without that, the move is taken
 * to be the newest commit alone.
 */
export interface Entry {
  /** The commit the branch points to now: the newest one. */
  readonly on: string;
  /** All parents of that commit. With two of them it is a merge, and the second is the commit that was merged in. */
  readonly parents: readonly string[];
  /** What the branch pointed to before. Undefined when the history of the branch starts at the newest commit. */
  readonly before: string | undefined;
  /** How many commits of the branch's own line the move spans. 0 when the branch did not move. */
  readonly commits: number;
}

/**
 * Finds the move that ends at `tip`. `parentsOf` gives the parents of each commit that may be
 * walked over, the first parent first.
 *
 * With `since`, the move starts there, and `since` must be on the branch's own line. When it
 * is not, there is no answer, and that is undefined: the branch was rewritten, or the wrong
 * commit was named.
 *
 * Without `since`, the move is the newest commit alone.
 *
 * This function reads nothing. It is given the history, so the walk can be tested exactly.
 */
export function entryOf(parentsOf: ReadonlyMap<string, readonly string[]>, tip: string, since: string | undefined): Entry | undefined {
  const parents = parentsOf.get(tip) ?? [];
  if (since === undefined) return { on: tip, parents, before: parents[0], commits: 1 };

  // Back along the first parents, until `since` is met.
  let commits = 0;
  let at: string | undefined = tip;
  while (at !== undefined && at !== since) {
    const next = parentsOf.get(at);
    // A commit that is not listed is one `since` already holds. So the walk went past it.
    if (next === undefined) return undefined;
    commits += 1;
    at = next[0];
  }
  return at === since ? { on: tip, parents, before: since, commits } : undefined;
}

export type EntryRead =
  | { readonly ok: true; readonly entry: Entry }
  | { readonly ok: false; readonly reason: string };

/** Reads the move that ends at `tip` from the repository. */
export function lastEntry(root: string, tip: string, since: string | undefined): EntryRead {
  // Without `since` the newest commit is enough. With it: every commit that `since` does not hold.
  const range = since === undefined ? ['--max-count=1', tip] : [tip, `^${since}`];
  const listed = git(['rev-list', '--parents', ...range], root);
  if (!listed.ok) return { ok: false, reason: 'git could not read the history of the branch' };
  // Each line is a commit, then its parents.
  const parentsOf = new Map<string, string[]>();
  for (const line of listed.stdout.split('\n')) {
    const [commit, ...parents] = line.trim().split(/\s+/);
    if (commit !== undefined && commit !== '') parentsOf.set(commit, parents);
  }

  const entry = entryOf(parentsOf, tip, since);
  if (entry === undefined) {
    return {
      ok: false,
      reason: `commit ${shortId(since ?? tip)} is not on the branch's own line, so what entered after it cannot be told. Was the branch rewritten?`,
    };
  }
  return { ok: true, entry };
}

/** When a commit was made, in milliseconds. For a merge made on the remote, that is when it entered. */
export function commitTime(root: string, commit: string): number | undefined {
  const shown = git(['show', '-s', '--format=%ct', commit], root);
  const seconds = Number(shown.stdout.trim());
  return shown.ok && Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined;
}

/** True when the clone holds only part of the history. Then a commit's parents can be missing without a word. */
export function isShallow(root: string): boolean {
  return git(['rev-parse', '--is-shallow-repository'], root).stdout.trim() === 'true';
}
