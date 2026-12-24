// Outside-in tests for the hook Antigravity calls before it runs a shell command or changes a
// file. The input is the JSON Antigravity sends: its hooks page describes it, and the command-line
// program of Antigravity (agy 1.0.10) was seen sending exactly this on 2026-12-23.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import { runCli, tempFolder, tempRepo } from './helpers/temp-repo.ts';

/** What Antigravity sends before a tool call. `over` replaces fields, to try an input that is not whole. */
function call(name: string, args: unknown, over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    conversationId: 'c0ffee',
    rootConversationId: 'c0ffee',
    hookEventName: 'PreToolUse',
    modelName: 'a-model',
    lastUserInput: 'do the thing',
    stepIdx: 2,
    cwd: '/somewhere/project',
    workspacePaths: ['/somewhere/project'],
    toolCall: { id: 'call_01', name, args },
    ...over,
  });
}

function shell(command: string): string {
  return call('run_command', { CommandLine: command, WaitMsBeforeAsync: 5000, toolSummary: 'Run a command' });
}

/** The tool that writes a whole file, and the tool that replaces a text in one. Both name the file as "Path". */
function writing(file: unknown, over: Record<string, unknown> = {}): string {
  return call('write_file', { Path: file, Content: 'hello\n' }, over);
}
function editing(file: unknown, over: Record<string, unknown> = {}): string {
  return call('edit_file', { Path: file, Target: 'hello', Replacement: 'goodbye' }, over);
}

function hook(repo: string, input: string, name = 'antigravity') {
  return runCli(repo, ['hook', name], {}, input);
}

function answerOf(stdout: string): Record<string, string> {
  return JSON.parse(stdout) as Record<string, string>;
}

/** What the hook of Claude Code says for the same thing. The words must be the same for every agent. */
function reasonOfClaudeCode(repo: string, toolInput: Record<string, string>): string {
  const result = runCli(repo, ['hook', 'claude-code'], {}, JSON.stringify({ tool_input: toolInput, cwd: repo }));
  const answer = JSON.parse(result.stdout) as { hookSpecificOutput: Record<string, string> };
  return answer.hookSpecificOutput['permissionDecisionReason'] ?? '';
}

// --- shell commands ---

test('a bare "gh pr merge" is denied in the form Antigravity reads, and the agent is told what to run instead', (t) => {
  const repo = tempRepo(t);
  const result = hook(repo, shell('gh pr merge 12 --merge'));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');

  const answer = answerOf(result.stdout);
  assert.deepEqual(Object.keys(answer), ['decision', 'reason']);
  assert.equal(answer['decision'], 'deny');
  assert.match(answer['reason'] ?? '', /Run "gotreceipts merge <pull request number>" instead/);
});

test('Antigravity is refused what Claude Code is refused, in the same words: no agent has rules of its own', (t) => {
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
    'bash -lc "gh pr merge 12"',
  ];
  for (const command of refused) {
    const answer = answerOf(hook(repo, shell(command)).stdout);
    assert.equal(answer['decision'], 'deny', command);
    assert.equal(answer['reason'], reasonOfClaudeCode(repo, { command }), command);
  }
});

test('any other command gets no answer at all, so Antigravity goes on as it would have', (t) => {
  const repo = tempRepo(t);
  for (const command of ['npm test', 'git push origin feature/x', 'gh pr view 12', 'gotreceipts merge 12', 'echo trial-one']) {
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
  assert.equal(answerOf(result.stdout)['decision'], 'deny');
});

// --- file edits ---

const POLICY = {
  schema: 1,
  levels: [{ name: 'G0', checks: [{ name: 'build', run: 'node checks/pass.js' }] }],
  tiers: [{ branch: 'feature/*', level: 'G0' }],
  protected: ['checks', 'ci/*.yml'],
};

test('before an edit of a protected file, Antigravity is told to ask its user, whatever was allowed before', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  const inRepo = { cwd: repo, workspacePaths: [repo] };

  for (const input of [writing(join(repo, 'gotreceipts.json'), inRepo), editing(join(repo, 'gotreceipts.json'), inRepo)]) {
    const result = hook(repo, input);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');

    const answer = answerOf(result.stdout);
    assert.deepEqual(Object.keys(answer), ['decision', 'reason']);
    // "force_ask" and not "ask": with "ask", Antigravity does not ask when edits were allowed once for good.
    assert.equal(answer['decision'], 'force_ask');
    // The user reads the same question as the user of Claude Code.
    assert.equal(answer['reason'], reasonOfClaudeCode(repo, { file_path: join(repo, 'gotreceipts.json') }));
    assert.match(answer['reason'] ?? '', /^GotReceipts: "gotreceipts\.json" is a protected file\./);
    assert.match(answer['reason'] ?? '', /Allow this edit only if you want the gate itself changed\.$/);
  }
});

test('the file may be named in any way: a whole path, one counted from the folder the agent works in, with either slash', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  const inRepo = { cwd: repo, workspacePaths: [repo] };
  const below = { cwd: join(repo, 'src'), workspacePaths: [repo] };

  const asked: Array<[string, string]> = [
    [writing(join(repo, 'checks', 'new.js'), inRepo), 'checks/new.js'],
    [writing(join(repo, 'checks', 'new.js').replace(/\\/g, '/'), inRepo), 'checks/new.js'],
    [editing('gotreceipts.json', inRepo), 'gotreceipts.json'],
    [editing('ci/build.yml', inRepo), 'ci/build.yml'],
    [editing('../gotreceipts.json', below), 'gotreceipts.json'],
    [editing('./checks/../checks/pass.js', inRepo), 'checks/pass.js'],
  ];
  for (const [input, path] of asked) {
    const answer = answerOf(hook(repo, input).stdout);
    assert.equal(answer['decision'], 'force_ask', input);
    assert.ok(answer['reason']?.startsWith(`GotReceipts: "${path}" is a protected file.`), `${input}\n${answer['reason']}`);
  }
});

test('with no folder of the agent in the input, a path is counted from the first folder of the workspace, and then from the folder of the hook', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  const elsewhere = tempFolder(t, 'elsewhere');

  // Antigravity leaves "cwd" empty for a conversation that has no workspace. The hook runs in
  // another folder here, so only the workspace can say where the file is.
  for (const over of [{ cwd: '', workspacePaths: [repo] }, { cwd: undefined, workspacePaths: [repo] }, { cwd: 7, workspacePaths: [repo] }]) {
    assert.equal(answerOf(hook(elsewhere, editing('gotreceipts.json', over)).stdout)['decision'], 'force_ask', JSON.stringify(over));
  }
  // And "cwd" comes before the workspace: the agent can work in a folder below it.
  const below = { cwd: join(repo, 'checks'), workspacePaths: [repo] };
  assert.equal(answerOf(hook(elsewhere, editing('../gotreceipts.json', below)).stdout)['decision'], 'force_ask');
  assert.equal(hook(elsewhere, editing('../README.md', below)).stdout, '');

  // With neither, the folder the hook runs in is all there is.
  for (const over of [{ cwd: '', workspacePaths: [] }, { cwd: '', workspacePaths: undefined }, { cwd: '', workspacePaths: [''] }, { cwd: '', workspacePaths: 'x' }]) {
    assert.equal(answerOf(hook(repo, editing('gotreceipts.json', over)).stdout)['decision'], 'force_ask', JSON.stringify(over));
    assert.equal(hook(elsewhere, editing('gotreceipts.json', over)).stdout, '', JSON.stringify(over));
  }
});

test('an edit of any other file gets no answer at all, and neither does one outside a repository', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  const inRepo = { cwd: repo, workspacePaths: [repo] };
  const elsewhere = tempFolder(t, 'elsewhere');

  for (const input of [
    writing(join(repo, 'src', 'app.js'), inRepo),
    editing('README.md', inRepo),
    editing('ci/notes.txt', inRepo),
    // A file outside the repository is not this gate's business.
    editing('../gotreceipts.json', inRepo),
    writing(join(elsewhere, 'gotreceipts.json'), { cwd: elsewhere, workspacePaths: [elsewhere] }),
  ]) {
    const result = hook(repo, input);
    assert.equal(result.status, 0, input);
    assert.equal(result.stdout, '', input);
    assert.equal(result.stderr, '', input);
  }
});

test('a repository with no committed policy protects nothing yet, so its first policy is written without a question', (t) => {
  const repo = tempRepo(t);
  const result = hook(repo, writing(join(repo, 'gotreceipts.json'), { cwd: repo, workspacePaths: [repo] }));
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
});

// --- a call the hook cannot read ---

test('a call the hook cannot read is let through with a note: the hook is early feedback, not the lock', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  const unreadable = [
    '',
    'not json',
    '{}',
    '[]',
    'null',
    '42',
    call('run_command', 'gh pr merge 12'),
    call('run_command', null),
    call('run_command', { CommandLine: 12 }),
    call('run_command', { CommandLine: ['gh', 'pr', 'merge'] }),
    call('run_command', { commandLine: 'gh pr merge 12' }),
    call('write_file', { Path: 12 }),
    call('write_file', { Path: '' }),
    call('write_file', { Content: 'hello' }),
    call('search_web', { Query: 'gh pr merge' }),
    JSON.stringify({ toolCall: 'run_command' }),
    JSON.stringify({ toolCall: { name: 'run_command' } }),
    // The form of Claude Code is not the form of Antigravity.
    JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'gh pr merge 12' } }),
  ];
  for (const input of unreadable) {
    const result = hook(repo, input);
    assert.equal(result.status, 0, input);
    assert.equal(result.stdout, '', input);
    assert.equal(result.stderr.trim(), 'gotreceipts antigravity hook: the input holds no shell command and no file, so nothing was checked.', input);
  }
});
