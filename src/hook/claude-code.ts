import { EXIT, type ExitCode } from '../exit-codes.ts';
import type { Io } from '../main.ts';
import { ruleOnCommand, ruleOnEdits, type Ruling } from './agent-call.ts';
import { decision, readCall } from './claude-form.ts';

/**
 * The hook Claude Code calls before it uses a tool (its "PreToolUse" event).
 *
 * This file holds only what is Claude Code's own: which of its tools hold what, and that it
 * can ask its user. What is asked about the call is the same for every agent, and it is in
 * agent-call.ts: a command that goes around the gate is denied, an edit of a protected file
 * is put to the user, and everything else passes. The form of the input and of the answer is
 * in claude-form.ts, because Codex uses the same one.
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
  if (ruling.kind !== 'pass') io.out(decision(ruling.kind, ruling.reason));
  return EXIT.PASS;
}

export function claudeCodeHook(input: string, io: Io): ExitCode {
  const { toolInput, cwd } = readCall(input);

  const command = toolInput['command'];
  if (typeof command === 'string') return answer(io, ruleOnCommand(command));

  // The edit tools name the file as "file_path". The notebook tool names it "notebook_path".
  const file = toolInput['file_path'] ?? toolInput['notebook_path'];
  if (typeof file === 'string' && file !== '') return answer(io, ruleOnEdits([file], cwd));

  io.err('gotreceipts claude-code hook: the input holds no shell command and no file, so nothing was checked.');
  return EXIT.PASS;
}
