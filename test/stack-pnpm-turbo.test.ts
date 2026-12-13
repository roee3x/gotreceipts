// The pnpm and Turborepo stack. What its checks accept and refuse is tried on output that was
// recorded from real runs of Turborepo 2.11 on the sample project in examples/pnpm-turbo.
// CI runs the gate on that sample for real: see scripts/try-examples.ts.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { unmetExpectation } from '../src/gate/run-checks.ts';
import { isProtectedPath } from '../src/policy/policy.ts';
import { checkNamed, checksOf, recorded, shipped } from './helpers/stacks.ts';
import { runCli, tempRepo, writeIn } from './helpers/temp-repo.ts';

const NAME = 'pnpm-turbo';

/** Each check of the policy, the Turborepo task it runs, and the recorded output of that task. */
const CHECKS = [
  { check: 'lint', task: 'lint', output: 'lint.txt' },
  { check: 'types', task: 'check-types', output: 'check-types.txt' },
  { check: 'tests', task: 'test', output: 'test.txt' },
  { check: 'build', task: 'build', output: 'build.txt' },
] as const;

// --- what the checks run ---

test('the policy has one check for each of the four tasks, and each makes Turborepo run its task again', () => {
  const { policy } = shipped(NAME);

  assert.deepEqual(checksOf(policy).map((check) => check.name), CHECKS.map((each) => each.check));
  for (const { check, task } of CHECKS) {
    assert.equal(checkNamed(policy, check).run, `pnpm turbo run ${task} --force`);
  }
});

// --- what the checks accept and refuse ---

test('every check accepts the output of a real run of its task', () => {
  const { policy } = shipped(NAME);

  for (const { check, output } of CHECKS) {
    assert.equal(unmetExpectation(checkNamed(policy, check), recorded(NAME, output)), undefined, check);
  }
});

test('a result that Turborepo replayed from its cache is refused: it is not a run on this commit', () => {
  const { policy } = shipped(NAME);
  const fromCache = recorded(NAME, 'build-from-cache.txt');
  assert.match(fromCache, /cache hit, replaying logs/);

  for (const { check } of CHECKS) {
    assert.match(unmetExpectation(checkNamed(policy, check), fromCache) ?? '', /does not contain the expected line/, check);
  }
});

test('a task that no package has a script for is refused, although Turborepo ends with exit code 0', () => {
  const { policy } = shipped(NAME);
  const nothingRan = recorded(NAME, 'no-package-has-the-task.txt');
  assert.match(nothingRan, /No tasks were executed/);

  for (const { check } of CHECKS) {
    assert.match(unmetExpectation(checkNamed(policy, check), nothingRan) ?? '', /a count of 0, and at least 1 is needed/, check);
  }
});

test('a task that turbo.json does not know shows no summary, so no check accepts it', () => {
  const { policy } = shipped(NAME);
  const unknownTask = recorded(NAME, 'unknown-task.txt');
  assert.match(unknownTask, /Could not find task/);

  for (const { check } of CHECKS) {
    assert.notEqual(unmetExpectation(checkNamed(policy, check), unknownTask), undefined, check);
  }
});

// --- protected files ---

test('the files that decide what a task really runs are protected, in every package', () => {
  const { policy } = shipped(NAME);

  for (const path of ['turbo.json', 'package.json', 'packages/greeting/package.json', 'apps/web/package.json', 'pnpm-workspace.yaml', '.npmrc', '.github/workflows/ci.yml']) {
    assert.equal(isProtectedPath(policy, path), true, path);
  }
  for (const path of ['packages/greeting/src/greeting.ts', 'packages/greeting/test/greeting.test.ts', 'README.md']) {
    assert.equal(isProtectedPath(policy, path), false, path);
  }
});

// --- how "init" recognises the project ---

test('init recognises a project that has pnpm-lock.yaml and turbo.json at its top, and writes this policy', (t) => {
  const repo = tempRepo(t);
  writeIn(repo, 'pnpm-lock.yaml', "lockfileVersion: '9.0'\n");
  writeIn(repo, 'turbo.json', '{ "tasks": {} }\n');

  const result = runCli(repo, ['init']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^gotreceipts init: this is a pnpm-turbo project \(it has pnpm-lock\.yaml and turbo\.json\)\.$/m);
  assert.equal(readFileSync(join(repo, 'gotreceipts.json'), 'utf8'), shipped(NAME).stack.policyText);
});

test('one of the two files alone is not this stack, and nothing is written', (t) => {
  for (const file of ['pnpm-lock.yaml', 'turbo.json']) {
    const repo = tempRepo(t);
    writeIn(repo, file, '\n');

    const result = runCli(repo, ['init']);
    assert.equal(result.status, 1, file);
    assert.match(result.stdout, /no stack recognises this project/, file);
    assert.equal(existsSync(join(repo, 'gotreceipts.json')), false, file);
  }
});
