// The one pure step of the audit: finding the move a branch made, on its own line of commits.
// An entry is one move: from the commit the branch pointed to before, to its newest commit.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { entryOf } from '../src/audit/entries.ts';

/** A history: each commit with its parents, the first parent first. The names stand in for commit ids. */
function history(...commits: readonly (readonly [string, ...string[]])[]): Map<string, string[]> {
  return new Map(commits.map(([commit, ...parents]) => [commit, parents]));
}

test('without a commit to start from, the move is the newest commit alone', () => {
  assert.deepEqual(entryOf(history(['c3', 'c2']), 'c3', undefined), { on: 'c3', parents: ['c2'], before: 'c2', commits: 1 });
});

test('a merge keeps both of its parents, and the branch pointed to the first one before', () => {
  assert.deepEqual(entryOf(history(['m', 'base', 'x']), 'm', undefined), { on: 'm', parents: ['base', 'x'], before: 'base', commits: 1 });
  assert.deepEqual(entryOf(history(['m', 'base', 'x', 'y']), 'm', undefined), { on: 'm', parents: ['base', 'x', 'y'], before: 'base', commits: 1 });
});

test('the first commit of a history has nothing before it', () => {
  assert.deepEqual(entryOf(history(['root']), 'root', undefined), { on: 'root', parents: [], before: undefined, commits: 1 });
});

test('with a commit to start from, the move is every commit of the own line after it', () => {
  // The listing holds what came after "base", as git gives it.
  const pushed = history(['c3', 'c2'], ['c2', 'c1'], ['c1', 'base']);
  assert.deepEqual(entryOf(pushed, 'c3', 'base'), { on: 'c3', parents: ['c2'], before: 'base', commits: 3 });
  assert.deepEqual(entryOf(pushed, 'c3', 'c2'), { on: 'c3', parents: ['c2'], before: 'c2', commits: 1 });
});

test('what came in from the side is not counted: only the first parents are walked', () => {
  // Two merges after "base". The commits x1, x2 and y came in from the side.
  const merged = history(['m2', 'm1', 'y'], ['y', 'base'], ['m1', 'base', 'x2'], ['x2', 'x1'], ['x1', 'base']);
  assert.deepEqual(entryOf(merged, 'm2', 'base'), { on: 'm2', parents: ['m1', 'y'], before: 'base', commits: 2 });
});

test('a branch that did not move has an entry of no commits', () => {
  assert.deepEqual(entryOf(history(), 'c3', 'c3'), { on: 'c3', parents: [], before: 'c3', commits: 0 });
});

test('a commit that is not on the own line gives no answer', () => {
  // "x" came in from the side, through the merge "m". Git does not list what "x" already holds, so "base" is missing.
  assert.equal(entryOf(history(['m', 'base', 'x']), 'm', 'x'), undefined);
  // The walk reaches the first commit of the history and never meets it.
  assert.equal(entryOf(history(['c2', 'root'], ['root']), 'c2', 'elsewhere'), undefined);
});
