import { EXIT, type ExitCode } from '../exit-codes.ts';
import { isObject } from '../json.ts';
import type { Io } from '../main.ts';
import { readJsonInput, ruleOnCommand, ruleOnEdits, type Ruling } from './agent-call.ts';
import { filesOfPatch } from './patch-files.ts';

/**
 * The hook for OpenCode. OpenCode does not start a program before it uses a tool: it calls its
 * plugins. So "install" writes a small plugin, and the plugin starts this hook with the call
 * on its input. The plugin is in ../install/opencode-plugin.ts.
 *
 * This file holds only what is OpenCode's own: the form of the call and of the answer. What is
 * asked about the call is the same for every agent, and it is in agent-call.ts.
 *
 * The input is what the plugin hands over: the name of the tool ("tool"), what OpenCode gives
 * that tool ("args"), and the folder of the project ("cwd"). The tool that runs a shell command
 * has the command in "args.command". The two tools that change one file have the file in
 * "args.filePath". The tool that changes several files at once has one text for all of them in
 * "args.patchText", in the form Codex uses, so the names of the files are read out of it the
 * same way. Which tools are handed over at all is the plugin's list, as it is the matcher's in
 * the hooks file of another agent. A tool that only reads is not on it.
 *
 * The answer is read by the plugin. A refusal is {"decision": "deny", "reason": ...}. The
 * plugin stops the call with an error, and OpenCode gives the text of the error to the agent.
 *
 * OpenCode cannot be made to ask its user from here. A plugin can stop a call or let it go on,
 * and the question OpenCode asks by itself is only asked where its own settings say "ask". So
 * an edit of a protected file is treated as with Codex: it goes on, and the answer is
 * {"decision": "warn", "toUser": ..., "toAgent": ...}. The plugin has OpenCode show the first
 * text to the user, and adds the second to what the agent is told the tool returned. The
 * approval such a change needs is asked for where it always is: by the push hook and the merge
 * command.
 *
 * For a call that passes it prints nothing, and the plugin lets the call go on.
 *
 * Tried on 2026-12-23 with the real program, opencode 1.18.2 and 1.19.6: the input in this
 * form for "bash", "write" and "edit", the refusal with its reason reaching the agent, and the
 * added words reaching the agent. The patch tool was not seen in a run: OpenCode gives it only
 * to some models. Its argument was read from the program.
 */

/** Tells the plugin what was ruled. It always ends with the exit code for "the hook ran". */
function answer(io: Io, ruling: Ruling): ExitCode {
  if (ruling.kind === 'deny') io.out(JSON.stringify({ decision: 'deny', reason: ruling.reason }));
  // No refusal and no question: the edit goes on. The two texts stand in for the question.
  if (ruling.kind === 'ask') io.out(JSON.stringify({ decision: 'warn', toUser: ruling.unasked.toUser, toAgent: ruling.unasked.toAgent }));
  return EXIT.PASS;
}

export function openCodeHook(input: string, io: Io): ExitCode {
  const call = readJsonInput(input) ?? {};
  const args = isObject(call['args']) ? call['args'] : {};
  // The folder a path that is not whole is counted from.
  const cwd = typeof call['cwd'] === 'string' && call['cwd'] !== '' ? call['cwd'] : process.cwd();

  const command = args['command'];
  if (typeof command === 'string') return answer(io, ruleOnCommand(command));

  // The text of a patch is the content of files. It is not a command, and it is not read as one.
  const patch = args['patchText'];
  if (typeof patch === 'string') {
    const files = filesOfPatch(patch);
    if (files.length > 0) return answer(io, ruleOnEdits(files, cwd));
    io.err('gotreceipts opencode hook: the patch names no file, so nothing was checked.');
    return EXIT.PASS;
  }

  const file = args['filePath'];
  if (typeof file === 'string' && file !== '') return answer(io, ruleOnEdits([file], cwd));

  io.err('gotreceipts opencode hook: the input holds no shell command, no file and no patch, so nothing was checked.');
  return EXIT.PASS;
}
