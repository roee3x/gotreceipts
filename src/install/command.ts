import { EXIT, type ExitCode } from '../exit-codes.ts';
import { repoRoot } from '../git.ts';
import type { Io } from '../main.ts';
import { readOptions, type CannotRun } from '../options.ts';
import { loadPolicy } from '../policy/load.ts';
import type { Policy } from '../policy/policy.ts';
import type { Agent } from './agent.ts';
import { agentNamed, agentNames, AGENTS, agentsFoundHere, EVERY_AGENT, skillPlacesOf, type SkillPlace } from './agents.ts';
import { AGENTS_MD, installBlock, uninstallBlock } from './agents-md.ts';
import {
  BLOCK_IS_BROKEN,
  inspect,
  inspectHook,
  PART,
  printReport,
  SHARED_HOOK_LINE,
  SHARED_HOOK_WORDS,
  shownPath,
  verdictOf,
} from './doctor.ts';
import { keptName, looksTemporary, type Launcher } from './hook-script.ts';
import { currentLauncher, findHooksFolder, installHook, readSharedHook, uninstallHook, type UninstallOutcome } from './hooks.ts';
import { installSkill, uninstallSkill, type SkillUninstall } from './skill.ts';

/**
 * The three commands about the setup of one clone:
 *
 *   install     puts the push hook in place, and for every coding agent that is used here its
 *               hook and the skill. Then it reports like "doctor"
 *   uninstall   takes out what "install" wrote, and nothing else
 *   doctor      reports what is enforced and what is not. It changes nothing
 *
 * Each part (the git hook, the hook of an agent, a skill, the block in AGENTS.md) says in its
 * own lines what happened to it. A part that could not be written never stops the others, and
 * that holds for an error of the file system too: see "attempt".
 */

/** Where each agent's files are written, one line for each agent, for the help text. */
const FILES_OF_THE_AGENTS = AGENTS.map((agent) => `  ${agent.name.padEnd(13)}${agent.hookFile} and ${agent.skillFile}`);

export const INSTALL_USAGE = [
  'Usage: gotreceipts install [--agent <name>] [--agents-md]',
  '',
  'Puts the hooks of this tool and its skill into this clone of the repository, and',
  'reports what is enforced from then on and what is not.',
  '',
  '  git pre-push hook   Before every push, each commit that would enter a branch with a gate',
  '                      level must have a valid record at that level.',
  '  agent hook          Before a coding agent runs a shell command: a bare "gh pr merge",',
  '                      "git push --no-verify" and the other known ways around the gate are',
  '                      stopped, and the agent is told what to run. The commands that are for',
  '                      a person, such as "gotreceipts approve", are stopped too. Before the',
  '                      agent edits a protected file, such as the policy file, the user is',
  '                      asked first. An agent that cannot ask, such as Codex, is refused',
  '                      the edit, and is told to hand the change to the user.',
  '  skill               A short text that tells the agent how to work with the gate: when to',
  '                      run it, and how to read a refusal. It stops nothing.',
  '',
  'The agent hook and the skill are written for every coding agent that is found: one that',
  'keeps its folder in your home folder or in this project. The command says which it found.',
  '',
  'Options:',
  '  --agent <name>   Set up this agent, whether it is found or not.',
  `                   Names: ${agentNames()}.`,
  `  --agents-md      Also write a short block into ${AGENTS_MD}, at the top of the repository, for`,
  `                   an agent that reads that file. ${AGENTS_MD} belongs to the project: the block`,
  '                   holds no path of this machine, and you commit it. Text of your own in that',
  '                   file is left as it is.',
  '',
  'A git hook that is already there is never overwritten. It is kept under the name',
  'pre-push.local, and it runs first. "gotreceipts uninstall" puts it back.',
  'The hook of an agent is one entry in a file of that agent. The rest of that file is left as',
  'it is.',
  'For OpenCode the hook is a plugin: a file of its own, written whole.',
  'Where the hook is written, and the skill:',
  ...FILES_OF_THE_AGENTS,
  'These files hold a path of this machine. They are kept out of git, through',
  '.git/info/exclude when no ignore rule covers them.',
  '',
  'Hooks do not come with a clone. Run this once in every clone.',
  '',
  'Exit codes: 0 = the push hook is in place, and so is the hook of every agent that is found,',
  '            1 = not all of them, 2 = the command could not run.',
].join('\n');

export const UNINSTALL_USAGE = [
  'Usage: gotreceipts uninstall',
  '',
  'Removes what "gotreceipts install" wrote: the git hook, and for every coding agent its hook',
  `and the skill, and the block in ${AGENTS_MD}. A git hook that was kept aside is put back`,
  'in its place. Anything this tool did not write is never touched. Lines it added to',
  '.git/info/exclude stay: they name files that are gone, and do nothing.',
  '',
  'Exit codes: 0 = no hook of this tool is left, 1 = something could not be removed, 2 = the command could not run.',
].join('\n');

export const DOCTOR_USAGE = [
  'Usage: gotreceipts doctor',
  '',
  'Reports what is enforced in this clone of the repository, and what is not.',
  'It changes nothing.',
  '',
  'Exit codes: 0 = the push hook is in place, and so is the hook of every agent that is found,',
  '            1 = not all of them, 2 = the command could not run.',
].join('\n');

// --- what install and doctor share ---

type Clone = { readonly ok: true; readonly policy: Policy; readonly root: string } | { readonly ok: false; readonly code: ExitCode };

/** Finds the repository and reads the policy. Both commands need both. */
function findClone(cannotRun: CannotRun): Clone {
  const loaded = loadPolicy(process.cwd());
  if (!loaded.ok) return { ok: false, code: cannotRun(...loaded.errors) };
  if (loaded.root === undefined) return { ok: false, code: cannotRun('this folder is not inside a git repository') };
  return { ok: true, policy: loaded.policy, root: loaded.root };
}

/** Prints the report and the verdict, and returns the exit code that goes with the verdict. */
function reportOn(io: Io, root: string, policy: Policy): ExitCode {
  const inspection = inspect(root, policy);
  printReport(io, inspection);
  const verdict = verdictOf(inspection);
  io.out(verdict.line);
  return verdict.passed ? EXIT.PASS : EXIT.REFUSED;
}

/** The lines of one part: its name before what it says, and whatever says more set in below. */
function partLines(name: string, [first = '', ...more]: readonly string[]): string[] {
  return [`${name}: ${first}`, ...more.map((line) => `  ${line}`)];
}

/** What an error says, as one line. */
function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// --- install ---

/**
 * Runs one part of "install". An error of the file system, such as a folder that cannot be
 * written to, is said in the lines of that part, and the parts after it are still tried.
 */
function attempt(part: () => string[]): string[] {
  try {
    return part();
  } catch (error) {
    return [`NOT WRITTEN: an error stopped this part: ${reasonOf(error)}`, 'The other parts were still tried.'];
  }
}

/** The agents "install" sets up, and how it says which. */
function chooseAgents(root: string, named: string | undefined): { readonly agents: readonly Agent[]; readonly said: string[] } {
  const titles = (agents: readonly Agent[]): string => agents.map((agent) => agent.title).join(', ');

  if (named === EVERY_AGENT) return { agents: AGENTS, said: [`${titles(AGENTS)}, every one the tool knows`] };
  const one = named === undefined ? undefined : agentNamed(named);
  if (one !== undefined) return { agents: [one], said: [`${one.title}, named with --agent`] };

  const found = agentsFoundHere(root);
  if (found.length > 0) return { agents: found, said: [`${titles(found)}, found on this machine or in this project`] };
  return {
    agents: [],
    said: ['none found on this machine or in this project', 'To set one up anyway: gotreceipts install --agent <name>', `Names: ${agentNames()}`],
  };
}

/** Installs the git hook, and says what happened. */
function installGitHook(root: string, policy: Policy, launcher: Launcher): string[] {
  const place = findHooksFolder(root);
  if (place.kind === 'unknown') return ['NOT WRITTEN: git could not say where its hooks folder is'];
  if (place.kind === 'custom') {
    // The tool writes nothing into a shared folder. It looks at the hook a person edits there.
    const found = inspectHook(root, policy, 'pre-push');
    const looksIn = `git looks for hooks in "${place.setting}" (the setting core.hooksPath).`;
    if (found.state !== 'shared' && found.state !== 'custom-folder') return [`NOT WRITTEN: ${looksIn}`];
    if (found.state === 'shared') return [`not written: ${looksIn}`, `The line that calls the tool is in ${found.hook.shown}.`];
    return [
      `NOT WRITTEN: ${looksIn}`,
      'Such a folder is usually committed, and a hook written here holds paths of this machine.',
      `Add this line to ${found.hook.shown} instead:`,
      `  ${SHARED_HOOK_LINE}`,
      ...(found.hook.protected === false ? [`Then ${SHARED_HOOK_WORDS.protectIt(found.hook)}.`] : []),
    ];
  }
  switch (installHook(place.folder, 'pre-push', launcher)) {
    case 'written':
      return ['written'];
    case 'updated':
      return ['was already there, written again'];
    case 'written-after-keeping-older':
      return [`written. The hook that was there is kept as ${keptName('pre-push')} and runs first`];
    case 'blocked-by-two-older-hooks':
      return [
        `NOT WRITTEN: a pre-push hook that this tool did not write is there, and so is ${keptName('pre-push')}.`,
        'One of them has to go before the tool can keep the other. Merge the two by hand,',
        'then run "gotreceipts install" again.',
      ];
  }
}

/** Installs the hook of one agent, and says what happened. */
function installAgentHook(agent: Agent, root: string, launcher: Launcher): string[] {
  const file = agent.hookFile;
  const result = agent.installHook(root, launcher);
  switch (result.outcome) {
    case 'written':
    case 'updated':
      return [
        result.outcome === 'written' ? `written into ${file}` : `was already in ${file}, written again`,
        ...(result.newlyExcluded ? ['That file holds paths of this machine. It is now kept out of git through .git/info/exclude.'] : []),
        ...(agent.afterInstall ?? []),
      ];
    case 'unreadable':
      return [`NOT WRITTEN: ${file} could not be read: ${result.reason}. Nothing in it was changed.`];
    case 'tracked':
      return [
        `NOT WRITTEN: ${file} is committed in this repository.`,
        'The entry holds a path of this machine, which does not belong in a committed file.',
      ];
    case 'unsafe-path':
      return ['NOT WRITTEN: the folder the tool is in has a quote, a dollar sign or a backtick in its name.'];
  }
}

/** Installs the skill into one of the places agents read it from, and says what happened. */
function installTheSkill(root: string, { file }: SkillPlace, launcher: Launcher): string[] {
  const result = installSkill(root, file, launcher);
  switch (result.outcome) {
    case 'written':
    case 'updated':
      return [
        result.outcome === 'written' ? `written into ${file}` : `was already in ${file}, written again`,
        ...(result.newlyExcluded ? ['That file holds a path of this machine. It is now kept out of git through .git/info/exclude.'] : []),
      ];
    case 'foreign':
      return [`NOT WRITTEN: another skill is at ${file}, and this tool did not write it. It was left as it is.`];
    case 'tracked':
      return [
        `NOT WRITTEN: ${file} is committed in this repository.`,
        'The skill this tool writes holds a path of this machine, which does not belong in a committed file.',
      ];
    case 'no-source':
      return ['NOT WRITTEN: the skill that ships with the tool could not be read.'];
  }
}

/** Writes the block into AGENTS.md, and says what happened. */
function installTheBlock(root: string): string[] {
  const commitIt = `${AGENTS_MD} is a file of the project, not of this machine. Commit it.`;
  switch (installBlock(root)) {
    case 'created':
      return [`written into a new ${AGENTS_MD}`, commitIt];
    case 'added':
      return [`added to ${AGENTS_MD}`, commitIt];
    case 'updated':
      return [`was already in ${AGENTS_MD}, written again`, commitIt];
    case 'unchanged':
      return [`is already in ${AGENTS_MD}, as this version of the tool writes it`];
    case 'broken':
      return [`NOT WRITTEN: ${BLOCK_IS_BROKEN}.`, 'Repair it by hand: put the end line back, or take the start line out.'];
  }
}

export async function installCommand(args: readonly string[], io: Io): Promise<ExitCode> {
  const start = readOptions({ command: 'install', usage: INSTALL_USAGE, values: ['agent'], switches: ['agents-md'] }, args, io);
  if (start.done) return start.code;
  const named = start.options.agent;
  if (named !== undefined && named !== EVERY_AGENT && agentNamed(named) === undefined) {
    return start.cannotRun(`the tool knows no agent named "${named}". Names: ${agentNames()}`);
  }

  // A policy is needed first: without one, the git hook would block every push.
  const clone = findClone(start.cannotRun);
  if (!clone.ok) return clone.code;
  const { policy, root } = clone;

  const launcher = currentLauncher();
  if (looksTemporary(launcher.cli)) {
    io.out('gotreceipts install: REFUSED: the tool is running from a temporary folder, the kind "npx" downloads into.');
    io.out('A hook that points there would break when that folder is cleaned.');
    io.out('Install the tool first (npm install --save-dev gotreceipts, or npm install --global gotreceipts),');
    io.out('then run "gotreceipts install" again.');
    io.out('Nothing was changed.');
    return EXIT.REFUSED;
  }

  const chosen = chooseAgents(root, named);
  const parts: readonly (readonly [name: string, part: () => string[]])[] = [
    [PART.gitHook, () => installGitHook(root, policy, launcher)],
    ...chosen.agents.map((agent) => [PART.agentHook(agent), () => installAgentHook(agent, root, launcher)] as const),
    ...skillPlacesOf(chosen.agents).map((place) => [PART.skill(place.readers), () => installTheSkill(root, place, launcher)] as const),
    ...(start.options['agents-md'] === true ? [[PART.block, () => installTheBlock(root)] as const] : []),
  ];

  io.out('gotreceipts install:');
  for (const line of partLines(PART.agents, chosen.said)) io.out(`  ${line}`);
  // Each part is tried, whatever happened to the one before it.
  for (const [name, part] of parts) {
    for (const line of partLines(name, attempt(part))) io.out(`  ${line}`);
  }
  io.out('');
  // The verdict comes from a fresh look at the clone, not from what the parts said.
  return reportOn(io, root, policy);
}

// --- uninstall ---

/** What one part says after "uninstall". */
interface Removal {
  readonly said: string;
  /** True when something of this tool is still there. */
  readonly failed: boolean;
  /** True when there was nothing of this tool to remove. Such a part is only named where it is expected. */
  readonly nothingThere: boolean;
}

const NOTHING_THERE: Removal = { said: 'was not installed, nothing to remove', failed: false, nothingThere: true };

function removed(said: string): Removal {
  return { said, failed: false, nothingThere: false };
}

function notRemoved(why: string): Removal {
  return { said: `NOT REMOVED: ${why}`, failed: true, nothingThere: false };
}

const GIT_HOOK_REMOVED: Readonly<Record<UninstallOutcome, Removal>> = {
  removed: removed('removed'),
  'removed-and-restored-older': removed(`removed. The hook kept as ${keptName('pre-push')} is back in its place`),
  'not-installed': NOTHING_THERE,
  'not-ours': removed('a hook is there that this tool did not write. It was left as it is'),
};

const SKILL_REMOVED = (file: string): Readonly<Record<SkillUninstall, Removal>> => ({
  removed: removed(`removed from ${file}`),
  'not-installed': NOTHING_THERE,
  'not-ours': removed('a skill is there that this tool did not write. It was left as it is'),
});

function removeGitHook(root: string): Removal {
  const place = findHooksFolder(root);
  if (place.kind === 'unknown') return notRemoved('git could not say where its hooks folder is');
  if (place.kind === 'custom') {
    const looksIn = `git looks for hooks in "${place.setting}"`;
    // The tool never wrote there. But a shared hook that still calls it still checks every push.
    const shared = readSharedHook(place.folder, 'pre-push');
    if (shared.calls) {
      const file = shownPath(root, shared.file).shown;
      return notRemoved(`${looksIn}, and ${file} holds the line that calls the tool. The tool did not write that file: take the line out by hand`);
    }
    return removed(`${looksIn}. The tool never wrote there, so there is nothing to remove`);
  }
  return GIT_HOOK_REMOVED[uninstallHook(place.folder, 'pre-push')];
}

function removeAgentHook(agent: Agent, root: string): Removal {
  switch (agent.uninstallHook(root)) {
    case 'unreadable':
      return notRemoved(`${agent.hookFile} could not be read. Nothing in it was changed`);
    case 'removed':
      return removed(`removed from ${agent.hookFile}`);
    case 'not-installed':
      return NOTHING_THERE;
  }
}

function removeTheBlock(root: string): Removal {
  switch (uninstallBlock(root)) {
    case 'removed':
      return removed(`removed from ${AGENTS_MD}. The rest of the file is as it was. Commit the change.`);
    case 'removed-with-file':
      return removed(`removed, and ${AGENTS_MD} with it: the file held nothing else. Commit the change.`);
    case 'broken':
      return notRemoved(BLOCK_IS_BROKEN);
    case 'not-installed':
      return NOTHING_THERE;
  }
}

/** One part of "uninstall": its name, how it is removed, and whether it is named when nothing of it was there. */
interface RemovalPart {
  readonly name: string;
  readonly remove: () => Removal;
  readonly expected: boolean;
}

export async function uninstallCommand(args: readonly string[], io: Io): Promise<ExitCode> {
  const start = readOptions({ command: 'uninstall', usage: UNINSTALL_USAGE }, args, io);
  if (start.done) return start.code;

  // No policy is needed to leave. A repository with a broken policy must still be able to uninstall.
  const root = repoRoot(process.cwd());
  if (root === undefined) return start.cannotRun('this folder is not inside a git repository');

  // Every agent the tool knows is looked at, used here or not: "install --agent" may have set one up.
  // Which agents are used here is asked first. The removal can take the very folder that says so.
  const usedHere = agentsFoundHere(root);
  const parts: readonly RemovalPart[] = [
    { name: PART.gitHook, remove: () => removeGitHook(root), expected: true },
    ...AGENTS.map((agent) => ({
      name: PART.agentHook(agent),
      remove: () => removeAgentHook(agent, root),
      expected: usedHere.includes(agent),
    })),
    ...skillPlacesOf(AGENTS).map(({ file, readers }) => {
      // A skill file is named after those of its readers that are used here. One that an agent
      // left behind, with none of its readers here any more, is named after all of them.
      const here = readers.filter((agent) => usedHere.includes(agent));
      return {
        name: PART.skill(here.length > 0 ? here : readers),
        remove: () => SKILL_REMOVED(file)[uninstallSkill(root, file)],
        expected: here.length > 0,
      };
    }),
    // The block is written on request only, so it is only named when it was there.
    { name: PART.block, remove: () => removeTheBlock(root), expected: false },
  ];

  io.out('gotreceipts uninstall:');
  // Each part is tried, whatever happened to the one before it.
  let failed = false;
  for (const { name, remove, expected } of parts) {
    let removal: Removal;
    try {
      removal = remove();
    } catch (error) {
      removal = notRemoved(`an error stopped this part: ${reasonOf(error)}`);
    }
    if (removal.failed) failed = true;
    if (removal.nothingThere && !expected) continue;
    io.out(`  ${name}: ${removal.said}`);
  }

  if (failed) return EXIT.REFUSED;
  io.out('From now on, nothing in this clone is checked by this tool.');
  return EXIT.PASS;
}

// --- doctor ---

export async function doctorCommand(args: readonly string[], io: Io): Promise<ExitCode> {
  const start = readOptions({ command: 'doctor', usage: DOCTOR_USAGE }, args, io);
  if (start.done) return start.code;
  const clone = findClone(start.cannotRun);
  if (!clone.ok) return clone.code;

  io.out('gotreceipts doctor: what is enforced in this clone');
  io.out('');
  const code = reportOn(io, clone.root, clone.policy);
  if (code !== EXIT.PASS) io.out('To put the hooks in place: gotreceipts install');
  return code;
}
