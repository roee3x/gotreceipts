// The invisible mark some programs put at the start of a text, and the one function that takes it off.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { withoutMark } from '../src/read-text.ts';

const MARK = '\uFEFF';

test('the mark at the start of a text is taken off, and the text is otherwise as it was', () => {
  assert.equal(withoutMark(`${MARK}{ "a": 1 }`), '{ "a": 1 }');
  assert.equal(withoutMark('{ "a": 1 }'), '{ "a": 1 }');
  assert.equal(withoutMark(MARK), '');
  assert.equal(withoutMark(''), '');
});

test('only the one at the very start is a mark: anywhere else it is content, and it stays', () => {
  assert.equal(withoutMark(`a${MARK}b`), `a${MARK}b`);
  assert.equal(withoutMark(` ${MARK}a`), ` ${MARK}a`);
  // A second one behind the first is content too.
  assert.equal(withoutMark(`${MARK}${MARK}a`), `${MARK}a`);
});

/** Every TypeScript file below `folder`. */
function sourceFiles(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => join(entry.parentPath, entry.name));
}

test('no source file holds the mark as the character itself: it is written as an escape, so that it can be seen', () => {
  // Typed as the character, a line that removes the mark looks as if it removed nothing, and
  // the next person to tidy it up takes the handling out.
  const top = fileURLToPath(new URL('..', import.meta.url));
  const holding = ['src', 'test', 'scripts'].flatMap((folder) => sourceFiles(join(top, folder))).filter((file) => readFileSync(file, 'utf8').includes(MARK));
  assert.deepEqual(holding, []);
});
