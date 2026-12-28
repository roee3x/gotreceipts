// Outside-in tests for the hook Codex calls before it runs a shell command or changes files.
// The input is the JSON Codex sends, as its hooks page and the schema in its source describe it
// (both read on 2026-12-23). These tests hold the hook to those two. On 2026-12-27 the real
// program, Codex 0.180.0, ran the hook for commands and for a patch.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import { runCli, tempFolder, tempRepo } from './helpers/temp-repo.ts';

/** What Codex sends before a tool call, with the fields its schema requires. */
function call(tool: string, command: unknown, cwd = '/somewhere/project'): string {
  return JSON.stringify({
    session_id: 'abc123',
    turn_id: 'turn-1',
    transcript_path: null,
    cwd,
    hook_event_name: 'PreToolUse',
    model: 'a-model',
    permission_mode: 'default',
    tool_name: tool,
    tool_use_id: 'call_01',
    tool_input: { command },
  });
}

function shell(command: string): string {
  return call('Bash', command);
}

// A patch, in the form the "apply_patch" tool of Codex takes: one text that names every file it changes.
function patch(...parts: string[]): string {
  return ['*** Begin Patch', ...parts, '*** End Patch'].join('\n');
}
const changed = (file: string): string => `*** Update File: ${file}\n@@\n-old\n+new`;
const added = (file: string): string => `*** Add File: ${file}\n+a line`;
const deleted = (file: string): string => `*** Delete File: ${file}`;
const moved = (from: string, to: string): string => `*** Update File: ${from}\n*** Move to: ${to}\n@@\n-old\n+new`;

function patching(cwd: string, ...parts: string[]): string {
  return call('apply_patch', patch(...parts), cwd);
}

function hook(repo: string, input: string, name = 'codex') {
  return runCli(repo, ['hook', name], {}, input);
}

interface Answer {
  readonly hookSpecificOutput?: Record<string, string>;
}

function answerOf(stdout: string): Answer {
  return JSON.parse(stdout) as Answer;
}

/** What the agent is told about a refused call. Empty when the hook gave no answer. */
function reasonOf(stdout: string): string {
  return stdout === '' ? '' : (answerOf(stdout).hookSpecificOutput?.['permissionDecisionReason'] ?? '');
}

// --- shell commands ---

test('a bare "gh pr merge" is denied in the form Codex reads, and the agent is told what to run instead', (t) => {
  const repo = tempRepo(t);
  const result = hook(repo, shell('gh pr merge 12 --merge'));
  assert.equal(result.status, 0, result.stderr);

  const answer = answerOf(result.stdout);
  // Nothing but the decision: Codex takes a field it does not support here for a failed hook, and goes on.
  assert.deepEqual(Object.keys(answer), ['hookSpecificOutput']);
  assert.deepEqual(Object.keys(answer.hookSpecificOutput ?? {}), ['hookEventName', 'permissionDecision', 'permissionDecisionReason']);
  assert.equal(answer.hookSpecificOutput?.['hookEventName'], 'PreToolUse');
  assert.equal(answer.hookSpecificOutput?.['permissionDecision'], 'deny');
  assert.match(answer.hookSpecificOutput?.['permissionDecisionReason'] ?? '', /Run "gotreceipts merge <pull request number>" instead/);
});

test('Codex is refused what Claude Code is refused, in the same words: no agent has rules of its own', (t) => {
  const repo = tempRepo(t);
  const refused = [
    'gh pr merge 12',
    'gh api -X PUT repos/someone/something/pulls/12/merge',
    'git push --no-verify origin main',
    'git push --no-veri origin main',
    'git -c core.hooksPath=empty push origin main',
    'gotreceipts approve --for main',
    'gotreceipts signer owner',
    'gotreceipts uninstall',
  ];
  for (const command of refused) {
    const codex = answerOf(hook(repo, shell(command)).stdout).hookSpecificOutput ?? {};
    const claudeCode = answerOf(hook(repo, shell(command), 'claude-code').stdout).hookSpecificOutput ?? {};
    assert.equal(codex['permissionDecision'], 'deny', command);
    assert.equal(codex['permissionDecisionReason'], claudeCode['permissionDecisionReason'], command);
  }
});

test('a refused command inside "bash -lc", the way Codex starts a shell, is refused too', (t) => {
  const repo = tempRepo(t);
  for (const command of ['bash -lc "gh pr merge 12"', "bash -lc 'git push --no-verify origin main'", 'sh -ec "gh pr merge 12"']) {
    assert.equal(answerOf(hook(repo, shell(command)).stdout).hookSpecificOutput?.['permissionDecision'], 'deny', command);
  }
});

test('any other command gets no answer at all, so Codex goes on as it would have', (t) => {
  const repo = tempRepo(t);
  for (const command of ['npm test', 'git push origin feature/x', 'gh pr view 12', 'gotreceipts merge 12', 'bash -lc "npm test"']) {
    const result = hook(repo, shell(command));
    assert.equal(result.status, 0, command);
    assert.equal(result.stdout, '', command);
    assert.equal(result.stderr, '', command);
  }
});

test('input that starts with the invisible mark is read like any other', (t) => {
  const repo = tempRepo(t);
  const result = hook(repo, `\uFEFF${shell('gh pr merge 12')}`);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.equal(answerOf(result.stdout).hookSpecificOutput?.['permissionDecision'], 'deny');
});

test('a call that names no tool is read as a command', (t) => {
  const repo = tempRepo(t);
  const result = hook(repo, JSON.stringify({ tool_input: { command: 'gh pr merge 12' } }));
  assert.equal(answerOf(result.stdout).hookSpecificOutput?.['permissionDecision'], 'deny');
});

// --- patches ---

const POLICY = {
  schema: 1,
  levels: [{ name: 'G0', checks: [{ name: 'build', run: 'node checks/pass.js' }] }],
  tiers: [{ branch: 'feature/*', level: 'G0' }],
  protected: ['checks', 'ci/*.yml'],
};

test('a patch of a protected file is refused: Codex cannot ask its user, and a question nobody was asked is not a yes', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  const result = hook(repo, patching(repo, changed('gotreceipts.json')));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');

  const answer = answerOf(result.stdout);
  // The form of every other refusal, and nothing else. "ask" is a decision Codex does not
  // support: it would take the hook for failed, and go on with the patch.
  assert.deepEqual(Object.keys(answer), ['hookSpecificOutput']);
  assert.deepEqual(Object.keys(answer.hookSpecificOutput ?? {}), ['hookEventName', 'permissionDecision', 'permissionDecisionReason']);
  assert.equal(answer.hookSpecificOutput?.['hookEventName'], 'PreToolUse');
  assert.equal(answer.hookSpecificOutput?.['permissionDecision'], 'deny');

  // The agent is told what the file is, why the edit is refused, and whose change it is.
  const told = reasonOf(result.stdout);
  assert.match(told, /^GotReceipts: "gotreceipts\.json" is a protected file\. It is part of this repository's merge gate\./);
  assert.match(told, /it needs the approval of the owner before it can be merged\./);
  assert.match(told, /This agent cannot ask the user before it edits a file, so the edit is refused\./);
  assert.match(told, /Tell the user which change you wanted to make, and why\. They make it themselves, or with a coding agent that asks them first\./);
  assert.match(told, /Do not look for another way to change it\.$/);
});

test('where Claude Code asks its user, Codex is refused, and both are told the same about the file', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  const codex = answerOf(hook(repo, patching(repo, changed('checks/pass.js'))).stdout).hookSpecificOutput ?? {};
  const edit = JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: join(repo, 'checks', 'pass.js') }, cwd: repo });
  const claudeCode = answerOf(hook(repo, edit, 'claude-code').stdout).hookSpecificOutput ?? {};

  assert.equal(claudeCode['permissionDecision'], 'ask');
  assert.equal(codex['permissionDecision'], 'deny');
  const aboutTheFile =
    'GotReceipts: "checks/pass.js" is a protected file. It is part of this repository\'s merge gate. ' +
    'A change to it changes what every later commit has to pass, and it needs the approval of the owner before it can be merged. ';
  assert.equal(claudeCode['permissionDecisionReason'], `${aboutTheFile}Allow this edit only if you want the gate itself changed.`);
  assert.ok(codex['permissionDecisionReason']?.startsWith(`${aboutTheFile}This agent cannot ask the user`), codex['permissionDecisionReason']);
});

test('every file a patch names is looked at: a new one, a deleted one, a changed one, and the new name of a moved one', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  const below = join(repo, 'checks');
  const cases: [input: string, path: string][] = [
    [patching(repo, added('checks/new/one.js')), 'checks/new/one.js'],
    [patching(repo, deleted('checks/pass.js')), 'checks/pass.js'],
    [patching(repo, changed('ci/build.yml')), 'ci/build.yml'],
    [patching(repo, moved('data.txt', 'ci/data.yml')), 'ci/data.yml'],
    [patching(repo, moved('checks/pass.js', 'old-checks/pass.js')), 'checks/pass.js'],
    // A path is read the way the agent wrote it: with the whole path, or counted from a folder below.
    [patching(repo, changed(join(repo, 'gotreceipts.json'))), 'gotreceipts.json'],
    [patching(below, changed('pass.js')), 'checks/pass.js'],
    [patching(below, changed('../gotreceipts.json')), 'gotreceipts.json'],
    // Codex reads a patch with spaces in front of its marks, and with Windows line ends. So does the hook.
    [call('apply_patch', `*** Begin Patch\r\n   *** Update File: gotreceipts.json\r\n@@\r\n-old\r\n+new\r\n*** End Patch\r\n`, repo), 'gotreceipts.json'],
  ];
  for (const [input, path] of cases) {
    const result = hook(repo, input);
    assert.equal(answerOf(result.stdout).hookSpecificOutput?.['permissionDecision'], 'deny', path);
    assert.ok(reasonOf(result.stdout).startsWith(`GotReceipts: "${path}" is a protected file.`), `${path}: ${result.stdout}`);
  }
});

test('a patch of several files names every protected one among them, once', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  const result = hook(repo, patching(repo, changed('data.txt'), changed('gotreceipts.json'), added('checks/x.js'), changed('./gotreceipts.json')));

  const told = reasonOf(result.stdout);
  assert.equal(answerOf(result.stdout).hookSpecificOutput?.['permissionDecision'], 'deny');
  assert.match(told, /^GotReceipts: "gotreceipts\.json" and "checks\/x\.js" are protected files\. They are part of this repository's merge gate\./);
  assert.match(told, /A change to them changes what every later commit has to pass/);
  assert.match(told, /Do not look for another way to change them\.$/);
});

test('a patch of other files gets no answer at all, also when its text holds a command that is refused as a command', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  for (const input of [
    patching(repo, changed('data.txt')),
    patching(repo, added('src/new.ts'), deleted('notes/gotreceipts.json')),
    // The text of a patch is the content of files. It is not a command, and it is not read as one.
    patching(repo, '*** Add File: docs/how.md\n+Never run this by hand: gh pr merge 12\n+Nor this: git push --no-verify'),
    // A file outside the repository is not this gate's business.
    patching(repo, changed('../gotreceipts.json')),
  ]) {
    const result = hook(repo, input);
    assert.equal(result.status, 0, input);
    assert.equal(result.stdout, '', input);
    assert.equal(result.stderr, '', input);
  }
});

test('a shell command that only shows the marks of a patch is a command, not a patch', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  const result = hook(repo, call('Bash', 'echo "*** Update File: gotreceipts.json"', repo));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
});

test('a patch that names no folder, or an empty one, is counted from the folder the hook runs in', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  for (const cwd of [undefined, '', 7]) {
    const input = JSON.stringify({ tool_name: 'apply_patch', cwd, tool_input: { command: patch(changed('gotreceipts.json')) } });
    assert.match(reasonOf(hook(repo, input).stdout), /^GotReceipts: "gotreceipts\.json" is a protected file\./, input);
  }
});

test('when the hook cannot find the repository, the patch is let through: it fails open', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  const outside = tempFolder(t, 'outside');
  const result = hook(repo, patching(outside, changed('gotreceipts.json')));
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '');
});

// --- what it cannot read ---

test('a call it cannot read is let through, with a note: this hook is early feedback, not the checkpoint', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  const unreadable = [
    '',
    'not json',
    '{}',
    '[]',
    'null',
    '42',
    // The command is where a command belongs, and it is not a text.
    JSON.stringify({ tool_name: 'Bash', tool_input: 'gh pr merge 12' }),
    JSON.stringify({ tool_name: 'Bash', tool_input: { command: 7 } }),
    JSON.stringify({ tool_name: 'Bash', tool_input: { command: ['gh', 'pr', 'merge', '12'] } }),
    JSON.stringify({ tool_name: 'apply_patch', tool_input: {} }),
    JSON.stringify({ tool_name: 'apply_patch', tool_input: { command: 7 } }),
    // A tool the hook is not installed for. It holds a file, under a name this hook does not know.
    JSON.stringify({ tool_name: 'mcp__files__write', tool_input: { path: 'gotreceipts.json' } }),
  ];
  for (const input of unreadable) {
    const result = hook(repo, input);
    assert.equal(result.status, 0, input);
    assert.equal(result.stdout, '', input);
    assert.match(result.stderr, /^gotreceipts codex hook: the input holds no shell command and no patch, so nothing was checked\.$/m, input);
  }
});

test('a patch in which no file can be found is let through, with a note of its own', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  for (const text of ['', 'this is not a patch', '*** Begin Patch\n*** End Patch', '*** Update File: \n@@\n-a\n+b']) {
    const result = hook(repo, call('apply_patch', text, repo));
    assert.equal(result.status, 0, text);
    assert.equal(result.stdout, '', text);
    assert.match(result.stderr, /^gotreceipts codex hook: the patch names no file, so nothing was checked\.$/m, text);
  }
});
