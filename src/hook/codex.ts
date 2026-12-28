import { EXIT, type ExitCode } from '../exit-codes.ts';
import type { Io } from '../main.ts';
import { ruleOnCommand, ruleOnEdits, type Ruling } from './agent-call.ts';
import { decision, readCall } from './claude-form.ts';
import { filesOfPatch } from './patch-files.ts';

/**
 * The hook Codex calls before it uses a tool (its "PreToolUse" event).
 *
 * This file holds only what is Codex's own. What is asked about the call is the same for
 * every agent, and it is in agent-call.ts. The form of the input and of a refusal is the one
 * of Claude Code, and it is in claude-form.ts. Three things are different with Codex:
 *
 *   It changes files through one tool, "apply_patch", and gives that tool one text for all
 *   the files of an edit. The text arrives where a shell command would: in
 *   "tool_input.command". So the name of the tool says which of the two it is, and the names
 *   of the files are read out of the patch.
 *
 *   It cannot ask its user. Its page says about the answer "ask": "parsed but not supported
 *   yet. Codex marks the hook run as failed, reports the error, and continues the tool call."
 *   So an edit of a protected file is refused, like a command that goes around the gate, and
 *   the agent is told to hand the change to the user. The user makes it themselves, or with
 *   an agent that can ask.
 *
 *   At first the edit went on here, with a warning for the user. A trial with the real
 *   program showed what that is worth: the warning was on the screen, and the file was
 *   changed. A person who protects a file means that nobody changes it without them.
 *
 *   It runs a hook of a project only after the user reviewed that hook in Codex. The tool
 *   cannot see whether that happened. "install" and "doctor" say so.
 *
 * Built from the Codex hooks page (learn.chatgpt.com/docs/hooks) and from the schema and the
 * patch reader in its source (github.com/openai/codex, codex-rs/hooks and
 * codex-rs/apply-patch), all read on 2026-12-23. The page was read again on 2026-12-27: "ask"
 * is still not supported.
 *
 * Tried on 2026-12-27 with the real program, Codex 0.180.0: four commands that go around the
 * gate were refused, each with its reason reaching the agent, and a patch of the policy file
 * was told from every other patch. Tried again on 2026-12-28, with the refusal: the patch of
 * the policy file was stopped before the file was changed, and the agent told the user which
 * change it had wanted to make. The page does not say that a refusal comes before the change.
 * The program showed it.
 *
 * For a call that passes it prints nothing, and the call goes on as it would have.
 */

/** The name Codex gives a file edit, whatever name the hook was matched by. */
const PATCH_TOOL = 'apply_patch';

/** Tells Codex what was ruled. It always ends with the exit code for "the hook ran". */
function answer(io: Io, ruling: Ruling): ExitCode {
  if (ruling.kind === 'deny') io.out(decision('deny', ruling.reason));
  // The question Codex cannot ask is answered with "no".
  if (ruling.kind === 'ask') io.out(decision('deny', ruling.refusal));
  return EXIT.PASS;
}

export function codexHook(input: string, io: Io): ExitCode {
  const { tool, toolInput, cwd } = readCall(input);

  const command = toolInput['command'];
  if (typeof command !== 'string') {
    io.err('gotreceipts codex hook: the input holds no shell command and no patch, so nothing was checked.');
    return EXIT.PASS;
  }
  // The text of a patch is the content of files. It is not a command, and it is not read as one.
  if (tool !== PATCH_TOOL) return answer(io, ruleOnCommand(command));

  const files = filesOfPatch(command);
  if (files.length === 0) {
    io.err('gotreceipts codex hook: the patch names no file, so nothing was checked.');
    return EXIT.PASS;
  }
  return answer(io, ruleOnEdits(files, cwd));
}
