import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { isObject, type JsonObject as Json } from '../json.ts';
import { cliOfCommandLine, hookCommandLine, isHookCommandLine, type AgentInstall, type AgentState, type AgentUninstall } from './agent.ts';
import type { Launcher } from './hook-script.ts';
import { isCommitted, keepOutOfGit, removeEmptyFolders } from './local-file.ts';

/**
 * One entry of this tool in a JSON file of hooks, in the form Claude Code introduced and
 * Codex took over: the entry tells the agent to call this tool before it uses certain tools.
 *
 * The part of the file this code reads and writes looks like this:
 *
 *   { "hooks": { "PreToolUse": [
 *       { "matcher": "Bash|Edit", "hooks": [ { "type": "command", "command": "..." } ] }
 *   ] } }
 *
 * "PreToolUse" is a list of groups. A group names the tools it is for, and holds the entries
 * that are called for those tools. Everything else in the file belongs to the user and stays
 * exactly as it is.
 *
 * The entry holds the path of the tool on this machine, like the git hook does. So it is
 * never written into a file that is committed, and a file it is written into is kept out of
 * git.
 *
 * Checked against the Claude Code settings and hooks reference on 2026-11-27, with Claude
 * Code 2.1.332, and against the Codex hooks page on 2026-12-23.
 */

/** Where the entry of one agent goes. */
export interface EntryPlace {
  /** The name of the agent's hook: the entry calls "gotreceipts hook <name>". */
  readonly hook: string;
  /** The file, relative to the top of the repository. */
  readonly file: string;
  /** The tools of the agent the hook is called for, as the agent matches them. */
  readonly matcher: string;
}

// --- the file ---

type Settings = { readonly ok: true; readonly settings: Json } | { readonly ok: false; readonly reason: string };

/** Reads the file. A file that is not there is an empty one. A file this code cannot follow is not touched. */
function readSettings(path: string): Settings {
  if (!existsSync(path)) return { ok: true, settings: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return { ok: false, reason: 'it is not valid JSON' };
  }
  if (!isObject(parsed)) return { ok: false, reason: 'it does not hold a JSON object' };
  const hooks = parsed['hooks'];
  if (hooks !== undefined && !isObject(hooks)) return { ok: false, reason: 'its "hooks" entry is not an object' };
  const before = isObject(hooks) ? hooks['PreToolUse'] : undefined;
  if (before !== undefined && !Array.isArray(before)) return { ok: false, reason: 'its "hooks.PreToolUse" entry is not a list' };
  return { ok: true, settings: parsed };
}

function writeSettings(path: string, settings: Json): void {
  writeFileSync(path, `${JSON.stringify(settings, null, 2)}\n`);
}

// --- the entries of this tool, among everything else in the file ---

/** One group of "PreToolUse", with the entries of this tool told apart from the rest. */
interface Group {
  /** The group as the file holds it. It may be anything: what this code cannot read, it keeps. */
  readonly written: unknown;
  /** The tools the group is for, as written. */
  readonly matcher: unknown;
  readonly ours: readonly Json[];
  readonly others: readonly unknown[];
}

/** The one walk over the groups. Reading the state, adding the entry and taking it out all start here. */
function groupsOf(settings: Json, hook: string): Group[] {
  // True for a hook entry that this tool wrote for this agent.
  const isOurs = (entry: unknown): entry is Json => isObject(entry) && isHookCommandLine(entry['command'], hook);

  const hooks = settings['hooks'];
  const groups: unknown[] = isObject(hooks) && Array.isArray(hooks['PreToolUse']) ? hooks['PreToolUse'] : [];
  return groups.map((written) => {
    const entries: unknown[] = isObject(written) && Array.isArray(written['hooks']) ? written['hooks'] : [];
    return {
      written,
      matcher: isObject(written) ? written['matcher'] : undefined,
      ours: entries.filter(isOurs),
      others: entries.filter((entry) => !isOurs(entry)),
    };
  });
}

function hasOurs(settings: Json, hook: string): boolean {
  return groupsOf(settings, hook).some((group) => group.ours.length > 0);
}

/** The settings with every entry of this tool for this agent taken out, and everything else as it was. */
function withoutOurs(settings: Json, hook: string): Json {
  const hooks = settings['hooks'];
  if (!isObject(hooks) || !Array.isArray(hooks['PreToolUse'])) return settings;

  const groups = groupsOf(settings, hook).flatMap(({ written, ours, others }): unknown[] => {
    if (ours.length === 0 || !isObject(written)) return [written];
    // A group that only held our entry goes with it.
    return others.length === 0 ? [] : [{ ...written, hooks: others }];
  });

  // A list that is empty afterwards goes too, and so does a "hooks" entry that is empty afterwards.
  const nextHooks: Json = { ...hooks };
  if (groups.length > 0) nextHooks['PreToolUse'] = groups;
  else delete nextHooks['PreToolUse'];

  const next: Json = { ...settings };
  if (Object.keys(nextHooks).length > 0) next['hooks'] = nextHooks;
  else delete next['hooks'];
  return next;
}

/** The settings with one entry of this tool, in a group of its own at the end of the list. An older entry is replaced. */
function withOurs(settings: Json, place: EntryPlace, commandLine: string): Json {
  const cleaned = withoutOurs(settings, place.hook);
  const hooks = isObject(cleaned['hooks']) ? cleaned['hooks'] : {};
  const groups: unknown[] = Array.isArray(hooks['PreToolUse']) ? hooks['PreToolUse'] : [];
  const ours = { matcher: place.matcher, hooks: [{ type: 'command', command: commandLine, timeout: 10 }] };
  return { ...cleaned, hooks: { ...hooks, PreToolUse: [...groups, ours] } };
}

// --- what the agents ask ---

export function readEntry(root: string, place: EntryPlace): AgentState {
  const read = readSettings(join(root, place.file));
  if (!read.ok) return { kind: 'unreadable', reason: read.reason };

  const withOurEntry = groupsOf(read.settings, place.hook).filter((group) => group.ours.length > 0);
  const first = withOurEntry[0]?.ours[0];
  if (first === undefined) return { kind: 'none' };
  // This version writes one group, for the tools of the matcher. Anything else was written by another version.
  const current = withOurEntry.length === 1 && withOurEntry[0]?.matcher === place.matcher;
  return { kind: 'installed', cli: cliOfCommandLine(String(first['command']), place.hook), current };
}

/** Writes the entry into the file. Everything else in the file stays as it is. */
export function installEntry(root: string, place: EntryPlace, launcher: Launcher): AgentInstall {
  const commandLine = hookCommandLine(launcher, place.hook);
  if (commandLine === undefined) return { outcome: 'unsafe-path' };
  if (isCommitted(root, place.file)) return { outcome: 'tracked' };

  const path = join(root, place.file);
  const read = readSettings(path);
  if (!read.ok) return { outcome: 'unreadable', reason: read.reason };

  const had = hasOurs(read.settings, place.hook);
  mkdirSync(dirname(path), { recursive: true });
  writeSettings(path, withOurs(read.settings, place, commandLine));
  return { outcome: had ? 'updated' : 'written', newlyExcluded: keepOutOfGit(root, place.file) };
}

/**
 * Takes the entry out again. A file that is empty afterwards is removed, and so is the folder
 * it was in when nothing else is in it.
 */
export function uninstallEntry(root: string, place: EntryPlace): AgentUninstall {
  const path = join(root, place.file);
  const read = readSettings(path);
  if (!read.ok) return 'unreadable';
  if (!hasOurs(read.settings, place.hook)) return 'not-installed';

  const next = withoutOurs(read.settings, place.hook);
  if (Object.keys(next).length === 0) {
    rmSync(path);
    removeEmptyFolders(root, place.file);
  } else {
    writeSettings(path, next);
  }
  return 'removed';
}
