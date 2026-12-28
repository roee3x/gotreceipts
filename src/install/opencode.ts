import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import type { Agent, AgentInstall, AgentState, AgentUninstall } from './agent.ts';
import type { Launcher } from './hook-script.ts';
import { isCommitted, keepOutOfGit, removeEmptyFolders } from './local-file.ts';
import { cliOfPlugin, isManagedPlugin, pluginText } from './opencode-plugin.ts';
import { SHARED_SKILL_FILE } from './skill.ts';

/**
 * OpenCode, as "install", "uninstall" and "doctor" see it.
 *
 * Its hook is not an entry in a file of hooks, as with the other agents. OpenCode has no such
 * file: it loads the plugins it finds in ".opencode/plugins" of a project. So the hook is a
 * plugin, a file of its own that this tool writes whole and removes whole. The first line of
 * the file says that this tool wrote it. A file of the same name without that line is someone
 * else's, and it is left as it is. The text of the plugin is in opencode-plugin.ts.
 *
 * The plugin holds the path of the tool on this machine. So the rule for such a file holds
 * here too: one that is committed is not written to, and one the tool writes is kept out of
 * git.
 *
 * What shows that OpenCode is used: its settings folder or its data folder in the home folder
 * of the user, and its folder or its settings file in the project. It reads the skills of a
 * project from ".agents/skills" among other places, so it gets the file Codex and Antigravity
 * read.
 *
 * OpenCode cannot be made to ask its user before an edit: see ../hook/opencode.ts.
 *
 * One thing OpenCode does by itself in a project that has the folder ".opencode": on its next
 * start it puts a "package.json", a "node_modules" folder and a ".gitignore" for them there.
 * They are its own, for the plugins of the project. "uninstall" removes what this tool wrote,
 * so those stay, and the folder with them.
 *
 * Built from the OpenCode plugins, skills and config pages, read on 2026-12-23, and tried the
 * same day with the real program, opencode 1.18.2 and 1.19.6.
 */
const PLUGIN_FILE = '.opencode/plugins/gotreceipts.js';

const NOT_OURS = 'another plugin has that name, and this tool did not write it';

function readPlugin(root: string): string | undefined {
  const path = join(root, PLUGIN_FILE);
  return existsSync(path) ? readFileSync(path, 'utf8') : undefined;
}

function readHook(root: string): AgentState {
  const text = readPlugin(root);
  if (text === undefined) return { kind: 'none' };
  if (!isManagedPlugin(text)) return { kind: 'unreadable', reason: NOT_OURS };
  // The plugin has had one text so far, so one that this tool wrote is the current one.
  return { kind: 'installed', cli: cliOfPlugin(text), current: true };
}

function installHook(root: string, launcher: Launcher): AgentInstall {
  const before = readPlugin(root);
  if (before !== undefined && !isManagedPlugin(before)) return { outcome: 'unreadable', reason: NOT_OURS };
  if (isCommitted(root, PLUGIN_FILE)) return { outcome: 'tracked' };

  const path = join(root, PLUGIN_FILE);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, pluginText(launcher));
  return { outcome: before === undefined ? 'written' : 'updated', newlyExcluded: keepOutOfGit(root, PLUGIN_FILE) };
}

/** Removes the plugin, and the folders it was in when nothing else is in them. */
function uninstallHook(root: string): AgentUninstall {
  const text = readPlugin(root);
  // A plugin that someone else wrote holds nothing of this tool.
  if (text === undefined || !isManagedPlugin(text)) return 'not-installed';
  rmSync(join(root, PLUGIN_FILE));
  removeEmptyFolders(root, PLUGIN_FILE);
  return 'removed';
}

export const openCode: Agent = {
  name: 'opencode',
  title: 'OpenCode',
  homeMarks: ['.config/opencode', '.local/share/opencode'],
  projectMarks: ['.opencode', 'opencode.json', 'opencode.jsonc'],
  hookFile: PLUGIN_FILE,
  skillFile: SHARED_SKILL_FILE,
  asksBeforeAnEdit: false,
  afterInstall: ['OpenCode loads the plugins of a project when it starts. Start it again in this project.'],
  readHook,
  installHook,
  uninstallHook,
};
