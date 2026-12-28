// Outside-in tests for where Windows looks for a program that the tool starts by its bare name.
//
// Asked to start "git", Windows looks in the folder it was started in before it looks on the
// search path. A file named git.exe in a repository would be started in place of git. These
// tests run on Windows only: Linux and macOS never look in that folder.
//
// Some terminals set the Windows switch that turns this off, for everything started in them.
// In such a terminal the first test would pass without the tool doing anything. So each test
// starts the tool in an environment from which the switch is taken away, as in an ordinary
// terminal.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { cliPath, gitIn, lastLine, tempRepo, writeIn, type RunResult } from './helpers/temp-repo.ts';

const WINDOWS_ONLY = { skip: process.platform === 'win32' ? false : 'Windows only: no other system looks for a program in the current folder' };

const SWITCH = 'NoDefaultCurrentDirectoryInExePath';

/** The environment of this test run, without the switch, or with it set to `value`. Windows does not mind how the name is spelled. */
function environment(value?: string): NodeJS.ProcessEnv {
  const without = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toLowerCase() !== SWITCH.toLowerCase()));
  return value === undefined ? without : { ...without, [SWITCH]: value };
}

function run(cwd: string, args: string[], env: NodeJS.ProcessEnv): RunResult {
  const result = spawnSync(process.execPath, [cliPath, ...args], { cwd, encoding: 'utf8', env });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/**
 * A program of Windows itself that is not git: asked what git is asked, it ends badly.
 * Planted under the name of git, it shows which of the two was started.
 */
function notGit(): string {
  return join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'where.exe');
}

const POLICY = {
  schema: 1,
  levels: [{ name: 'G0', checks: [{ name: 'build', run: 'node checks/pass.js' }] }],
  tiers: [{ branch: 'feature/*', level: 'G0' }],
};

test('a file named git.exe in the repository is not started in place of git', WINDOWS_ONLY, (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  writeIn(repo, 'sub/notes.txt', 'a folder below the top\n');
  // From here on this test must not ask git anything in that folder: it would start the planted file itself.
  copyFileSync(notGit(), join(repo, 'git.exe'));
  copyFileSync(notGit(), join(repo, 'sub', 'git.exe'));

  // The tool finds the repository and reads the committed policy, so it reached the real git.
  const fromTheTop = run(repo, ['policy'], environment());
  assert.equal(fromTheTop.status, 0, fromTheTop.stdout + fromTheTop.stderr);
  assert.match(fromTheTop.stdout, /G0/);

  const fromBelow = run(join(repo, 'sub'), ['policy'], environment());
  assert.equal(fromBelow.status, 0, fromBelow.stdout + fromBelow.stderr);
});

test('a check of the project still finds a script of the project by its bare name', WINDOWS_ONLY, (t) => {
  // The project starts its own script the way many do: "gradlew test", with no folder in front.
  const policy = { ...POLICY, levels: [{ name: 'G0', checks: [{ name: 'build', run: 'ourcheck' }] }] };
  const repo = tempRepo(t, { policy });
  writeIn(repo, 'ourcheck.cmd', '@echo the script of the project ran\r\n');
  assert.equal(gitIn(repo, 'add', '--all').status, 0);
  assert.equal(gitIn(repo, 'commit', '--quiet', '-m', 'test: a script of the project').status, 0);

  const gated = run(repo, ['gate'], environment());
  assert.equal(gated.status, 0, gated.stdout + gated.stderr);
  assert.match(gated.stdout, /the script of the project ran/);
  assert.match(lastLine(gated.stdout), /^VERDICT: PASS/);
});

test('a user who set the switch themselves keeps it: the checks run in the environment the tool was started in', WINDOWS_ONLY, (t) => {
  const policy = { ...POLICY, levels: [{ name: 'G0', checks: [{ name: 'build', run: 'ourcheck' }] }] };
  const repo = tempRepo(t, { policy });
  writeIn(repo, 'ourcheck.cmd', '@echo the script of the project ran\r\n');
  assert.equal(gitIn(repo, 'add', '--all').status, 0);
  assert.equal(gitIn(repo, 'commit', '--quiet', '-m', 'test: a script of the project').status, 0);

  // With the switch, the Windows shell does not look in the current folder. That is what this user asked for.
  const gated = run(repo, ['gate'], environment('1'));
  assert.equal(gated.status, 1, gated.stdout + gated.stderr);
  assert.doesNotMatch(gated.stdout, /the script of the project ran/);
  assert.match(lastLine(gated.stdout), /^VERDICT: FAIL/);
});
