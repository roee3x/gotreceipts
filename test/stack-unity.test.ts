// The Unity stack.
//
// Unity is not on CI's machines. So the gate is tried here against a stand-in for the Unity
// command line tool (helpers/fake-unity.ts). The stand-in writes the result files, and ends
// with the exit codes, that were recorded from real runs of Unity 6000.3 on the sample project
// in examples/unity. In the recorded files, the folder of the run is replaced by a made-up one.
//
// On a machine that has Unity, the sample is tried for real: node scripts/try-examples.ts unity

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

import { unmetExpectation } from '../src/gate/run-checks.ts';
import { isProtectedPath } from '../src/policy/policy.ts';
import { onThePath } from './helpers/on-the-path.ts';
import { checksOf, shipped } from './helpers/stacks.ts';
import { cliPath, gitIn, lastLine, runCli, tempFolder, tempRepo, writeIn, type RunResult } from './helpers/temp-repo.ts';

const NAME = 'unity';

const fakeUnity = fileURLToPath(new URL('./helpers/fake-unity.ts', import.meta.url));

/** A result file that Unity wrote in a real run. */
function recordedFile(name: string): string {
  return fileURLToPath(new URL(`./fixtures/stacks/unity/${name}`, import.meta.url));
}

/** What one run of "unity test" does: the result file it writes, if any, and its exit code. */
interface Run {
  readonly results?: string;
  readonly exit: number;
}

// The cases, as they were recorded.
const EDIT_MODE_PASSED: Run = { results: recordedFile('edit-mode-passed.xml'), exit: 0 };
const PLAY_MODE_PASSED: Run = { results: recordedFile('play-mode-passed.xml'), exit: 0 };
/** One test of three failed: Unity's tool ends with exit code 8. */
const ONE_FAILED: Run = { results: recordedFile('one-failed.xml'), exit: 8 };
/** No test at all: exit code 0, and a result file that calls the run "Passed". */
const NO_TESTS: Run = { results: recordedFile('no-tests.xml'), exit: 0 };
/** The code does not compile: exit code 6, and no result file. */
const DOES_NOT_COMPILE: Run = { exit: 6 };
/** Not recorded, but possible: a run that ends well and writes nothing. */
const WROTE_NOTHING: Run = { exit: 0 };

const ALL_PASSED = { EditMode: EDIT_MODE_PASSED, PlayMode: PLAY_MODE_PASSED };

interface Scene {
  /** Says what Unity does from now on, for each test mode. */
  unityDoes(modes: Record<string, Run>): void;
  /** Runs the gate at the level "main" needs, with the stand-in as "unity". */
  gate(): RunResult;
  /** Every call of "unity", as lists of arguments. */
  calls(): string[][];
  /** What git sees as changed or new in the project. */
  looseFiles(): string;
}

/**
 * A Unity project as far as the tool can tell: it has the file the stack is recognised by, it
 * ignores what the sample project ignores, and "init" wrote its policy.
 */
function unityProject(t: TestContext): Scene {
  const repo = tempRepo(t, { branch: 'main' });
  writeIn(repo, 'ProjectSettings/ProjectVersion.txt', 'm_EditorVersion: 6000.3.28f1\n');
  writeIn(repo, '.gitignore', readFileSync(new URL('../examples/unity/.gitignore', import.meta.url), 'utf8'));

  const init = runCli(repo, ['init']);
  assert.equal(init.status, 0, init.stdout + init.stderr);
  assert.match(init.stdout, /this is a unity project \(it has ProjectSettings\/ProjectVersion\.txt\)/);
  assert.equal(gitIn(repo, 'add', '--all').status, 0);
  assert.equal(gitIn(repo, 'commit', '--quiet', '-m', 'test: a Unity project with its policy').status, 0);

  // The stand-in keeps its notes outside the project, so that they are not a changed file.
  const notes = tempFolder(t, 'fake-unity');
  const statePath = join(notes, 'state.json');
  const logPath = writeIn(notes, 'calls.txt', '');

  const env = { ...onThePath(t, { unity: fakeUnity, gotreceipts: cliPath }), FAKE_UNITY_STATE: statePath };
  return {
    unityDoes: (modes) => {
      writeIn(notes, 'state.json', JSON.stringify({ log: logPath, modes }));
    },
    gate: () => runCli(repo, ['gate'], env),
    calls: () =>
      readFileSync(logPath, 'utf8')
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => JSON.parse(line) as string[]),
    looseFiles: () => gitIn(repo, 'status', '--porcelain').stdout.trim(),
  };
}

// --- the gate with this policy ---

test('when the tests pass in both modes, the gate passes at the level of main, and no file is left changed', (t) => {
  const project = unityProject(t);
  project.unityDoes(ALL_PASSED);

  const gate = project.gate();
  assert.equal(gate.status, 0, gate.stdout + gate.stderr);
  assert.match(gate.stdout, /^results: 3 ran, 3 passed, 0 failed, 0 skipped \(NUnit/m);
  assert.match(gate.stdout, /^results: 1 ran, 1 passed, 0 failed, 0 skipped \(NUnit/m);
  assert.match(lastLine(gate.stdout), /^VERDICT: PASS/);

  // Unity was asked for each mode once, and told where to write.
  const modes = project.calls().map((call) => call[call.indexOf('--mode') + 1]);
  assert.deepEqual(modes, ['EditMode', 'PlayMode']);
  for (const call of project.calls()) assert.ok(call.includes('--output'), call.join(' '));
  // The result files are where the project ignores them. A gate run changes nothing git sees.
  assert.equal(project.looseFiles(), '');
});

test('a failed test fails the gate', (t) => {
  const project = unityProject(t);
  project.unityDoes({ ...ALL_PASSED, EditMode: ONE_FAILED });

  const gate = project.gate();
  assert.equal(gate.status, 1, gate.stdout + gate.stderr);
  assert.match(lastLine(gate.stdout), /^VERDICT: FAIL/);
});

test('no test at all fails the gate, although Unity ends with exit code 0 and its own file says "Passed"', (t) => {
  // What Unity wrote, so that this test cannot be right for a wrong reason.
  assert.match(readFileSync(NO_TESTS.results ?? '', 'utf8'), /<test-run [^>]*testcasecount="0" result="Passed"/);

  const project = unityProject(t);
  project.unityDoes({ ...ALL_PASSED, EditMode: NO_TESTS });

  const gate = project.gate();
  assert.equal(gate.status, 1, gate.stdout + gate.stderr);
  assert.match(gate.stdout, /Zero tests is a failure, not a pass/);
  assert.match(lastLine(gate.stdout), /^VERDICT: FAIL/);
});

test('no test in the second mode fails the gate too: each mode has to show tests of its own', (t) => {
  const project = unityProject(t);
  project.unityDoes({ ...ALL_PASSED, PlayMode: NO_TESTS });

  const gate = project.gate();
  assert.equal(gate.status, 1, gate.stdout + gate.stderr);
  assert.match(lastLine(gate.stdout), /^VERDICT: FAIL/);
});

test('code that does not compile fails the gate: Unity writes no result file then', (t) => {
  const project = unityProject(t);
  project.unityDoes({ ...ALL_PASSED, EditMode: DOES_NOT_COMPILE });

  const gate = project.gate();
  assert.equal(gate.status, 1, gate.stdout + gate.stderr);
  assert.match(lastLine(gate.stdout), /^VERDICT: FAIL/);
});

test('a result file left over from an earlier run is never read as the result of this one', (t) => {
  const project = unityProject(t);
  project.unityDoes(ALL_PASSED);
  assert.equal(project.gate().status, 0, 'the first run passes, and leaves its result files behind');

  // Now Unity ends well and writes nothing. The files of the first run are still there.
  project.unityDoes({ EditMode: WROTE_NOTHING, PlayMode: WROTE_NOTHING });

  const gate = project.gate();
  assert.equal(gate.status, 1, gate.stdout + gate.stderr);
  assert.match(gate.stdout + gate.stderr, /there is no result file at/);
  assert.match(lastLine(gate.stdout), /^VERDICT: FAIL/);
});

// --- what the policy says ---

test('every check can be given a minimum number of tests: its count reads the line of "results"', () => {
  const { policy } = shipped(NAME);
  assert.ok(checksOf(policy).length > 0);

  for (const check of checksOf(policy)) {
    assert.equal(unmetExpectation(check, 'results: 12 ran, 12 passed, 0 failed, 1 skipped (NUnit, out.xml)'), undefined, check.name);
    assert.notEqual(unmetExpectation(check, 'results: 0 ran, 0 passed, 0 failed, 3 skipped (NUnit, out.xml)'), undefined, check.name);
    assert.notEqual(unmetExpectation(check, 'results: 12 ran, 11 passed, 1 failed, 0 skipped (NUnit, out.xml)'), undefined, check.name);
  }
});

test('the records travel: CI has no Unity, so it has to be able to ask for the record of the machine that has', () => {
  assert.equal(shipped(NAME).policy.travel, true);
});

test('the files that decide which Editor and which test framework run are protected', () => {
  const { policy } = shipped(NAME);

  for (const path of ['ProjectSettings/ProjectVersion.txt', 'Packages/manifest.json', 'Packages/packages-lock.json', '.github/workflows/ci.yml']) {
    assert.equal(isProtectedPath(policy, path), true, path);
  }
  for (const path of ['Assets/Greeting/Greeting.cs', 'Assets/Tests/EditMode/GreetingTests.cs', 'ProjectSettings/ProjectSettings.asset']) {
    assert.equal(isProtectedPath(policy, path), false, path);
  }
});
