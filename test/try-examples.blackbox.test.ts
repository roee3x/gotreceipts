// The script that tries the sample projects must fail loudly, and must never leave a sample
// out in silence. These tests run it the way CI does, on sample folders made for the test, and
// only look at its exit code and its last line.
//
// That the real samples pass is not tested here: CI runs the script itself on them.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

import { gitIn, lastLine, tempFolder, writeIn } from './helpers/temp-repo.ts';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const script = fileURLToPath(new URL('../scripts/try-examples.ts', import.meta.url));

/**
 * A folder of samples made for one test, inside a git repository of its own, the way
 * examples/ is inside this one. `samples` are the sample folders, each with one file.
 * `trials` is what trials.json says. Left out: no trials.json.
 */
function examplesWith(t: TestContext, samples: readonly string[], trials?: unknown): string {
  const repo = tempFolder(t, 'examples');
  assert.equal(gitIn(repo, 'init', '--quiet').status, 0);
  const folder = join(repo, 'examples');
  mkdirSync(folder);
  for (const name of samples) writeIn(folder, `${name}/notes.txt`, 'a project that no stack recognises\n');
  if (trials !== undefined) writeIn(folder, 'trials.json', `${JSON.stringify(trials, null, 2)}\n`);
  return folder;
}

function tryExamples(examples: string, ...args: string[]): { status: number | null; last: string; all: string } {
  const result = spawnSync(process.execPath, [script, '--examples', examples, ...args], { cwd: repoRoot, encoding: 'utf8' });
  return { status: result.status, last: lastLine(result.stdout), all: result.stdout + result.stderr };
}

const NOTHING_NEEDED = { prepare: [] };

// --- what is in the folder ---

test('a folder with no sample yet passes, and says that there is none', (t) => {
  const result = tryExamples(examplesWith(t, [], {}));
  assert.equal(result.status, 0, result.all);
  assert.equal(result.last, 'try-examples: PASS (there is no sample project to try yet)');
});

test('a folder without trials.json fails', (t) => {
  const result = tryExamples(examplesWith(t, []));
  assert.equal(result.status, 1);
  assert.match(result.last, /^try-examples: FAIL \(there is no .*trials\.json/);
});

test('a sample without an entry in trials.json fails, and so does an entry without a sample', (t) => {
  const noEntry = tryExamples(examplesWith(t, ['generic'], {}));
  assert.equal(noEntry.status, 1);
  assert.match(noEntry.last, /FAIL \(a sample without an entry in trials\.json: generic\)/);

  const noFolder = tryExamples(examplesWith(t, [], { generic: NOTHING_NEEDED }));
  assert.equal(noFolder.status, 1);
  assert.match(noFolder.last, /FAIL \(an entry in trials\.json without a sample folder: generic\)/);
});

test('a sample that is not named after a stack fails', (t) => {
  const result = tryExamples(examplesWith(t, ['no-such-stack'], { 'no-such-stack': NOTHING_NEEDED }));
  assert.equal(result.status, 1);
  assert.match(result.last, /FAIL \(a sample is named after the stack it proves, and there is no stack named: no-such-stack\)/);
});

test('an entry that does not say what the sample needs fails', (t) => {
  const result = tryExamples(examplesWith(t, ['generic'], { generic: { prepare: 'npm install' } }));
  assert.equal(result.status, 1);
  assert.match(result.last, /FAIL \(trials\.json: "generic" must have "prepare": a list of command lines/);
});

test('an entry with a setting the script does not know fails, and the setting is named', (t) => {
  const result = tryExamples(examplesWith(t, ['generic'], { generic: { prepare: [], needs: 'docker' } }));
  assert.equal(result.status, 1);
  assert.match(result.last, /FAIL \(trials\.json: "generic" has a setting this script does not know: needs\. It knows: prepare, stack, init, adds\)/);
});

// --- a sample that proves a stack together with an option of "init" ---

test('a sample can prove a stack it is not named after, when its entry names that stack', (t) => {
  const examples = examplesWith(t, ['generic-with-more'], { 'generic-with-more': { stack: 'generic', prepare: [] } });
  const result = tryExamples(examples);
  // The name is accepted, so the trial starts. It ends at "init", which recognises no stack in one text file.
  assert.equal(result.status, 1);
  assert.match(result.all, /try-examples: FAIL \(generic-with-more: exit code 1 from: gotreceipts init/);
});

test('an entry that names a stack that does not exist fails', (t) => {
  const result = tryExamples(examplesWith(t, ['generic'], { generic: { stack: 'no-such-stack', prepare: [] } }));
  assert.equal(result.status, 1);
  assert.match(result.last, /FAIL \(trials\.json: "generic" names the stack "no-such-stack", and there is no such stack\)/);
});

test('an entry whose "stack", "init" or "adds" is not what it has to be fails', (t) => {
  const failsWith = (entry: Record<string, unknown>, message: RegExp): void => {
    const result = tryExamples(examplesWith(t, ['generic'], { generic: { prepare: [], ...entry } }));
    assert.equal(result.status, 1, result.all);
    assert.match(result.last, message);
  };
  failsWith({ stack: '' }, /FAIL \(trials\.json: "generic": "stack" must be the name of a stack\)/);
  failsWith({ stack: ['generic'] }, /FAIL \(trials\.json: "generic": "stack" must be the name of a stack\)/);
  failsWith({ init: ['--docker'] }, /FAIL \(trials\.json: "generic": "init" must be the options for "gotreceipts init"/);
  failsWith({ init: '  ' }, /FAIL \(trials\.json: "generic": "init" must be the options for "gotreceipts init"/);
  failsWith({ adds: ['docker'] }, /FAIL \(trials\.json: "generic": "adds" must be the settings its policy holds beyond the policy of the stack\)/);
  failsWith({ adds: {} }, /FAIL \(trials\.json: "generic": "adds" must be the settings its policy holds beyond the policy of the stack\)/);
});

test('the options of an entry are handed to "init"', (t) => {
  const result = tryExamples(examplesWith(t, ['generic'], { generic: { init: '--stack generic', prepare: [] } }));
  // With the stack named, "init" writes the policy, so the trial gets as far as the gate. The
  // generic policy is the one with empty slots, and never passes by itself.
  assert.equal(result.status, 1);
  assert.match(result.all, /try-examples: FAIL \(generic: exit code 1 from: gotreceipts gate/);
});

test('what an entry says the policy adds has to be in the policy that was written', (t) => {
  const missing = tryExamples(examplesWith(t, ['generic'], { generic: { init: '--stack generic', adds: { docker: { file: 'Dockerfile' } }, prepare: [] } }));
  assert.equal(missing.status, 1);
  assert.match(
    missing.last,
    /FAIL \(generic: "gotreceipts init --stack generic" did not write the policy of the stack generic: the setting "docker" is missing\)/,
  );

  const other = tryExamples(examplesWith(t, ['generic'], { generic: { init: '--stack generic', adds: { schema: 2 }, prepare: [] } }));
  assert.equal(other.status, 1);
  assert.match(other.last, /did not write the policy of the stack generic: the setting "schema" is 1, and trials\.json states 2\)/);
});

// --- what was asked for ---

test('a sample that is asked for by a name that does not exist fails', (t) => {
  const result = tryExamples(examplesWith(t, ['generic'], { generic: NOTHING_NEEDED }), 'no-such-sample');
  assert.equal(result.status, 1);
  assert.match(result.last, /FAIL \(there is no sample named: no-such-sample\. The samples: generic\)/);
});

test('leaving every sample out fails: a run that tried nothing is not a pass', (t) => {
  const result = tryExamples(examplesWith(t, ['generic'], { generic: NOTHING_NEEDED }), '--without', 'generic');
  assert.equal(result.status, 1);
  assert.match(result.last, /FAIL \(nothing was tried\. Every sample was left out: generic\)/);
});

test('an option the script does not know fails', (t) => {
  const result = tryExamples(examplesWith(t, [], {}), '--definitely-not-an-option');
  assert.equal(result.status, 1);
  assert.match(result.last, /^try-examples: FAIL/);
});

// --- a trial that goes wrong ---

test('a sample whose preparation fails is a failure, and the command is named', (t) => {
  const examples = examplesWith(t, ['generic'], { generic: { prepare: ['node --version', 'node -e "process.exit(3)"'] } });
  const result = tryExamples(examples);
  assert.equal(result.status, 1);
  assert.match(result.all, /try-examples: FAIL \(generic: exit code 3 from: node -e "process\.exit\(3\)"/);
});

test('a sample the tool does not recognise is a failure: "init" has to pick the stack by itself', (t) => {
  // No stack recognises a project by one text file, and "generic" is never picked by itself.
  const result = tryExamples(examplesWith(t, ['generic'], { generic: NOTHING_NEEDED }));
  assert.equal(result.status, 1);
  assert.match(result.all, /try-examples: FAIL \(generic: exit code 1 from: gotreceipts init/);
  assert.match(result.all, /no stack recognises this project/);
});

// --- the samples of this repository ---

test('every stack that is made for one kind of project has a sample named after it, and every sample proves one of them', () => {
  const foldersIn = (name: string): string[] => {
    const folder = fileURLToPath(new URL(`../${name}`, import.meta.url));
    if (!existsSync(folder)) return [];
    return readdirSync(folder, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  };
  // "generic" has no sample: it is the policy with empty slots, and never passes by itself.
  const stacks = foldersIn('stacks').filter((name) => name !== 'generic');
  const samples = foldersIn('examples');
  assert.deepEqual(
    stacks.filter((stack) => !samples.includes(stack)),
    [],
    'a stack without a sample named after it',
  );

  // A sample proves the stack it is named after, unless its entry in trials.json names another.
  const trials = JSON.parse(readFileSync(fileURLToPath(new URL('../examples/trials.json', import.meta.url)), 'utf8')) as Record<
    string,
    { stack?: string }
  >;
  assert.deepEqual(
    samples.filter((sample) => !stacks.includes(trials[sample]?.stack ?? sample)),
    [],
    'a sample that proves no stack',
  );
});
