// The whole tool, the way a user meets it: packed like a release, installed from that package
// into a fresh project, and then every command once, in the order a user comes to them.
//
// The other test files start the built code of this folder. This one starts the small launcher
// file that npm puts into node_modules/.bin, in a repository that has never seen the tool. So
// it shows what they cannot: that the package holds what the commands need, and that the hooks
// "install" writes start a tool that is really there.
//
// GitHub is played by a second repository and by the stand-in for "gh" (helpers/fake-gh.ts).
//
// On Windows the walk has one more job. The repository holds a file named git.exe that is not
// git, and nothing the walk starts is given the switch that makes Windows look for a program on
// the search path only (src/program-lookup.ts). So the walk gets through only when the tool
// sets that switch for itself: in every command, and in both hooks.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { install, pack } from '../scripts/packed-tool.ts';
import { homeWith, lastLine, tempFolder, testKey, writeIn, type RunResult } from './helpers/temp-repo.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const fakeGh = fileURLToPath(new URL('./helpers/fake-gh.ts', import.meta.url));

const WINDOWS = process.platform === 'win32';
const SWITCH = 'NoDefaultCurrentDirectoryInExePath';

/** The machine of the walk: a user who has Claude Code, and nothing of this tool yet. */
const HOME = homeWith('.claude');

/** Who makes the commits of the walk. With it, no setting of the machine is needed. */
const IDENTITY = {
  GIT_AUTHOR_NAME: 'Test Author',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test Author',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};

// This file starts git itself, in a folder that holds the planted git.exe. So this process
// looks on the search path only. What it starts is never handed the switch: see `machine`.
if (WINDOWS) process.env[SWITCH] = '1';

/** The environment of everything the walk starts: that home folder, and never the switch. Windows does not mind how the name is spelled. */
function machine(extra: Record<string, string>): NodeJS.ProcessEnv {
  const withoutTheSwitch = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toLowerCase() !== SWITCH.toLowerCase()));
  return { ...withoutTheSwitch, ...HOME, ...IDENTITY, ...extra };
}

/** A program of Windows itself that is not git: asked what git is asked, it ends badly. */
function notGit(): string {
  return join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'where.exe');
}

/** One word of a command line. In double quotes when it holds more than plain characters: both shells of the walk read that the same way. */
function word(text: string): string {
  return /^[\w./=@-]+$/.test(text) ? text : `"${text}"`;
}

function shown(result: RunResult): string {
  return `exit code ${result.status}\n${result.stdout}${result.stderr}`;
}

/** What a command printed. It has to have ended with exit code 0. */
function passed(result: RunResult): string {
  assert.equal(result.status, 0, shown(result));
  return result.stdout;
}

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(file, 'utf8')) as T;
}

/** The parts of a policy file the walk edits, as a user would with an editor. */
interface PolicyFile {
  levels: Array<{ checks: Array<{ run: string }> }>;
  tiers: Array<{ branch: string; needsApproval?: boolean }>;
  travel?: boolean;
  approval?: { signers: Array<{ name: string; key: string }> };
}

/** The settings file of Claude Code, as far as "install" writes it. */
interface AgentSettings {
  hooks: { PreToolUse: Array<{ hooks: Array<{ command: string }> }> };
}

const JUNIT_RESULTS = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<testsuites>',
  '  <testsuite name="unit" tests="2" failures="0" errors="0" skipped="0">',
  '    <testcase classname="app" name="adds" time="0.01"/>',
  '    <testcase classname="app" name="subtracts" time="0.01"/>',
  '  </testsuite>',
  '</testsuites>',
  '',
].join('\n');

test('the packed tool, installed the way a user installs it, does its whole job in a fresh repository', async (t) => {
  // --- the package, the project, the server, and the person who signs ---
  const work = tempFolder(t, 'walk');
  const project = join(work, 'project');
  const bin = install(pack(root, work), project);
  const launcher = join(bin, WINDOWS ? 'gotreceipts.cmd' : 'gotreceipts');
  const server = tempFolder(t, 'server');
  const ci = tempFolder(t, 'ci');
  const owner = testKey(t);

  const policyFile = join(project, 'gotreceipts.json');
  const pushHook = join(project, '.git', 'hooks', 'pre-push');
  const agentSettings = join(project, '.claude', 'settings.local.json');
  const skill = join(project, '.claude', 'skills', 'gotreceipts', 'SKILL.md');
  const version = readJson<{ version: string }>(join(root, 'package.json')).version;

  // The stand-in for GitHub knows one pull request, and writes down everything it is asked.
  const githubState = join(work, 'github-state.json');
  const githubLog = join(work, 'github-log.txt');
  const pullRequest = { number: 7, state: 'OPEN', isDraft: false, headRefName: 'feature/thing', baseRefName: 'main', url: 'https://github.com/example/demo/pull/7' };
  writeFileSync(githubState, JSON.stringify({ remote: server, log: githubLog, pr: pullRequest }, null, 2));
  const askedOfGitHub = (): string[][] =>
    existsSync(githubLog)
      ? readFileSync(githubLog, 'utf8')
          .split('\n')
          .filter((entry) => entry !== '')
          .map((entry) => JSON.parse(entry) as string[])
      : [];

  const env = machine({ GOTRECEIPTS_GH_COMMAND: JSON.stringify([process.execPath, fakeGh]), FAKE_GH_STATE: githubState });

  /** Runs one command line the way a terminal, git or a coding agent does: through the shell of the system. */
  const line = (cwd: string, commandLine: string, input = ''): RunResult => {
    const result = spawnSync(commandLine, { cwd, shell: true, encoding: 'utf8', windowsHide: true, env, input });
    assert.equal(result.error, undefined, `could not start: ${commandLine}`);
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  };

  /** Every command the walk started through the launcher. The last step compares it with what the tool lists. */
  const walked = new Set<string>();
  /** Starts the installed tool through its launcher file. `typed` is what the person types when it asks. */
  const tool = (cwd: string, args: readonly string[], typed = ''): RunResult => {
    walked.add(args[0] ?? '');
    return line(cwd, [launcher, ...args].map(word).join(' '), typed);
  };

  const git = (cwd: string, ...args: string[]): RunResult => {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8', env });
    assert.equal(result.error, undefined, `could not start git ${args.join(' ')}`);
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  };
  const commitAll = (message: string): string => {
    passed(git(project, 'add', '--all'));
    passed(git(project, 'commit', '--quiet', '-m', message));
    return passed(git(project, 'rev-parse', 'HEAD')).trim();
  };
  const onTheServer = (name: string): string => git(server, 'rev-parse', '--verify', '--quiet', name).stdout.trim();
  /** Changes the policy file the way a user does with an editor. */
  const editPolicy = (change: (policy: PolicyFile) => void): void => {
    const policy = readJson<PolicyFile>(policyFile);
    change(policy);
    writeFileSync(policyFile, `${JSON.stringify(policy, null, 2)}\n`);
  };

  // The project as it is before the tool: a few files, and a repository with a server behind it.
  writeIn(project, '.gitignore', 'node_modules/\n');
  writeIn(project, 'README.md', 'A small project about the heron.\n');
  writeIn(project, 'checks/pass.js', "console.log('all good');\n");
  if (WINDOWS) copyFileSync(notGit(), join(project, 'git.exe'));
  passed(git(project, 'init', '--quiet', '--initial-branch=main'));
  passed(git(server, 'init', '--quiet', '--bare', '--initial-branch=main'));
  passed(git(project, 'remote', 'add', 'origin', server));

  // One step of the walk. After a step that failed, the later ones would only fail for the same reason, so they are not run.
  let broken = false;
  const step = async (name: string, body: () => void): Promise<void> => {
    await t.test(name, { skip: broken ? 'an earlier step of the walk failed' : false }, () => {
      try {
        body();
      } catch (error) {
        broken = true;
        throw error;
      }
    });
  };

  let listed: string[] = [];
  let first = '';
  let change = '';

  await step('the launcher starts, and says its version and its commands', () => {
    assert.equal(passed(tool(project, ['--version'])).trim(), version);
    const help = passed(tool(project, ['--help']));
    listed = [...help.matchAll(/^ {2}([a-z]+) {2,}\S/gm)].map(([, name]) => name ?? '');
    assert.ok(listed.length >= 16 && listed.includes('gate'), help);
  });

  await step('init writes the first policy, from a stack that came in the package', () => {
    const written = passed(tool(project, ['init', '--stack', 'generic']));
    assert.match(written, /Written: gotreceipts\.json/);

    // The user puts their own commands in, as that policy tells them to, and has the records travel.
    editPolicy((policy) => {
      for (const level of policy.levels) for (const check of level.checks) check.run = 'node checks/pass.js';
      policy.travel = true;
    });
  });

  await step('policy reads the edited file, and shows what the gate will do', () => {
    const answer = passed(tool(project, ['policy']));
    assert.match(answer, /G0/);
    assert.match(answer, /G1/);
  });

  await step('signer lists the public half of a key in the policy, and then "main" can ask for a signature', () => {
    const answer = passed(tool(project, ['signer', 'owner', '--key', owner.file]));
    assert.match(answer, /VERDICT: LISTED \(signer "owner", in gotreceipts\.json\)/);
    assert.deepEqual(readJson<PolicyFile>(policyFile).approval?.signers, [{ name: 'owner', key: owner.publicKey }]);

    // Now somebody can sign. So the user has "main" ask for a signature of every commit.
    editPolicy((policy) => {
      for (const tier of policy.tiers) if (tier.branch === 'main') tier.needsApproval = true;
    });
    passed(tool(project, ['policy']));
  });

  await step('install puts in the push hook, and the hook and the skill of the agent this machine has', () => {
    const answer = passed(tool(project, ['install']));
    assert.equal(lastLine(answer), 'VERDICT: PASS (the push hook and the Claude Code hook are in place)');

    // Both hooks name the tool that came with the package, in this project, and not the code of this folder.
    assert.match(readFileSync(pushHook, 'utf8'), /project\/node_modules\/gotreceipts\/dist\/cli\.js/);
    assert.match(readJson<AgentSettings>(agentSettings).hooks.PreToolUse[0]?.hooks[0]?.command ?? '', /project\/node_modules\/gotreceipts\/dist\/cli\.js/);
    assert.ok(readFileSync(skill, 'utf8').startsWith('---\nname: gotreceipts\n'));

    assert.match(lastLine(passed(tool(project, ['doctor']))), /^VERDICT: PASS/);
  });

  await step('gate runs the checks on the first commit and writes its record', () => {
    first = commitAll('add the merge gate');
    // What "install" wrote for this machine is not something git would commit.
    assert.equal(passed(git(project, 'status', '--porcelain', '--untracked-files=all')), '');

    const answer = passed(tool(project, ['gate']));
    assert.equal(lastLine(answer), `VERDICT: PASS (level G1, commit ${first.slice(0, 7)})`);
    assert.ok(existsSync(join(project, '.git', 'gotreceipts', 'records', first, 'G1.json')));
  });

  await step('a real push into "main" is refused without the signature, and goes through with it', () => {
    const refused = git(project, 'push', '--quiet', 'origin', 'main');
    assert.notEqual(refused.status, 0, shown(refused));
    assert.match(refused.stdout + refused.stderr, /VERDICT: REFUSED \(the pushed commit has no valid approval\)\. Nothing was pushed\./);
    assert.equal(onTheServer('refs/heads/main'), '');

    const signed = passed(tool(project, ['approve', '--for', 'main', '--key', owner.file], 'approve\n'));
    assert.match(signed, new RegExp(`VERDICT: APPROVED \\(commit ${first.slice(0, 7)} into "main", by owner\\)`));

    const pushed = git(project, 'push', '--quiet', 'origin', 'main');
    assert.equal(pushed.status, 0, shown(pushed));
    assert.match(pushed.stdout + pushed.stderr, /VERDICT: PASS \(1 pushed commit has a valid record\)/);
    assert.equal(onTheServer('refs/heads/main'), first);
  });

  await step('verify says no to a new commit, and yes once the gate ran on it', () => {
    passed(git(project, 'switch', '--quiet', '-c', 'feature/thing'));
    writeIn(project, 'src/app.js', "console.log('the change');\n");
    change = commitAll('feat: the change');

    const before = tool(project, ['verify', '--for', 'main']);
    assert.equal(before.status, 1, shown(before));
    assert.match(before.stdout, /there is no record for this commit/);

    assert.equal(lastLine(passed(tool(project, ['gate', '--for', 'main']))), `VERDICT: PASS (level G1, commit ${change.slice(0, 7)})`);

    // It has its record now. What "main" still asks for is the signature.
    const after = tool(project, ['verify', '--for', 'main']);
    assert.equal(after.status, 1, shown(after));
    assert.match(after.stdout, /has its record, and no valid approval for "main"/);
  });

  await step('the push hook lets the branch through, and sends its record along', () => {
    const pushed = git(project, 'push', '--quiet', '--set-upstream', 'origin', 'feature/thing');
    assert.equal(pushed.status, 0, shown(pushed));
    assert.match(pushed.stdout + pushed.stderr, /feature\/thing: sent to the remote: 1 record/);
    assert.equal(onTheServer('refs/heads/feature/thing'), change);
    assert.notEqual(onTheServer(`refs/gotreceipts/${change}`), '');
  });

  await step('the hook of the agent, started by the line "install" wrote, refuses a bare merge and asks before the policy is edited', () => {
    const written = readJson<AgentSettings>(agentSettings).hooks.PreToolUse[0]?.hooks[0]?.command ?? '';
    /** What the hook answers Claude Code about one call of a tool. */
    const asked = (tool_name: string, tool_input: Record<string, string>): Record<string, string> => {
      const call = { hook_event_name: 'PreToolUse', tool_name, tool_input, cwd: project };
      const said = passed(line(project, written, JSON.stringify(call)));
      // A hook that says nothing lets the call go on. Here it has something to say both times.
      assert.notEqual(said.trim(), '', `the hook said nothing about this call of ${tool_name}`);
      return (JSON.parse(said) as { hookSpecificOutput: Record<string, string> }).hookSpecificOutput;
    };

    const merge = asked('Bash', { command: 'gh pr merge 7' });
    assert.equal(merge['permissionDecision'], 'deny');
    assert.match(merge['permissionDecisionReason'] ?? '', /Run "gotreceipts merge <pull request number>" instead/);

    // For this one the hook has to ask git where the repository is, and read the policy.
    const edit = asked('Edit', { file_path: policyFile });
    assert.equal(edit['permissionDecision'], 'ask');
    assert.match(edit['permissionDecisionReason'] ?? '', /^GotReceipts: "gotreceipts\.json" is a protected file\./);
    walked.add('hook');
  });

  await step('merge refuses the pull request without the signature, and GitHub is never asked to merge', () => {
    const refused = tool(project, ['merge', '7']);
    assert.equal(refused.status, 1, shown(refused));
    assert.match(refused.stdout, /no valid approval/);
    assert.deepEqual(askedOfGitHub().filter((asked) => asked[1] === 'merge'), []);
    assert.equal(onTheServer('refs/heads/main'), first);
  });

  await step('approve signs for exactly this commit and this branch, and sends the signature', () => {
    const signed = passed(tool(project, ['approve', '--for', 'main', '--key', owner.file], 'approve\n'));
    // The record went there with the push. What is new for the remote is the signature.
    assert.match(signed, /^ {2}sent to origin: 1 approval$/m);
    assert.equal(lastLine(signed), `VERDICT: APPROVED (commit ${change.slice(0, 7)} into "main", by owner)`);
  });

  await step('another clone, as a job in CI is one, fetches the record and the signature and gets a yes', () => {
    passed(git(work, 'clone', '--quiet', server, ci));
    const before = tool(ci, ['verify', change, '--for', 'main']);
    assert.equal(before.status, 1, shown(before));

    passed(tool(ci, ['fetch', change]));
    const after = passed(tool(ci, ['verify', change, '--for', 'main']));
    assert.equal(lastLine(after), `VERDICT: PASS (commit ${change.slice(0, 7)} satisfies level G1, and is approved for "main")`);
  });

  await step('merge merges the pull request, as a merge commit of exactly the commit that was tested', () => {
    const merged = passed(tool(project, ['merge', '7']));
    assert.match(merged, new RegExp(`^VERDICT: MERGED \\(pull request #7, commit ${change.slice(0, 7)} into main\\)$`, 'm'));
    assert.equal(askedOfGitHub().filter((asked) => asked[1] === 'merge').length, 1);
    assert.equal(onTheServer('refs/heads/main^1'), first);
    assert.equal(onTheServer('refs/heads/main^2'), change);
  });

  await step('send has nothing left to add: the remote holds what this clone holds', () => {
    // The push hook and "approve" sent it all, because the policy says the records travel.
    assert.equal(lastLine(passed(tool(project, ['send', change]))), 'Nothing was sent.');
  });

  await step('audit, on the side of the remote, finds that the entry into "main" had its record and its signature', () => {
    passed(git(ci, 'pull', '--quiet', '--ff-only', 'origin', 'main'));
    const answer = passed(tool(ci, ['audit', 'main', '--since', first]));
    assert.match(answer, /approval: by owner/);
    assert.equal(lastLine(answer), 'VERDICT: PASS (the entry into "main" had what the policy asked for)');
  });

  await step('results reads a test result file', () => {
    const file = writeIn(work, 'results/out.xml', JUNIT_RESULTS);
    assert.match(passed(tool(project, ['results', file])), /^results: 2 ran, 2 passed, 0 failed/m);
  });

  await step('words finds a private word in a file of the project, and does not print it', () => {
    const found = tool(project, ['words', '--list', writeIn(work, 'words/one.txt', 'heron\n')]);
    assert.equal(found.status, 1, shown(found));
    assert.doesNotMatch(found.stdout + found.stderr, /heron/);

    passed(tool(project, ['words', '--list', writeIn(work, 'words/other.txt', 'walrus\n')]));
  });

  await step('uninstall takes out what install put in, and doctor says so', () => {
    passed(tool(project, ['uninstall']));
    assert.equal(existsSync(pushHook), false);
    assert.equal(existsSync(skill), false);

    const answer = tool(project, ['doctor']);
    assert.equal(answer.status, 1, shown(answer));
    assert.equal(lastLine(answer.stdout), 'To put the hooks in place: gotreceipts install');
  });

  await step('every command the tool lists was started in this walk', () => {
    assert.deepEqual(
      listed.filter((name) => !walked.has(name)),
      [],
    );
  });
});
