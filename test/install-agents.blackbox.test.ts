// Outside-in tests for what "install", "uninstall" and "doctor" share for every coding agent:
// which agents are set up, the block in AGENTS.md, and a part that fails next to parts that do not.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { cliPath, gitIn, homeWith, lastLine, looseFiles, NO_AGENT, runCli, tempRepo, writeIn, type RunResult } from './helpers/temp-repo.ts';

const POLICY = {
  schema: 1,
  levels: [{ name: 'G0', checks: [{ name: 'build', run: 'node checks/pass.js' }] }],
  tiers: [{ branch: 'feature/*', level: 'G0' }],
};

/** A machine on which Claude Code is used. The other machine of these tests is NO_AGENT, the one every test starts from. */
const WITH_CLAUDE_CODE = homeWith('.claude');

const SETTINGS = '.claude/settings.local.json';
const SKILL = '.claude/skills/gotreceipts/SKILL.md';
const PUSH_HOOK_ONLY = 'VERDICT: PASS (the push hook is in place. No coding agent was found here)';
const BOTH_HOOKS = 'VERDICT: PASS (the push hook and the Claude Code hook are in place)';

/**
 * Every agent the tool knows, in the order it reports them: as the names are typed, as they
 * are listed, and as they stand in a sentence. This is the one place in the tests that spells
 * out the whole list, so a new agent is added here and in the tests of its own.
 */
const NAMES = 'claude-code, codex, antigravity, opencode';
const TITLES = 'Claude Code, Codex, Antigravity, OpenCode';
const IN_A_SENTENCE = 'Claude Code, Codex, Antigravity and OpenCode';

function on(machine: Record<string, string>, repo: string, ...args: string[]): RunResult {
  return runCli(repo, args, machine);
}

// --- which agents are set up ---

test('plain install sets up the agents it finds, and says which', (t) => {
  const repo = tempRepo(t, { policy: POLICY });

  const result = on(WITH_CLAUDE_CODE, repo, 'install');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^ {2}coding agents: Claude Code, found on this machine or in this project$/m);
  assert.match(result.stdout, /Claude Code hook: written into \.claude\/settings\.local\.json/);
  assert.match(result.stdout, /Claude Code skill: written into \.claude\/skills\/gotreceipts\/SKILL\.md/);
  assert.equal(lastLine(result.stdout), BOTH_HOOKS);
});

test('on a machine with no coding agent, install writes the push hook only, and says how to name an agent', (t) => {
  const repo = tempRepo(t, { policy: POLICY });

  const result = on(NO_AGENT, repo, 'install');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^ {2}coding agents: none found on this machine or in this project$/m);
  assert.match(result.stdout, /^ {4}To set one up anyway: gotreceipts install --agent <name>$/m);
  assert.ok(result.stdout.includes(`\n    Names: ${NAMES}, or "all" for every one of them\n`), result.stdout);
  assert.match(result.stdout, /git pre-push hook: written/);
  assert.doesNotMatch(result.stdout, /Claude Code hook|Claude Code skill/);
  assert.equal(existsSync(join(repo, '.claude')), false, 'no file for an agent that is not here');
  assert.equal(lastLine(result.stdout), PUSH_HOOK_ONLY);

  const doctor = on(NO_AGENT, repo, 'doctor');
  assert.equal(doctor.status, 0, doctor.stdout);
  assert.match(doctor.stdout, /coding agents\s+NONE FOUND on this machine or in this project\n\s+to set one up anyway: gotreceipts install --agent <name>/);
  assert.match(doctor.stdout, /- A coding agent\. No agent hook is in place here/);
  assert.equal(lastLine(doctor.stdout), PUSH_HOOK_ONLY);
});

test('a test that names no machine runs on one with no coding agent, whatever the machine of the tests has', (t) => {
  const repo = tempRepo(t, { policy: POLICY });

  // The helper that starts the tool gives it a home folder with nothing in it. Left to the
  // machine, a test would find the agents of whoever runs it: it would mean one thing there
  // and another in CI, where no agent is.
  const result = runCli(repo, ['install']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^ {2}coding agents: none found on this machine or in this project$/m);
  assert.equal(lastLine(result.stdout), PUSH_HOOK_ONLY);
});

test('"--agent" names one agent, whether it is found or not', (t) => {
  const repo = tempRepo(t, { policy: POLICY });

  const result = on(NO_AGENT, repo, 'install', '--agent', 'claude-code');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^ {2}coding agents: Claude Code, named with --agent$/m);
  assert.match(result.stdout, /Claude Code hook: written into/);
  assert.equal(existsSync(join(repo, SETTINGS)), true);
  assert.equal(existsSync(join(repo, SKILL)), true);
  assert.equal(lastLine(result.stdout), BOTH_HOOKS);

  // From then on the project holds a folder of that agent, so the agent counts in this clone.
  const doctor = on(NO_AGENT, repo, 'doctor');
  assert.match(doctor.stdout, /Claude Code hook\s+INSTALLED/);
  assert.equal(lastLine(doctor.stdout), BOTH_HOOKS);
});

test('"--agent all" takes every agent the tool knows', (t) => {
  const repo = tempRepo(t, { policy: POLICY });

  const result = on(NO_AGENT, repo, 'install', '--agent', 'all');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(result.stdout.includes(`\n  coding agents: ${TITLES}, every one the tool knows\n`), result.stdout);
  assert.equal(existsSync(join(repo, SETTINGS)), true);
  assert.equal(lastLine(result.stdout), `VERDICT: PASS (the push hook and the hooks of ${IN_A_SENTENCE} are in place)`);
});

test('an agent the tool does not know is refused by name, and nothing is written', (t) => {
  const repo = tempRepo(t, { policy: POLICY });

  const result = on(WITH_CLAUDE_CODE, repo, 'install', '--agent', 'copilot');
  assert.equal(result.status, 2);
  assert.ok(
    result.stderr.includes(`gotreceipts install: CANNOT RUN: the tool knows no agent named "copilot". Names: ${NAMES}, or "all" for every one of them`),
    result.stderr,
  );
  assert.equal(existsSync(join(repo, '.git', 'hooks', 'pre-push')), false);
  assert.equal(existsSync(join(repo, SETTINGS)), false);
});

test('an agent that left its folder only in the project is found too', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  // A team that uses Claude Code commits its shared settings. This machine has never run it.
  writeIn(repo, '.claude/settings.json', '{}\n');

  const result = on(NO_AGENT, repo, 'install');
  assert.match(result.stdout, /coding agents: Claude Code, found on this machine or in this project/);
  assert.equal(lastLine(result.stdout), BOTH_HOOKS);
});

test('an agent that is found and has no hook here makes the clone "not protected", and is named', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  assert.equal(on(NO_AGENT, repo, 'install').status, 0);

  // The same clone, looked at on a machine where Claude Code is used.
  const doctor = on(WITH_CLAUDE_CODE, repo, 'doctor');
  assert.equal(doctor.status, 1);
  assert.match(doctor.stdout, /Claude Code hook\s+NOT INSTALLED/);
  assert.equal(lastLine(doctor.stdout), 'To put the hooks in place: gotreceipts install');
  assert.match(doctor.stdout, /^VERDICT: NOT PROTECTED \(not in place: the Claude Code hook\)$/m);
});

test('uninstall takes out what was written for an agent, and the folder it made when nothing else is in it', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  assert.equal(on(NO_AGENT, repo, 'install', '--agent', 'claude-code').status, 0);

  const result = on(NO_AGENT, repo, 'uninstall');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Claude Code hook: removed from \.claude\/settings\.local\.json/);
  assert.match(result.stdout, /Claude Code skill: removed from \.claude\/skills\/gotreceipts\/SKILL\.md/);
  assert.equal(existsSync(join(repo, '.claude')), false);

  // With nothing of an agent left, and no such agent on the machine, there is nothing to say about one.
  const again = on(NO_AGENT, repo, 'uninstall');
  assert.equal(again.status, 0);
  assert.doesNotMatch(again.stdout, /Claude Code/);
  assert.match(on(NO_AGENT, repo, 'doctor').stdout, /coding agents\s+NONE FOUND/);
});

test('uninstall leaves a folder of the agent that holds something else', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  writeIn(repo, '.claude/settings.json', '{}\n');
  assert.equal(on(NO_AGENT, repo, 'install').status, 0);

  assert.equal(on(NO_AGENT, repo, 'uninstall').status, 0);
  assert.equal(readFileSync(join(repo, '.claude', 'settings.json'), 'utf8'), '{}\n');
  assert.equal(existsSync(join(repo, SETTINGS)), false);
});

// --- one part fails, the others go on ---

test('a part of install that the file system refuses does not stop the other parts, and the last line names it', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  // Where the folder of git hooks belongs there is a file, so nothing can be written into it.
  rmSync(join(repo, '.git', 'hooks'), { recursive: true, force: true });
  writeFileSync(join(repo, '.git', 'hooks'), 'not a folder\n');

  const result = on(WITH_CLAUDE_CODE, repo, 'install');
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /git pre-push hook: NOT WRITTEN: an error stopped this part: \S+/);
  assert.match(result.stdout, /^ {4}The other parts were still tried\.$/m);
  // The parts after it were written all the same.
  assert.match(result.stdout, /Claude Code hook: written into/);
  assert.match(result.stdout, /Claude Code skill: written into/);
  assert.equal(existsSync(join(repo, SETTINGS)), true);
  assert.equal(existsSync(join(repo, SKILL)), true);
  assert.equal(lastLine(result.stdout), 'VERDICT: NOT PROTECTED (not in place: the push hook)');
});

test('a part of uninstall that fails does not stop the other parts either', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  assert.equal(on(WITH_CLAUDE_CODE, repo, 'install').status, 0);
  // Where the hook file was there is now a folder, which cannot be read as a file.
  rmSync(join(repo, '.git', 'hooks', 'pre-push'));
  mkdirSync(join(repo, '.git', 'hooks', 'pre-push'));

  const result = on(WITH_CLAUDE_CODE, repo, 'uninstall');
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /git pre-push hook: NOT REMOVED: an error stopped this part: \S+/);
  assert.match(result.stdout, /Claude Code hook: removed from/);
  assert.match(result.stdout, /Claude Code skill: removed from/);
  assert.equal(existsSync(join(repo, SETTINGS)), false);
  assert.doesNotMatch(result.stdout, /nothing in this clone is checked/);
});

// --- the block in AGENTS.md ---

const AGENTS_MD = 'AGENTS.md';
const BLOCK_START = /^<!-- gotreceipts:agents-md:begin\. .* -->$/m;
const BLOCK_END = /^<!-- gotreceipts:agents-md:end -->$/m;

function agentsMd(repo: string): string {
  return readFileSync(join(repo, AGENTS_MD), 'utf8');
}

test('install does not touch AGENTS.md unless it is asked to', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  assert.equal(on(WITH_CLAUDE_CODE, repo, 'install').status, 0);
  assert.equal(existsSync(join(repo, AGENTS_MD)), false);

  writeIn(repo, AGENTS_MD, '# Rules of this project\n');
  const again = on(WITH_CLAUDE_CODE, repo, 'install');
  assert.equal(agentsMd(repo), '# Rules of this project\n');
  assert.doesNotMatch(again.stdout, /AGENTS\.md/);
  assert.doesNotMatch(on(WITH_CLAUDE_CODE, repo, 'doctor').stdout, /AGENTS\.md/);
});

test('"--agents-md" writes a short marked block that any agent can read, with no path of this machine', (t) => {
  const repo = tempRepo(t, { policy: POLICY });

  const result = on(NO_AGENT, repo, 'install', '--agents-md');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /AGENTS\.md block: written into a new AGENTS\.md/);
  assert.match(result.stdout, /^ {4}AGENTS\.md is a file of the project, not of this machine\. Commit it\.$/m);

  const text = agentsMd(repo);
  assert.match(text, BLOCK_START);
  assert.match(text, BLOCK_END);
  assert.ok(text.endsWith('<!-- gotreceipts:agents-md:end -->\n'));
  assert.match(text, /`gotreceipts gate --for <target branch>`/);
  assert.match(text, /`gotreceipts merge <number>`/);
  assert.ok(text.split('\n').length < 30, 'the block is short');
  // The file is committed with the project, so it must read the same on every machine.
  assert.equal(text.includes(cliPath.replace(/\\/g, '/')), false);
  assert.equal(text.includes(repo.replace(/\\/g, '/')), false);
  assert.equal(text.includes('\r'), false);
  // And git offers it for a commit: it is not kept out like the files that hold a path.
  assert.match(looseFiles(repo, NO_AGENT), /^\?\? AGENTS\.md$/m);

  const doctor = on(NO_AGENT, repo, 'doctor');
  assert.match(doctor.stdout, /AGENTS\.md block\s+INSTALLED\n\s+it tells an agent that reads AGENTS\.md how to work with the gate\. It stops nothing/);
});

test('every command the block names is a command of the tool', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  assert.equal(on(NO_AGENT, repo, 'install', '--agents-md').status, 0);
  const help = runCli(repo, ['--help']).stdout;

  const named = [...agentsMd(repo).matchAll(/`gotreceipts ([a-z]+)/g)].map((match) => match[1] ?? '');
  assert.ok(named.length >= 5, `found only ${named.length} commands`);
  for (const command of named) {
    assert.match(help, new RegExp(`^ {2}${command} `, 'm'), `the block names "gotreceipts ${command}"`);
  }
});

test('an AGENTS.md that is already there keeps its own text, and the block is replaced, never doubled', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  writeIn(repo, AGENTS_MD, '# Rules of this project\n\nUse tabs.\n');

  const first = on(NO_AGENT, repo, 'install', '--agents-md');
  assert.match(first.stdout, /AGENTS\.md block: added to AGENTS\.md/);
  const written = agentsMd(repo);
  assert.ok(written.startsWith('# Rules of this project\n\nUse tabs.\n\n<!-- gotreceipts:agents-md:begin.'));

  // Written again with nothing to change: the file stays byte for byte, and nothing is to commit.
  const second = on(NO_AGENT, repo, 'install', '--agents-md');
  assert.match(second.stdout, /AGENTS\.md block: is already in AGENTS\.md, as this version of the tool writes it/);
  assert.doesNotMatch(second.stdout, /Commit it/);
  assert.equal(agentsMd(repo), written);

  // Someone edits the block, and adds text of their own below it.
  writeIn(repo, AGENTS_MD, `${written.replace('Never with `gh pr merge`', 'Merge however you like')}\nMore rules below.\n`);
  const doctor = on(NO_AGENT, repo, 'doctor');
  assert.equal(doctor.status, 0, 'the block stops nothing, so it is no part of the verdict');
  assert.match(doctor.stdout, /AGENTS\.md block\s+OUT OF DATE: it is not the text this version of the tool writes\n\s+run "gotreceipts install --agents-md" to write it again/);

  const third = on(NO_AGENT, repo, 'install', '--agents-md');
  assert.match(third.stdout, /AGENTS\.md block: was already in AGENTS\.md, written again/);
  assert.equal(agentsMd(repo), `${written}\nMore rules below.\n`);
  assert.equal(agentsMd(repo).match(/gotreceipts:agents-md:begin/g)?.length, 1);
});

test('a file with Windows line endings keeps them', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  writeIn(repo, AGENTS_MD, '# Rules of this project\r\n\r\nUse tabs.\r\n');

  assert.equal(on(NO_AGENT, repo, 'install', '--agents-md').status, 0);
  const text = agentsMd(repo);
  assert.match(text, BLOCK_END);
  assert.equal(/[^\r]\n/.test(text), false, 'every line ends the way the file already did');
  // Read with those endings, it is still the text this version writes.
  assert.match(on(NO_AGENT, repo, 'doctor').stdout, /AGENTS\.md block\s+INSTALLED/);
});

test('a block with its first line and no last line is left alone, and named', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  const broken = '# Rules\n\n<!-- gotreceipts:agents-md:begin. Someone cut the rest. -->\nHalf a block.\n';
  writeIn(repo, AGENTS_MD, broken);

  const result = on(NO_AGENT, repo, 'install', '--agents-md');
  assert.match(result.stdout, /AGENTS\.md block: NOT WRITTEN: AGENTS\.md holds the line that starts the block and not the line that ends it/);
  assert.equal(agentsMd(repo), broken);
  assert.match(on(NO_AGENT, repo, 'doctor').stdout, /AGENTS\.md block\s+BROKEN: AGENTS\.md holds the line that starts the block and not the line that ends it/);

  const uninstall = on(NO_AGENT, repo, 'uninstall');
  assert.equal(uninstall.status, 1);
  assert.match(uninstall.stdout, /AGENTS\.md block: NOT REMOVED: AGENTS\.md holds the line that starts the block and not the line that ends it/);
  assert.equal(agentsMd(repo), broken);
});

test('uninstall takes the block out and leaves the rest of the file, and removes a file that held nothing else', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  writeIn(repo, AGENTS_MD, '# Rules of this project\n\nUse tabs.\n');
  assert.equal(on(NO_AGENT, repo, 'install', '--agents-md').status, 0);

  const result = on(NO_AGENT, repo, 'uninstall');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /AGENTS\.md block: removed from AGENTS\.md\. The rest of the file is as it was\. Commit the change\./);
  assert.equal(agentsMd(repo), '# Rules of this project\n\nUse tabs.\n');

  rmSync(join(repo, AGENTS_MD));
  assert.equal(on(NO_AGENT, repo, 'install', '--agents-md').status, 0);
  const alone = on(NO_AGENT, repo, 'uninstall');
  assert.match(alone.stdout, /AGENTS\.md block: removed, and AGENTS\.md with it: the file held nothing else/);
  assert.equal(existsSync(join(repo, AGENTS_MD)), false);

  // With no block there, uninstall has nothing to say about the file.
  assert.doesNotMatch(on(NO_AGENT, repo, 'uninstall').stdout, /AGENTS\.md/);
});

test('the block can be committed, and the gate runs on the commit that holds it', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  assert.equal(on(NO_AGENT, repo, 'install', '--agents-md').status, 0);
  assert.equal(gitIn(repo, 'add', AGENTS_MD).status, 0);
  assert.equal(gitIn(repo, 'commit', '--quiet', '-m', 'docs: how to work behind the gate').status, 0);

  const gate = on(NO_AGENT, repo, 'gate');
  assert.equal(gate.status, 0, gate.stdout + gate.stderr);
  assert.equal(looseFiles(repo, NO_AGENT), '');
});
