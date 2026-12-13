// The Python stack. What its checks accept and refuse is tried on output that was recorded from
// real runs of ruff 0.17, pytest 9 and pip-audit 2.10 on the sample project in examples/python.
// In the recorded output of pytest, the folder of the run is replaced by a made-up one.
// CI runs the gate on that sample for real: see scripts/try-examples.ts.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { unmetExpectation } from '../src/gate/run-checks.ts';
import { isProtectedPath } from '../src/policy/policy.ts';
import { checkNamed, recorded, shipped } from './helpers/stacks.ts';
import { runCli, tempRepo, writeIn } from './helpers/temp-repo.ts';

const NAME = 'python';

// --- what the checks run ---

test('the policy runs ruff and pytest at the first level and pip-audit at the second, each through "python -m"', () => {
  const { policy } = shipped(NAME);

  assert.deepEqual(policy.levels.map((level) => level.checks.map((check) => check.name)), [['lint', 'tests'], ['audit']]);
  assert.equal(checkNamed(policy, 'lint').run, 'python -m ruff check .');
  assert.equal(checkNamed(policy, 'tests').run, 'python -m pytest');
  assert.equal(checkNamed(policy, 'audit').run, 'python -m pip_audit --progress-spinner off');
});

// --- the tests ---

test('the check "tests" accepts a run in which tests passed', () => {
  const tests = checkNamed(shipped(NAME).policy, 'tests');
  assert.equal(unmetExpectation(tests, recorded(NAME, 'tests-passed.txt')), undefined);
});

test('a run in which every test was skipped is refused, although pytest ends with exit code 0', () => {
  const tests = checkNamed(shipped(NAME).policy, 'tests');
  const allSkipped = recorded(NAME, 'tests-all-skipped.txt');
  assert.match(allSkipped, /3 skipped in/);

  assert.match(unmetExpectation(tests, allSkipped) ?? '', /does not show the expected count/);
});

test('a run that found no test at all is refused too', () => {
  const tests = checkNamed(shipped(NAME).policy, 'tests');
  const none = recorded(NAME, 'tests-none.txt');
  assert.match(none, /no tests ran/);

  assert.match(unmetExpectation(tests, none) ?? '', /does not show the expected count/);
});

test('the number that is read is the one of pytest\'s last line, also when a test failed', () => {
  // A run with a failed test ends with an exit code that is not 0, and that fails the check.
  // What is tried here is only that the count is the count of the tests that passed.
  const tests = checkNamed(shipped(NAME).policy, 'tests');
  const strict = { ...tests, expect: { count: { pattern: tests.expect.count?.pattern ?? '', atLeast: 3 } } };

  assert.equal(unmetExpectation(strict, recorded(NAME, 'tests-passed.txt')), undefined);
  assert.match(unmetExpectation(strict, recorded(NAME, 'tests-one-failed.txt')) ?? '', /a count of 2, and at least 3 is needed/);
});

// --- the audit ---

test('the check "audit" accepts the line that says nothing was found', () => {
  const audit = checkNamed(shipped(NAME).policy, 'audit');
  assert.equal(unmetExpectation(audit, recorded(NAME, 'audit-clean.txt')), undefined);
});

test('a list of known problems does not hold that line', () => {
  const audit = checkNamed(shipped(NAME).policy, 'audit');
  const found = recorded(NAME, 'audit-found.txt');
  assert.match(found, /Found \d+ known vulnerabilit/);

  assert.match(unmetExpectation(audit, found) ?? '', /does not contain the expected line/);
});

// --- the linter ---

test('the check "lint" rests on the exit code of ruff alone', () => {
  const lint = checkNamed(shipped(NAME).policy, 'lint');

  assert.deepEqual(lint.expect, {});
  assert.equal(unmetExpectation(lint, recorded(NAME, 'lint-passed.txt')), undefined);
  // ruff ends with exit code 1 here. Nothing in the output has to say so again.
  assert.equal(unmetExpectation(lint, recorded(NAME, 'lint-failed.txt')), undefined);
});

// --- protected files ---

test('the files that can change what the three commands do are protected', () => {
  const { policy } = shipped(NAME);

  const settings = ['pyproject.toml', 'ruff.toml', '.ruff.toml', 'pytest.ini', '.pytest.ini', 'pytest.toml', '.pytest.toml', 'tox.ini', 'setup.cfg'];
  // ruff reads a settings file in any folder, for the files below it.
  const deeper = ['src/ruff.toml', 'src/greeting/.ruff.toml', 'tools/pyproject.toml'];
  for (const path of [...settings, ...deeper, '.github/workflows/ci.yml']) {
    assert.equal(isProtectedPath(policy, path), true, path);
  }
  for (const path of ['src/greeting/greeting.py', 'tests/test_greeting.py', 'requirements-dev.txt', 'README.md']) {
    assert.equal(isProtectedPath(policy, path), false, path);
  }
});

// --- how "init" recognises the project ---

test('init recognises a project that has pyproject.toml at its top, and writes this policy', (t) => {
  const repo = tempRepo(t);
  writeIn(repo, 'pyproject.toml', '[project]\nname = "sample"\n');

  const result = runCli(repo, ['init']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^gotreceipts init: this is a python project \(it has pyproject\.toml\)\.$/m);
  assert.equal(readFileSync(join(repo, 'gotreceipts.json'), 'utf8'), shipped(NAME).stack.policyText);
});

test('a project that two stacks recognise gets no policy: init does not guess', (t) => {
  const repo = tempRepo(t);
  writeIn(repo, 'pyproject.toml', '[project]\nname = "sample"\n');
  writeIn(repo, 'pnpm-lock.yaml', "lockfileVersion: '9.0'\n");
  writeIn(repo, 'turbo.json', '{ "tasks": {} }\n');

  const result = runCli(repo, ['init']);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /more than one stack recognises this project: pnpm-turbo, python\./);
  assert.match(result.stdout, /gotreceipts init --stack <name>/);
  assert.equal(existsSync(join(repo, 'gotreceipts.json')), false);

  // Asked by name, each of the two can be written.
  assert.equal(runCli(repo, ['init', '--stack', 'python']).status, 0);
  assert.equal(readFileSync(join(repo, 'gotreceipts.json'), 'utf8'), shipped(NAME).stack.policyText);
});
