// Outside-in tests for "gotreceipts init": the command that writes the first policy file of a
// project, from one of the stacks that ship with the tool.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { commitFile } from './helpers/scene.ts';
import { lastLine, runCli, tempFolder, tempRepo } from './helpers/temp-repo.ts';

/** The policy of a stack, as it ships with the tool. */
function shippedPolicy(stack: string): string {
  return readFileSync(new URL(`../stacks/${stack}/policy.json`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
}

function policyIn(repo: string): string {
  return readFileSync(join(repo, 'gotreceipts.json'), 'utf8');
}

// --- a stack that was asked for ---

test('init --stack writes the policy of that stack, letter for letter, and says what to do next', (t) => {
  const repo = tempRepo(t);

  const result = runCli(repo, ['init', '--stack', 'generic']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(policyIn(repo), shippedPolicy('generic'));

  assert.match(result.stdout, /^gotreceipts init: the stack "generic", as asked\.$/m);
  assert.match(result.stdout, /^Written: gotreceipts\.json$/m);
  // What the policy will do, the way "gotreceipts policy" shows it.
  assert.match(result.stdout, /^Levels /m);
  assert.match(result.stdout, /^Branches /m);
  // The lock is open until the user lists a key, and that is said.
  assert.match(result.stdout, /NOT LOCKED/);
  // The page of the stack is a file that came with the tool.
  const page = /^ {2}(\S.*README\.md)$/m.exec(result.stdout)?.[1] ?? '';
  assert.ok(existsSync(page), `the page "${page}" exists`);
  assert.match(result.stdout, /gotreceipts install/);
  assert.match(result.stdout, /gotreceipts gate/);
});

test('the policy "init" writes is one the tool accepts', (t) => {
  const repo = tempRepo(t);
  assert.equal(runCli(repo, ['init', '--stack', 'generic']).status, 0);

  const policy = runCli(repo, ['policy']);
  assert.equal(policy.status, 0, policy.stderr);
  assert.match(policy.stdout, /The policy is valid\./);
});

test('init writes at the top of the repository, also when it is run in a folder below it', (t) => {
  const repo = tempRepo(t);
  const deep = join(repo, 'src', 'deep');
  mkdirSync(deep, { recursive: true });

  assert.equal(runCli(deep, ['init', '--stack', 'generic']).status, 0);
  assert.ok(existsSync(join(repo, 'gotreceipts.json')));
  assert.equal(existsSync(join(deep, 'gotreceipts.json')), false);
});

// --- the generic stack: empty slots ---

test('the generic policy never passes by itself: the gate fails until the slots are filled in', (t) => {
  const repo = tempRepo(t);
  assert.equal(runCli(repo, ['init', '--stack', 'generic']).status, 0);
  commitFile(repo, 'notes.txt', 'the policy is committed with this\n');

  const gate = runCli(repo, ['gate']);
  assert.equal(gate.status, 1, gate.stdout + gate.stderr);
  assert.match(gate.stdout, /Put your own command in gotreceipts\.json/);
  assert.match(lastLine(gate.stdout), /^VERDICT: FAIL/);
});

test('with the slots filled in, the generic policy passes at its last level', (t) => {
  const repo = tempRepo(t);
  assert.equal(runCli(repo, ['init', '--stack', 'generic']).status, 0);

  // Every slot gets a command that passes. Nothing else of the policy is touched.
  const filled = policyIn(repo).replace(/"run": "[^"]*"/g, '"run": "node checks/pass.js"');
  assert.notEqual(filled, policyIn(repo));
  commitFile(repo, 'gotreceipts.json', filled);

  const gate = runCli(repo, ['gate', '--for', 'main']);
  assert.equal(gate.status, 0, gate.stdout + gate.stderr);
  assert.match(lastLine(gate.stdout), /^VERDICT: PASS/);
});

// --- a project that is looked at ---

test('when no stack recognises the project, nothing is written and the stacks are listed', (t) => {
  const repo = tempRepo(t);

  const result = runCli(repo, ['init']);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /no stack recognises this project/);
  assert.match(result.stdout, /gotreceipts init --stack <name>/);
  assert.match(result.stdout, /^ {2}generic /m);
  assert.match(result.stdout, /Nothing was written\./);
  assert.equal(existsSync(join(repo, 'gotreceipts.json')), false);
});

// --- a policy that is already there ---

test('a policy file that is already there is never overwritten', (t) => {
  const repo = tempRepo(t);
  const own = '{ "this": "is the user\'s own file" }\n';
  writeFileSync(join(repo, 'gotreceipts.json'), own);

  for (const args of [['init'], ['init', '--stack', 'generic']]) {
    const result = runCli(repo, args);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /REFUSED: gotreceipts\.json is already there/);
    assert.match(result.stdout, /Nothing was written\./);
    assert.equal(policyIn(repo), own);
  }
});

// --- the list ---

test('init --list shows every stack and what it is recognised by, and needs no repository', (t) => {
  const anywhere = tempFolder(t, 'no-repo');

  const result = runCli(anywhere, ['init', '--list']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^ {2}generic +\S/m);
  assert.match(result.stdout, /recognised by: nothing/);
  assert.equal(existsSync(join(anywhere, 'gotreceipts.json')), false);
});

// --- what cannot run ---

test('a stack that does not exist is "could not run", and the stacks are named', (t) => {
  const repo = tempRepo(t);

  const result = runCli(repo, ['init', '--stack', 'no-such-stack']);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /CANNOT RUN: there is no stack "no-such-stack"/);
  assert.match(result.stderr, /generic/);
  assert.equal(result.stdout, '');
  assert.equal(existsSync(join(repo, 'gotreceipts.json')), false);
});

test('outside a git repository, init is "could not run"', (t) => {
  const anywhere = tempFolder(t, 'no-repo');

  const result = runCli(anywhere, ['init', '--stack', 'generic']);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /CANNOT RUN: this folder is not inside a git repository/);
  assert.equal(existsSync(join(anywhere, 'gotreceipts.json')), false);
});

test('init --help exits 0, and what it does not understand exits 2', (t) => {
  const repo = tempRepo(t);
  const help = runCli(repo, ['init', '--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Usage: gotreceipts init/);

  assert.equal(runCli(repo, ['init', '--definitely-not-an-option']).status, 2);
  assert.equal(runCli(repo, ['init', '--list', '--stack', 'generic']).status, 2);
  assert.equal(existsSync(join(repo, 'gotreceipts.json')), false);
});
