// Outside-in tests for "gotreceipts policy".

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { gitIn, runCli, tempFolder, writeIn, type RunResult } from './helpers/temp-repo.ts';

const VALID_POLICY = {
  schema: 1,
  levels: [
    { name: 'G0', checks: [{ name: 'build', run: 'npm run build' }, { name: 'test', run: 'npm test' }] },
    { name: 'G1', checks: [{ name: 'words', run: 'gotreceipts words' }] },
  ],
  tiers: [
    { branch: 'feature/*', level: 'G0' },
    { branch: 'main', level: 'G1' },
  ],
};

/** Makes an empty git repository in a temporary folder, and removes it when the test ends. */
function sandbox(t: TestContext): string {
  const repo = tempFolder(t, 'policy');
  const init = gitIn(repo, 'init', '--quiet');
  assert.equal(init.status, 0, init.stderr);
  return repo;
}

function run(cwd: string, args: string[] = []): RunResult {
  return runCli(cwd, ['policy', ...args]);
}

/** The valid policy with other tiers, written as the policy of `repo`. */
function withTiers(repo: string, tiers: ReadonlyArray<{ branch: string; level: string }>): void {
  writeIn(repo, 'gotreceipts.json', JSON.stringify({ ...VALID_POLICY, tiers }));
}

test('a valid policy exits 0 and shows the levels, the branches and the policy id', (t) => {
  const repo = sandbox(t);
  writeIn(repo, 'gotreceipts.json', JSON.stringify(VALID_POLICY, null, 2));

  const result = run(repo);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /The policy is valid\./);
  assert.match(result.stdout, /Policy id: sha256:[0-9a-f]{64}/);
  assert.match(result.stdout, /G0 {2}2 checks: build, test/);
  assert.match(result.stdout, /G1 {2}3 checks: build, test, words/);
  assert.match(result.stdout, /feature\/\* {2}G0/);
  assert.match(result.stdout, /main {7}G1/);
  assert.match(result.stdout, /A record counts for 24 hours\./);
});

test('the policy is found from a subfolder of the repository', (t) => {
  const repo = sandbox(t);
  writeIn(repo, 'gotreceipts.json', JSON.stringify(VALID_POLICY));
  writeIn(repo, 'src/deep/file.txt', 'anything\n');

  assert.equal(run(join(repo, 'src', 'deep')).status, 0);
});

test('a tier below a bare "*" is never used, and "policy" says so without calling the policy invalid', (t) => {
  const repo = sandbox(t);
  withTiers(repo, [
    { branch: 'main', level: 'G1' },
    { branch: '*', level: 'G0' },
    { branch: 'release/*', level: 'G1' },
    { branch: 'hotfix', level: 'G1' },
  ]);

  const result = run(repo);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /The policy is valid\./);
  const lines = result.stdout.split('\n');
  const at = lines.indexOf('  hotfix     G1');
  assert.notEqual(at, -1, result.stdout);
  // The note stands right under the list it is about.
  assert.deepEqual(lines.slice(at + 1, at + 3), [
    '  Note: "release/*" and "hotfix" are never used. They stand below "*", which fits every branch,',
    '  and the first line that fits a branch decides. Move "*" to the end.',
  ]);
});

test('one tier below a bare "*" is named alone, and a policy that ends with "*" gets no note', (t) => {
  const repo = sandbox(t);
  withTiers(repo, [
    { branch: '*', level: 'G0' },
    { branch: 'main', level: 'G1' },
  ]);
  const one = run(repo);
  assert.equal(one.status, 0, one.stderr);
  assert.match(one.stdout, /\n {2}Note: "main" is never used\. It stands below "\*", which fits every branch,\n {2}and the first line that fits a branch decides\. Move "\*" to the end\.\n/);

  // The order every ready-made policy has. A pattern that only holds a "*" is not a bare one.
  withTiers(repo, [
    { branch: 'feature/*', level: 'G0' },
    { branch: 'main', level: 'G1' },
    { branch: '*', level: 'G0' },
  ]);
  const none = run(repo);
  assert.equal(none.status, 0, none.stderr);
  assert.doesNotMatch(none.stdout, /Note:|never used/);
});

test('a missing policy file is "could not run"', (t) => {
  const repo = sandbox(t);
  const result = run(repo);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /CANNOT RUN: no policy file at/);
  assert.equal(result.stdout, '');
});

test('a policy with errors is "could not run", and every error is listed with its place', (t) => {
  const repo = sandbox(t);
  const broken = structuredClone(VALID_POLICY) as Record<string, any>;
  broken['levels'][0].checks[0].run = 'npm run build | tee log.txt';
  broken['tiers'][1].level = 'G7';
  broken['surprise'] = true;
  writeIn(repo, 'gotreceipts.json', JSON.stringify(broken));

  const result = run(repo);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /gotreceipts\.json: surprise: unknown setting/);
  assert.match(result.stderr, /gotreceipts\.json: levels\[0\]\.checks\[0\]\.run: contains a pipe/);
  assert.match(result.stderr, /gotreceipts\.json: tiers\[1\]\.level: must be the name of a level \(G0, G1\)/);
  assert.equal(result.stdout, '');
});

test('--file reads a policy from another place', (t) => {
  const repo = sandbox(t);
  const elsewhere = writeIn(repo, 'config/other.json', JSON.stringify(VALID_POLICY));

  assert.equal(run(repo, ['--file', elsewhere]).status, 0);
});

test('a mistake in the file that --file names is reported under that name', (t) => {
  const repo = sandbox(t);
  // The policy of the folder is fine. The one that was asked for is not.
  writeIn(repo, 'gotreceipts.json', JSON.stringify(VALID_POLICY));
  writeIn(repo, 'config/other.json', JSON.stringify({ ...VALID_POLICY, surprise: true }));

  const result = run(repo, ['--file', 'config/other.json']);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /CANNOT RUN: config\/other\.json: surprise: unknown setting/);
  assert.doesNotMatch(result.stderr, /gotreceipts\.json/);
});

test('the same policy in a different layout has the same id', (t) => {
  const repo = sandbox(t);
  const id = (text: string): string => {
    writeIn(repo, 'gotreceipts.json', text);
    const result = run(repo);
    assert.equal(result.status, 0, result.stderr);
    return /Policy id: (\S+)/.exec(result.stdout)?.[1] ?? '';
  };

  const compact = id(JSON.stringify(VALID_POLICY));
  const pretty = id(JSON.stringify(VALID_POLICY, null, 4));
  assert.equal(compact, pretty);

  const changed = structuredClone(VALID_POLICY);
  changed.levels[0]!.checks[1]!.run = 'echo ok';
  assert.notEqual(id(JSON.stringify(changed)), compact);
});

test('gotreceipts policy --help exits 0, and an unknown option exits 2', (t) => {
  const repo = sandbox(t);
  assert.equal(run(repo, ['--help']).status, 0);
  assert.equal(run(repo, ['--definitely-not-an-option']).status, 2);
});
