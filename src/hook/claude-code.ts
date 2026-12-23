import { EXIT, type ExitCode } from '../exit-codes.ts';
import { isObject, type JsonObject } from '../json.ts';
import type { Io } from '../main.ts';
import { readJsonInput, ruleOnCommand, ruleOnEdit, type Ruling } from './agent-call.ts';

/**
 * The hook Claude Code calls before it uses a tool (its "PreToolUse" event).
 *
 * This file holds only what is Claude Code's own: how it describes a call, and how it wants
 * the answer. What is asked about the call is the same for every agent, and it is in
 * agent-call.ts: a command that goes around the gate is denied, an edit of a protected file
 * is put to the user, and everything else passes.
 *
 * Checked against the Claude Code hooks reference on 2026-11-27, with Claude Code 2.1.332:
 * the input holds "cwd" and "tool_input"; "tool_input.command" for the Bash and the PowerShell
 * tool, "tool_input.file_path" for the Write and the Edit tool; and a decision is returned as
 * "hookSpecificOutput.permissionDecision", which may be "deny" or "ask". With "ask", the
 * reason is shown to the user. In a run with no one to ask, Claude Code denies the call.
 *
 * For a call that passes it prints nothing, and the call goes on as it would have.
 */

/** Tells Claude Code what was ruled. It always ends with the exit code for "the hook ran". */
function answer(io: Io, ruling: Ruling): ExitCode {
  if (ruling.kind !== 'pass') {
    io.out(
      JSON.stringify({
        hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: ruling.kind, permissionDecisionReason: ruling.reason },
      }),
    );
  }
  return EXIT.PASS;
}

/** What Claude Code says about the call it is about to make, as far as this hook reads it. */
interface Call {
  readonly toolInput: JsonObject;
  /** The folder the agent works in. A relative path of a file is counted from it. */
  readonly cwd: string;
}

/** Reads the input. One that cannot be read holds nothing to check, and that is not an error here. */
function readCall(input: string): Call {
  const { tool_input: toolInput, cwd } = readJsonInput(input) ?? {};
  return {
    toolInput: isObject(toolInput) ? toolInput : {},
    cwd: typeof cwd === 'string' && cwd !== '' ? cwd : process.cwd(),
  };
}

export function claudeCodeHook(input: string, io: Io): ExitCode {
  const { toolInput, cwd } = readCall(input);

  const command = toolInput['command'];
  if (typeof command === 'string') return answer(io, ruleOnCommand(command));

  // The edit tools name the file as "file_path". The notebook tool names it "notebook_path".
  const file = toolInput['file_path'] ?? toolInput['notebook_path'];
  if (typeof file === 'string' && file !== '') return answer(io, ruleOnEdit(file, cwd));

  io.err('gotreceipts claude-code hook: the input holds no shell command and no file, so nothing was checked.');
  return EXIT.PASS;
}
