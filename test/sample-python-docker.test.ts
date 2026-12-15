// The sample project whose checks run in a Docker image, examples/python-docker.
//
// That its gate passes with real Docker is tried by scripts/try-examples.ts, on CI's Linux
// machine and on a machine with Docker. These tests hold what can be checked without Docker:
// that the sample follows the rules it is there to show, and that "init --docker" writes for
// it what its entry in examples/trials.json states.

import assert from 'node:assert/strict';
import { cpSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { parsePolicy } from '../src/policy/parse.ts';
import { runCli, tempRepo } from './helpers/temp-repo.ts';

const sample = fileURLToPath(new URL('../examples/python-docker', import.meta.url));
const pythonSample = fileURLToPath(new URL('../examples/python', import.meta.url));

function textOf(folder: string, file: string): string {
  return readFileSync(join(folder, file), 'utf8').replace(/\r\n/g, '\n');
}

/** The lines of the sample's Dockerfile that do something: no comments, no empty lines. */
function dockerfileLines(): string[] {
  return textOf(sample, 'Dockerfile')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
}

// --- the rules the Dockerfile is there to show ---

test('the base image of the sample is named by an exact version, not by a name that moves', () => {
  const [from, ...more] = dockerfileLines().filter((line) => line.startsWith('FROM '));
  assert.equal(more.length, 0, 'one FROM line');
  assert.match(from ?? '', /^FROM python:\d+\.\d+\.\d+-slim$/);
});

test('no check is a step of the image build: Docker would run it once and keep the result', () => {
  const steps = dockerfileLines().filter((line) => line.startsWith('RUN '));
  assert.ok(steps.length > 0);
  for (const step of steps) {
    assert.doesNotMatch(step, /pip_audit|pip-audit|pytest|ruff/, step);
  }
});

test('the tools of the gate are installed from the file of fixed versions, in a layer in front of the code', () => {
  const lines = dockerfileLines();
  const tools = lines.indexOf('COPY requirements-dev.txt ./');
  const install = lines.indexOf('RUN python -m pip install --no-cache-dir --requirement requirements-dev.txt');
  const code = lines.indexOf('COPY . .');
  assert.ok(tools !== -1 && install !== -1 && code !== -1, lines.join('\n'));
  assert.ok(tools < install && install < code, 'the tools come before the code');
});

// --- the rules of the samples folder ---

test('the sample holds no policy file, and no file that says what a Docker build leaves out', () => {
  assert.equal(existsSync(join(sample, 'gotreceipts.json')), false);
  // The gate hands Docker the files of the commit as an archive, and Docker reads no ignore file for an archive.
  assert.equal(existsSync(join(sample, '.dockerignore')), false);
});

test('the package of the sample is the one of the Python sample, file for file', () => {
  for (const file of ['.gitignore', 'pyproject.toml', 'requirements-dev.txt', 'src/greeting/__init__.py', 'src/greeting/greeting.py', 'tests/test_greeting.py']) {
    assert.equal(textOf(sample, file), textOf(pythonSample, file), file);
  }
  // Nothing more than that package, the Dockerfile and the page.
  assert.deepEqual(readdirSync(sample).sort(), ['.gitignore', 'Dockerfile', 'README.md', 'pyproject.toml', 'requirements-dev.txt', 'src', 'tests']);
});

// --- what "init --docker" writes for it ---

test('the entry of the sample in trials.json names the Python stack, the option, and what the option adds', () => {
  const trials = JSON.parse(readFileSync(new URL('../examples/trials.json', import.meta.url), 'utf8')) as Record<string, unknown>;
  assert.deepEqual(trials['python-docker'], {
    stack: 'python',
    init: '--docker',
    adds: { docker: { file: 'Dockerfile' } },
    // Nothing is installed on the machine: the tools are in the image.
    prepare: [],
  });
});

test('"init --docker" recognises a copy of the sample as a Python project, and writes the Python policy with the section', (t) => {
  const repo = tempRepo(t, { commit: false });
  cpSync(sample, repo, { recursive: true });

  const result = runCli(repo, ['init', '--docker']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^gotreceipts init: this is a python project \(it has pyproject\.toml\)\.$/m);

  const written = JSON.parse(readFileSync(join(repo, 'gotreceipts.json'), 'utf8')) as Record<string, unknown>;
  assert.deepEqual(written['docker'], { file: 'Dockerfile' });
  const { docker: _docker, ...rest } = written;
  assert.deepEqual(rest, JSON.parse(readFileSync(new URL('../stacks/python/policy.json', import.meta.url), 'utf8')));

  const parsed = parsePolicy(readFileSync(join(repo, 'gotreceipts.json'), 'utf8'));
  assert.ok(parsed.ok);
  // All three checks of the stack run in the image: none says "machine".
  assert.deepEqual(
    parsed.policy.levels.flatMap((level) => level.checks.map((check) => check.where)),
    [undefined, undefined, undefined],
  );
});
