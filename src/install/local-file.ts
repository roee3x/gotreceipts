import { appendFileSync, mkdirSync, rmdirSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

import { git } from '../git.ts';

/**
 * Files that "gotreceipts install" writes into the working folder hold a path of this machine.
 * The first two functions keep such a file out of every commit. The third tidies up after
 * such a file was removed again.
 */

/** True when the file is committed in this repository. `file` is relative to the top of it. */
export function isCommitted(root: string, file: string): boolean {
  return git(['ls-files', '--error-unmatch', '--', file], root).ok;
}

/**
 * Makes sure git will not offer the file for a commit. When no ignore rule covers it, a line
 * is added to the repository's own exclude file, which is local and never committed.
 * Returns true when a line was added.
 */
export function keepOutOfGit(root: string, file: string): boolean {
  if (git(['check-ignore', '--quiet', '--', file], root).ok) return false;
  const path = git(['rev-parse', '--git-path', 'info/exclude'], root);
  if (!path.ok || path.stdout.trim() === '') return false;
  const exclude = resolve(root, path.stdout.trim());
  mkdirSync(dirname(exclude), { recursive: true });
  appendFileSync(exclude, `\n# Added by "gotreceipts install": this file holds a path of this machine.\n${file}\n`);
  return true;
}

/**
 * Removes the folders a removed file was in, from the nearest one upwards, as long as they are
 * empty. A folder that holds anything else stays, and so does everything above it. The top of
 * the repository is never removed.
 */
export function removeEmptyFolders(root: string, file: string): void {
  let folder = dirname(join(root, file));
  for (;;) {
    const inside = relative(root, folder);
    if (inside === '' || inside.startsWith('..') || isAbsolute(inside)) return;
    try {
      // Removes a folder only when it is empty.
      rmdirSync(folder);
    } catch {
      return;
    }
    folder = dirname(folder);
  }
}
