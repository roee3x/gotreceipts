// Outside-in tests for the hook the OpenCode plugin of this tool calls before OpenCode runs a
// shell command or changes a file. The input is what the plugin hands over: the name of the
// tool and its arguments as OpenCode gives them to a plugin, and the folder of the project.
// The real program (opencode 1.18.2 and 1.19.6) was seen giving exactly these on 2026-12-23.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import { runCli, tempFolder, tempRepo } from './helpers/temp-repo.ts';

/** What the plugin hands over. Without a folder, a path is counted from where the hook runs. */
function call(tool: string, args: unknown, cwd?: unknown): string {
  return JSON.stringify({ tool, args, ...(cwd === undefined ? {} : { cwd }) });
}

function shell(command: string): string {
  return call('bash', { command, description: 'Run a command' });
}

/** The tool that writes a whole file, and the tool that replaces a text in one. Both name the file as "filePath". */
function writing(file: unknown, cwd?: unknown): string {
  return call('write', { filePath: file, content: 'hello\n' }, cwd);
}
function editing(file: unknown, cwd?: unknown): string {
  return call('edit', { filePath: file, oldString: 'hello', newString: 'goodbye' }, cwd);
}

/** The tool that changes several files at once, with one text for all of them. */
function patching(files: readonly string[], cwd?: unknown): string {
  const patchText = ['*** Begin Patch', ...files.flatMap((file) => [`*** Update File: ${file}`, '@@', '-hello', '+goodbye']), '*** End Patch'].join('\n');
  return call('apply_patch', { patchText }, cwd);
}

function hook(repo: string, input: string, name = 'opencode') {
  return runCli(repo, ['hook', name], {}, input);
}

function answerOf(stdout: string): Record<string, string> {
  return JSON.parse(stdout) as Record<string, string>;
}

/** What the hook of Claude Code says for the same command. The words must be the same for every agent. */
function reasonOfClaudeCode(repo: string, command: string): string {
  const result = runCli(repo, ['hook', 'claude-code'], {}, JSON.stringify({ tool_input: { command }, cwd: repo }));
  const answer = JSON.parse(result.stdout) as { hookSpecificOutput: Record<string, string> };
  return answer.hookSpecificOutput['permissionDecisionReason'] ?? '';
}

/** What the hook of Codex says about a change of the same files. Codex cannot ask its user either. */
function wordsOfCodex(repo: string, files: readonly string[]): { toUser: string; toAgent: string } {
  const patch = ['*** Begin Patch', ...files.map((file) => `*** Update File: ${file}`), '*** End Patch'].join('\n');
  const input = JSON.stringify({ tool_name: 'apply_patch', tool_input: { command: patch }, cwd: repo });
  const answer = JSON.parse(runCli(repo, ['hook', 'codex'], {}, input).stdout) as { systemMessage: string; hookSpecificOutput: Record<string, string> };
  return { toUser: answer.systemMessage, toAgent: answer.hookSpecificOutput['additionalContext'] ?? '' };
}

// --- shell commands ---

test('a bare "gh pr merge" is denied in the form the plugin reads, and the agent is told what to run instead', (t) => {
  const repo = tempRepo(t);
  const result = hook(repo, shell('gh pr merge 12 --merge'));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');

  const answer = answerOf(result.stdout);
  assert.deepEqual(Object.keys(answer), ['decision', 'reason']);
  assert.equal(answer['decision'], 'deny');
  assert.match(answer['reason'] ?? '', /Run "gotreceipts merge <pull request number>" instead/);
});

test('OpenCode is refused what Claude Code is refused, in the same words: no agent has rules of its own', (t) => {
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
    assert.equal(answer['reason'], reasonOfClaudeCode(repo, command), command);
  }
});

test('any other command gets no answer at all, so OpenCode goes on as it would have', (t) => {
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

test('OpenCode cannot be made to ask its user, so an edit of a protected file goes on with a warning for the user and words for the agent', (t) => {
  const repo = tempRepo(t, { policy: POLICY });

  for (const input of [writing(join(repo, 'gotreceipts.json'), repo), editing(join(repo, 'gotreceipts.json'), repo)]) {
    const result = hook(repo, input);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');

    const answer = answerOf(result.stdout);
    // Not a refusal, and not a question: the plugin lets the edit go on and passes the two texts on.
    assert.deepEqual(Object.keys(answer), ['decision', 'toUser', 'toAgent']);
    assert.equal(answer['decision'], 'warn');
    // The same words as for Codex, the other agent that cannot ask.
    assert.deepEqual({ toUser: answer['toUser'], toAgent: answer['toAgent'] }, wordsOfCodex(repo, ['gotreceipts.json']));
    assert.match(answer['toUser'] ?? '', /^GotReceipts: "gotreceipts\.json" is a protected file\./);
    assert.match(answer['toUser'] ?? '', /This agent cannot ask you before it edits a file, so the edit goes on\./);
    assert.match(answer['toAgent'] ?? '', /Tell the user that you are changing it, and why\. The approval is for the owner to give\. Do not try to make one\.$/);
  }
});

test('the file may be named in any way: a whole path, one counted from the folder of the project, with either slash', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  const elsewhere = tempFolder(t, 'elsewhere');

  const warned: Array<[string, string]> = [
    [writing(join(repo, 'checks', 'new.js'), repo), 'checks/new.js'],
    [writing(join(repo, 'checks', 'new.js').replace(/\\/g, '/'), repo), 'checks/new.js'],
    [editing('gotreceipts.json', repo), 'gotreceipts.json'],
    [editing('ci/build.yml', repo), 'ci/build.yml'],
    [editing('../gotreceipts.json', join(repo, 'src')), 'gotreceipts.json'],
    [editing('./checks/../checks/pass.js', repo), 'checks/pass.js'],
  ];
  for (const [input, path] of warned) {
    // The hook runs in another folder, so only the folder the plugin names can say where the file is.
    const answer = answerOf(hook(elsewhere, input).stdout);
    assert.equal(answer['decision'], 'warn', input);
    assert.ok(answer['toUser']?.startsWith(`GotReceipts: "${path}" is a protected file.`), `${input}\n${answer['toUser']}`);
  }

  // Without a folder in the input, the folder the hook runs in is all there is.
  for (const cwd of [undefined, '', 7]) {
    assert.equal(answerOf(hook(repo, editing('gotreceipts.json', cwd)).stdout)['decision'], 'warn', String(cwd));
    assert.equal(hook(elsewhere, editing('gotreceipts.json', cwd)).stdout, '', String(cwd));
  }
});

test('a patch is read for the files it names, and never as a command', (t) => {
  const repo = tempRepo(t, { policy: POLICY });

  const result = hook(repo, patching(['src/app.js', 'gotreceipts.json', 'checks/pass.js'], repo));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  const answer = answerOf(result.stdout);
  assert.equal(answer['decision'], 'warn');
  assert.match(answer['toUser'] ?? '', /^GotReceipts: "gotreceipts\.json" and "checks\/pass\.js" are protected files\./);
  assert.deepEqual({ toUser: answer['toUser'], toAgent: answer['toAgent'] }, wordsOfCodex(repo, ['gotreceipts.json', 'checks/pass.js']));

  // A patch of other files gets no answer.
  assert.equal(hook(repo, patching(['src/app.js', 'README.md'], repo)).stdout, '');

  // The text of a patch is the content of files. A line in it that looks like a merge is not a command.
  const withMergeInside = call('apply_patch', { patchText: '*** Begin Patch\n*** Update File: notes.md\n@@\n+gh pr merge 12\n*** End Patch' }, repo);
  assert.equal(hook(repo, withMergeInside).stdout, '');

  // A patch that names no file is let through, with a note.
  const noFile = hook(repo, call('apply_patch', { patchText: '*** Begin Patch\n*** End Patch' }, repo));
  assert.equal(noFile.status, 0);
  assert.equal(noFile.stdout, '');
  assert.equal(noFile.stderr.trim(), 'gotreceipts opencode hook: the patch names no file, so nothing was checked.');
});

test('an edit of any other file gets no answer at all, and neither does one outside a repository', (t) => {
  const repo = tempRepo(t, { policy: POLICY });
  const elsewhere = tempFolder(t, 'elsewhere');

  for (const input of [
    writing(join(repo, 'src', 'app.js'), repo),
    editing('README.md', repo),
    editing('ci/notes.txt', repo),
    // A file outside the repository is not this gate's business.
    editing('../gotreceipts.json', repo),
    writing(join(elsewhere, 'gotreceipts.json'), elsewhere),
  ]) {
    const result = hook(repo, input);
    assert.equal(result.status, 0, input);
    assert.equal(result.stdout, '', input);
    assert.equal(result.stderr, '', input);
  }
});

test('a repository with no committed policy protects nothing yet, so its first policy is written without a warning', (t) => {
  const repo = tempRepo(t);
  const result = hook(repo, writing(join(repo, 'gotreceipts.json'), repo));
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
    call('bash', 'gh pr merge 12'),
    call('bash', null),
    call('bash', { command: 12 }),
    call('bash', { command: ['gh', 'pr', 'merge'] }),
    call('bash', { CommandLine: 'gh pr merge 12' }),
    call('write', { filePath: 12 }),
    call('write', { filePath: '' }),
    call('write', { content: 'hello' }),
    call('apply_patch', { patchText: 12 }),
    call('webfetch', { url: 'https://example.com/gh pr merge' }),
    JSON.stringify({ tool: 'bash' }),
    // The form of Claude Code is not the form of the plugin.
    JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'gh pr merge 12' } }),
  ];
  for (const input of unreadable) {
    const result = hook(repo, input);
    assert.equal(result.status, 0, input);
    assert.equal(result.stdout, '', input);
    assert.equal(result.stderr.trim(), 'gotreceipts opencode hook: the input holds no shell command, no file and no patch, so nothing was checked.', input);
  }
});
