import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import type { Agent } from './agent.ts';
import { antigravity } from './antigravity.ts';
import { claudeCode } from './claude-code.ts';
import { codex } from './codex.ts';
import { openCode } from './opencode.ts';

/**
 * The coding agents the tool knows, and the one question that decides which of them count in
 * a clone: is the agent used here?
 *
 * "install" sets up the agents that are used here, and "doctor" reports on the same ones. An
 * agent that is on the machine and has no hook in this clone is not told "no" early, so it is
 * part of the verdict. An agent that is not here at all gets no file and no line.
 */

/** The agents the tool knows, in the order they are reported. */
export const AGENTS: readonly Agent[] = [claudeCode, codex, antigravity, openCode];

/** The word that stands for every agent the tool knows, after "--agent". */
export const EVERY_AGENT = 'all';

export function agentNamed(name: string): Agent | undefined {
  return AGENTS.find((agent) => agent.name === name);
}

/** What a person can type after "--agent", as it is printed. */
export function agentNames(): string {
  return `${AGENTS.map((agent) => agent.name).join(', ')}, or "${EVERY_AGENT}" for every one of them`;
}

/** True when the agent has left one of its marks in the home folder of the user, or in the project. */
function isUsedHere(agent: Agent, home: string, root: string): boolean {
  return agent.homeMarks.some((mark) => existsSync(join(home, mark))) || agent.projectMarks.some((mark) => existsSync(join(root, mark)));
}

/** The agents that are used on this machine or in this project. */
export function agentsFoundHere(root: string): Agent[] {
  const home = homedir();
  return AGENTS.filter((agent) => isUsedHere(agent, home, root));
}

/** One skill file, and the agents that read it. Several agents can read the same file. */
export interface SkillPlace {
  readonly file: string;
  readonly readers: readonly Agent[];
}

/** The skill files of these agents, each once, in the order of the agents. */
export function skillPlacesOf(agents: readonly Agent[]): SkillPlace[] {
  const files = [...new Set(agents.map((agent) => agent.skillFile))];
  return files.map((file) => ({ file, readers: agents.filter((agent) => agent.skillFile === file) }));
}
