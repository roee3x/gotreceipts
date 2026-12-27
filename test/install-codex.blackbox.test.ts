// Outside-in tests for what "install", "uninstall" and "doctor" do for Codex: its hook in
// .codex/hooks.json, the skill in the folder Codex reads skills from, and what the report says
// about an agent that cannot ask its user.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { gitIn, homeWith, lastLine, looseFiles, NO_AGENT, runCli, tempRepo, writeIn, type RunResult } from './helpers/temp-repo.ts';

const POLICY = {
  schema: 1,
  levels: [{ name: 'G0', checks: [{ name: 'build', run: 'node checks/pass.js' }] }],
  tiers: [{ branch: 'feature/*', level: 'G0' }],
};

/** A machine on which Codex is used, and one on which Claude Code is used too. */
const WITH_CODEX = homeWith('.codex');
const WITH_BOTH = homeWith('.claude', '.codex');

const HOOKS = '.codex/hooks.json';
const SKILL = '.agents/skills/gotreceipts/SKILL.md';
const CODEX_IN_PLACE = 'VERDICT: PASS (the push hook and the Codex hook are in place)';

function on(machine: Record<string, string>, repo: string, ...args: string[]): RunResult {
  return runCli(repo, args, machine);
}

function hooksFile(repo: string): { hooks?: Record<string, unknown[]> } & Record<string, unknown> {
  return JSON.parse(readFileSync(join(repo, HOOKS), 'utf8')) as { hooks?: Record<string, unknown[]> } & Record<string, unknown>;
}

/** The command line the tool wrote for Codex to run. */
function commandIn(repo: string): string {
  const groups = (hooksFile(repo).hooks?.['PreToolUse'] ?? []) as Array<{ hooks: Array<{ command: string }> }>;
  return groups.at(-1)?.hooks[0]?.command ?? '';
}

test('on a machine with Codex, install writes its hook and the skill where Codex looks for them', (t) => {
  const repo = tempRepo(t, { policy: POLICY });

  const result = on(WITH_CODEX, repo, 'install');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^ {2}coding agents: Codex, found on this machine or in this project$/m);
  assert.match(result.stdout, /^ {2}Codex hook: written into \.codex\/hooks\.json$/m);
  assert.match(result.stdout, /^ {2}Codex skill: written into \.agents\/skills\/gotreceipts\/SKILL\.md$/m);
  assert.equal(lastLine(result.stdout), CODEX_IN_PLACE);

  // The entry has the form of the Codex hooks page: one group for the shell tool and the patch tool.
  const written = hooksFile(repo);
  assert.deepEqual(Object.keys(written), ['hooks']);
  assert.deepEqual(Object.keys(written.hooks ?? {}), ['PreToolUse']);
  assert.deepEqual(written.hooks?.['PreToolUse'], [
    { matcher: 'Bash|apply_patch', hooks: [{ type: 'command', command: commandIn(repo), timeout: 10 }] },
  ]);
  assert.match(commandIn(repo), /^node ".*cli\.js" hook codex$/);

  assert.ok(readFileSync(join(repo, SKILL), 'utf8').startsWith('---\nname: gotreceipts\n'));
  // Both files hold a path of this machine, so git does not see them. And nothing is written for an agent that is not here.
  assert.equal(looseFiles(repo), '');
  assert.equal(existsSync(join(repo, '.claude')), false);
});

test('the line the tool wrote refuses a bare "gh pr merge" when it is run the way Codex runs it, through the shell', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  assert.equal(on(WITH_CODEX, repo, 'install').status, 0);

  const input = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: repo, tool_input: { command: 'gh pr merge 12' } });
  const run = spawnSync(commandIn(repo), { shell: true, cwd: repo, input, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const answer = JSON.parse(run.stdout) as { hookSpecificOutput: Record<string, string> };
  assert.equal(answer.hookSpecificOutput['permissionDecision'], 'deny');
});

test('install says what Codex wants before it runs the hook, and doctor says what the tool cannot see', (t) => {
  const repo = tempRepo(t, { policy: POLICY });

  const result = on(WITH_CODEX, repo, 'install');
  assert.match(
    result.stdout,
    /^ {4}Codex runs a hook of a project only after you looked at it: start Codex in this project, type \/hooks, and trust the hook\.$/m,
  );
  assert.match(result.stdout, /^ {4}It asks again whenever the entry changes, for example after the tool moved to another folder\.$/m);

  const doctor = on(WITH_CODEX, repo, 'doctor');
  assert.equal(doctor.status, 0, doctor.stdout);
  assert.match(
    doctor.stdout,
    /^ {2}Codex hook {10}INSTALLED\n {22}Codex runs it only after you trusted it there, with \/hooks\. The tool cannot see whether you did$/m,
  );
  assert.match(doctor.stdout, /^ {2}Codex skill {9}INSTALLED$/m);
  assert.equal(lastLine(doctor.stdout), CODEX_IN_PLACE);
});

test('the report does not say that Codex asks before it edits a protected file: it says that Codex cannot, and is refused', (t) => {
  const repo = tempRepo(t, { policy: { ...POLICY, protected: ['ci'] } });
  assert.equal(on(WITH_CODEX, repo, 'install').status, 0);

  const report = on(WITH_CODEX, repo, 'doctor').stdout;
  const [stops = '', doesNot = ''] = report.split('It does not stop:');
  assert.match(stops, /- Codex running a bare "gh pr merge", or the same merge through "gh api"\.\n {4}It is told to use "gotreceipts merge"/);
  assert.doesNotMatch(stops, /without a question to the user first/);
  assert.match(
    stops,
    /- Codex changing a protected file with its edit tools \(the policy file and 1 more that the policy lists\)\.\n {4}It cannot ask the user first, so the edit is refused, and it is told to hand the change to the user\./,
  );
  // It is among the things this clone stops, so it is not among the others.
  assert.doesNotMatch(doesNot, /Codex changing a protected file/);
  assert.doesNotMatch(report, /the edit goes on/);
});

test('hooks the project already has in that file are kept, and uninstall takes out only what the tool wrote', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  const theirs = {
    description: 'the hooks of this project',
    hooks: {
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node tools/check-command.js', timeout: 5 }] }],
      Stop: [{ hooks: [{ type: 'command', command: 'node tools/say-done.js' }] }],
    },
  };
  writeIn(repo, HOOKS, `${JSON.stringify(theirs, null, 2)}\n`);

  const result = on(WITH_CODEX, repo, 'install');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const after = hooksFile(repo);
  assert.equal(after['description'], theirs.description);
  assert.deepEqual(after.hooks?.['Stop'], theirs.hooks.Stop);
  assert.equal(after.hooks?.['PreToolUse']?.length, 2);
  assert.deepEqual(after.hooks?.['PreToolUse']?.[0], theirs.hooks.PreToolUse[0]);

  // Written again, there is still one entry of the tool.
  const again = on(WITH_CODEX, repo, 'install');
  assert.match(again.stdout, /^ {2}Codex hook: was already in \.codex\/hooks\.json, written again$/m);
  assert.equal(hooksFile(repo).hooks?.['PreToolUse']?.length, 2);

  const removed = on(WITH_CODEX, repo, 'uninstall');
  assert.equal(removed.status, 0, removed.stdout + removed.stderr);
  assert.match(removed.stdout, /^ {2}Codex hook: removed from \.codex\/hooks\.json$/m);
  assert.deepEqual(hooksFile(repo), theirs);
});

test('a hooks file that is committed is not written to: the entry holds a path of this machine', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  writeIn(repo, HOOKS, '{}\n');
  assert.equal(gitIn(repo, 'add', '--all').status, 0);
  assert.equal(gitIn(repo, 'commit', '--quiet', '-m', 'test: the hooks of the project').status, 0);

  const result = on(WITH_CODEX, repo, 'install');
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /^ {2}Codex hook: NOT WRITTEN: \.codex\/hooks\.json is committed in this repository\.$/m);
  assert.equal(readFileSync(join(repo, HOOKS), 'utf8'), '{}\n');
  assert.equal(lastLine(result.stdout), 'VERDICT: NOT PROTECTED (not in place: the Codex hook)');
});

test('a hooks file that cannot be read is left as it is', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  writeIn(repo, HOOKS, 'not json\n');

  const result = on(WITH_CODEX, repo, 'install');
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /^ {2}Codex hook: NOT WRITTEN: \.codex\/hooks\.json could not be read: it is not valid JSON\. Nothing in it was changed\.$/m);
  assert.equal(readFileSync(join(repo, HOOKS), 'utf8'), 'not json\n');
  assert.match(on(WITH_CODEX, repo, 'doctor').stdout, /^ {2}Codex hook {10}UNKNOWN: \.codex\/hooks\.json could not be read: it is not valid JSON$/m);
});

test('uninstall removes the hook and the skill of Codex, and the folders the tool made for them', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  assert.equal(on(NO_AGENT, repo, 'install', '--agent', 'codex').status, 0);
  assert.equal(existsSync(join(repo, HOOKS)), true);
  assert.equal(existsSync(join(repo, SKILL)), true);

  const result = on(NO_AGENT, repo, 'uninstall');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^ {2}Codex hook: removed from \.codex\/hooks\.json$/m);
  assert.match(result.stdout, /^ {2}Codex skill: removed from \.agents\/skills\/gotreceipts\/SKILL\.md$/m);
  assert.equal(existsSync(join(repo, '.codex')), false);
  assert.equal(existsSync(join(repo, '.agents')), false);
  assert.doesNotMatch(result.stdout, /Claude Code/);
});

test('"--agent codex" sets Codex up on a machine that has none, and from then on it counts in this clone', (t) => {
  const repo = tempRepo(t, { policy: POLICY });

  const result = on(NO_AGENT, repo, 'install', '--agent', 'codex');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^ {2}coding agents: Codex, named with --agent$/m);
  assert.equal(lastLine(result.stdout), CODEX_IN_PLACE);
  assert.equal(lastLine(on(NO_AGENT, repo, 'doctor').stdout), CODEX_IN_PLACE);
});

test('with two agents on the machine, each gets its own hook and its own skill, and the report tells them apart', (t) => {
  const repo = tempRepo(t, { policy: { ...POLICY, protected: ['ci'] } });

  const result = on(WITH_BOTH, repo, 'install');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^ {2}coding agents: Claude Code, Codex, found on this machine or in this project$/m);
  assert.match(result.stdout, /^ {2}Claude Code hook: written into \.claude\/settings\.local\.json$/m);
  assert.match(result.stdout, /^ {2}Codex hook: written into \.codex\/hooks\.json$/m);
  assert.match(result.stdout, /^ {2}Claude Code skill: written into \.claude\/skills\/gotreceipts\/SKILL\.md$/m);
  assert.match(result.stdout, /^ {2}Codex skill: written into \.agents\/skills\/gotreceipts\/SKILL\.md$/m);
  assert.equal(lastLine(result.stdout), 'VERDICT: PASS (the push hook and the hooks of Claude Code and Codex are in place)');

  const [stops = '', doesNot = ''] = result.stdout.split('It does not stop:');
  // Both are told "no" to the same commands.
  assert.match(stops, /- Claude Code and Codex running a bare "gh pr merge", or the same merge through "gh api"\.\n {4}Each is told to use "gotreceipts merge"/);
  assert.match(stops, /- Claude Code and Codex running "git push --no-verify"/);
  assert.match(stops, /- Claude Code and Codex running "gotreceipts approve", "gotreceipts signer" or "gotreceipts uninstall"\.\n {4}They are for a person to run, and each is told to hand them over\./);
  // Only the one that can ask is said to ask. The one that cannot is said to be refused.
  assert.match(stops, /- Claude Code changing a protected file with its edit tools, without a question to the user first \(the policy file and 1 more that the policy lists\)\./);
  assert.match(stops, /- Codex changing a protected file with its edit tools \(the policy file and 1 more that the policy lists\)\.\n {4}It cannot ask the user first, so the edit is refused/);
  assert.doesNotMatch(doesNot, /Codex changing a protected file/);
  assert.match(doesNot, /- Another coding agent than Claude Code and Codex, and each of these when its hook cannot run\./);
});

test('one agent with its hook and one without: the last line names the one without', (t) => {
  const repo = tempRepo(t, { policy: POLICY });

  const result = on(WITH_BOTH, repo, 'install', '--agent', 'claude-code');
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /^ {2}Codex hook {10}NOT INSTALLED$/m);
  assert.equal(lastLine(result.stdout), 'VERDICT: NOT PROTECTED (not in place: the Codex hook)');
});

test('"--agent all" sets up Codex too, and the help of "install" and of "hook" names it', (t) => {
  const repo = tempRepo(t, { policy: POLICY });

  const result = on(NO_AGENT, repo, 'install', '--agent', 'all');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^ {2}coding agents: .*\bCodex\b.*, every one the tool knows$/m);
  assert.equal(existsSync(join(repo, HOOKS)), true);
  assert.equal(existsSync(join(repo, SKILL)), true);

  const install = runCli(repo, ['install', '--help']).stdout;
  assert.match(install, /^ {19}Names: .*\bcodex\b.*, or "all" for every one of them\.$/m);
  assert.match(install, /^ {2}codex {8}\.codex\/hooks\.json and \.agents\/skills\/gotreceipts\/SKILL\.md$/m);
  assert.match(runCli(repo, ['hook', '--help']).stdout, /^ {2}codex {9}Called by Codex before it runs a shell command or changes files\./m);
});
