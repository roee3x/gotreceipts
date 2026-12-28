import type { Agent } from './agent.ts';
import { installEntry, readEntry, uninstallEntry, type EntryPlace } from './hook-entry.ts';
import { SHARED_SKILL_FILE } from './skill.ts';

/**
 * Codex (OpenAI), as "install", "uninstall" and "doctor" see it.
 *
 * Its hook is one entry in ".codex/hooks.json", the hooks file of a project. The file has
 * the form of Claude Code's, so the entry is read and written by the same code, in
 * hook-entry.ts. Codex has no hooks file for a single machine inside a project. So the rule
 * for a path of this machine decides: a hooks file the project keeps in git is not written
 * to, and one the tool writes is kept out of git.
 *
 * It keeps its own settings in ".codex" in the home folder of the user, and those of a
 * project in ".codex" in that project. It reads the skills of a project from
 * ".agents/skills/<name>/SKILL.md".
 *
 * Two things differ from Claude Code, and "install" and "doctor" say both:
 *
 *   Codex runs a hook of a project only after the user reviewed it there, with "/hooks", and
 *   again whenever the entry changes. The tool cannot see whether that happened.
 *
 *   Codex cannot ask its user before an edit. See the hook, src/hook/codex.ts.
 *
 * Built from the Codex hooks page and its skills page (learn.chatgpt.com/docs/hooks and
 * /docs/build-skills), read on 2026-12-23. It was not tried with a real Codex.
 */
const ENTRY: EntryPlace = {
  hook: 'codex',
  file: '.codex/hooks.json',
  under: 'hooks',
  // The shell tool, and the one tool Codex changes files with. A file edit is always matched
  // as "apply_patch", whatever name a matcher uses for it.
  matcher: 'Bash|apply_patch',
};

export const codex: Agent = {
  name: ENTRY.hook,
  title: 'Codex',
  homeMarks: ['.codex'],
  projectMarks: ['.codex'],
  hookFile: ENTRY.file,
  skillFile: SHARED_SKILL_FILE,
  asksBeforeAnEdit: false,
  afterInstall: [
    'Codex runs a hook of a project only after you looked at it: start Codex in this project, type /hooks, and trust the hook.',
    'It asks again whenever the entry changes, for example after the tool moved to another folder.',
  ],
  unseen: 'Codex runs it only after you trusted it there, with /hooks. The tool cannot see whether you did',
  readHook: (root) => readEntry(root, ENTRY),
  installHook: (root, launcher) => installEntry(root, ENTRY, launcher),
  uninstallHook: (root) => uninstallEntry(root, ENTRY),
};
