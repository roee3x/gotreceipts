// Outside-in tests for the question the gate asks two times, before the first check and after
// the last: "are the files in the folder still the files of the commit?".
//
// Git's quick answer can be "changed" for a file whose content is exactly what the commit
// holds. It happens where git translates line endings, as git for Windows does when it is
// installed: a tool writes a file again with the same text, its size on the disk changes, and
// nothing else. The gate asks git the exact question for such a file. These tests hold both
// sides: that wrong "changed" is gone, and no real change gets through with it.
//
// The translation is a setting of the test's own repository, so the tests do not depend on
// how git is set up on the machine.

import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { gitIn, lastLine, runCli, tempRepo, writeIn } from './helpers/temp-repo.ts';

/** Three short lines, with the line endings of Windows: 17 bytes on the disk. */
const WINDOWS_ENDINGS = 'one\r\ntwo\r\nthree\r\n';
/** The same three lines with the other line endings: 14 bytes. Where git translates, it stores exactly this for both. */
const SAME_TEXT = 'one\ntwo\nthree\n';

const write = (file: string, content: string): string => `require('node:fs').writeFileSync(${JSON.stringify(file)}, ${JSON.stringify(content)});\n`;

/** Checks that pass, and leave something behind in the folder. */
const SCRIPTS: Record<string, string> = {
  // The same text, written again with other line endings. A tool that saves a settings file on its first run does this.
  'write-again.js': write('settings.txt', SAME_TEXT),
  // One letter is another one. The line endings and the size stay.
  'one-letter.js': write('settings.txt', 'one\r\ntwo\r\nthreE\r\n'),
  // One letter is another one, and the line endings as well.
  'one-letter-and-endings.js': write('settings.txt', 'one\ntwo\nthreE\n'),
  // Each of the next three also writes the settings file again, so a real change stands next to a harmless one.
  'new-file.js': write('settings.txt', SAME_TEXT) + write('left-behind.txt', 'new\n'),
  'deleted-file.js': write('settings.txt', SAME_TEXT) + "require('node:fs').rmSync('data.txt');\n",
  'staged-change.js':
    write('settings.txt', SAME_TEXT) + write('data.txt', 'another text\n') + "require('node:child_process').execFileSync('git', ['add', 'data.txt']);\n",
  // The same content, and the file may now be run as a program.
  'runnable.js': "require('node:fs').chmodSync('settings.txt', 0o755);\n",
  // Twelve new files.
  'many-files.js': "for (let n = 1; n <= 12; n += 1) require('node:fs').writeFileSync('left-' + String(n).padStart(2, '0') + '.txt', 'new\\n');\n",
};

function policy(script: string): unknown {
  return {
    schema: 1,
    levels: [{ name: 'G0', checks: [{ name: 'tool', run: `node checks/${script}` }] }],
    tiers: [{ branch: 'feature/*', level: 'G0' }],
  };
}

/**
 * A repository whose one check is `script`, with a settings file that has the Windows line
 * endings on the disk. With `translate`, git translates line endings in this repository, so
 * the commit holds the file with the other ones. Without it, the commit holds the file as it is.
 */
function repoWith(t: TestContext, script: string, translate = true): string {
  const repo = tempRepo(t, { policy: policy(script), commit: false });
  assert.equal(gitIn(repo, 'config', 'core.autocrlf', String(translate)).status, 0);
  writeIn(repo, 'settings.txt', WINDOWS_ENDINGS);
  for (const [name, source] of Object.entries(SCRIPTS)) writeIn(repo, `checks/${name}`, source);
  // The git calls of the tests switch the translation off. For the call that stores the files, the setting of the repository counts.
  const asTheRepositorySays = ['-c', `core.autocrlf=${String(translate)}`];
  assert.equal(gitIn(repo, ...asTheRepositorySays, 'add', '--all').status, 0);
  assert.equal(gitIn(repo, ...asTheRepositorySays, 'commit', '--quiet', '-m', 'test: starting point').status, 0);
  // As in a fresh clone: git has looked at every file once, has noted its size, and calls the folder clean.
  const clean = gitIn(repo, ...asTheRepositorySays, 'status', '--porcelain');
  assert.equal(clean.stdout, '', 'the starting point is clean');

  const stored = gitIn(repo, 'cat-file', '-s', 'HEAD:settings.txt').stdout.trim();
  assert.equal(stored, translate ? '14' : '17', 'the size of the file inside git');
  return repo;
}

const CHANGED = /The commit or the files changed while the gate was running/;

// --- the wrong "changed" is gone ---

test('a check that writes a file again with other line endings, and the same text, does not fail the gate', (t) => {
  const repo = repoWith(t, 'write-again.js');

  const result = runCli(repo, ['gate']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.doesNotMatch(result.stdout, CHANGED);
  assert.match(lastLine(result.stdout), /^VERDICT: PASS \(level G0, /);
  assert.equal(runCli(repo, ['verify']).status, 0);

  // The folder is in that state now, and the next run starts from it.
  const again = runCli(repo, ['gate']);
  assert.equal(again.status, 0, again.stdout + again.stderr);
});

test('a file that was written again with other line endings before the run does not stop the gate from running', (t) => {
  const repo = repoWith(t, 'pass.js');
  writeIn(repo, 'settings.txt', SAME_TEXT);

  const result = runCli(repo, ['gate']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(lastLine(result.stdout), /^VERDICT: PASS \(level G0, /);
});

// --- and no real change gets through with it ---

test('a check that changes one letter fails the gate, with the same line endings or with other ones', (t) => {
  for (const script of ['one-letter.js', 'one-letter-and-endings.js']) {
    const repo = repoWith(t, script);
    const result = runCli(repo, ['gate']);
    assert.equal(result.status, 1, `${script}: ${result.stdout}${result.stderr}`);
    assert.match(result.stdout, CHANGED, script);
    assert.match(result.stdout, /^ {3}M settings\.txt$/m, script);
    assert.match(lastLine(result.stdout), /^VERDICT: FAIL/, script);
  }
});

test('a new file, a deleted file and a staged change each fail the gate, and the file that was only written again is not named', (t) => {
  const left: Record<string, RegExp> = {
    'new-file.js': /^ {2}\?\? left-behind\.txt$/m,
    'deleted-file.js': /^ {3}D data\.txt$/m,
    'staged-change.js': /^ {2}M {2}data\.txt$/m,
  };
  for (const [script, line] of Object.entries(left)) {
    const repo = repoWith(t, script);
    const result = runCli(repo, ['gate']);
    assert.equal(result.status, 1, `${script}: ${result.stdout}${result.stderr}`);
    assert.match(result.stdout, CHANGED, script);
    assert.match(result.stdout, line, script);
    assert.doesNotMatch(result.stdout, /settings\.txt/, script);
    assert.match(lastLine(result.stdout), /^VERDICT: FAIL/, script);
  }
});

test('where git does not translate line endings, a check that changes them fails the gate', (t) => {
  // Here the line endings are content: the commit holds the file as it is on the disk.
  const repo = repoWith(t, 'write-again.js', false);

  const result = runCli(repo, ['gate']);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, CHANGED);
  assert.match(result.stdout, /^ {3}M settings\.txt$/m);
});

// Windows keeps no such mark on a file, and git does not look for one there.
const WHERE_GIT_WATCHES_IT = { skip: process.platform === 'win32' ? 'git on Windows does not record whether a file may be run' : false };

test('the same content in a file that may suddenly be run as a program fails the gate', WHERE_GIT_WATCHES_IT, (t) => {
  const repo = repoWith(t, 'runnable.js');

  const result = runCli(repo, ['gate']);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, CHANGED);
  assert.match(result.stdout, /^ {3}M settings\.txt$/m);
});

// --- the list ---

test('after a run that left many files behind, ten are named and the rest is counted', (t) => {
  const repo = repoWith(t, 'many-files.js');

  const result = runCli(repo, ['gate']);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  const named = result.stdout.split('\n').filter((line) => /^ {2}\?\? left-\d\d\.txt$/.test(line));
  assert.equal(named.length, 10, result.stdout);
  assert.match(result.stdout, /^ {2}\.\.\. and 2 more$/m);
});

test('a name with a space or with Hebrew letters is listed as it is written', (t) => {
  const repo = repoWith(t, 'pass.js');
  writeIn(repo, 'my notes.txt', 'new\n');
  writeIn(repo, 'שלום.txt', 'new\n');

  const result = runCli(repo, ['gate']);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /^ {2}\?\? my notes\.txt$/m);
  assert.match(result.stderr, /^ {2}\?\? שלום\.txt$/m);
});
