import type { Agent } from './agent.ts';
import { installEntry, readEntry, uninstallEntry, type EntryPlace } from './hook-entry.ts';
import { SHARED_SKILL_FILE } from './skill.ts';

/**
 * Antigravity (Google), as "install", "uninstall" and "doctor" see it.
 *
 * Its hook is one entry in ".agents/hooks.json", the hooks file of a project. In that file
 * every hook has a name, and the events of a hook are under its name. The entry of this tool
 * is the hook named "gotreceipts". Below the name the form is that of Claude Code, so the
 * entry is read and written by the same code, in hook-entry.ts. A hook can be switched off
 * there with "enabled": false. "doctor" reports that, and "install" switches it on again.
 *
 * Like Codex, Antigravity has no hooks file for a single machine inside a project. So the
 * rule for a path of this machine decides: a hooks file the project keeps in git is not
 * written to, and one the tool writes is kept out of git.
 *
 * What shows that Antigravity is used: its two folders inside ".gemini" in the home folder of
 * the user, and its hooks file or its rules in the project. Neither ".gemini" itself nor the
 * folder ".agents" shows it: another program keeps the first, and other agents read their
 * skills from the second. The skill is at ".agents/skills/<name>/SKILL.md", the file Codex
 * reads too.
 *
 * Antigravity runs the hooks of a project only in a project the user trusts there. Its page
 * says so for the app: the hooks file is "Blocked in Restricted Mode until you trust every
 * folder in the project." The tool cannot see whether that is so.
 *
 * Built from the Antigravity hooks, skills and workspace-trust pages, read on 2026-12-23, and
 * tried the same day with its command-line program (agy 1.0.10): the file in this form was
 * loaded, and the hook was called for the three tools of the matcher. It was not tried in the
 * Antigravity app or the IDE.
 */
const ENTRY: EntryPlace = {
  hook: 'antigravity',
  file: '.agents/hooks.json',
  under: 'gotreceipts',
  offSwitch: 'enabled',
  // The tool that runs a shell command, the one that writes a whole file, and the one that
  // replaces a text in a file. The matcher is a regular expression on the name of the tool.
  matcher: 'run_command|write_file|edit_file',
};

export const antigravity: Agent = {
  name: ENTRY.hook,
  title: 'Antigravity',
  homeMarks: ['.gemini/antigravity-cli', '.gemini/config'],
  projectMarks: [ENTRY.file, '.agents/rules'],
  hookFile: ENTRY.file,
  skillFile: SHARED_SKILL_FILE,
  asksBeforeAnEdit: true,
  afterInstall: ['Antigravity runs the hooks of a project only when you trust the project there. In Restricted Mode it runs none.'],
  unseen: 'Antigravity runs it only in a project you trust there. The tool cannot see whether you do',
  readHook: (root) => readEntry(root, ENTRY),
  installHook: (root, launcher) => installEntry(root, ENTRY, launcher),
  uninstallHook: (root) => uninstallEntry(root, ENTRY),
};
