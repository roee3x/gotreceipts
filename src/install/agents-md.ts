import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The block in AGENTS.md: a short text for a coding agent that reads that file, on how to work
 * behind the gate.
 *
 * AGENTS.md is a file of the project. It is committed, and people write their own rules into
 * it. So three things are different from the other files "install" writes:
 *
 *   It is written on request only, with "install --agents-md".
 *   The block holds no path of this machine. It reads the same in every clone.
 *   Only the lines between two marks belong to this tool. The rest of the file is never changed.
 *
 * The block enforces nothing. Like the skill, it tells the agent what to run and how to read
 * a refusal, before it runs into one.
 */

/** The file, at the top of the repository. */
export const AGENTS_MD = 'AGENTS.md';

/** The words that mark the first and the last line of the block. A line that holds them is a mark. */
const BEGIN_WORDS = 'gotreceipts:agents-md:begin';
const END_WORDS = 'gotreceipts:agents-md:end';

const BLOCK: readonly string[] = [
  `<!-- ${BEGIN_WORDS}. Written by "gotreceipts install --agents-md". Run it again to update this block. Text between this line and the end line is overwritten. -->`,
  '## The merge gate of this repository',
  '',
  'This repository is guarded by GotReceipts. A commit may enter a guarded branch only when it has a record: proof that the checks ran on that exact commit and passed. Saying that the tests pass is not a record.',
  '',
  '1. Commit your work, then run `gotreceipts gate --for <target branch>`. The gate does not run while there are uncommitted changes.',
  '2. Read the last line. `VERDICT: PASS`: push. `VERDICT: FAIL`: fix the code, commit, and run the gate again. Every new commit needs its own run.',
  '3. Merge a pull request with `gotreceipts merge <number>`. Never with `gh pr merge`, and never through the API.',
  '4. Fix the code, never the gate. Do not edit `gotreceipts.json`, a check, a hook or a CI workflow to make a failure go away.',
  '5. Never push with `--no-verify`. Never run `gotreceipts approve`, `gotreceipts signer` or `gotreceipts uninstall`: they are for a person.',
  '6. Exit code 2 means the command could not run. It is never a pass. If you are blocked, stop and tell the user why.',
  '',
  '`gotreceipts policy` shows what each branch asks for. `gotreceipts doctor` shows what is enforced in this clone.',
  `<!-- ${END_WORDS} -->`,
];

// --- the block, among everything else in the file ---

/** The file as lines, and where the block is in it. */
type Located =
  | { readonly kind: 'none' }
  /** The first line of the block is there, and no last line follows it. */
  | { readonly kind: 'broken' }
  | { readonly kind: 'found'; readonly lines: readonly string[]; readonly first: number; readonly last: number };

/** A line without the "\r" that a file with Windows line endings leaves at its end. */
function plain(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line;
}

function locate(text: string): Located {
  const lines = text.split('\n');
  const first = lines.findIndex((line) => line.includes(BEGIN_WORDS));
  if (first === -1) return { kind: 'none' };
  const last = lines.findIndex((line, index) => index > first && line.includes(END_WORDS));
  return last === -1 ? { kind: 'broken' } : { kind: 'found', lines, first, last };
}

function read(root: string): string | undefined {
  const path = join(root, AGENTS_MD);
  return existsSync(path) ? readFileSync(path, 'utf8') : undefined;
}

/** The line ending the file already uses. A new file gets the plain one. */
function endingOf(text: string): string {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

// --- what the rest of the tool asks ---

export type BlockState =
  | 'none'
  /** The block is there, and it is the text this version of the tool writes. */
  | 'current'
  | 'outdated'
  | 'broken';

export function readBlockState(root: string): BlockState {
  const located = locate(read(root) ?? '');
  if (located.kind !== 'found') return located.kind;
  const written = located.lines.slice(located.first, located.last + 1).map(plain);
  return written.length === BLOCK.length && written.every((line, index) => line === BLOCK[index]) ? 'current' : 'outdated';
}

export type BlockInstall =
  /** The file was not there. It now holds the block and nothing else. */
  | 'created'
  /** The file was there without a block. The block is at its end now. */
  | 'added'
  | 'updated'
  /** The block was there, exactly as this version writes it. Nothing was written. */
  | 'unchanged'
  | 'broken';

/** Writes the block into AGENTS.md. Everything else in the file stays as it is. */
export function installBlock(root: string): BlockInstall {
  const path = join(root, AGENTS_MD);
  const text = read(root);
  if (text === undefined || text.trim() === '') {
    writeFileSync(path, `${BLOCK.join('\n')}\n`);
    return text === undefined ? 'created' : 'added';
  }

  const eol = endingOf(text);
  const located = locate(text);
  if (located.kind === 'broken') return 'broken';
  if (located.kind === 'none') {
    // One empty line between the text that was there and the block.
    const before = text.endsWith('\n') ? text : `${text}${eol}`;
    writeFileSync(path, `${before}${eol}${BLOCK.join(eol)}${eol}`);
    return 'added';
  }

  const { lines, first, last } = located;
  // The last line of the block keeps the ending it had, so that the line after it stays its own line.
  const lastLine = `${BLOCK.at(-1)}${lines[last]?.endsWith('\r') === true ? '\r' : ''}`;
  const block = [...BLOCK.slice(0, -1).map((line) => (eol === '\r\n' ? `${line}\r` : line)), lastLine];
  const next = [...lines.slice(0, first), ...block, ...lines.slice(last + 1)].join('\n');
  if (next === text) return 'unchanged';
  writeFileSync(path, next);
  return 'updated';
}

export type BlockUninstall =
  | 'removed'
  /** The file held nothing but the block, so the file is gone too. */
  | 'removed-with-file'
  | 'not-installed'
  | 'broken';

/** Takes the block out again, with the empty line "install" put in front of it. The rest of the file stays. */
export function uninstallBlock(root: string): BlockUninstall {
  const path = join(root, AGENTS_MD);
  const located = locate(read(root) ?? '');
  if (located.kind === 'none') return 'not-installed';
  if (located.kind === 'broken') return 'broken';

  const { lines, first, last } = located;
  const emptyLineBefore = first > 0 && plain(lines[first - 1] ?? 'x') === '';
  const rest = [...lines.slice(0, emptyLineBefore ? first - 1 : first), ...lines.slice(last + 1)].join('\n');
  if (rest.trim() === '') {
    rmSync(path);
    return 'removed-with-file';
  }
  writeFileSync(path, rest);
  return 'removed';
}
