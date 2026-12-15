// A stand-in for the Unity command line tool, "unity", for the tests of the Unity stack.
//
// It plays the two calls the checks of the stack make, as far as the gate can see them:
//   - "unity projects verify" prints what the real tool printed, and ends with its exit code.
//   - "unity test" writes a result file where "--output" says, or writes none, and ends with
//     an exit code.
// The tests hand it cases that were recorded from real runs of Unity's tool on the sample
// project in examples/unity.
//
// An Editor that has a project open keeps the file Temp/UnityLockfile in its folder while it
// runs. The stand-in takes that file as the open Editor: "unity test" then refuses with the
// message and the exit code of the real tool, as it does for a project that is open. The look
// at the project files needs no Editor, and answers as always.
//
// The file it reads is named by the environment variable FAKE_UNITY_STATE.

import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

interface Run {
  /** The file whose content becomes the result file. Left out: Unity writes no result file. */
  results?: string;
  /** The exit code "unity test" ends with. */
  exit: number;
}

interface Verify {
  /** The file whose content "unity projects verify" prints. */
  says: string;
  /** The exit code it ends with. */
  exit: number;
}

interface State {
  /** Every call is written here, one JSON list of arguments per line. */
  log: string;
  /** What a test run does, for each test mode: "EditMode", "PlayMode". */
  modes: Record<string, Run>;
  /** What the look at the project files says. */
  verify?: Verify;
  /** The file that holds what "unity test" says about a project that is open in an Editor. */
  editorOpenSays?: string;
}

/** The exit code of "unity test" for a project that is open in an Editor. */
const EDITOR_OPEN_EXIT = 6;

const state = JSON.parse(readFileSync(process.env['FAKE_UNITY_STATE'] ?? '', 'utf8')) as State;
const args = process.argv.slice(2);
appendFileSync(state.log, `${JSON.stringify(args)}\n`);

function valueAfter(flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
}

if (args[0] === 'projects' && args[1] === 'verify') {
  if (state.verify === undefined) {
    console.error('fake unity: the test did not say what "unity projects verify" answers');
    process.exit(70);
  }
  // The recorded answers are in the form "--format human" prints. Without it, the real tool
  // prints a table with no closing line when its output is not a terminal.
  if (valueAfter('--format') !== 'human') {
    console.log('code\tseverity\tpath\tline\tmessage');
    process.exit(state.verify.exit);
  }
  process.stdout.write(readFileSync(state.verify.says, 'utf8'));
  process.exit(state.verify.exit);
}

if (args[0] !== 'test') {
  console.error(`fake unity: only "unity test" and "unity projects verify" are played here, not "unity ${args.join(' ')}"`);
  process.exit(70);
}

// The project is the first thing after "test": a folder, "." in the policy of the stack.
const project = args[1] ?? '.';
if (existsSync(join(project, 'Temp', 'UnityLockfile'))) {
  if (state.editorOpenSays !== undefined) process.stderr.write(readFileSync(state.editorOpenSays, 'utf8'));
  process.exit(EDITOR_OPEN_EXIT);
}

const mode = valueAfter('--mode') ?? '';
const run = state.modes[mode];
if (run === undefined) {
  console.error(`fake unity: the test did not say what a run in the mode "${mode}" does`);
  process.exit(70);
}

if (run.results !== undefined) {
  // "unity test" writes test-results.xml when no other place is named.
  const output = valueAfter('--output') ?? 'test-results.xml';
  mkdirSync(dirname(output), { recursive: true });
  copyFileSync(run.results, output);
}

process.exit(run.exit);
