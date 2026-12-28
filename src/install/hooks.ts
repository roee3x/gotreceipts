import { chmodSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { git } from '../git.ts';
import { cliOfHook, hookScript, isManagedHook, keptName, type Launcher } from './hook-script.ts';

/** The git hooks this tool installs. */
export const HOOK_NAMES = ['pre-push'] as const;
export type HookName = (typeof HOOK_NAMES)[number];

/** Where this tool is right now: the program running it, and the entry file next to this module. */
export function currentLauncher(): Launcher {
  const entry = import.meta.url.endsWith('.ts') ? '../cli.ts' : '../cli.js';
  return { node: process.execPath, cli: fileURLToPath(new URL(entry, import.meta.url)) };
}

export type HooksFolder =
  | { readonly kind: 'standard'; readonly folder: string }
  /**
   * Git was told to look for hooks somewhere else, usually a folder that is committed.
   * `setting` is what the setting says, and `folder` is the place it means.
   */
  | { readonly kind: 'custom'; readonly setting: string; readonly folder: string }
  | { readonly kind: 'unknown' };

/** Finds the folder git reads hooks from in this repository. Git says it, whatever the setting is. */
export function findHooksFolder(root: string): HooksFolder {
  const path = git(['rev-parse', '--git-path', 'hooks'], root);
  if (!path.ok || path.stdout.trim() === '') return { kind: 'unknown' };
  const folder = resolve(root, path.stdout.trim());

  const custom = git(['config', '--get', 'core.hooksPath'], root);
  if (custom.ok && custom.stdout.trim() !== '') return { kind: 'custom', setting: custom.stdout.trim(), folder };
  return { kind: 'standard', folder };
}

// --- a hook in a folder that is shared through git ---

/**
 * The hook file a person edits when git reads its hooks from a shared folder.
 *
 * It is the file of that name in the folder. One layout is different: husky points git at
 * ".husky/_", a folder of files that husky makes itself and keeps out of git. Each of them
 * runs the file of the same name one folder up, and that one is the file of the project.
 * Tried with husky 9.1.7 on 2026-12-21.
 */
export function sharedHookFile(folder: string, name: HookName): string {
  return basename(folder) === '_' ? join(dirname(folder), name) : join(folder, name);
}

/**
 * True when a hook file holds a line that runs this tool for that hook, the way the line that
 * "install" gives does. A line that is commented out does not count.
 *
 * This is a look at the text. It cannot say whether the line is reached when the hook runs.
 */
export function callsTheTool(text: string, name: HookName): boolean {
  const call = new RegExp(`\\bgotreceipts\\s+hook\\s+${name}(?![\\w-])`);
  return text.split(/\r?\n/).some((line) => !line.trimStart().startsWith('#') && call.test(line));
}

/** The shared hook a person edits, and whether it holds the line that calls the tool. */
export interface SharedHook {
  readonly file: string;
  readonly calls: boolean;
}

export function readSharedHook(folder: string, name: HookName): SharedHook {
  const file = sharedHookFile(folder, name);
  let text = '';
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    // A file that is not there, or that cannot be read, holds no line.
  }
  return { file, calls: callsTheTool(text, name) };
}

export type HookState =
  | { readonly kind: 'none' }
  /** Written by this tool. `cli` is the entry file it calls. */
  | { readonly kind: 'managed'; readonly cli: string | undefined; readonly keptOlder: boolean }
  /** A hook someone else wrote. */
  | { readonly kind: 'foreign'; readonly keptOlder: boolean };

export function readHookState(folder: string, name: HookName): HookState {
  const path = join(folder, name);
  const keptOlder = existsSync(join(folder, keptName(name)));
  if (!existsSync(path)) return { kind: 'none' };
  const text = readFileSync(path, 'utf8');
  if (isManagedHook(text)) return { kind: 'managed', cli: cliOfHook(text), keptOlder };
  return { kind: 'foreign', keptOlder };
}

export type InstallOutcome = 'written' | 'updated' | 'written-after-keeping-older' | 'blocked-by-two-older-hooks';

/**
 * Puts the managed hook in place.
 *
 * A hook that someone else wrote is never overwritten. It is renamed, and the managed hook
 * runs it first. If a renamed hook already exists as well, nothing is changed.
 */
export function installHook(folder: string, name: HookName, launcher: Launcher): InstallOutcome {
  const path = join(folder, name);
  const state = readHookState(folder, name);

  let outcome: InstallOutcome;
  if (state.kind === 'foreign') {
    if (state.keptOlder) return 'blocked-by-two-older-hooks';
    renameSync(path, join(folder, keptName(name)));
    outcome = 'written-after-keeping-older';
  } else {
    outcome = state.kind === 'managed' ? 'updated' : 'written';
  }

  writeFileSync(path, hookScript(name, launcher));
  chmodSync(path, 0o755);
  return outcome;
}

export type UninstallOutcome = 'removed' | 'removed-and-restored-older' | 'not-installed' | 'not-ours';

/** Takes the managed hook out again, and puts an older hook back where it was. */
export function uninstallHook(folder: string, name: HookName): UninstallOutcome {
  const path = join(folder, name);
  const state = readHookState(folder, name);
  if (state.kind === 'none') return 'not-installed';
  if (state.kind === 'foreign') return 'not-ours';

  rmSync(path);
  if (state.keptOlder) {
    renameSync(join(folder, keptName(name)), path);
    return 'removed-and-restored-older';
  }
  return 'removed';
}
