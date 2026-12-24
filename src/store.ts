import { renameSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import { git } from './git.ts';

/**
 * Where this tool keeps what it writes: the folder "gotreceipts" inside the repository's .git
 * folder. The records are in it, and the approvals.
 *
 * Inside .git, nothing of it can be committed by accident. It is the shared .git folder, so
 * every worktree of the repository sees the same files.
 */
export function storeFolder(root: string): string | undefined {
  const result = git(['rev-parse', '--git-common-dir'], root);
  if (!result.ok) return undefined;
  const commonDir = result.stdout.trim();
  if (commonDir === '') return undefined;
  return join(resolve(root, commonDir), 'gotreceipts');
}

/**
 * How a place in the store is shown to the user: as the path from the top of the working
 * folder, `root`, so that it can be used as it is printed.
 *
 * In the usual folder that is ".git/gotreceipts/...", with none of the machine's folders in
 * front of it. A second working folder of the same repository (git's "worktree") has no .git
 * folder of its own: there the path leads to the first one, as in
 * "../my-project/.git/gotreceipts/...".
 */
export function storeLabel(root: string, ...parts: readonly string[]): string {
  const store = storeFolder(root);
  const shown = store === undefined ? join('.git', 'gotreceipts', ...parts) : relative(root, join(store, ...parts));
  return shown.replace(/\\/g, '/');
}

/**
 * Writes a file so that it is never read half-written: under another name first, then renamed.
 * The folder must be there. It throws when the file cannot be written.
 */
export function writeWhole(target: string, content: string | Buffer): void {
  const temporary = `${target}.${process.pid}.tmp`;
  writeFileSync(temporary, content);
  renameSync(temporary, target);
}
