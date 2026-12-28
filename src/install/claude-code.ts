import type { Agent } from './agent.ts';
import { installEntry, readEntry, uninstallEntry, type EntryPlace } from './hook-entry.ts';

/**
 * Claude Code, as "install", "uninstall" and "doctor" see it.
 *
 * Its hook is one entry in the project's local settings file. That is the file Claude Code
 * keeps for a single machine, which is the right place: the entry holds the path of the tool
 * on this machine. How such an entry is read and written is in hook-entry.ts.
 *
 * It keeps its own settings in ".claude" in the home folder of the user, and the settings of a
 * project in ".claude" in that project. It reads the skills of a project from
 * ".claude/skills/<name>/SKILL.md".
 *
 * Checked against the Claude Code settings, hooks and skills reference on 2026-11-27, with
 * Claude Code 2.1.332.
 */
const ENTRY: EntryPlace = {
  hook: 'claude-code',
  file: '.claude/settings.local.json',
  under: 'hooks',
  // The two tools that run a shell command, and the ones that change a file. "MultiEdit" is a
  // name older versions of Claude Code used.
  matcher: 'Bash|PowerShell|Edit|Write|MultiEdit|NotebookEdit',
};

export const claudeCode: Agent = {
  name: ENTRY.hook,
  title: 'Claude Code',
  homeMarks: ['.claude'],
  projectMarks: ['.claude'],
  hookFile: ENTRY.file,
  skillFile: '.claude/skills/gotreceipts/SKILL.md',
  asksBeforeAnEdit: true,
  afterInstall: ['Claude Code reads its hooks when a session starts, so start a new session.'],
  readHook: (root) => readEntry(root, ENTRY),
  installHook: (root, launcher) => installEntry(root, ENTRY, launcher),
  uninstallHook: (root) => uninstallEntry(root, ENTRY),
};
