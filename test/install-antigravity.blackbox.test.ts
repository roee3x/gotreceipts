// Outside-in tests for what "install", "uninstall" and "doctor" do for Antigravity: its hook in
// .agents/hooks.json, where every hook has a name of its own, and the skill in a folder it
// shares with other agents.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { gitIn, homeWith, lastLine, looseFiles, NO_AGENT, runCli, tempRepo, writeIn, type RunResult } from './helpers/temp-repo.ts';

const POLICY = {
  schema: 1,
  levels: [{ name: 'G0', checks: [{ name: 'build', run: 'node checks/pass.js' }] }],
  tiers: [{ branch: 'feature/*', level: 'G0' }],
};

/** Machines on which Antigravity is used: its command-line program, its other programs, and one with Codex too. */
const WITH_ANTIGRAVITY = homeWith('.gemini/antigravity-cli');
const WITH_ITS_SETTINGS = homeWith('.gemini/config');
const WITH_CODEX_TOO = homeWith('.codex', '.gemini/antigravity-cli');
const WITH_CODEX = homeWith('.codex');
/** The folder ".gemini" alone is that of another program. */
const WITH_ANOTHER_PROGRAM = homeWith('.gemini/tmp');

const HOOKS = '.agents/hooks.json';
const SKILL = '.agents/skills/gotreceipts/SKILL.md';
const MATCHER = 'run_command|write_file|edit_file';
const IN_PLACE = 'VERDICT: PASS (the push hook and the Antigravity hook are in place)';
const NOT_IN_PLACE = 'VERDICT: NOT PROTECTED (not in place: the Antigravity hook)';

function on(machine: Record<string, string>, repo: string, ...args: string[]): RunResult {
  return runCli(repo, args, machine);
}

type Named = Record<string, Record<string, unknown>>;

function hooksFile(repo: string): Named {
  return JSON.parse(readFileSync(join(repo, HOOKS), 'utf8')) as Named;
}

/** The command line the tool wrote for Antigravity to run. */
function commandIn(repo: string): string {
  const groups = (hooksFile(repo)['gotreceipts']?.['PreToolUse'] ?? []) as Array<{ hooks: Array<{ command: string }> }>;
  return groups.at(-1)?.hooks[0]?.command ?? '';
}

test('on a machine with Antigravity, install writes its hook under a name of its own, and the skill', (t) => {
  const repo = tempRepo(t, { policy: POLICY });

  const result = on(WITH_ANTIGRAVITY, repo, 'install');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^ {2}coding agents: Antigravity, found on this machine or in this project$/m);
  assert.match(result.stdout, /^ {2}Antigravity hook: written into \.agents\/hooks\.json$/m);
  assert.match(result.stdout, /^ {2}Antigravity skill: written into \.agents\/skills\/gotreceipts\/SKILL\.md$/m);
  assert.equal(lastLine(result.stdout), IN_PLACE);

  // The form of the Antigravity hooks page: a hook has a name, and the events are under the name.
  assert.deepEqual(hooksFile(repo), {
    gotreceipts: { PreToolUse: [{ matcher: MATCHER, hooks: [{ type: 'command', command: commandIn(repo), timeout: 10 }] }] },
  });
  assert.match(commandIn(repo), /^node ".*cli\.js" hook antigravity$/);

  assert.ok(readFileSync(join(repo, SKILL), 'utf8').startsWith('---\nname: gotreceipts\n'));
  // Both files hold a path of this machine, so git does not see them. And nothing is written for an agent that is not here.
  assert.equal(looseFiles(repo), '');
  assert.equal(existsSync(join(repo, '.claude')), false);
  assert.equal(existsSync(join(repo, '.codex')), false);
});

test('the line the tool wrote works when it is run the way Antigravity runs it: through the shell, in the folder of the hooks file', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  assert.equal(on(WITH_ANTIGRAVITY, repo, 'install').status, 0);

  const asked = (toolCall: unknown): Record<string, string> => {
    const input = JSON.stringify({ hookEventName: 'PreToolUse', cwd: repo, workspacePaths: [repo], toolCall });
    const run = spawnSync(commandIn(repo), { shell: true, cwd: join(repo, '.agents'), input, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout) as Record<string, string>;
  };

  assert.equal(asked({ id: 'call_01', name: 'run_command', args: { CommandLine: 'gh pr merge 12' } })['decision'], 'deny');
  assert.equal(asked({ id: 'call_02', name: 'edit_file', args: { Path: join(repo, 'gotreceipts.json'), Target: 'a', Replacement: 'b' } })['decision'], 'force_ask');
  // A path that is not whole is counted from the folder the agent works in, not from the folder of the hook.
  assert.equal(asked({ id: 'call_03', name: 'write_file', args: { Path: 'gotreceipts.json', Content: '{}' } })['decision'], 'force_ask');
});

test('install says when Antigravity runs the hook of a project, and doctor says what the tool cannot see', (t) => {
  const repo = tempRepo(t, { policy: { ...POLICY, protected: ['ci'] } });

  const result = on(WITH_ANTIGRAVITY, repo, 'install');
  assert.match(result.stdout, /^ {4}Antigravity runs the hooks of a project only when you trust the project there\. In Restricted Mode it runs none\.$/m);

  const doctor = on(WITH_ANTIGRAVITY, repo, 'doctor');
  assert.equal(doctor.status, 0, doctor.stdout);
  assert.match(
    doctor.stdout,
    /^ {2}Antigravity hook {4}INSTALLED\n {22}Antigravity runs it only in a project you trust there\. The tool cannot see whether you do$/m,
  );
  assert.match(doctor.stdout, /^ {2}Antigravity skill {3}INSTALLED$/m);
  assert.equal(lastLine(doctor.stdout), IN_PLACE);

  // Antigravity can ask its user, so the edit of a protected file is among the things this clone stops.
  const [stops = '', doesNot = ''] = doctor.stdout.split('It does not stop:');
  assert.match(stops, /- Antigravity running a bare "gh pr merge", or the same merge through "gh api"\.\n {4}It is told to use "gotreceipts merge"/);
  assert.match(
    stops,
    /- Antigravity changing a protected file with its edit tools, without a question to the user first \(the policy file and 1 more that the policy lists\)\./,
  );
  assert.doesNotMatch(doesNot, /changing a protected file/);
  assert.doesNotMatch(doctor.stdout, /cannot ask the user first/);
});

test('the hooks the project has in that file are kept, and uninstall takes out only what the tool wrote', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  const theirs = {
    'lint-on-save': { PostToolUse: [{ matcher: 'write_file', hooks: [{ type: 'command', command: 'node tools/lint.js', timeout: 5 }] }] },
    reminder: { enabled: false, Stop: [{ type: 'command', command: 'node tools/say-done.js' }] },
  };
  writeIn(repo, HOOKS, `${JSON.stringify(theirs, null, 2)}\n`);

  const result = on(WITH_ANTIGRAVITY, repo, 'install');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const after = hooksFile(repo);
  assert.deepEqual(Object.keys(after), ['lint-on-save', 'reminder', 'gotreceipts']);
  assert.deepEqual(after['lint-on-save'], theirs['lint-on-save']);
  assert.deepEqual(after['reminder'], theirs.reminder);

  // Written again, there is still one entry of the tool.
  const again = on(WITH_ANTIGRAVITY, repo, 'install');
  assert.match(again.stdout, /^ {2}Antigravity hook: was already in \.agents\/hooks\.json, written again$/m);
  assert.equal((hooksFile(repo)['gotreceipts']?.['PreToolUse'] as unknown[]).length, 1);

  const removed = on(WITH_ANTIGRAVITY, repo, 'uninstall');
  assert.equal(removed.status, 0, removed.stdout + removed.stderr);
  assert.match(removed.stdout, /^ {2}Antigravity hook: removed from \.agents\/hooks\.json$/m);
  assert.deepEqual(hooksFile(repo), theirs);
});

test('what a person put under the name of the tool is kept too', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  const theirs = { gotreceipts: { Stop: [{ type: 'command', command: 'node tools/say-done.js' }] } };
  writeIn(repo, HOOKS, `${JSON.stringify(theirs, null, 2)}\n`);

  assert.equal(on(WITH_ANTIGRAVITY, repo, 'install').status, 0);
  assert.deepEqual(Object.keys(hooksFile(repo)['gotreceipts'] ?? {}), ['Stop', 'PreToolUse']);
  assert.deepEqual(hooksFile(repo)['gotreceipts']?.['Stop'], theirs.gotreceipts.Stop);

  assert.equal(on(WITH_ANTIGRAVITY, repo, 'uninstall').status, 0);
  assert.deepEqual(hooksFile(repo), theirs);
});

test('a hook that is switched off in the file is reported as switched off, and install switches it on again', (t) => {
  const repo = tempRepo(t, { policy: { ...POLICY, protected: ['ci'] } });
  assert.equal(on(WITH_ANTIGRAVITY, repo, 'install').status, 0);

  // Antigravity runs no hook of a name that holds "enabled": false.
  const off = hooksFile(repo);
  writeIn(repo, HOOKS, `${JSON.stringify({ gotreceipts: { enabled: false, ...off['gotreceipts'] } }, null, 2)}\n`);

  const doctor = on(WITH_ANTIGRAVITY, repo, 'doctor');
  assert.equal(doctor.status, 1, doctor.stdout);
  assert.match(
    doctor.stdout,
    /^ {2}Antigravity hook {4}SWITCHED OFF: \.agents\/hooks\.json holds it with "enabled": false\n {22}run "gotreceipts install" to switch it on again$/m,
  );
  assert.ok(doctor.stdout.includes(`\n${NOT_IN_PLACE}\n`), doctor.stdout);
  // A hook that is switched off stops nothing, and the report does not say it does.
  const stops = doctor.stdout.split('This clone stops:')[1]?.split('It does not stop:')[0] ?? '';
  assert.match(stops, /"git push" of a commit that has no valid record/);
  assert.doesNotMatch(stops, /Antigravity/);

  const again = on(WITH_ANTIGRAVITY, repo, 'install');
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.match(again.stdout, /^ {2}Antigravity hook: was already in \.agents\/hooks\.json, written again$/m);
  assert.deepEqual(Object.keys(hooksFile(repo)['gotreceipts'] ?? {}), ['PreToolUse']);
  assert.equal(lastLine(again.stdout), IN_PLACE);
});

test('uninstall takes a hook that is switched off out too, and its switch with it', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  assert.equal(on(WITH_ANTIGRAVITY, repo, 'install').status, 0);
  writeIn(repo, HOOKS, `${JSON.stringify({ gotreceipts: { enabled: false, ...hooksFile(repo)['gotreceipts'] } }, null, 2)}\n`);

  const removed = on(WITH_ANTIGRAVITY, repo, 'uninstall');
  assert.equal(removed.status, 0, removed.stdout + removed.stderr);
  assert.match(removed.stdout, /^ {2}Antigravity hook: removed from \.agents\/hooks\.json$/m);
  // Nothing was left under the name but the switch, so the name went, and the file with it.
  assert.equal(existsSync(join(repo, HOOKS)), false);
});

test('a hooks file that is committed is not written to: the entry holds a path of this machine', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  writeIn(repo, HOOKS, '{}\n');
  assert.equal(gitIn(repo, 'add', '--all').status, 0);
  assert.equal(gitIn(repo, 'commit', '--quiet', '-m', 'test: the hooks of the project').status, 0);

  const result = on(WITH_ANTIGRAVITY, repo, 'install');
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /^ {2}Antigravity hook: NOT WRITTEN: \.agents\/hooks\.json is committed in this repository\.$/m);
  assert.equal(readFileSync(join(repo, HOOKS), 'utf8'), '{}\n');
  assert.equal(lastLine(result.stdout), NOT_IN_PLACE);
});

test('a hooks file that cannot be read is left as it is, and the reason names the place', (t) => {
  const unreadable: Array<[string, string]> = [
    ['not json\n', 'it is not valid JSON'],
    ['[]\n', 'it does not hold a JSON object'],
    ['{"gotreceipts": "on"}\n', 'its "gotreceipts" entry is not an object'],
    ['{"gotreceipts": {"PreToolUse": {}}}\n', 'its "gotreceipts.PreToolUse" entry is not a list'],
  ];
  for (const [text, reason] of unreadable) {
    const repo = tempRepo(t, { policy: POLICY });
    writeIn(repo, HOOKS, text);

    const result = on(WITH_ANTIGRAVITY, repo, 'install');
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.ok(result.stdout.includes(`  Antigravity hook: NOT WRITTEN: .agents/hooks.json could not be read: ${reason}. Nothing in it was changed.\n`), result.stdout);
    assert.equal(readFileSync(join(repo, HOOKS), 'utf8'), text);
    assert.ok(on(WITH_ANTIGRAVITY, repo, 'doctor').stdout.includes(`  Antigravity hook    UNKNOWN: .agents/hooks.json could not be read: ${reason}\n`), reason);
  }
});

test('uninstall removes the hook and the skill of Antigravity, and the folder the tool made for them', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  assert.equal(on(NO_AGENT, repo, 'install', '--agent', 'antigravity').status, 0);
  assert.equal(existsSync(join(repo, HOOKS)), true);
  assert.equal(existsSync(join(repo, SKILL)), true);

  const result = on(NO_AGENT, repo, 'uninstall');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^ {2}Antigravity hook: removed from \.agents\/hooks\.json$/m);
  assert.equal(existsSync(join(repo, '.agents')), false);
});

test('Antigravity counts where it is used: its folders in the home folder, or its own files in the project', (t) => {
  const FOUND = /^ {2}coding agents: Antigravity, found on this machine or in this project$/m;

  assert.match(on(WITH_ITS_SETTINGS, tempRepo(t, { policy: POLICY }), 'install').stdout, FOUND);

  const withRules = tempRepo(t, { policy: POLICY });
  writeIn(withRules, '.agents/rules/style.md', '# How we write\n');
  assert.match(on(NO_AGENT, withRules, 'install').stdout, FOUND);

  const named = tempRepo(t, { policy: POLICY });
  const result = on(NO_AGENT, named, 'install', '--agent', 'antigravity');
  assert.match(result.stdout, /^ {2}coding agents: Antigravity, named with --agent$/m);
  assert.equal(lastLine(result.stdout), IN_PLACE);
  // Its hooks file is in the project from then on, so it counts in this clone.
  assert.equal(lastLine(on(NO_AGENT, named, 'doctor').stdout), IN_PLACE);
});

test('the folder ".agents" alone does not make Antigravity count: other agents read skills from it', (t) => {
  const repo = tempRepo(t, { policy: POLICY });

  const result = on(WITH_CODEX, repo, 'install');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(existsSync(join(repo, SKILL)), true);
  assert.doesNotMatch(result.stdout, /Antigravity/);
  assert.doesNotMatch(on(WITH_CODEX, repo, 'doctor').stdout, /Antigravity/);

  // And neither does the folder of another program of the same maker.
  assert.match(on(WITH_ANOTHER_PROGRAM, tempRepo(t, { policy: POLICY }), 'install').stdout, /^ {2}coding agents: none found/m);
});

test('two agents that read the skill from the same file get it once, and the report names both for it', (t) => {
  const repo = tempRepo(t, { policy: POLICY });

  const result = on(WITH_CODEX_TOO, repo, 'install');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^ {2}coding agents: Codex, Antigravity, found on this machine or in this project$/m);
  assert.match(result.stdout, /^ {2}Codex hook: written into \.codex\/hooks\.json$/m);
  assert.match(result.stdout, /^ {2}Antigravity hook: written into \.agents\/hooks\.json$/m);
  assert.match(result.stdout, /^ {2}Codex and Antigravity skill: written into \.agents\/skills\/gotreceipts\/SKILL\.md$/m);
  assert.equal(result.stdout.match(/skill: written into/g)?.length, 1);
  assert.equal(lastLine(result.stdout), 'VERDICT: PASS (the push hook and the hooks of Codex and Antigravity are in place)');

  // A name that is longer than the column moves the column for the whole report: no name runs into what is said about it.
  assert.match(result.stdout, /^ {2}Codex and Antigravity skill {2}INSTALLED\n {31}it tells the agent how to work with the gate\. It stops nothing$/m);
  assert.match(result.stdout, /^ {2}git pre-push hook {12}INSTALLED$/m);
  assert.match(result.stdout, /^ {2}Antigravity hook {13}INSTALLED$/m);

  // The one that can ask is said to ask, and the one that cannot is said to be refused.
  const [stops = '', doesNot = ''] = result.stdout.split('It does not stop:');
  assert.match(stops, /- Codex and Antigravity running a bare "gh pr merge"/);
  assert.match(stops, /- Antigravity changing a protected file with its edit tools, without a question to the user first/);
  assert.match(stops, /- Codex changing a protected file with its edit tools \(.+\)\.\n {4}It cannot ask the user first, so the edit is refused/);
  assert.doesNotMatch(doesNot, /changing a protected file/);

  const removed = on(WITH_CODEX_TOO, repo, 'uninstall');
  assert.equal(removed.status, 0, removed.stdout + removed.stderr);
  assert.match(removed.stdout, /^ {2}Codex and Antigravity skill: removed from \.agents\/skills\/gotreceipts\/SKILL\.md$/m);
  assert.equal(existsSync(join(repo, '.agents')), false);
  assert.equal(existsSync(join(repo, '.codex')), false);
});

test('uninstall names a shared skill file after the agents that are used here, not after every agent that could read it', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  assert.equal(on(WITH_ANTIGRAVITY, repo, 'install').status, 0);

  const removed = on(WITH_ANTIGRAVITY, repo, 'uninstall');
  assert.equal(removed.status, 0, removed.stdout + removed.stderr);
  assert.match(removed.stdout, /^ {2}Antigravity skill: removed from \.agents\/skills\/gotreceipts\/SKILL\.md$/m);
  assert.doesNotMatch(removed.stdout, /Codex|Claude Code/);

  // A skill file that was left behind is still removed: the agent it was written for is gone
  // from the machine and from the project. With no reader here, it is named after all of them.
  const leftBehind = tempRepo(t, { policy: POLICY });
  assert.equal(on(WITH_CODEX, leftBehind, 'install').status, 0);
  rmSync(join(leftBehind, '.codex'), { recursive: true });
  const later = on(NO_AGENT, leftBehind, 'uninstall');
  assert.equal(later.status, 0, later.stdout + later.stderr);
  // Which agents those are is the list of the tool, and it grows. Codex and Antigravity are on it.
  assert.match(later.stdout, /^ {2}Codex\b.*\bAntigravity\b.* skill: removed from \.agents\/skills\/gotreceipts\/SKILL\.md$/m);
  assert.equal(existsSync(join(leftBehind, '.agents')), false);
});

test('"--agent all" sets up Antigravity too, and the help of "install" and of "hook" names it', (t) => {
  const repo = tempRepo(t, { policy: POLICY });

  const result = on(NO_AGENT, repo, 'install', '--agent', 'all');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^ {2}coding agents: .*\bAntigravity\b.*, every one the tool knows$/m);
  assert.equal(existsSync(join(repo, HOOKS)), true);

  const install = runCli(repo, ['install', '--help']).stdout;
  assert.match(install, /^ {19}Names: .*\bantigravity\b.*, or "all" for every one of them\.$/m);
  assert.match(install, /^ {2}antigravity {2}\.agents\/hooks\.json and \.agents\/skills\/gotreceipts\/SKILL\.md$/m);
  assert.match(runCli(repo, ['hook', '--help']).stdout, /^ {2}antigravity {3}Called by Antigravity before it runs a shell command or changes a file\./m);
});
