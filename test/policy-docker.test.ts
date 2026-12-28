// Tests for the "docker" section of the policy file: the section itself, where a check says
// that it runs, the files that become protected with it, the policy id, and how
// "gotreceipts policy" shows it.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import { policyId } from '../src/policy/hash.ts';
import { parsePolicy } from '../src/policy/parse.ts';
import { alwaysProtected, isProtectedPath, protectedPatterns, type Policy } from '../src/policy/policy.ts';
import { gatedCommit, ownerPolicy, served } from './helpers/scene.ts';
import { runCli, tempRepo, testKey } from './helpers/temp-repo.ts';

/** A complete, valid policy as a plain object. `more` adds settings, or replaces these. */
function raw(more: Record<string, unknown> = {}): Record<string, any> {
  return {
    schema: 1,
    levels: [
      {
        name: 'G0',
        checks: [
          { name: 'lint', run: 'npm run lint' },
          { name: 'tests', run: 'npm test' },
        ],
      },
    ],
    tiers: [{ branch: 'main', level: 'G0' }],
    ...more,
  };
}

function parseValid(policy: unknown): Policy {
  const result = parsePolicy(JSON.stringify(policy));
  assert.ok(result.ok, result.ok ? '' : result.errors.join('\n'));
  return result.policy;
}

function assertError(policy: unknown, expected: RegExp): void {
  const result = parsePolicy(JSON.stringify(policy));
  assert.equal(result.ok, false, 'the policy was accepted but should have been refused');
  const errors = result.ok ? [] : result.errors;
  assert.ok(
    errors.some((error) => expected.test(error)),
    `no error matched ${expected}. Errors:\n${errors.join('\n')}`,
  );
}

// --- the section ---

test('without a "docker" section the policy has none, and every check runs on the machine', () => {
  const policy = parseValid(raw());
  assert.equal(policy.docker, undefined);
  assert.equal(policy.levels[0]?.checks[0]?.where, undefined);
});

test('the "docker" section is read, with its defaults filled in', () => {
  assert.deepEqual(parseValid(raw({ docker: {} })).docker, { file: 'Dockerfile', buildTimeoutMinutes: 30 });
  assert.deepEqual(parseValid(raw({ docker: { file: 'docker/gate.Dockerfile', buildTimeoutMinutes: 5 } })).docker, {
    file: 'docker/gate.Dockerfile',
    buildTimeoutMinutes: 5,
  });
});

test('the "docker" section must be an object, and an unknown setting in it is refused', () => {
  assertError(raw({ docker: true }), /^docker: /);
  assertError(raw({ docker: 'Dockerfile' }), /^docker: /);
  assertError(raw({ docker: { file: 'Dockerfile', context: '.' } }), /^docker\.context: unknown setting/);
  assertError(raw({ docker: { image: 'python:3' } }), /^docker\.image: unknown setting/);
});

test('docker.file: a path from the top of the repository, with forward slashes', () => {
  assertError(raw({ docker: { file: '' } }), /^docker\.file: /);
  assertError(raw({ docker: { file: ' Dockerfile' } }), /^docker\.file: /);
  assertError(raw({ docker: { file: 7 } }), /^docker\.file: /);
  assertError(raw({ docker: { file: 'docker\\Dockerfile' } }), /^docker\.file: use forward slashes/);
  assertError(raw({ docker: { file: '/Dockerfile' } }), /^docker\.file: must be a path from the top of the repository/);
  assertError(raw({ docker: { file: '../Dockerfile' } }), /^docker\.file: must be a path from the top of the repository/);
  assertError(raw({ docker: { file: 'docker/./Dockerfile' } }), /^docker\.file: must be a path from the top of the repository/);
  assertError(raw({ docker: { file: 'C:/Dockerfile' } }), /^docker\.file: must be a path from the top of the repository/);
  assertError(raw({ docker: { file: 'docker/' } }), /^docker\.file: must be a path from the top of the repository/);
});

test('docker.buildTimeoutMinutes must be a number above 0', () => {
  assertError(raw({ docker: { buildTimeoutMinutes: 0 } }), /^docker\.buildTimeoutMinutes: /);
  assertError(raw({ docker: { buildTimeoutMinutes: -1 } }), /^docker\.buildTimeoutMinutes: /);
  assertError(raw({ docker: { buildTimeoutMinutes: '30' } }), /^docker\.buildTimeoutMinutes: /);
});

// --- where a check runs ---

test('with the section, a check runs in the image unless it says "machine"', () => {
  const policy = raw({ docker: {} });
  policy['levels'][0].checks[0].where = 'machine';
  policy['levels'][0].checks[1].where = 'image';
  const [lint, tests] = parseValid(policy).levels[0]?.checks ?? [];
  assert.equal(lint?.where, 'machine');
  // The usual place is not kept: it is the same as not writing it.
  assert.equal(tests !== undefined && 'where' in tests, false);
});

test('"where" is "image" or "machine", and nothing else', () => {
  const policy = raw({ docker: {} });
  policy['levels'][0].checks[0].where = 'container';
  assertError(policy, /^levels\[0\]\.checks\[0\]\.where: must be "image" or "machine"/);

  const number = raw({ docker: {} });
  number['levels'][0].checks[0].where = 1;
  assertError(number, /^levels\[0\]\.checks\[0\]\.where: must be "image" or "machine"/);
});

test('without the section there is no image: "where": "image" is an error, never a silent run on the machine', () => {
  const policy = raw();
  policy['levels'][0].checks[0].where = 'image';
  assertError(policy, /^levels\[0\]\.checks\[0\]\.where: the policy has no "docker" section, so there is no image to run in/);
});

test('without the section, "where": "machine" says what is true anyway, and is the same policy as leaving it out', () => {
  const policy = raw();
  policy['levels'][0].checks[0].where = 'machine';
  const parsed = parseValid(policy);
  assert.equal(parsed.levels[0]?.checks[0] !== undefined && 'where' in parsed.levels[0].checks[0], false);
  assert.equal(policyId(parsed), policyId(parseValid(raw())));
});

test('a mistake in the section is reported once, and not again as "no image" for every check', () => {
  const policy = raw({ docker: { file: '' } });
  policy['levels'][0].checks[0].where = 'image';
  const result = parsePolicy(JSON.stringify(policy));
  assert.equal(result.ok, false);
  assert.deepEqual(result.ok ? [] : result.errors.map((error) => error.split(':')[0]), ['docker.file']);
});

// --- the files that become protected ---

test('with the section, the files that decide what is in the image are protected, listed or not', () => {
  const policy = parseValid(raw({ docker: {} }));
  assert.deepEqual(alwaysProtected(policy), [
    'gotreceipts.json',
    'Dockerfile',
    'Dockerfile.dockerignore',
    '.dockerignore',
    '.gitattributes',
    '*/.gitattributes',
  ]);
  assert.equal(isProtectedPath(policy, 'Dockerfile'), true);
  assert.equal(isProtectedPath(policy, '.dockerignore'), true);
  assert.equal(isProtectedPath(policy, 'Dockerfile.dockerignore'), true);
  assert.equal(isProtectedPath(policy, 'src/Dockerfile'), false);

  // Git reads a .gitattributes file in every folder, and each can keep files out of the archive the image is built from.
  for (const path of ['.gitattributes', 'tests/.gitattributes', 'src/deep/er/.gitattributes', 'Tests/.GitAttributes']) {
    assert.equal(isProtectedPath(policy, path), true, path);
  }
  for (const path of ['gitattributes', 'docs/about.gitattributes', '.gitattributes.md']) {
    assert.equal(isProtectedPath(policy, path), false, path);
  }

  const elsewhere = parseValid(raw({ docker: { file: 'docker/gate.Dockerfile' } }));
  assert.equal(isProtectedPath(elsewhere, 'docker/gate.Dockerfile'), true);
  assert.equal(isProtectedPath(elsewhere, 'docker/gate.Dockerfile.dockerignore'), true);
  assert.equal(isProtectedPath(elsewhere, '.dockerignore'), true);
  assert.equal(isProtectedPath(elsewhere, 'Dockerfile'), false);
});

test('without the section, a Dockerfile is a file like any other', () => {
  const policy = parseValid(raw());
  assert.deepEqual(alwaysProtected(policy), ['gotreceipts.json']);
  assert.equal(isProtectedPath(policy, 'Dockerfile'), false);
});

test('a file that is always protected and also listed is named once', () => {
  const policy = parseValid(raw({ docker: {}, protected: ['Dockerfile', '.gitattributes', 'ci'] }));
  assert.deepEqual(protectedPatterns(policy), [
    'gotreceipts.json',
    'Dockerfile',
    'Dockerfile.dockerignore',
    '.dockerignore',
    '.gitattributes',
    '*/.gitattributes',
    'ci',
  ]);
});

// --- the lock, and the agent, treat them as protected ---

test('with a signer, a commit that changes the Dockerfile needs an approval, like a change to the policy file', (t) => {
  const owner = testKey(t);
  // The check stays on the machine: this test is about the lock, and needs no Docker.
  const onTheMachine = [{ name: 'G0', checks: [{ name: 'build', run: 'node checks/pass.js', where: 'machine' }] }];
  const s = served(t, ownerPolicy(owner, { docker: {}, levels: onTheMachine }));

  gatedCommit(s.repo, 'Dockerfile', 'FROM scratch\n');
  const verify = runCli(s.repo, ['verify', '--for', 'develop']);
  assert.equal(verify.status, 1, verify.stdout + verify.stderr);
  assert.match(verify.stdout, /1 protected file is not the same as on origin\/develop: Dockerfile/);
  assert.match(verify.stdout, /approval: needed, because it would change a protected file/);

  // A file with that name deeper in the tree is not the Dockerfile the policy names.
  const other = served(t, ownerPolicy(owner, { docker: {}, levels: onTheMachine }));
  gatedCommit(other.repo, 'tools/Dockerfile', 'FROM scratch\n');
  const free = runCli(other.repo, ['verify', '--for', 'develop']);
  assert.equal(free.status, 0, free.stdout + free.stderr);
});

test('with a signer, a commit that adds a .gitattributes file in any folder needs an approval, and without the section it does not', (t) => {
  const owner = testKey(t);
  const onTheMachine = [{ name: 'G0', checks: [{ name: 'build', run: 'node checks/pass.js', where: 'machine' }] }];
  const s = served(t, ownerPolicy(owner, { docker: {}, levels: onTheMachine }));

  // One line, and git would leave a test out of the image the checks run in.
  gatedCommit(s.repo, 'tests/.gitattributes', 'test_hard.py export-ignore\n');
  const verify = runCli(s.repo, ['verify', '--for', 'develop']);
  assert.equal(verify.status, 1, verify.stdout + verify.stderr);
  assert.match(verify.stdout, /1 protected file is not the same as on origin\/develop: tests\/\.gitattributes/);
  assert.match(verify.stdout, /approval: needed, because it would change a protected file/);

  // Without an image there is no archive, and the file is one like any other.
  const plain = served(t, ownerPolicy(owner));
  gatedCommit(plain.repo, 'tests/.gitattributes', 'test_hard.py export-ignore\n');
  const free = runCli(plain.repo, ['verify', '--for', 'develop']);
  assert.equal(free.status, 0, free.stdout + free.stderr);
});

test('without the section, a change to a Dockerfile needs no approval', (t) => {
  const owner = testKey(t);
  const s = served(t, ownerPolicy(owner));
  gatedCommit(s.repo, 'Dockerfile', 'FROM scratch\n');
  const verify = runCli(s.repo, ['verify', '--for', 'develop']);
  assert.equal(verify.status, 0, verify.stdout + verify.stderr);
});

test('the agent is asked before it edits the Dockerfile or an ignore file of the image', (t) => {
  const repo = tempRepo(t, { policy: raw({ docker: {} }) });
  const edit = (file: string): string =>
    JSON.stringify({ cwd: repo, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: join(repo, file), old_string: 'a', new_string: 'b' } });

  for (const file of ['Dockerfile', '.dockerignore', 'Dockerfile.dockerignore']) {
    const result = runCli(repo, ['hook', 'claude-code'], {}, edit(file));
    const answer = (JSON.parse(result.stdout) as { hookSpecificOutput: Record<string, string> }).hookSpecificOutput;
    assert.equal(answer['permissionDecision'], 'ask', file);
    assert.ok((answer['permissionDecisionReason'] ?? '').includes(`"${file}" is a protected file`), file);
  }
  // Any other file gets no answer at all.
  assert.equal(runCli(repo, ['hook', 'claude-code'], {}, edit('src/app.py')).stdout, '');
});

// --- the policy id ---

test('the policy id ignores the written-out defaults of the section', () => {
  const base = policyId(parseValid(raw({ docker: {} })));
  assert.equal(policyId(parseValid(raw({ docker: { file: 'Dockerfile' } }))), base);
  assert.equal(policyId(parseValid(raw({ docker: { file: 'Dockerfile', buildTimeoutMinutes: 30 } }))), base);

  const written = raw({ docker: {} });
  written['levels'][0].checks[0].where = 'image';
  assert.equal(policyId(parseValid(written)), base);
});

test('the policy id changes with the section, with its file, with its time limit, and when a check moves to the machine', () => {
  const without = policyId(parseValid(raw()));
  const base = policyId(parseValid(raw({ docker: {} })));
  assert.notEqual(base, without);
  assert.notEqual(policyId(parseValid(raw({ docker: { file: 'other.Dockerfile' } }))), base);
  assert.notEqual(policyId(parseValid(raw({ docker: { buildTimeoutMinutes: 5 } }))), base);

  const moved = raw({ docker: {} });
  moved['levels'][0].checks[0].where = 'machine';
  assert.notEqual(policyId(parseValid(moved)), base);
});

// --- how "gotreceipts policy" shows it ---

test('"gotreceipts policy" says where the checks run, and names the protected files of the image', (t) => {
  const policy = raw({ docker: { buildTimeoutMinutes: 12 } });
  policy['levels'][0].checks[0].where = 'machine';
  const repo = tempRepo(t, { policy });

  const result = runCli(repo, ['policy']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(
    result.stdout,
    /^Where the checks run\n {2}inside a Docker image, which the gate builds from the commit under test: Dockerfile\n {2}the build may take 12 minutes\n {2}on the machine itself, as the policy says for them: lint$/m,
  );
  assert.match(result.stdout, /^ {2}gotreceipts\.json {3}\(always, listed or not\)$/m);
  assert.match(result.stdout, /^ {2}Dockerfile {3}\(always: it decides what is in the image the checks run in\)$/m);
  assert.match(result.stdout, /^ {2}\.dockerignore {3}\(always: it decides what is in the image the checks run in\)$/m);
});

test('"gotreceipts policy" says nothing about an image when the policy has no section', (t) => {
  const repo = tempRepo(t, { policy: raw() });
  const result = runCli(repo, ['policy']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.doesNotMatch(result.stdout, /Where the checks run|Docker|image/);
});

test('an error in the section stops "gotreceipts policy", and names the setting', (t) => {
  const repo = tempRepo(t, { policy: raw({ docker: { file: 'Dockerfile', cache: false } }) });
  const result = runCli(repo, ['policy']);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /docker\.cache: unknown setting/);
});
