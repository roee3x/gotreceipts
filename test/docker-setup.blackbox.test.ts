// Outside-in tests for the two commands that set a project up for checks in a Docker image:
// "gotreceipts init --docker", which writes the policy, and "gotreceipts doctor", which says
// whether Docker answers on this machine. Docker itself is played by a stand-in.

import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

import { parsePolicy } from '../src/policy/parse.ts';
import { homeWith, lastLine, runCli, tempFolder, tempRepo, writeIn } from './helpers/temp-repo.ts';

const fakeDocker = fileURLToPath(new URL('./helpers/fake-docker.ts', import.meta.url));

/** A machine on which Claude Code is used. Every other test here runs on one with no coding agent. */
const WITH_CLAUDE_CODE = homeWith('.claude');

/** The policy of a stack, as it ships with the tool. */
function shippedPolicy(stack: string): string {
  return readFileSync(new URL(`../stacks/${stack}/policy.json`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
}

function policyIn(repo: string): string {
  return readFileSync(join(repo, 'gotreceipts.json'), 'utf8');
}

/** The environment in which the stand-in is Docker. `behaviour` is what it does differently. */
function standIn(t: TestContext, behaviour: Record<string, unknown> = {}): Record<string, string> {
  const store = tempFolder(t, 'docker');
  writeFileSync(join(store, 'asked.jsonl'), '');
  writeFileSync(join(store, 'state.json'), JSON.stringify({ log: join(store, 'asked.jsonl'), store, ...behaviour }));
  return { GOTRECEIPTS_DOCKER_COMMAND: JSON.stringify([process.execPath, fakeDocker]), FAKE_DOCKER_STATE: join(store, 'state.json') };
}

// --- init --docker ---

test('init --docker writes the policy of the stack with one more section, and nothing else in it changes', (t) => {
  const repo = tempRepo(t);
  writeIn(repo, 'Dockerfile', 'FROM scratch\n');

  const result = runCli(repo, ['init', '--stack', 'generic', '--docker']);
  assert.equal(result.status, 0, result.stdout + result.stderr);

  const written = policyIn(repo);
  const section = '  "docker": { "file": "Dockerfile" },\n';
  assert.ok(written.includes(section), written);
  // Taking the one line out again gives the policy of the stack, letter for letter.
  assert.equal(written.replace(section, ''), shippedPolicy('generic'));
  assert.equal(lastLine(written.trimEnd()), '}');

  const parsed = parsePolicy(written);
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.policy.docker, { file: 'Dockerfile', buildTimeoutMinutes: 30 });
});

test('init --docker shows where the checks will run, and says what to know before the first run', (t) => {
  const repo = tempRepo(t);
  writeIn(repo, 'Dockerfile', 'FROM scratch\n');

  const result = runCli(repo, ['init', '--stack', 'generic', '--docker']);
  assert.match(result.stdout, /^Where the checks run\n {2}inside a Docker image, which the gate builds from the commit under test: Dockerfile$/m);
  assert.match(result.stdout, /^ {2}Dockerfile {3}\(always: it decides what is in the image the checks run in\)$/m);
  assert.match(result.stdout, /^Before the first run:$/m);
  assert.match(result.stdout, /A tool that a check starts has to be in the image, not on this machine\./);
  assert.match(result.stdout, /Docker has to be running when the gate runs\. "gotreceipts doctor" says whether it answers\./);
  assert.match(result.stdout, /A check for known security problems stays a check of the policy\./);
});

test('init --docker works with every stack that ships, and each result is a policy the tool accepts', (t) => {
  for (const stack of ['generic', 'pnpm-turbo', 'python', 'unity']) {
    const repo = tempRepo(t);
    writeIn(repo, 'Dockerfile', 'FROM scratch\n');
    const result = runCli(repo, ['init', '--stack', stack, '--docker']);
    assert.equal(result.status, 0, `${stack}: ${result.stdout}${result.stderr}`);

    const parsed = parsePolicy(policyIn(repo));
    assert.ok(parsed.ok, stack);
    assert.equal(parsed.policy.docker?.file, 'Dockerfile', stack);
    // Everything but the section is what the stack ships.
    const { docker: _docker, ...rest } = JSON.parse(policyIn(repo)) as Record<string, unknown>;
    assert.deepEqual(rest, JSON.parse(shippedPolicy(stack)), stack);
  }
});

test('init --docker also recognises the project by itself: the option says where, not which stack', (t) => {
  const repo = tempRepo(t);
  writeIn(repo, 'pyproject.toml', '[project]\nname = "sample"\nversion = "1.0.0"\n');
  writeIn(repo, 'Dockerfile', 'FROM scratch\n');

  const result = runCli(repo, ['init', '--docker']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^gotreceipts init: this is a python project \(it has pyproject\.toml\)\.$/m);
  assert.ok(policyIn(repo).includes('"docker": { "file": "Dockerfile" }'));
});

test('init --docker in a project without a Dockerfile is refused, and nothing is written', (t) => {
  const repo = tempRepo(t);

  const result = runCli(repo, ['init', '--stack', 'generic', '--docker']);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /gotreceipts init: REFUSED: --docker is for a project with a Dockerfile at its top, and this one has none\./);
  assert.equal(lastLine(result.stdout), 'Nothing was written.');
  assert.equal(existsSync(join(repo, 'gotreceipts.json')), false);
});

test('init without --docker writes no section, also when the project has a Dockerfile', (t) => {
  const repo = tempRepo(t);
  writeIn(repo, 'Dockerfile', 'FROM scratch\n');
  assert.equal(runCli(repo, ['init', '--stack', 'generic']).status, 0);
  assert.equal(policyIn(repo), shippedPolicy('generic'));
});

test('init --list with --docker is "could not run": a list writes nothing', (t) => {
  const repo = tempRepo(t);
  const result = runCli(repo, ['init', '--list', '--docker']);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /give --list or --docker, not both/);
});

test('the help of init explains --docker', (t) => {
  const repo = tempRepo(t);
  const result = runCli(repo, ['init', '--help']);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /--docker\s+The checks run inside the Docker image of the project/);
});

// --- doctor ---

const WITH_IMAGE = {
  schema: 1,
  levels: [{ name: 'G0', checks: [{ name: 'build', run: 'node checks/pass.js' }] }],
  docker: { file: 'Dockerfile' },
  tiers: [{ branch: 'feature/*', level: 'G0' }],
};

test('doctor says that Docker answers, and which file builds the image', (t) => {
  const repo = tempRepo(t, { policy: WITH_IMAGE });
  const result = runCli(repo, ['doctor'], standIn(t));
  assert.match(result.stdout, /^ {2}docker\s+OK: Docker answers \(server 99\.0\.0\)\n\s+the checks run in the image that Dockerfile builds$/m);
});

test('doctor says when Docker does not answer, and that the gate cannot run until it does', (t) => {
  const repo = tempRepo(t, { policy: WITH_IMAGE });
  const result = runCli(repo, ['doctor'], standIn(t, { noServer: 'Cannot connect to the Docker daemon.' }));
  assert.match(
    result.stdout,
    /^ {2}docker\s+NOT READY: the gate cannot run on this machine until Docker answers\n\s+Docker is installed, and its server does not answer\. Is Docker running\?\n\s+the checks run in the image that Dockerfile builds$/m,
  );
});

test('doctor says when Docker is not installed', (t) => {
  const repo = tempRepo(t, { policy: WITH_IMAGE });
  const result = runCli(repo, ['doctor'], { GOTRECEIPTS_DOCKER_COMMAND: JSON.stringify([join(repo, 'no-such-program')]) });
  assert.match(result.stdout, /^ {2}docker\s+NOT READY: the gate cannot run on this machine until Docker answers\n\s+the command ".*no-such-program" could not be started\. Is Docker installed\?$/m);
});

test('doctor has no line about Docker, and does not ask it, when the policy has no section', (t) => {
  const { docker: _docker, ...withoutImage } = WITH_IMAGE;
  const repo = tempRepo(t, { policy: withoutImage });
  const env = standIn(t);
  const result = runCli(repo, ['doctor'], env);
  assert.doesNotMatch(result.stdout, /^ {2}docker\s/m);
  assert.equal(readFileSync(join(JSON.parse(readFileSync(env['FAKE_DOCKER_STATE'] ?? '', 'utf8')).store as string, 'asked.jsonl'), 'utf8'), '');
});

test('doctor counts the files of the image among those the agent is asked about, and install is not held up by Docker', (t) => {
  const repo = tempRepo(t, { policy: { ...WITH_IMAGE, protected: ['ci'] } });
  // The line this test reads is about what a coding agent is asked, so its machine has one.
  const env = { ...standIn(t, { noServer: 'Cannot connect to the Docker daemon.' }), ...WITH_CLAUDE_CODE };
  assert.equal(runCli(repo, ['install'], env).status, 0);

  const report = runCli(repo, ['doctor'], env);
  // The hooks are in place, so the verdict is a pass, whatever Docker says.
  assert.equal(report.status, 0, report.stdout + report.stderr);
  assert.match(
    report.stdout,
    /without a question to the user first \(the policy file, Dockerfile and its ignore files and 1 more that the policy lists\)\./,
  );
});
