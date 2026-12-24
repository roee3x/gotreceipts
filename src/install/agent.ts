import { startLine, type Launcher } from './hook-script.ts';

/**
 * One coding agent the tool can set up, as "install", "uninstall" and "doctor" see it.
 *
 * Every agent gets the same three things: a hook that is called before the agent runs a shell
 * command or changes a file, the skill, and its lines in the report. What differs from agent
 * to agent is where its hook is written and in which form. That part is the agent's own file
 * in this folder. Everything else is written once, for all of them.
 */
export interface Agent {
  /** The name as it is typed after "--agent", and after "gotreceipts hook". */
  readonly name: string;
  /** The name as it is printed. */
  readonly title: string;
  /**
   * What shows that the agent is used here: the folders it keeps its own settings in, in the
   * home folder of the user, and the folders or files it keeps in a project. One of them that
   * exists is enough. A folder that several agents share shows nothing, so it is not named.
   */
  readonly homeMarks: readonly string[];
  readonly projectMarks: readonly string[];
  /** The file its hook is written into, relative to the top of the repository. */
  readonly hookFile: string;
  /** The file it reads the skill from, relative to the top of the repository. */
  readonly skillFile: string;
  /**
   * True when the agent can ask its user before it edits a protected file. An agent that
   * cannot ask edits the file, and its user is shown a warning. The report tells the two apart.
   */
  readonly asksBeforeAnEdit: boolean;
  /** What a person has to do before the agent calls a hook that was just written. Left out when nothing. */
  readonly afterInstall?: readonly string[];
  /**
   * What must be true before the agent calls its hook, and the tool cannot see. It is said
   * under a hook that is in place, so that "in place" does not read as more than was seen.
   */
  readonly unseen?: string;
  readonly readHook: (root: string) => AgentState;
  readonly installHook: (root: string, launcher: Launcher) => AgentInstall;
  readonly uninstallHook: (root: string) => AgentUninstall;
}

export type AgentState =
  | { readonly kind: 'none' }
  | {
      readonly kind: 'installed';
      readonly cli: string | undefined;
      /** False when the hook was written by a version of the tool that covered fewer tools of the agent. */
      readonly current: boolean;
    }
  /** The hook is in the file, and the file switches it off. `with` is what does it, as the file has it. */
  | { readonly kind: 'off'; readonly with: string }
  | { readonly kind: 'unreadable'; readonly reason: string };

export type AgentInstall =
  | { readonly outcome: 'written' | 'updated'; readonly newlyExcluded: boolean }
  | { readonly outcome: 'unreadable'; readonly reason: string }
  /** The file is committed. A path of this machine does not belong in it. */
  | { readonly outcome: 'tracked' }
  | { readonly outcome: 'unsafe-path' };

export type AgentUninstall = 'removed' | 'not-installed' | 'unreadable';

// --- the line an agent runs for its hook ---

/** What such a line ends with. It is how a line of this tool is told from the lines of others. */
function ending(hook: string): string {
  return ` hook ${hook}`;
}

/**
 * The command line an agent runs for its hook: where the tool is on this machine, and the name
 * of the hook. Undefined when the path of the tool holds a character that would break out of
 * the quotes around it.
 */
export function hookCommandLine(launcher: Launcher, hook: string): string | undefined {
  const start = startLine(launcher);
  return start === undefined ? undefined : `${start}${ending(hook)}`;
}

/** True for a command line that calls this tool for that hook. */
export function isHookCommandLine(command: unknown, hook: string): command is string {
  return typeof command === 'string' && command.trimEnd().endsWith(ending(hook));
}

/** The entry file such a command line calls, or undefined when the line does not say. */
export function cliOfCommandLine(command: string, hook: string): string | undefined {
  const line = command.trimEnd();
  const before = 'node "';
  const after = `"${ending(hook)}`;
  if (!line.startsWith(before) || !line.endsWith(after) || line.length < before.length + after.length) return undefined;
  return line.slice(before.length, -after.length);
}
