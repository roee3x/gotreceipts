// Outside-in tests for "gotreceipts results": the command by itself, and the command inside a
// check of a policy, the way the gate runs it.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { onThePath } from './helpers/on-the-path.ts';
import { commitFile } from './helpers/scene.ts';
import { cliPath, lastLine, runCli, tempFolder, tempRepo, writeIn } from './helpers/temp-repo.ts';

/** A result file in the NUnit format, with one test case for each given result. */
function nunit(...results: string[]): string {
  const cases = results.map((result, index) => `    <test-case fullname="Sample.Tests.Test${index + 1}" result="${result}"/>`);
  return ['<?xml version="1.0" encoding="utf-8"?>', '<test-run id="2">', '  <test-suite type="TestSuite" name="Sample">', ...cases, '  </test-suite>', '</test-run>', ''].join('\n');
}

/**
 * A result file in the NUnit format in which every test passed, and the clean-up of the group
 * threw afterwards. It has the shape of what Unity writes for that case.
 */
const NUNIT_CLEAN_UP_FAILED = [
  '<?xml version="1.0" encoding="utf-8"?>',
  '<test-run id="2" result="Failed(Child)" total="2" passed="2" failed="0">',
  '  <test-suite type="TestFixture" name="TidyTests" fullname="Sample.Tests.TidyTests" result="Failed" label="Error" site="TearDown">',
  '    <test-case fullname="Sample.Tests.TidyTests.Test1" result="Passed"/>',
  '    <test-case fullname="Sample.Tests.TidyTests.Test2" result="Passed"/>',
  '  </test-suite>',
  '</test-run>',
  '',
].join('\n');

/** A result file that real Unity wrote, from test/fixtures/results. */
function recorded(file: string): string {
  return readFileSync(new URL(`./fixtures/results/${file}`, import.meta.url), 'utf8');
}

const JUNIT_ONE_FAILED = [
  '<testsuites>',
  '  <testsuite name="pytest" tests="2">',
  '    <testcase classname="tests.test_one" name="test_fine"/>',
  '    <testcase classname="tests.test_one" name="test_wrong"><failure message="assert 1 == 2"/></testcase>',
  '  </testsuite>',
  '</testsuites>',
  '',
].join('\n');

// --- the command by itself ---

test('a file where every test passed: the count line, the verdict, exit code 0', (t) => {
  const folder = tempFolder(t, 'results');
  writeIn(folder, 'out.xml', nunit('Passed', 'Passed', 'Skipped'));

  const result = runCli(folder, ['results', 'out.xml']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^results: 2 ran, 2 passed, 0 failed, 1 skipped \(NUnit, out\.xml\)$/m);
  assert.equal(lastLine(result.stdout), 'VERDICT: PASS (2 tests ran, none failed)');
});

test('a file with a failed test fails, and the test is named', (t) => {
  const folder = tempFolder(t, 'results');
  writeIn(folder, 'out.xml', nunit('Passed', 'Failed'));
  writeIn(folder, 'junit.xml', JUNIT_ONE_FAILED);

  const result = runCli(folder, ['results', 'out.xml']);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /^results: 2 ran, 1 passed, 1 failed, 0 skipped/m);
  assert.match(result.stdout, /^ {2}failed: Sample\.Tests\.Test2$/m);
  assert.equal(lastLine(result.stdout), 'VERDICT: FAIL (1 of 2 tests failed)');

  const junit = runCli(folder, ['results', 'junit.xml']);
  assert.equal(junit.status, 1);
  assert.match(junit.stdout, /^results: 2 ran, 1 passed, 1 failed, 0 skipped \(JUnit, junit\.xml\)$/m);
  assert.match(junit.stdout, /^ {2}failed: tests\.test_one\.test_wrong$/m);
});

test('a file in which every test passed and the clean-up of a group failed fails, and the group is named', (t) => {
  const folder = tempFolder(t, 'results');
  // What Unity wrote for this case. Unity itself ended with exit code 0.
  writeIn(folder, 'out.xml', recorded('unity-clean-up-failed.xml'));

  const result = runCli(folder, ['results', 'out.xml']);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /^results: 1 ran, 1 passed, 1 failed, 0 skipped \(NUnit, out\.xml\)$/m);
  assert.match(result.stdout, /^ {2}failed: Sample\.Tests\.CleanUpTests \(the clean-up after its tests failed\)$/m);
  assert.equal(lastLine(result.stdout), 'VERDICT: FAIL (1 group of tests failed by itself, although no test failed)');
});

test('a failed test and a failed group in one file: the verdict names both', (t) => {
  const folder = tempFolder(t, 'results');
  writeIn(folder, 'out.xml', recorded('unity-set-up-failed.xml'));

  const result = runCli(folder, ['results', 'out.xml']);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /^results: 2 ran, 0 passed, 3 failed, 0 skipped/m);
  assert.equal(lastLine(result.stdout), 'VERDICT: FAIL (2 of 2 tests failed, and 1 group of tests failed by itself)');
});

test('a file that says the run failed, and names nothing that failed, is never a pass', (t) => {
  const folder = tempFolder(t, 'results');
  writeIn(folder, 'out.xml', nunit('Passed', 'Passed').replace('<test-run id="2">', '<test-run id="2" result="Failed(Child)">'));

  const result = runCli(folder, ['results', 'out.xml']);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /^results: 2 ran, 2 passed, 1 failed, 0 skipped/m);
  assert.match(result.stdout, /^ {2}failed: the run as a whole \(the file says that it failed, and names nothing that failed\)$/m);
});

test('a file with no test, or only skipped ones, fails: zero tests is not a pass', (t) => {
  const folder = tempFolder(t, 'results');
  writeIn(folder, 'none.xml', nunit());
  writeIn(folder, 'skipped.xml', nunit('Skipped', 'Skipped'));

  for (const file of ['none.xml', 'skipped.xml']) {
    const result = runCli(folder, ['results', file]);
    assert.equal(result.status, 1, file);
    assert.match(result.stdout, /^results: 0 ran, 0 passed, 0 failed/m);
    assert.equal(lastLine(result.stdout), 'VERDICT: FAIL (no test ran. Zero tests is a failure, not a pass)');
  }
});

test('when very many tests failed, the first are named and the rest are counted', (t) => {
  const folder = tempFolder(t, 'results');
  writeIn(folder, 'out.xml', nunit(...Array.from({ length: 25 }, () => 'Failed')));

  const result = runCli(folder, ['results', 'out.xml']);
  assert.equal(result.status, 1);
  assert.equal(result.stdout.match(/^ {2}failed: /gm)?.length, 20);
  assert.match(result.stdout, /^ {2}and 5 more$/m);
});

test('a file that is missing, cut off, or no test result is "could not run", never a pass', (t) => {
  const folder = tempFolder(t, 'results');
  writeIn(folder, 'cut-off.xml', nunit('Passed').replace('</test-run>', ''));
  writeIn(folder, 'other.xml', '<html><body/></html>\n');

  const missing = runCli(folder, ['results', 'no-such-file.xml']);
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /CANNOT RUN: there is no result file at no-such-file\.xml/);
  assert.equal(missing.stdout, '');

  const cutOff = runCli(folder, ['results', 'cut-off.xml']);
  assert.equal(cutOff.status, 2);
  assert.match(cutOff.stderr, /CANNOT RUN: cut-off\.xml could not be read as a test result: <test-run> is never closed/);

  const other = runCli(folder, ['results', 'other.xml']);
  assert.equal(other.status, 2);
  assert.match(other.stderr, /its top element is <html>/);
});

test('--forget deletes the file and reads nothing, and a file that is not there is fine', (t) => {
  const folder = tempFolder(t, 'results');
  writeIn(folder, 'out.xml', nunit('Failed'));

  const forgot = runCli(folder, ['results', '--forget', 'out.xml']);
  assert.equal(forgot.status, 0, forgot.stderr);
  assert.match(forgot.stdout, /forgot out\.xml/);
  assert.equal(existsSync(join(folder, 'out.xml')), false);

  const again = runCli(folder, ['results', '--forget', 'out.xml']);
  assert.equal(again.status, 0);
  assert.match(again.stdout, /there is no out\.xml to forget/);
});

test('what "results" was not told, or does not understand, is "could not run"', (t) => {
  const folder = tempFolder(t, 'results');
  writeIn(folder, 'out.xml', nunit('Passed'));

  assert.equal(runCli(folder, ['results']).status, 2);
  assert.equal(runCli(folder, ['results', 'out.xml', 'other.xml']).status, 2);
  assert.equal(runCli(folder, ['results', '.']).status, 2);
  assert.equal(runCli(folder, ['results', '--forget', '.']).status, 2);
  assert.equal(runCli(folder, ['results', '--definitely-not-an-option', 'out.xml']).status, 2);
  assert.ok(existsSync(join(folder, 'out.xml')));

  const help = runCli(folder, ['results', '--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Usage: gotreceipts results/);
});

// --- the command inside a check of a policy ---

/** The environment in which "gotreceipts" is a command, the way a check of a policy names it. */
function toolOnThePath(t: TestContext): Record<string, string> {
  return onThePath(t, { gotreceipts: cliPath });
}

/** A test runner that writes the result file it is told to write, and always ends with exit code 0. */
const WRITES_RESULTS = "require('node:fs').writeFileSync('out.xml', process.env.GOTRECEIPTS_TEST_RESULTS ?? '');\n";
/** A test runner that ends with exit code 0 and writes nothing at all. */
const WRITES_NOTHING = "console.log('all fine');\n";

/** A repository whose one check runs a test runner that writes out.xml, with "results" around it. */
function repoWithResultsCheck(t: TestContext, runner: string): string {
  const repo = tempRepo(t, {
    policy: {
      schema: 1,
      levels: [
        {
          name: 'G0',
          checks: [
            {
              name: 'tests',
              run: 'gotreceipts results --forget out.xml && node checks/runner.js && gotreceipts results out.xml',
              expect: { count: { pattern: 'results: (\\d+) ran, \\d+ passed, 0 failed', atLeast: 2 } },
            },
          ],
        },
      ],
      tiers: [{ branch: 'feature/*', level: 'G0' }],
    },
  });
  writeIn(repo, '.gitignore', 'out.xml\n');
  commitFile(repo, 'checks/runner.js', runner);
  return repo;
}

test('a check can end with "results": the gate passes when the tests in the file passed', (t) => {
  const repo = repoWithResultsCheck(t, WRITES_RESULTS);

  const gate = runCli(repo, ['gate'], { ...toolOnThePath(t), GOTRECEIPTS_TEST_RESULTS: nunit('Passed', 'Passed') });
  assert.equal(gate.status, 0, gate.stdout + gate.stderr);
  assert.match(gate.stdout, /^results: 2 ran, 2 passed, 0 failed, 0 skipped/m);
  assert.match(lastLine(gate.stdout), /^VERDICT: PASS/);
});

test('a runner that ends with exit code 0 although a test failed does not pass the gate', (t) => {
  const repo = repoWithResultsCheck(t, WRITES_RESULTS);

  const gate = runCli(repo, ['gate'], { ...toolOnThePath(t), GOTRECEIPTS_TEST_RESULTS: nunit('Passed', 'Passed', 'Failed') });
  assert.equal(gate.status, 1, gate.stdout + gate.stderr);
  assert.match(gate.stdout, /^ {2}failed: Sample\.Tests\.Test3$/m);
  assert.match(lastLine(gate.stdout), /^VERDICT: FAIL/);
});

test('a runner that ends with exit code 0 although the clean-up after its tests failed does not pass the gate', (t) => {
  const repo = repoWithResultsCheck(t, WRITES_RESULTS);

  const gate = runCli(repo, ['gate'], { ...toolOnThePath(t), GOTRECEIPTS_TEST_RESULTS: NUNIT_CLEAN_UP_FAILED });
  assert.equal(gate.status, 1, gate.stdout + gate.stderr);
  assert.match(gate.stdout, /^results: 2 ran, 2 passed, 1 failed, 0 skipped/m);
  assert.match(gate.stdout, /^ {2}failed: Sample\.Tests\.TidyTests \(the clean-up after its tests failed\)$/m);
  assert.match(gate.stdout, /^\[1\/1\] tests: FAIL \(exit code 1\b/m);
  assert.match(lastLine(gate.stdout), /^VERDICT: FAIL/);
});

test('a runner that ends with exit code 0 although no test ran does not pass the gate', (t) => {
  const repo = repoWithResultsCheck(t, WRITES_RESULTS);

  const gate = runCli(repo, ['gate'], { ...toolOnThePath(t), GOTRECEIPTS_TEST_RESULTS: nunit() });
  assert.equal(gate.status, 1, gate.stdout + gate.stderr);
  assert.match(gate.stdout, /Zero tests is a failure, not a pass/);
});

test('fewer tests than the policy asks for do not pass the gate, although none failed', (t) => {
  const repo = repoWithResultsCheck(t, WRITES_RESULTS);

  const gate = runCli(repo, ['gate'], { ...toolOnThePath(t), GOTRECEIPTS_TEST_RESULTS: nunit('Passed') });
  assert.equal(gate.status, 1, gate.stdout + gate.stderr);
  assert.match(gate.stdout, /a count of 1, and at least 2 is needed/);
});

test('a result file left over from an earlier run is never read as the result of this one', (t) => {
  const repo = repoWithResultsCheck(t, WRITES_NOTHING);
  // An earlier run left a file in which everything passed. This run writes none.
  writeIn(repo, 'out.xml', nunit('Passed', 'Passed'));

  const gate = runCli(repo, ['gate'], toolOnThePath(t));
  assert.equal(gate.status, 1, gate.stdout + gate.stderr);
  assert.match(gate.stdout + gate.stderr, /forgot out\.xml/);
  assert.match(gate.stdout + gate.stderr, /there is no result file at out\.xml/);
  assert.match(lastLine(gate.stdout), /^VERDICT: FAIL/);
});
