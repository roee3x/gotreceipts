// The script that tries the sample projects must fail loudly, and must never leave a sample
// out in silence. These tests run it the way CI does, on sample folders made for the test, and
// only look at its exit code and its last line.
//
// That the real samples pass is not tested here: CI runs the script itself on them.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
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

test('every stack that is made for one kind of project has a sample named after it, and every sample has its stack', () => {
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
  assert.deepEqual(foldersIn('examples'), stacks);
});
