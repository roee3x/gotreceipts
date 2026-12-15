// The Unity stack.
//
// Unity is not on CI's machines. So the gate is tried here against a stand-in for the Unity
// command line tool (helpers/fake-unity.ts). The stand-in writes the result files, prints the
// answers, and ends with the exit codes, that were recorded from real runs of Unity 6000.3 and
// of version 1.3 of its command line tool on the sample project in examples/unity, on Windows.
// In the recorded result files, the folder of the run is replaced by a made-up one. So are the
// folder and the process number in the recorded message about an open Editor.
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
import { checkNamed, checksOf, shipped } from './helpers/stacks.ts';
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

/**
 * A result file that Unity wrote in a real run of the sample project with one more test file,
 * made for the one case. These files are kept with the tests of the reader.
 */
function recordedCase(name: string): string {
  return fileURLToPath(new URL(`./fixtures/results/${name}`, import.meta.url));
}

/** Every test passed, and the clean-up that runs after the tests of a group threw: exit code 0. */
const CLEAN_UP_FAILED: Run = { results: recordedCase('unity-clean-up-failed.xml'), exit: 0 };
/** The set-up that runs before the tests of a group threw: exit code 8. */
const SET_UP_FAILED: Run = { results: recordedCase('unity-set-up-failed.xml'), exit: 8 };
/** One test passed, one is marked to be ignored, one ended without a result: exit code 8. */
const IGNORED_AND_INCONCLUSIVE: Run = { results: recordedCase('unity-ignored-and-inconclusive.xml'), exit: 8 };
/** Every test is marked to be ignored: exit code 0. */
const ONLY_IGNORED: Run = { results: recordedCase('unity-only-ignored.xml'), exit: 0 };

const ALL_PASSED = { EditMode: EDIT_MODE_PASSED, PlayMode: PLAY_MODE_PASSED };

/** What "unity projects verify" answers: the file that holds what it printed in a real run, and its exit code. */
interface Verify {
  readonly says: string;
  readonly exit: number;
}

/** The sample project as it is: nothing found. */
const SOUND: Verify = { says: recordedFile('verify-sound.txt'), exit: 0 };
/** The sample project with the .meta file of one script deleted: exit code 6. */
const META_MISSING: Verify = { says: recordedFile('verify-meta-missing.txt'), exit: 6 };

/** What "unity test" said about the sample project while an Editor had it open. It ended with exit code 6. */
const EDITOR_OPEN_SAYS = recordedFile('test-editor-open.txt');

interface Scene {
  /** Says what Unity does from now on: for each test mode, and for the look at the project files. */
  unityDoes(modes: Record<string, Run>, verify?: Verify): void;
  /** Runs the gate at the level "main" needs, with the stand-in as "unity". */
  gate(): RunResult;
  /** Runs "gotreceipts results" on a result file of the project, the way a user would after a failure. */
  results(file: string): RunResult;
  /** Every call of "unity", as lists of arguments. */
  calls(): string[][];
  /** The test mode of each "unity test" call, in order. */
  testModes(): (string | undefined)[];
  /** What git sees as changed or new in the project. */
  looseFiles(): string;
  /** From now on an Editor has the project open in this folder: it keeps its lock file there while it runs. */
  editorIsOpen(): void;
  /** Asks, in this folder, whether the commit may enter "main". It runs nothing. */
  verify(): RunResult;
  /** A second working folder of the same repository, as the page of the stack makes it: on no branch, at the same commit. */
  secondFolder(): SecondFolder;
}

interface SecondFolder {
  /** Runs the gate there, for "main", with the stand-in as "unity". */
  gate(): RunResult;
  /** What git sees as changed or new there. */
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
  const calls = (): string[][] =>
    readFileSync(logPath, 'utf8')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as string[]);
  return {
    unityDoes: (modes, verify = SOUND) => {
      writeIn(notes, 'state.json', JSON.stringify({ log: logPath, modes, verify, editorOpenSays: EDITOR_OPEN_SAYS }));
    },
    gate: () => runCli(repo, ['gate'], env),
    results: (file) => runCli(repo, ['results', file]),
    calls,
    testModes: () =>
      calls()
        .filter((call) => call[0] === 'test')
        .map((call) => call[call.indexOf('--mode') + 1]),
    looseFiles: () => gitIn(repo, 'status', '--porcelain').stdout.trim(),
    editorIsOpen: () => {
      // The sample project ignores Temp/, as every Unity project does, so this is no changed file.
      writeIn(repo, 'Temp/UnityLockfile', '');
    },
    verify: () => runCli(repo, ['verify', '--for', 'main']),
    secondFolder: () => {
      const second = `${repo}-gate`;
      t.after(() => gitIn(repo, 'worktree', 'remove', '--force', second));
      const added = gitIn(repo, 'worktree', 'add', '--quiet', '--detach', second);
      assert.equal(added.status, 0, added.stderr);
      return {
        gate: () => runCli(second, ['gate', '--for', 'main'], env),
        looseFiles: () => gitIn(second, 'status', '--porcelain').stdout.trim(),
      };
    },
  };
}

// --- the first check: is the project sound ---

test('the first check asks Unity\'s own tool whether the project files are sound, before any test run', (t) => {
  const project = unityProject(t);
  project.unityDoes(ALL_PASSED);

  const gate = project.gate();
  assert.equal(gate.status, 0, gate.stdout + gate.stderr);
  assert.match(gate.stdout, /^\[1\/3\] project-sound: unity projects verify \. --strict --format human$/m);
  assert.match(gate.stdout, /^Verification passed\. No issues found \(files scanned: 43\)$/m);
  assert.match(gate.stdout, /^\[1\/3\] project-sound: PASS \(exit code 0, /m);

  // It is the first thing Unity is asked, and warnings count as errors.
  assert.deepEqual(project.calls()[0], ['projects', 'verify', '.', '--strict', '--format', 'human']);
});

test('a project that is not sound fails the gate at the first check: Unity names the file, and no test run starts', (t) => {
  const project = unityProject(t);
  project.unityDoes(ALL_PASSED, META_MISSING);

  const gate = project.gate();
  assert.equal(gate.status, 1, gate.stdout + gate.stderr);
  assert.match(gate.stdout, /^error {2}META_MISSING {2}Assets\/Greeting\/Greeter\.cs$/m);
  assert.match(gate.stdout, /^\[1\/3\] project-sound: FAIL \(exit code 6, /m);
  assert.match(gate.stdout, /^\[2\/3\] edit-mode-tests: SKIPPED \(an earlier check failed\)$/m);
  assert.match(gate.stdout, /^\[3\/3\] play-mode-tests: SKIPPED \(an earlier check failed\)$/m);
  assert.match(lastLine(gate.stdout), /^VERDICT: FAIL/);
  // No Editor was started for a project whose files are broken.
  assert.deepEqual(project.testModes(), []);
});

test('exit code 0 is not enough for the first check: Unity has to say that it found nothing, in files it looked at', () => {
  const check = checkNamed(shipped(NAME).policy, 'project-sound');
  const recordedText = (file: string): string => readFileSync(recordedFile(file), 'utf8');

  assert.equal(unmetExpectation(check, recordedText('verify-sound.txt')), undefined);
  // The same exit code, and nothing was looked at.
  assert.notEqual(unmetExpectation(check, 'Verification passed. No issues found (files scanned: 0)\n'), undefined);
  // What the tool prints without "--format human" when nothing is wrong: a table with no row, and no closing line.
  assert.notEqual(unmetExpectation(check, 'code\tseverity\tpath\tline\tmessage\n'), undefined);
  // What it prints without "--strict" for a warning. It ends with exit code 0 then.
  assert.notEqual(unmetExpectation(check, 'Verification passed with warnings. Warnings: 1 (files scanned: 43)\n'), undefined);
  // A failure, should its exit code ever be lost on the way.
  assert.notEqual(unmetExpectation(check, recordedText('verify-meta-missing.txt')), undefined);
});

test('the first check is at the lowest level, in front of the tests, and its time limit is short', () => {
  const { policy } = shipped(NAME);
  const [first] = policy.levels[0]?.checks ?? [];
  assert.equal(first?.name, 'project-sound');
  assert.equal(first?.timeoutMinutes, 5);
  assert.deepEqual(
    checksOf(policy).map((check) => check.name),
    ['project-sound', 'edit-mode-tests', 'play-mode-tests'],
  );
});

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
  assert.deepEqual(project.testModes(), ['EditMode', 'PlayMode']);
  for (const call of project.calls().filter((each) => each[0] === 'test')) assert.ok(call.includes('--output'), call.join(' '));
  // The result files are where the project ignores them. A gate run changes nothing git sees.
  assert.equal(project.looseFiles(), '');
});

test('a failed test fails the gate at its check, by the exit code of Unity, and the result file names the test', (t) => {
  const project = unityProject(t);
  project.unityDoes({ ...ALL_PASSED, EditMode: ONE_FAILED });

  const gate = project.gate();
  assert.equal(gate.status, 1, gate.stdout + gate.stderr);
  assert.match(gate.stdout, /^\[2\/3\] edit-mode-tests: FAIL \(exit code 8, /m);
  assert.match(gate.stdout, /^\[3\/3\] play-mode-tests: SKIPPED \(an earlier check failed\)$/m);
  assert.match(lastLine(gate.stdout), /^VERDICT: FAIL/);
  // Unity ended with an error, so the row of commands stopped there: Unity ran once, and the reader did not run.
  assert.deepEqual(project.testModes(), ['EditMode']);
  assert.doesNotMatch(gate.stdout, /^results: \d+ ran/m);

  // The file is still there. The page of the stack says how to see which test it was.
  const named = project.results('TestResults/edit-mode.xml');
  assert.equal(named.status, 1);
  assert.match(named.stdout, /^results: 3 ran, 2 passed, 1 failed, 0 skipped/m);
  assert.match(named.stdout, /^ {2}failed: Sample\.Tests\.GreetingTests\.ANameIsGreeted$/m);
});

test('a clean-up that threw after every test passed fails the gate, although Unity ends with exit code 0', (t) => {
  // What Unity wrote, so that this test cannot be right for a wrong reason: no test failed.
  const written = readFileSync(CLEAN_UP_FAILED.results ?? '', 'utf8');
  assert.match(written, /<test-run [^>]*result="Failed\(Child\)"[^>]* passed="1" failed="0"/);
  assert.doesNotMatch(written, /<test-case [^>]*result="Failed"/);

  const project = unityProject(t);
  project.unityDoes({ ...ALL_PASSED, EditMode: CLEAN_UP_FAILED });

  const gate = project.gate();
  assert.equal(gate.status, 1, gate.stdout + gate.stderr);
  assert.match(gate.stdout, /^results: 1 ran, 1 passed, 1 failed, 0 skipped \(NUnit/m);
  assert.match(gate.stdout, /^ {2}failed: Sample\.Tests\.CleanUpTests \(the clean-up after its tests failed\)$/m);
  assert.match(gate.stdout, /^\[2\/3\] edit-mode-tests: FAIL \(exit code 1, /m);
  assert.match(lastLine(gate.stdout), /^VERDICT: FAIL/);
});

test('a set-up that threw fails the gate by the exit code of Unity, and the result file names the group', (t) => {
  const project = unityProject(t);
  project.unityDoes({ ...ALL_PASSED, EditMode: SET_UP_FAILED });

  const gate = project.gate();
  assert.equal(gate.status, 1, gate.stdout + gate.stderr);
  assert.match(gate.stdout, /^\[2\/3\] edit-mode-tests: FAIL \(exit code 8, /m);

  const named = project.results('TestResults/edit-mode.xml');
  assert.match(named.stdout, /^ {2}failed: Sample\.Tests\.SetUpTests \(the set-up before its tests failed\)$/m);
});

test('a test that ended without a result fails the gate, and an ignored test is counted as one that did not run', (t) => {
  const project = unityProject(t);
  project.unityDoes({ ...ALL_PASSED, EditMode: IGNORED_AND_INCONCLUSIVE });

  const gate = project.gate();
  assert.equal(gate.status, 1, gate.stdout + gate.stderr);
  assert.match(gate.stdout, /^\[2\/3\] edit-mode-tests: FAIL \(exit code 8, /m);

  const named = project.results('TestResults/edit-mode.xml');
  assert.match(named.stdout, /^results: 2 ran, 1 passed, 1 failed, 1 skipped/m);
  assert.match(named.stdout, /^ {2}failed: Sample\.Tests\.LeftOutTests\.ThisTestIsNotDecided \(inconclusive\)$/m);
});

test('when every test is ignored, no test ran: the gate fails, although Unity ends with exit code 0', (t) => {
  const project = unityProject(t);
  project.unityDoes({ ...ALL_PASSED, EditMode: ONLY_IGNORED });

  const gate = project.gate();
  assert.equal(gate.status, 1, gate.stdout + gate.stderr);
  assert.match(gate.stdout, /^results: 0 ran, 0 passed, 0 failed, 2 skipped/m);
  assert.match(gate.stdout, /Zero tests is a failure, not a pass/);
  assert.match(gate.stdout, /^\[2\/3\] edit-mode-tests: FAIL \(exit code 1, /m);
});

test('no test at all fails the gate, although Unity ends with exit code 0 and its own file says "Passed"', (t) => {
  // What Unity wrote, so that this test cannot be right for a wrong reason.
  assert.match(readFileSync(NO_TESTS.results ?? '', 'utf8'), /<test-run [^>]*testcasecount="0" result="Passed"/);

  const project = unityProject(t);
  project.unityDoes({ ...ALL_PASSED, EditMode: NO_TESTS });

  const gate = project.gate();
  assert.equal(gate.status, 1, gate.stdout + gate.stderr);
  assert.match(gate.stdout, /^results: 0 ran, 0 passed, 0 failed, 0 skipped/m);
  assert.match(gate.stdout, /Zero tests is a failure, not a pass/);
  assert.match(gate.stdout, /^\[2\/3\] edit-mode-tests: FAIL \(exit code 1, /m);
  assert.match(lastLine(gate.stdout), /^VERDICT: FAIL/);
});

test('no test in the second mode fails the gate too: each mode has to show tests of its own', (t) => {
  const project = unityProject(t);
  project.unityDoes({ ...ALL_PASSED, PlayMode: NO_TESTS });

  const gate = project.gate();
  assert.equal(gate.status, 1, gate.stdout + gate.stderr);
  // The first mode passed with its own tests. It is the second check that fails, for having none.
  assert.match(gate.stdout, /^\[2\/3\] edit-mode-tests: PASS /m);
  assert.match(gate.stdout, /^results: 0 ran, 0 passed, 0 failed, 0 skipped \(NUnit, TestResults\/play-mode\.xml\)$/m);
  assert.match(gate.stdout, /Zero tests is a failure, not a pass/);
  assert.match(gate.stdout, /^\[3\/3\] play-mode-tests: FAIL \(exit code 1, /m);
  assert.match(lastLine(gate.stdout), /^VERDICT: FAIL/);
});

test('code that does not compile fails the gate by the exit code of Unity, before any result file is read', (t) => {
  const project = unityProject(t);
  project.unityDoes({ ...ALL_PASSED, EditMode: DOES_NOT_COMPILE });

  const gate = project.gate();
  assert.equal(gate.status, 1, gate.stdout + gate.stderr);
  assert.match(gate.stdout, /^\[2\/3\] edit-mode-tests: FAIL \(exit code 6, /m);
  assert.doesNotMatch(gate.stdout, /^results: \d+ ran/m);
  assert.doesNotMatch(gate.stdout + gate.stderr, /there is no result file/);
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
  assert.match(gate.stdout + gate.stderr, /forgot TestResults\/edit-mode\.xml/);
  assert.match(gate.stdout + gate.stderr, /there is no result file at TestResults\/edit-mode\.xml/);
  assert.match(gate.stdout, /^\[2\/3\] edit-mode-tests: FAIL \(exit code 2, /m);
  assert.match(lastLine(gate.stdout), /^VERDICT: FAIL/);
});

// --- while the Editor is open ---

test('while an Editor has the project open, the test checks fail in that folder, and Unity says why', (t) => {
  const project = unityProject(t);
  project.unityDoes(ALL_PASSED);
  project.editorIsOpen();

  const gate = project.gate();
  assert.equal(gate.status, 1, gate.stdout + gate.stderr);
  // The look at the project files starts no Editor, so an open one is not in its way.
  assert.match(gate.stdout, /^\[1\/3\] project-sound: PASS /m);
  assert.match(gate.stdout + gate.stderr, /is already open in a running Editor/);
  assert.match(gate.stdout, /^\[2\/3\] edit-mode-tests: FAIL \(exit code 6, /m);
  assert.match(gate.stdout, /^\[3\/3\] play-mode-tests: SKIPPED \(an earlier check failed\)$/m);
  assert.match(lastLine(gate.stdout), /^VERDICT: FAIL/);
  assert.doesNotMatch(gate.stdout, /^results: \d+ ran/m);
});

test('with the Editor open, the gate passes in a second folder of the repository, and the first folder finds the record', (t) => {
  const project = unityProject(t);
  project.unityDoes(ALL_PASSED);
  project.editorIsOpen();

  // Nothing lets the commit into "main" yet.
  const before = project.verify();
  assert.equal(before.status, 1, before.stdout + before.stderr);
  assert.match(before.stdout, /there is no record for this commit/);

  // The way of the page: a second folder that holds exactly the commit, and the gate in it.
  const second = project.secondFolder();
  const gate = second.gate();
  assert.equal(gate.status, 0, gate.stdout + gate.stderr);
  assert.deepEqual(project.testModes(), ['EditMode', 'PlayMode']);
  assert.match(lastLine(gate.stdout), /^VERDICT: PASS \(level G1, /);
  assert.equal(second.looseFiles(), '');

  // The record is kept in the repository, and not in a folder. So the folder of the Editor finds it.
  const after = project.verify();
  assert.equal(after.status, 0, after.stdout + after.stderr);
  assert.match(lastLine(after.stdout), /^VERDICT: PASS/);
  assert.equal(project.looseFiles(), '');
});

test('a run that fails in the folder of the Editor counts against the commit, also after a pass in the second folder', (t) => {
  const project = unityProject(t);
  project.unityDoes(ALL_PASSED);
  project.editorIsOpen();
  assert.equal(project.secondFolder().gate().status, 0, 'the gate passes in the second folder');
  assert.equal(project.verify().status, 0, 'and the commit may enter');

  // The same commit, gated again in the folder the Editor has open.
  assert.equal(project.gate().status, 1);

  // The newest run of the commit at that level is the one that counts, and it failed.
  const verify = project.verify();
  assert.equal(verify.status, 1, verify.stdout + verify.stderr);
  assert.match(verify.stdout, /G1 record, failed .*: the check "edit-mode-tests" failed: exit code 6$/m);
  assert.match(verify.stdout, /^VERDICT: REFUSED/m);
});

// --- what the policy says ---

test('every check that runs tests can be given a minimum number of tests: its count reads the line of "results"', () => {
  const { policy } = shipped(NAME);
  const testChecks = checksOf(policy).filter((check) => check.name.endsWith('-tests'));
  assert.equal(testChecks.length, 2);

  for (const check of testChecks) {
    assert.equal(unmetExpectation(check, 'results: 12 ran, 12 passed, 0 failed, 1 skipped (NUnit, out.xml)'), undefined, check.name);
    assert.notEqual(unmetExpectation(check, 'results: 0 ran, 0 passed, 0 failed, 3 skipped (NUnit, out.xml)'), undefined, check.name);
    assert.notEqual(unmetExpectation(check, 'results: 12 ran, 11 passed, 1 failed, 0 skipped (NUnit, out.xml)'), undefined, check.name);
    // Every test passed and a group of tests failed by itself: "failed" is not 0, so this is no pass.
    assert.notEqual(unmetExpectation(check, 'results: 12 ran, 12 passed, 1 failed, 0 skipped (NUnit, out.xml)'), undefined, check.name);
  }
});

test('what "init" prints before the first run names everything the checks need on the machine', () => {
  const notes = shipped(NAME).stack.notes.join('\n');

  // The checks call two commands by name: Unity's tool, and this tool.
  assert.match(notes, /the Unity command line tool, unity/);
  assert.match(notes, /npm install -g gotreceipts/);
  // The Editor does not have to be closed: the notes give the two steps of the second folder.
  assert.doesNotMatch(notes, /Close the Editor/);
  assert.match(notes, /cannot run in a folder that is open in the Editor/);
  assert.match(notes, /git worktree add --detach /);
  assert.match(notes, /git checkout --detach <branch>/);
  assert.match(notes, /gotreceipts gate --for <branch>/);
  assert.match(notes, /TestResults\/\. Put that folder into \.gitignore/);
  assert.match(notes, /"\* text=auto eol=lf" into a \.gitattributes file/);
  // And what the count does not judge.
  assert.match(notes, /ignored does not run, and is not judged/);
});

test('the sample project keeps the line endings Unity writes, as the page of the stack asks', () => {
  // Without this line, git for Windows checks the files out with CRLF, Unity writes one of them
  // again with LF, and the gate fails on a file that changed during the run. Seen on real Unity.
  const attributes = readFileSync(new URL('../examples/unity/.gitattributes', import.meta.url), 'utf8');
  assert.match(attributes, /^\* text=auto eol=lf$/m);
});

test('the sample project holds the settings file an Editor writes when it first opens a project', () => {
  // Without it, opening the sample in an Editor leaves a new file behind, and the gate does not
  // run in that folder: "there are uncommitted changes". Seen on real Unity.
  const settings = readFileSync(new URL('../examples/unity/ProjectSettings/PackageManagerSettings.asset', import.meta.url), 'utf8');
  assert.match(settings, /PackageManagerProjectSettings/);
  assert.doesNotMatch(settings, /\r/);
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
