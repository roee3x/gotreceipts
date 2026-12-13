// The stacks: how the folder that ships with the tool is read, how a project is recognised,
// and the rules every ready-made policy has to keep.

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test, type TestContext } from 'node:test';

import { readStacks, recognised, stacksFolder, type Stack } from '../src/init/stacks.ts';
import { parsePolicy } from '../src/policy/parse.ts';
import { checksForLevel, tierForBranch } from '../src/policy/policy.ts';
import { tempFolder, writeIn } from './helpers/temp-repo.ts';

const SMALL_POLICY = JSON.stringify({
  schema: 1,
  levels: [{ name: 'G0', checks: [{ name: 'tests', run: 'npm test' }] }],
  tiers: [{ branch: 'main', level: 'G0' }],
});

/** A stacks folder made for one test. Each stack is given as its files; one left out is not written. */
function folderWith(t: TestContext, stacks: Record<string, { stack?: string; policy?: string; page?: string }>): string {
  const folder = tempFolder(t, 'stacks');
  for (const [name, files] of Object.entries(stacks)) {
    if (files.stack !== undefined) writeIn(folder, `${name}/stack.json`, files.stack);
    if (files.policy !== undefined) writeIn(folder, `${name}/policy.json`, files.policy);
    if (files.page !== undefined) writeIn(folder, `${name}/README.md`, files.page);
  }
  return folder;
}

const GOOD = {
  stack: JSON.stringify({ summary: 'A kind of project', recognisedBy: ['build.txt'] }),
  policy: SMALL_POLICY,
  page: '# A stack\n',
};

function errorsOf(folder: string): readonly string[] {
  const read = readStacks(folder);
  assert.equal(read.ok, false, 'expected the folder to be refused');
  return read.ok ? [] : read.errors;
}

function stacksOf(folder: string): readonly Stack[] {
  const read = readStacks(folder);
  assert.ok(read.ok, read.ok ? '' : read.errors.join('\n'));
  return read.stacks;
}

// --- reading a stacks folder ---

test('a stack is read from its folder: the name, the summary, what it is recognised by, the policy and the page', (t) => {
  const folder = folderWith(t, { 'web-thing': { ...GOOD, stack: JSON.stringify({ summary: 'Web things', recognisedBy: ['a.lock', 'conf/b.json'], notes: ['Mind the step.'] }) } });

  const [stack, ...more] = stacksOf(folder);
  assert.equal(more.length, 0);
  assert.equal(stack?.name, 'web-thing');
  assert.equal(stack?.summary, 'Web things');
  assert.deepEqual(stack?.recognisedBy, ['a.lock', 'conf/b.json']);
  assert.deepEqual(stack?.notes, ['Mind the step.']);
  assert.equal(stack?.policyText, SMALL_POLICY);
  assert.ok(existsSync(stack?.page ?? ''), 'the page is a file that exists');
});

test('the stacks come back in the order of their names, and notes may be left out', (t) => {
  const folder = folderWith(t, { zebra: GOOD, alpha: GOOD, middle: GOOD });
  const stacks = stacksOf(folder);
  assert.deepEqual(stacks.map((stack) => stack.name), ['alpha', 'middle', 'zebra']);
  assert.deepEqual(stacks[0]?.notes, []);
});

test('the policy text is the same on every system: line ends from Windows are taken out', (t) => {
  const folder = folderWith(t, { thing: { ...GOOD, policy: SMALL_POLICY.replace('{', '{\r\n') } });
  assert.equal(stacksOf(folder)[0]?.policyText.includes('\r'), false);
});

test('a folder that is not there, or holds no stack, is an error', (t) => {
  const empty = tempFolder(t, 'stacks');
  assert.match(errorsOf(empty).join('\n'), /holds no stack/);
  assert.match(errorsOf(`${empty}/nothing-here`).join('\n'), /could not be found/);
});

test('every missing file of a stack is named', (t) => {
  const folder = folderWith(t, { thing: {} });
  // A folder with nothing in it is still a stack that was meant to be one.
  writeIn(folder, 'thing/notes.txt', 'left over\n');

  const errors = errorsOf(folder).join('\n');
  assert.match(errors, /stacks\/thing\/stack\.json: is missing/);
  assert.match(errors, /stacks\/thing\/policy\.json: is missing/);
  assert.match(errors, /stacks\/thing\/README\.md: is missing/);
});

test('a policy with errors is refused, and every error is listed with its place', (t) => {
  const broken = JSON.stringify({ schema: 1, levels: [], tiers: [{ branch: 'main', level: 'G9' }], surprise: true });
  const errors = errorsOf(folderWith(t, { thing: { ...GOOD, policy: broken } })).join('\n');
  assert.match(errors, /stacks\/thing\/policy\.json: surprise: unknown setting/);
  assert.match(errors, /stacks\/thing\/policy\.json: levels: must be a list with at least one level/);
});

test('stack.json is read strictly: an unknown setting, a wrong type or an unsafe path is an error', (t) => {
  const cases: readonly (readonly [stack: string, expected: RegExp])[] = [
    ['not json', /stack\.json: not valid JSON/],
    ['[]', /stack\.json: must be a JSON object/],
    [JSON.stringify({ summary: 'x', recognisedBy: [], extra: 1 }), /stack\.json: extra: unknown setting/],
    [JSON.stringify({ recognisedBy: [] }), /stack\.json: summary: must be one line of text/],
    [JSON.stringify({ summary: 'two\nlines', recognisedBy: [] }), /stack\.json: summary: must be one line of text/],
    [JSON.stringify({ summary: 'x' }), /stack\.json: recognisedBy: must be a list of files/],
    [JSON.stringify({ summary: 'x', recognisedBy: ['../outside.txt'] }), /stack\.json: recognisedBy\[0\]: must be a path from the top of the project/],
    [JSON.stringify({ summary: 'x', recognisedBy: ['/etc/passwd'] }), /stack\.json: recognisedBy\[0\]: must be a path from the top of the project/],
    [JSON.stringify({ summary: 'x', recognisedBy: ['a\\b.txt'] }), /stack\.json: recognisedBy\[0\]: use forward slashes/],
    [JSON.stringify({ summary: 'x', recognisedBy: [], notes: 'one' }), /stack\.json: notes: must be a list of lines/],
    [JSON.stringify({ summary: 'x', recognisedBy: [], notes: ['fine', 7] }), /stack\.json: notes\[1\]: must be one line of text/],
  ];
  for (const [stack, expected] of cases) {
    const errors = errorsOf(folderWith(t, { thing: { ...GOOD, stack } })).join('\n');
    assert.match(errors, expected, stack);
  }
});

test('the name of a stack is its folder name, in small letters, digits and -', (t) => {
  const errors = errorsOf(folderWith(t, { 'Bad Name': GOOD })).join('\n');
  assert.match(errors, /stacks\/Bad Name: the name of a stack must be made of small letters, digits and -/);
});

// --- recognising a project ---

const stackThatNeeds = (name: string, ...files: string[]): Stack => ({ name, summary: name, recognisedBy: files, notes: [], policyText: SMALL_POLICY, page: '' });

test('a stack recognises a project that has every file it names', () => {
  const web = stackThatNeeds('web', 'a.lock', 'b.json');
  const has = (...present: string[]) => (file: string) => present.includes(file);

  assert.deepEqual(recognised([web], has('a.lock', 'b.json', 'other.txt')), [web]);
  assert.deepEqual(recognised([web], has('a.lock')), [], 'one of two files is not enough');
  assert.deepEqual(recognised([web], has()), []);
});

test('a stack that names no file recognises nothing: it is only used when asked for', () => {
  const anything = stackThatNeeds('anything');
  assert.deepEqual(recognised([anything], () => true), []);
});

test('every stack that recognises the project comes back, so the caller can refuse to guess', () => {
  const web = stackThatNeeds('web', 'a.lock');
  const snake = stackThatNeeds('snake', 'b.toml');
  assert.deepEqual(recognised([web, snake], () => true), [web, snake]);
});

// --- the stacks that ship with the tool ---

test('the stacks that ship with the tool are all sound, and "generic" is one of them', () => {
  const stacks = stacksOf(stacksFolder());
  assert.ok(stacks.some((stack) => stack.name === 'generic'));
  assert.deepEqual(stacks.find((stack) => stack.name === 'generic')?.recognisedBy, [], 'generic is never recognised, only asked for');
});

test('no two stacks that ship are recognised by the same files', () => {
  const marks = stacksOf(stacksFolder())
    .filter((stack) => stack.recognisedBy.length > 0)
    .map((stack) => [...stack.recognisedBy].sort().join(' + '));
  assert.equal(new Set(marks).size, marks.length, marks.join(' | '));
});

test('every ready-made policy keeps the house rules', () => {
  for (const stack of stacksOf(stacksFolder())) {
    const where = `stacks/${stack.name}/policy.json`;
    const parsed = parsePolicy(stack.policyText);
    assert.ok(parsed.ok, where);
    const { policy } = parsed;

    // The key is the user's. A ready-made policy that listed one would lock the user out.
    assert.equal(policy.approval, undefined, `${where}: lists no signer`);

    // "main" needs the last level, and every other branch needs a level too.
    const last = policy.levels.at(-1)?.name;
    assert.equal(tierForBranch(policy, 'main')?.level, last, `${where}: main needs the last level`);
    assert.notEqual(tierForBranch(policy, 'any/other-branch'), undefined, `${where}: every branch has a level`);

    // No check without a time limit that was thought about, and every level adds something.
    for (const level of policy.levels) {
      assert.ok(level.checks.length > 0, `${where}: level ${level.name} adds no check`);
    }
    for (const check of checksForLevel(policy, last ?? '') ?? []) {
      assert.match(stack.policyText, new RegExp(`"name": "${check.name}"[^}]*"timeoutMinutes"`), `${where}: check ${check.name} states its time limit`);
    }

    // The file is written into a user's repository letter for letter.
    assert.ok(stack.policyText.endsWith('}\n'), `${where}: ends with one line end`);
    assert.equal(/\t|\r/.test(stack.policyText), false, `${where}: no tabs, no Windows line ends`);
  }
});
