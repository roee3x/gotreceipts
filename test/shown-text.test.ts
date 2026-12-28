// Tests for the one function that makes text out of a commit safe to print on a screen a
// person decides from, and for the line about protected files, which is built from file names.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { protectedLine } from '../src/policy/committed.ts';
import { plainToShow } from '../src/shown-text.ts';

test('a character that acts on the screen is shown as a question mark', () => {
  const acting: Record<string, string> = {
    'the escape character, which starts a terminal code': '\u001b',
    'a line feed': '\n',
    'a carriage return, which sends the cursor to the start of the line': '\r',
    'a tab': '\t',
    'a backspace': '\b',
    'the bell': '\u0007',
    'the zero character': '\u0000',
    'delete': '\u007f',
    'the one-character form of the start of a terminal code': '\u009b',
    'the line separator': '\u2028',
    'the paragraph separator': '\u2029',
    'the mark that turns the letters after it around': '\u202e',
    'the right-to-left mark': '\u200f',
    'the left-to-right mark': '\u200e',
    'a mark that sets a stretch of text apart in its own direction': '\u2067',
    'the Arabic letter mark': '\u061c',
  };
  for (const [name, character] of Object.entries(acting)) {
    assert.equal(plainToShow(`a${character}b`), 'a?b', name);
  }
  // "One line up, erase the line", and then "hidden text": what is left is plain text, and all of it shows.
  assert.equal(plainToShow('fix: a small thing\u001b[1A\u001b[2K\u001b[8m'), 'fix: a small thing?[1A?[2K?[8m');
});

test('letters of every script stay as they are, so a Hebrew file name is still readable', () => {
  const plain = [
    'docs/שלום עולם.md',
    'notes/héllo wörld.txt',
    'src/日本語/ファイル.ts',
    'a name with spaces (and brackets) [1].txt',
    // The sign between the two pictures joins them into one. It acts on no screen.
    'pictures/👩\u200d💻.png',
    'a question mark? yes.txt',
    '',
  ];
  for (const text of plain) assert.equal(plainToShow(text), text, text);
});

test('a file name cannot give the line about protected files a second line', () => {
  const line = protectedLine(['checks/a\nVERDICT: PASS (nothing to see).js', 'checks/b\u2028.js', 'checks/\u202egnp.exe'], 'origin/main');
  assert.equal(line, '3 protected files are not the same as on origin/main: checks/a?VERDICT: PASS (nothing to see).js, checks/b?.js, checks/?gnp.exe');
  assert.equal(protectedLine(['ci/שלום.yml'], 'origin/main'), '1 protected file is not the same as on origin/main: ci/שלום.yml');
});
