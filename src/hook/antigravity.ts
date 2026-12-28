import { EXIT, type ExitCode } from '../exit-codes.ts';
import { isObject, type JsonObject } from '../json.ts';
import type { Io } from '../main.ts';
import { readJsonInput, ruleOnCommand, ruleOnEdits, type Ruling } from './agent-call.ts';

/**
 * The hook Antigravity calls before it uses a tool (its "PreToolUse" event).
 *
 * This file holds only what is Antigravity's own: the form of its input and of its answer.
 * What is asked about the call is the same for every agent, and it is in agent-call.ts.
 *
 * The input. The tool and what it is given are in "toolCall": its "name", and its "args".
 * The tool that runs a shell command has the command in "args.CommandLine". The two tools
 * that change a file have the file in "args.Path". The folder the agent works in is "cwd",
 * and it is empty for a conversation with no workspace. Then the first of "workspacePaths"
 * stands in. Antigravity starts the hook in the folder of the hooks file, so the folder the
 * hook runs in says less than either.
 *
 * The answer. A refusal is {"decision": "deny", "reason": ...}, and the agent is given the
 * reason. Before an edit of a protected file the answer is "force_ask": its page says that
 * one "Always prompts you for approval, ignoring cached permissions." The plain "ask" does
 * not ask when the user allowed edits once for good, and a protected file is the one edit
 * such a general yes was not meant for. In a run with nobody to ask, Antigravity refuses a
 * call that was answered with "force_ask".
 *
 * For a call that passes it prints nothing. The page asks a hook for a JSON answer every
 * time. An empty one was tried: the call went on, and nothing was written to the log. And
 * the page says what happens to an answer Antigravity cannot read: it is "logged and ignored
 * so the agent continues as if the hook produced no output". A hook that says nothing cannot
 * change what Antigravity would have done, and that is what a pass means.
 *
 * Built from the Antigravity hooks page, read on 2026-12-23, and tried the same day with its
 * command-line program (agy 1.0.10): the input in this form, the refusal, and both ways of
 * asking were seen. It was not tried in the Antigravity app or the IDE.
 */

/** The folder a path that is not whole is counted from. */
function workFolder(call: JsonObject): string {
  const { cwd, workspacePaths } = call;
  if (typeof cwd === 'string' && cwd !== '') return cwd;
  const first: unknown = Array.isArray(workspacePaths) ? workspacePaths[0] : undefined;
  return typeof first === 'string' && first !== '' ? first : process.cwd();
}

/** Tells Antigravity what was ruled. It always ends with the exit code for "the hook ran". */
function answer(io: Io, ruling: Ruling): ExitCode {
  if (ruling.kind !== 'pass') io.out(JSON.stringify({ decision: ruling.kind === 'deny' ? 'deny' : 'force_ask', reason: ruling.reason }));
  return EXIT.PASS;
}

export function antigravityHook(input: string, io: Io): ExitCode {
  const call = readJsonInput(input) ?? {};
  const toolCall = isObject(call['toolCall']) ? call['toolCall'] : {};
  const args = isObject(toolCall['args']) ? toolCall['args'] : {};

  const command = args['CommandLine'];
  if (typeof command === 'string') return answer(io, ruleOnCommand(command));

  const file = args['Path'];
  if (typeof file === 'string' && file !== '') return answer(io, ruleOnEdits([file], workFolder(call)));

  io.err('gotreceipts antigravity hook: the input holds no shell command and no file, so nothing was checked.');
  return EXIT.PASS;
}
