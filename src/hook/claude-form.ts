import { isObject, type JsonObject } from '../json.ts';
import { readJsonInput } from './agent-call.ts';

/**
 * The form of a hook call that Claude Code introduced, and that Codex took over as it is.
 *
 * Both agents describe a call with the same names: "tool_name", "tool_input", and "cwd" for
 * the folder the agent works in. Both take a decision in the same place:
 * "hookSpecificOutput.permissionDecision", with the reason next to it. So reading the one and
 * writing the other is here once, for the two of them. What each agent does with it is in its
 * own file.
 */

/** What the agent says about the call it is about to make, as far as a hook reads it. */
export interface Call {
  /** The name of the tool, or undefined when the input names none. */
  readonly tool: string | undefined;
  readonly toolInput: JsonObject;
  /** The folder the agent works in. A relative path of a file is counted from it. */
  readonly cwd: string;
}

/** Reads the input. One that cannot be read holds nothing to check, and that is not an error here. */
export function readCall(input: string): Call {
  const { tool_name: tool, tool_input: toolInput, cwd } = readJsonInput(input) ?? {};
  return {
    tool: typeof tool === 'string' ? tool : undefined,
    toolInput: isObject(toolInput) ? toolInput : {},
    cwd: typeof cwd === 'string' && cwd !== '' ? cwd : process.cwd(),
  };
}

/** The answer that refuses a call ("deny"), or that has the agent ask its user first ("ask"). */
export function decision(kind: 'deny' | 'ask', reason: string): string {
  return JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: kind, permissionDecisionReason: reason },
  });
}
