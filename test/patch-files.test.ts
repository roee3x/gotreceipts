// Which files a patch names. A patch is the one text the "apply_patch" tool of Codex takes for
// all its file edits: the hook has no other way to learn which files are about to change.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { filesOfPatch } from '../src/hook/patch-files.ts';

test('a patch names the files it adds, deletes and changes, and the new name of one it moves', () => {
  const patch = [
    '*** Begin Patch',
    '*** Add File: docs/new.md',
    '+a line',
    '*** Delete File: old/gone.txt',
    '*** Update File: src/one.ts',
    '*** Move to: src/two.ts',
    '@@ function one()',
    '-old',
    '+new',
    '*** Update File: C:\\work\\project\\gotreceipts.json',
    '@@',
    ' kept',
    '+added',
    '*** End of File',
    '*** End Patch',
  ].join('\n');

  assert.deepEqual(filesOfPatch(patch), ['docs/new.md', 'old/gone.txt', 'src/one.ts', 'src/two.ts', 'C:\\work\\project\\gotreceipts.json']);
});

test('a file that is named twice is listed once, and a name keeps its spaces inside', () => {
  const patch = ['*** Begin Patch', '*** Update File: my notes/to do.md', '@@', '-a', '+b', '*** Update File: my notes/to do.md', '@@', '-c', '+d', '*** End Patch'].join('\n');
  assert.deepEqual(filesOfPatch(patch), ['my notes/to do.md']);
});

test('marks with spaces in front of them and Windows line ends are read, as Codex reads them', () => {
  const patch = '*** Begin Patch\r\n   *** Update File: a.txt  \r\n@@\r\n-old\r\n+new\r\n\t*** Delete File: b.txt\r\n*** End Patch\r\n';
  assert.deepEqual(filesOfPatch(patch), ['a.txt', 'b.txt']);
});

test('the patch may come wrapped the way a shell would hand it over', () => {
  const patch = ["<<'EOF'", '*** Begin Patch', '*** Add File: a.txt', '+x', '*** End Patch', 'EOF'].join('\n');
  assert.deepEqual(filesOfPatch(patch), ['a.txt']);
});

test('a line of content is not a mark: it starts with the sign of an added or a removed line', () => {
  const patch = [
    '*** Begin Patch',
    '*** Update File: notes.md',
    '@@',
    '-*** Update File: not-a-file.txt',
    '+*** Add File: not-a-file-either.txt',
    '+*** Move to: nor-this.txt',
    '*** End Patch',
  ].join('\n');
  assert.deepEqual(filesOfPatch(patch), ['notes.md']);
});

test('a text that is no patch names no file, and neither does a mark with no name behind it', () => {
  for (const text of ['', 'this is not a patch', '*** Begin Patch\n*** End Patch', '*** Update File: \n@@\n-a\n+b', '*** Update File:', '** Update File: a.txt']) {
    assert.deepEqual(filesOfPatch(text), [], text);
  }
});
