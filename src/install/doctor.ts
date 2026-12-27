import { existsSync } from 'node:fs';

import { findDocker, type Found } from '../docker/image.ts';
import { pathInRepository } from '../hook/agent-call.ts';
import { inWords } from '../listing.ts';
import type { Io } from '../main.ts';
import { alwaysProtected, isProtectedPath, POLICY_FILE_NAME, protectedPatterns, type Policy } from '../policy/policy.ts';
import type { Agent } from './agent.ts';
import { agentsFoundHere, skillPlacesOf, type SkillPlace } from './agents.ts';
import { AGENTS_MD, readBlockState, type BlockState } from './agents-md.ts';
import { keptName } from './hook-script.ts';
import { currentLauncher, findHooksFolder, readHookState, readSharedHook, type HookName } from './hooks.ts';
import { readSkillState, type SkillState } from './skill.ts';

/**
 * What "doctor" and "install" say about one clone. The file has three parts:
 *
 *   looking     what is in place here: the policy, the push hook, and for every coding agent
 *               that is used here its hook and its skill. It changes nothing.
 *   the rows    one row for each of them, in words.
 *   two lists   what this clone stops from now on, and, just as plainly, what it does not.
 */

// --- looking ---

/** The hook file a person edits in a shared hooks folder, as it is printed and as the policy sees it. */
export interface SharedHookPlace {
  /** Counted from the top of the repository when the file is inside it, else its full path. */
  readonly shown: string;
  /** Whether the policy lists the file as protected. Undefined for a file outside the repository, which no policy can protect. */
  readonly protected: boolean | undefined;
}

/** What was found about one git hook in this clone. */
export type HookFinding =
  | { readonly state: 'installed'; readonly keptOlder: boolean }
  /** The hook is there, and the tool it calls is not. */
  | { readonly state: 'broken'; readonly cli: string | undefined }
  | { readonly state: 'missing' }
  /** Another hook holds the place. */
  | { readonly state: 'foreign' }
  /** Git looks for hooks in another folder, so the tool does not write one. The hook a person edits there does not call the tool. */
  | { readonly state: 'custom-folder'; readonly setting: string; readonly hook: SharedHookPlace }
  /** Git looks for hooks in another folder, and the hook a person edits there holds the line that calls the tool. */
  | { readonly state: 'shared'; readonly setting: string; readonly hook: SharedHookPlace }
  | { readonly state: 'unknown' };

/** What was found about the hook of one coding agent in this clone. */
export type AgentFinding =
  | { readonly state: 'installed' }
  /** The hook was written by an older version of the tool and is called for fewer tools of the agent. */
  | { readonly state: 'outdated' }
  /** The hook is in the agent's file, and the file switches it off. `with` is what does it. */
  | { readonly state: 'off'; readonly with: string }
  | { readonly state: 'broken'; readonly cli: string | undefined }
  | { readonly state: 'missing' }
  | { readonly state: 'unreadable'; readonly reason: string };

/** One coding agent that is used here, and what was found about its hook. */
export interface AgentReport {
  readonly agent: Agent;
  readonly hook: AgentFinding;
}

/** One skill file, the agents that read it, and what was found there. */
export interface SkillReport extends SkillPlace {
  readonly state: SkillState;
}

export interface Inspection {
  readonly levels: number;
  /** The branch patterns the policy sets a level for. */
  readonly guarded: readonly string[];
  /** How many protected files or patterns the policy lists, on top of the ones that are always protected. */
  readonly protectedListed: number;
  /**
   * Set when the policy runs its checks in a Docker image: the file that builds the image,
   * and whether Docker answers on this machine.
   */
  readonly image?: { readonly file: string; readonly docker: Found };
  /** The names of those whose signature counts as an approval. Empty: the policy is not locked. */
  readonly signers: readonly string[];
  /** The branch patterns that ask for an approval of every commit. */
  readonly approvalBranches: readonly string[];
  /** True when the policy says records and approvals travel to the remote. */
  readonly travel: boolean;
  readonly prePush: HookFinding;
  /** The coding agents that are used on this machine or in this project. Empty: none was found. */
  readonly agents: readonly AgentReport[];
  /** The skill explains the gate to the agent. It is reported, and it is no part of the verdict. */
  readonly skills: readonly SkillReport[];
  /** The block in AGENTS.md. Like the skill, it is reported and no part of the verdict. */
  readonly block: BlockState;
}

/** True when the tool a hook calls is still where the hook says. */
function isThere(cli: string | undefined): cli is string {
  return cli !== undefined && existsSync(cli);
}

/**
 * A file as it is printed: counted from the top of the repository when it is inside it, else
 * its full path. `inside` is the first of the two, and undefined for a file outside.
 */
export function shownPath(root: string, file: string): { readonly inside: string | undefined; readonly shown: string } {
  const inside = pathInRepository(root, root, file);
  return { inside, shown: inside ?? file.replace(/\\/g, '/') };
}

/** What was found about one git hook. "install" asks this too, for the advice it gives about a shared folder. */
export function inspectHook(root: string, policy: Policy, name: HookName): HookFinding {
  const place = findHooksFolder(root);
  if (place.kind === 'unknown') return { state: 'unknown' };
  if (place.kind === 'custom') {
    const shared = readSharedHook(place.folder, name);
    const { inside, shown } = shownPath(root, shared.file);
    const hook: SharedHookPlace = { shown, protected: inside === undefined ? undefined : isProtectedPath(policy, inside) };
    return { state: shared.calls ? 'shared' : 'custom-folder', setting: place.setting, hook };
  }

  const state = readHookState(place.folder, name);
  if (state.kind === 'none') return { state: 'missing' };
  if (state.kind === 'foreign') return { state: 'foreign' };
  if (!isThere(state.cli)) return { state: 'broken', cli: state.cli };
  return { state: 'installed', keptOlder: state.keptOlder };
}

function inspectAgent(root: string, agent: Agent): AgentFinding {
  const state = agent.readHook(root);
  if (state.kind === 'none') return { state: 'missing' };
  if (state.kind === 'unreadable') return { state: 'unreadable', reason: state.reason };
  if (state.kind === 'off') return { state: 'off', with: state.with };
  if (!isThere(state.cli)) return { state: 'broken', cli: state.cli };
  return { state: state.current ? 'installed' : 'outdated' };
}

/** Looks at this clone and says what is in place. It changes nothing. */
export function inspect(root: string, policy: Policy): Inspection {
  const agents = agentsFoundHere(root);
  const launcher = currentLauncher();
  return {
    levels: policy.levels.length,
    guarded: policy.tiers.map((tier) => tier.branch),
    protectedListed: protectedPatterns(policy).length - alwaysProtected(policy).length,
    ...(policy.docker === undefined ? {} : { image: { file: policy.docker.file, docker: findDocker() } }),
    signers: (policy.approval?.signers ?? []).map((signer) => signer.name),
    approvalBranches: policy.tiers.filter((tier) => tier.needsApproval === true).map((tier) => tier.branch),
    travel: policy.travel === true,
    prePush: inspectHook(root, policy, 'pre-push'),
    agents: agents.map((agent) => ({ agent, hook: inspectAgent(root, agent) })),
    skills: skillPlacesOf(agents).map((place) => ({ ...place, state: readSkillState(root, place.file, launcher) })),
    block: readBlockState(root),
  };
}

/** The facts the two lists and the verdict turn on. */
interface Standing {
  /** The push hook is in place and can find its tool, or the shared hook holds the line that calls the tool. */
  readonly pushHook: boolean;
  /** The agents whose hook stops the merge commands. A hook of an older version still does. */
  readonly stopped: readonly Agent[];
  /** The agents whose hook is the one this version writes, so it is also called before an edit of a file. */
  readonly current: readonly Agent[];
  /** Those of them that ask their user before an edit of a protected file. */
  readonly asked: readonly Agent[];
  /** Those of them that cannot ask. They are refused the edit. */
  readonly refused: readonly Agent[];
  /** The policy lists a signer, so an approval can be asked for. */
  readonly locked: boolean;
}

function standingOf(inspection: Inspection): Standing {
  const withHook = (...states: AgentFinding['state'][]): Agent[] =>
    inspection.agents.filter((report) => states.includes(report.hook.state)).map((report) => report.agent);
  const current = withHook('installed');
  return {
    pushHook: inspection.prePush.state === 'installed' || inspection.prePush.state === 'shared',
    stopped: withHook('installed', 'outdated'),
    current,
    asked: current.filter((agent) => agent.asksBeforeAnEdit),
    refused: current.filter((agent) => !agent.asksBeforeAnEdit),
    locked: inspection.signers.length > 0,
  };
}

/** The agents as they are named in a sentence: "Claude Code", or "Claude Code and one more". */
function namesOf(agents: readonly Agent[]): string {
  return inWords(agents.map((agent) => agent.title));
}

// --- the rows ---

/** The names of the parts "install" puts in place. The report and the lines of "install" use the same ones. */
export const PART = {
  agents: 'coding agents',
  gitHook: 'git pre-push hook',
  agentHook: (agent: Agent): string => `${agent.title} hook`,
  skill: (readers: readonly Agent[]): string => `${namesOf(readers)} skill`,
  block: `${AGENTS_MD} block`,
} as const;

/** The line that tells a hook in a shared hooks folder to call the tool. */
export const SHARED_HOOK_LINE = 'gotreceipts hook pre-push "$@"';

/**
 * What is said about protecting a shared hook that is not protected yet, or cannot be. Once
 * that hook calls the tool, it is part of the gate, and an edit of it can switch the gate off.
 */
export const SHARED_HOOK_WORDS = {
  protectIt: (hook: SharedHookPlace): string =>
    `list "${hook.shown}" under "protected" in ${POLICY_FILE_NAME}: that file is part of the gate from then on`,
  outside: 'that file is outside this repository, so the policy cannot protect it',
} as const;

function policyLines(inspection: Inspection): string[] {
  const levels = `${inspection.levels} ${inspection.levels === 1 ? 'level' : 'levels'}`;
  const branches = inspection.guarded.length === 0 ? 'no branch' : inspection.guarded.join(', ');
  return [`OK: ${levels}, and a level is set for ${branches}`];
}

function approvalLines(inspection: Inspection): string[] {
  const { signers, approvalBranches } = inspection;
  if (signers.length === 0) {
    return [
      'NOT LOCKED: the policy lists no signer',
      'a change to a protected file, the policy file included, needs nobody\'s signature',
      'to list one: gotreceipts signer <name>',
    ];
  }
  const count = signers.length === 1 ? '1 signer' : `${signers.length} signers`;
  const everyCommit = approvalBranches.length === 0 ? '' : `, and so does every commit into ${approvalBranches.join(', ')}`;
  return [`LOCKED: ${count} (${signers.join(', ')})`, `a change to a protected file needs a signed approval${everyCommit}`];
}

function recordLines(inspection: Inspection): string[] {
  return inspection.travel
    ? [
        'TRAVEL: a push, "approve" and "merge" send records and approvals to the remote',
        'another clone gets them with "gotreceipts fetch", and "gotreceipts audit" reads them there',
      ]
    : ['STAY IN THIS CLONE: another clone, and CI, cannot see them', 'they are sent only when someone runs "gotreceipts send"'];
}

function imageLines(image: NonNullable<Inspection['image']>): string[] {
  const where = `the checks run in the image that ${image.file} builds`;
  return image.docker.ok
    ? [`OK: Docker answers (server ${image.docker.docker.version})`, where]
    : ['NOT READY: the gate cannot run on this machine until Docker answers', image.docker.problem, where];
}

function hookLines(finding: HookFinding): string[] {
  switch (finding.state) {
    case 'installed':
      return finding.keptOlder ? ['INSTALLED', `an older hook, ${keptName('pre-push')}, runs before it`] : ['INSTALLED'];
    case 'broken':
      return [
        finding.cli === undefined
          ? 'BROKEN: the hook does not say which tool it calls'
          : `BROKEN: the hook calls a tool that is no longer there (${finding.cli})`,
        'it blocks every push until "gotreceipts install" is run again',
      ];
    case 'missing':
      return ['NOT INSTALLED'];
    case 'foreign':
      return ['NOT INSTALLED: another pre-push hook is there, and it was not written by gotreceipts'];
    case 'custom-folder':
      return [
        `NOT INSTALLED: git looks for hooks in "${finding.setting}" (the setting core.hooksPath)`,
        `the tool does not write into that folder. Add this line to ${finding.hook.shown}:`,
        `  ${SHARED_HOOK_LINE}`,
        ...(finding.hook.protected === false ? [`then ${SHARED_HOOK_WORDS.protectIt(finding.hook)}`] : []),
        ...(finding.hook.protected === undefined ? [SHARED_HOOK_WORDS.outside] : []),
      ];
    case 'shared':
      // The tool did not write that file, so the row says what was seen and no more.
      return [
        `IN THE SHARED HOOK: ${finding.hook.shown} holds the line that calls the tool`,
        `git looks for hooks in "${finding.setting}" (the setting core.hooksPath)`,
        'the tool did not write that file. It saw the line, and cannot tell whether the line is reached when the hook runs',
        ...(finding.hook.protected === false
          ? ['that file is not listed under "protected" in the policy, so a change to it needs no approval']
          : []),
        ...(finding.hook.protected === undefined ? [SHARED_HOOK_WORDS.outside] : []),
      ];
    case 'unknown':
      return ['UNKNOWN: git could not say where its hooks folder is'];
  }
}

function agentLines({ agent, hook }: AgentReport): string[] {
  switch (hook.state) {
    case 'installed':
      // The entry is in the file. Whether the agent runs it can depend on something the tool cannot see.
      return ['INSTALLED', ...(agent.unseen === undefined ? [] : [agent.unseen])];
    case 'outdated':
      return [
        'OUT OF DATE: the entry was written by an older version of the tool',
        'it stops the merge commands, and it does not ask about edits of protected files',
        'run "gotreceipts install" to write it again',
      ];
    case 'off':
      return [`SWITCHED OFF: ${agent.hookFile} holds it with ${hook.with}`, 'run "gotreceipts install" to switch it on again'];
    case 'broken':
      return [
        hook.cli === undefined
          ? 'BROKEN: the entry does not say which tool it calls'
          : `BROKEN: the entry calls a tool that is no longer there (${hook.cli})`,
        'the agent is not stopped until "gotreceipts install" is run again',
      ];
    case 'missing':
      return ['NOT INSTALLED'];
    case 'unreadable':
      return [`UNKNOWN: ${agent.hookFile} could not be read: ${hook.reason}`];
  }
}

function skillLines({ file, state }: SkillReport): string[] {
  switch (state) {
    case 'current':
      return ['INSTALLED', 'it tells the agent how to work with the gate. It stops nothing'];
    case 'outdated':
      return ['OUT OF DATE: it is not the text this version of the tool writes', 'run "gotreceipts install" to write it again'];
    case 'none':
      return ['NOT INSTALLED'];
    case 'foreign':
      return [`NOT INSTALLED: another skill is at ${file}, and it was not written by gotreceipts`];
    case 'no-source':
      return ['UNKNOWN: the skill that ships with the tool could not be read'];
  }
}

/** What is said when the block has its first line and not its last. "install" and "uninstall" say the same. */
export const BLOCK_IS_BROKEN = `${AGENTS_MD} holds the line that starts the block and not the line that ends it`;

function blockLines(state: Exclude<BlockState, 'none'>): string[] {
  switch (state) {
    case 'current':
      return ['INSTALLED', `it tells an agent that reads ${AGENTS_MD} how to work with the gate. It stops nothing`];
    case 'outdated':
      return [
        'OUT OF DATE: it is not the text this version of the tool writes',
        'run "gotreceipts install --agents-md" to write it again',
      ];
    case 'broken':
      return [`BROKEN: ${BLOCK_IS_BROKEN}`];
  }
}

/** One row of the report: a name, what was found, and any lines that say more about it. */
type Row = readonly [name: string, lines: readonly string[]];

/** The rows about the coding agents: a hook for each, and each skill file once. With no agent, one row that says so. */
function agentRows(inspection: Inspection): Row[] {
  if (inspection.agents.length === 0) {
    return [[PART.agents, ['NONE FOUND on this machine or in this project', 'to set one up anyway: gotreceipts install --agent <name>']]];
  }
  return [
    ...inspection.agents.map((report): Row => [PART.agentHook(report.agent), agentLines(report)]),
    ...inspection.skills.map((report): Row => [PART.skill(report.readers), skillLines(report)]),
  ];
}

function rowsOf(inspection: Inspection): Row[] {
  return [
    ['policy file', policyLines(inspection)],
    ['approval', approvalLines(inspection)],
    ['records', recordLines(inspection)],
    ...(inspection.image === undefined ? [] : [['docker', imageLines(inspection.image)] as Row]),
    [PART.gitHook, hookLines(inspection.prePush)],
    ...agentRows(inspection),
    // The block is written on request only, so a clone without one has no row for it.
    ...(inspection.block === 'none' ? [] : [[PART.block, blockLines(inspection.block)] as Row]),
  ];
}

// --- the two lists ---

/** One point of a list: its first line, and any lines that go on from it. */
type Point = readonly string[];

/** "the policy file" or "the policy file and 2 more that the policy lists". With an image, the files that build it are named too. */
function protectedSummary(inspection: Inspection): string {
  const listed = inspection.protectedListed;
  const always = inspection.image === undefined ? 'the policy file' : `the policy file, ${inspection.image.file} and its ignore files`;
  return listed === 0 ? always : `${always} and ${listed} more that the policy lists`;
}

/** What this clone stops. Every point follows from a hook that is in place. */
function stops(inspection: Inspection): Point[] {
  const { pushHook, stopped, asked, refused, locked } = standingOf(inspection);
  const points: Point[] = [];
  const its = (agents: readonly Agent[]): string => (agents.length === 1 ? 'its' : 'their');

  if (pushHook) {
    points.push(
      ['"git push" of a commit that has no valid record, into a branch with a level.'],
      ['A commit that edits the policy file to get itself in. It is judged by the policy that is already on the branch.'],
    );
    if (locked) points.push(['"git push" of a commit that needs an approval and has no valid one. See "approval" above for what needs one.']);
  }
  if (inspection.prePush.state === 'broken') points.push(['Every "git push", because the hook cannot find its tool.']);
  if (stopped.length > 0) {
    const who = namesOf(stopped);
    const [it, lowerIt] = stopped.length === 1 ? ['It is', 'it is'] : ['Each is', 'each is'];
    points.push(
      [
        `${who} running a bare "gh pr merge", or the same merge through "gh api".`,
        `${it} told to use "gotreceipts merge", which checks the record first.`,
      ],
      [
        `${who} running "git push --no-verify", also when the option is shortened, or a push that names another hooks folder.`,
        `${it} told to push without that option.`,
      ],
      [
        `${who} running "gotreceipts approve", "gotreceipts signer" or "gotreceipts uninstall".`,
        `They are for a person to run, and ${lowerIt} told to hand them over.`,
      ],
    );
  }
  if (asked.length > 0) {
    points.push([
      `${namesOf(asked)} changing a protected file with ${its(asked)} edit tools, without a question to the user first (${protectedSummary(inspection)}).`,
    ]);
  }
  if (refused.length > 0) {
    const [they, each] = refused.length === 1 ? ['It', 'it is'] : ['They', 'each is'];
    points.push([
      `${namesOf(refused)} changing a protected file with ${its(refused)} edit tools (${protectedSummary(inspection)}).`,
      `${they} cannot ask the user first, so the edit is refused, and ${each} told to hand the change to the user.`,
    ]);
  }
  return points.length > 0 ? points : [['Nothing. No hook of this tool is in place.']];
}

/** What this clone does not stop, whatever is installed. Said as plainly as the first list. */
function doesNotStop(inspection: Inspection): Point[] {
  const { stopped, locked } = standingOf(inspection);
  const who = namesOf(stopped);
  // What happens to a change of a protected file that no hook saw.
  const atTheDoor = locked
    ? 'Such a change is named, and refused without an approval, by the push hook and the merge command.'
    : 'Such a change is named in the output of the gate, the push hook and the merge command.';
  return [
    ['"git push --no-verify" typed by a person. That option skips every git hook.'],
    [
      'The merge button on GitHub, or a merge by a command the agent hook does not know: a script, an alias, another tool.',
      '"gotreceipts audit", run in CI after each push, names such a merge afterwards.',
    ],
    stopped.length === 0
      ? ['A coding agent. No agent hook is in place here, and where one is, it is early feedback, not a lock.']
      : [
          `Another coding agent than ${who}, and ${stopped.length === 1 ? `${who} itself` : 'each of these'} when its hook cannot run. That hook is early feedback, not a lock.`,
        ],
    [
      'An agent that looks for a way to switch the push hook off. The agent hook knows a few spellings, and such an agent finds another.',
      '"gotreceipts audit" names such a push afterwards.',
    ],
    [
      'A guarded branch that is deleted on the remote and pushed again. It counts as new, and a new branch is judged by the policy',
      'the pushed commit brings. Forbid deleting your guarded branches in the branch rules of the host.',
    ],
    ['A push from another clone. Hooks do not come with a clone: run "gotreceipts install" once in each.'],
    ['A record that someone wrote by hand inside the .git folder.'],
    locked
      ? [
          'An approval made with a key that needs no passphrase, or that sits unlocked in the background.',
          'Whatever runs on this machine can sign with such a key. The signature is as strong as the key is kept.',
        ]
      : [
          'A change to the policy file that was merged like any other change. From then on it is the policy.',
          'Listing a signer in the policy (approval.signers) closes this: such a change then needs a signature.',
        ],
    ['A protected file that is changed by a shell command. The agent hook sees only the edit tools.', atTheDoor],
  ];
}

// --- the verdict ---

/** The parts that are not in place. An empty list means everything is. */
function missingOf(inspection: Inspection): string[] {
  const { pushHook, stopped, current } = standingOf(inspection);
  return [
    ...(pushHook ? [] : ['the push hook']),
    ...inspection.agents
      .map((report) => report.agent)
      .filter((agent) => !current.includes(agent))
      // A hook of an older version is in place, and it is not the current one.
      .map((agent) => (stopped.includes(agent) ? `the current ${agent.title} hook` : `the ${agent.title} hook`)),
  ];
}

/** What is in place, as the last line says it when nothing is missing. */
function inPlace(inspection: Inspection): string {
  const agents = inspection.agents.map((report) => report.agent);
  if (agents.length === 0) return 'the push hook is in place. No coding agent was found here';
  if (agents.length === 1) return `the push hook and the ${namesOf(agents)} hook are in place`;
  return `the push hook and the hooks of ${namesOf(agents)} are in place`;
}

/**
 * The last line of "doctor" and of "install". A clone passes when the push hook is in place,
 * and so is the hook of every coding agent that is used here.
 */
export function verdictOf(inspection: Inspection): { readonly passed: boolean; readonly line: string } {
  const missing = missingOf(inspection);
  return missing.length === 0
    ? { passed: true, line: `VERDICT: PASS (${inPlace(inspection)})` }
    : { passed: false, line: `VERDICT: NOT PROTECTED (not in place: ${missing.join(', ')})` };
}

// --- printing ---

/** The width of the column of names in the rows, and the space a name has behind it at the least. */
const NAME_WIDTH = 20;
const AFTER_A_NAME = 2;

/**
 * The width for these rows. A name can be longer than the column: two agents that read the
 * skill from one file are both in its name. Then the column is as wide as that name asks,
 * for every row, so that no name runs into what is said about it.
 */
function widthFor(rows: readonly Row[]): number {
  return Math.max(NAME_WIDTH, ...rows.map(([name]) => name.length + AFTER_A_NAME));
}

function printRow(io: Io, [name, lines]: Row, width: number): void {
  const [first = '', ...more] = lines;
  io.out(`  ${name.padEnd(width)}${first}`);
  for (const line of more) io.out(`${' '.repeat(width + 2)}${line}`);
}

function printList(io: Io, title: string, points: readonly Point[]): void {
  io.out(title);
  for (const [first = '', ...more] of points) {
    io.out(`  - ${first}`);
    for (const line of more) io.out(`    ${line}`);
  }
}

/** Prints what is enforced in this clone and, just as plainly, what is not. */
export function printReport(io: Io, inspection: Inspection): void {
  const rows = rowsOf(inspection);
  const width = widthFor(rows);
  for (const row of rows) printRow(io, row, width);
  io.out('');
  printList(io, 'This clone stops:', stops(inspection));
  io.out('');
  printList(io, 'It does not stop:', doesNotStop(inspection));
  io.out('');
}
