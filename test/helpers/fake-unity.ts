// A stand-in for the Unity command line tool, "unity", for the tests of the Unity stack.
//
// It does what "unity test" does as far as the gate can see: it writes a result file where
// "--output" says, or writes none, and ends with an exit code. The tests hand it cases that
// were recorded from real runs of Unity on the sample project in examples/unity.
//
// The file it reads is named by the environment variable FAKE_UNITY_STATE.

import { appendFileSync, copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

interface Run {
  /** The file whose content becomes the result file. Left out: Unity writes no result file. */
  results?: string;
  /** The exit code "unity test" ends with. */
  exit: number;
}

interface State {
  /** Every call is written here, one JSON list of arguments per line. */
  log: string;
  /** What a test run does, for each test mode: "EditMode", "PlayMode". */
  modes: Record<string, Run>;
}

const state = JSON.parse(readFileSync(process.env['FAKE_UNITY_STATE'] ?? '', 'utf8')) as State;
const args = process.argv.slice(2);
appendFileSync(state.log, `${JSON.stringify(args)}\n`);

function valueAfter(flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
}

if (args[0] !== 'test') {
  console.error(`fake unity: only "unity test" is played here, not "unity ${args.join(' ')}"`);
  process.exit(70);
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
