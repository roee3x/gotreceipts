import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * The approval key of a person: where it is looked for, and how a path to it is shown.
 * "approve" signs with it, and "signer" lists its public half in the policy.
 */

/**
 * Where the approval key is looked for when no other file is named: in the home folder of
 * the person, as a whole path.
 *
 * It is shown as a whole path too, and never as "~/.ssh/...". "~" means the home folder only
 * in some shells. PowerShell on Windows hands it to ssh-keygen as it is, and ssh-keygen then
 * looks for a folder that is really named "~".
 */
export const DEFAULT_KEY = join(homedir(), '.ssh', 'gotreceipts_approval');

/** A path as it has to stand in a command that is typed: in quotes when it holds a space, or it would break in two. */
export function typed(path: string): string {
  return /\s/.test(path) ? `"${path}"` : path;
}
