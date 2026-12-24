// Tests for the plugin "install" writes for OpenCode, driven the way OpenCode drives it: the
// file is loaded, its "server" is called with the folder of the project and a client, and the
// two hooks it gives back are called around a tool call. The real program (opencode 1.18.2 and
// 1.19.6) was seen doing exactly this on 2026-12-23. OpenCode itself is not started here.

import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';

import { NO_AGENT, runCli, tempFolder, tempRepo } from './helpers/temp-repo.ts';

const POLICY = {
  schema: 1,
  levels: [{ name: 'G0', checks: [{ name: 'build', run: 'node checks/pass.js' }] }],
  tiers: [{ branch: 'feature/*', level: 'G0' }],
  protected: ['ci/*.yml'],
};

const PLUGIN = '.opencode/plugins/gotreceipts.js';
const COULD_NOT_RUN = 'GotReceipts: its hook could not run, so this call was not checked. Run "gotreceipts doctor".';

interface Toast {
  readonly message: string;
  readonly variant: string;
  readonly duration?: number;
}

interface Hooks {
  readonly 'tool.execute.before': (input: { tool: string; sessionID: string; callID: string }, output: { args: unknown }) => Promise<void>;
  readonly 'tool.execute.after': (
    input: { tool: string; sessionID: string; callID: string; args: unknown },
    output: { title: string; output: string; metadata: unknown },
  ) => Promise<void>;
}

interface Loaded {
  /** Everything the file exports. */
  readonly exported: Record<string, unknown>;
  readonly hooks: Hooks;
  /** The warnings the plugin had OpenCode show. */
  readonly toasts: Toast[];
}

/** A repository in which the tool was installed for OpenCode. */
function repoWithThePlugin(t: TestContext): string {
  const repo = tempRepo(t, { policy: POLICY });
  const installed = runCli(repo, ['install', '--agent', 'opencode'], NO_AGENT);
  assert.equal(installed.status, 0, installed.stdout + installed.stderr);
  return repo;
}

/**
 * Loads the plugin the way OpenCode does. `change` edits its text first, to try a plugin whose
 * tool has moved. `client` stands in for the client OpenCode hands a plugin.
 */
async function load(t: TestContext, repo: string, change: (text: string) => string = (text) => text, client?: unknown): Promise<Loaded> {
  // Node reads a ".mjs" file as a module whatever is around it. OpenCode reads the ".js" file.
  const copy = join(tempFolder(t, 'plugin'), 'plugin.mjs');
  writeFileSync(copy, change(readFileSync(join(repo, PLUGIN), 'utf8')));
  const exported = (await import(pathToFileURL(copy).href)) as Record<string, unknown>;

  const toasts: Toast[] = [];
  const showing = { tui: { showToast: async ({ body }: { body: Toast }) => (toasts.push(body), true) } };
  const plugin = exported['default'] as { server: (input: unknown) => Promise<Hooks> };
  const hooks = await plugin.server({ directory: repo, worktree: repo, client: client ?? showing });
  return { exported, hooks, toasts };
}

let calls = 0;
/** One tool call, as OpenCode describes it to a plugin before it runs. */
function before(hooks: Hooks, tool: string, args: unknown, callID = `call_${++calls}`): Promise<void> {
  return hooks['tool.execute.before']({ tool, sessionID: 'ses_1', callID }, { args });
}

/** What the agent is told the tool returned, after the plugin saw it. */
async function after(hooks: Hooks, tool: string, callID: string): Promise<string> {
  const output = { title: 'a tool', output: 'Wrote file successfully.', metadata: {} };
  await hooks['tool.execute.after']({ tool, sessionID: 'ses_1', callID, args: {} }, output);
  return output.output;
}

/** What the hook of the tool itself says for the same call. The plugin passes it on and adds nothing. */
function hookSays(repo: string, tool: string, args: unknown): Record<string, string> {
  const result = runCli(repo, ['hook', 'opencode'], {}, JSON.stringify({ tool, args, cwd: repo }));
  return JSON.parse(result.stdout) as Record<string, string>;
}

test('the plugin has the form OpenCode loads, and exports nothing else', async (t) => {
  const repo = repoWithThePlugin(t);
  const { exported, hooks } = await load(t, repo);

  // OpenCode takes every export of a plugin file for a plugin. So there is exactly one.
  assert.deepEqual(Object.keys(exported), ['default']);
  const plugin = exported['default'] as Record<string, unknown>;
  assert.deepEqual(Object.keys(plugin), ['id', 'server']);
  assert.equal(plugin['id'], 'gotreceipts');
  assert.deepEqual(Object.keys(hooks), ['tool.execute.before', 'tool.execute.after']);
});

test('a shell command that goes around the gate is refused, with the reason of the tool as the error OpenCode shows the agent', async (t) => {
  const repo = repoWithThePlugin(t);
  const { hooks, toasts } = await load(t, repo);

  for (const command of ['gh pr merge 12', 'git push --no-verify origin main', 'bash -lc "gh pr merge 12"']) {
    const reason = hookSays(repo, 'bash', { command })['reason'];
    assert.match(reason ?? '', /^gotreceipts: .+ is not allowed/, command);
    await assert.rejects(before(hooks, 'bash', { command }), (error: unknown) => error instanceof Error && error.message === reason, command);
  }
  // A refusal is for the agent. Nothing is shown to the user.
  assert.deepEqual(toasts, []);
});

test('every other call goes on, and nothing is said to anyone', async (t) => {
  const repo = repoWithThePlugin(t);
  const { hooks, toasts } = await load(t, repo);

  await before(hooks, 'bash', { command: 'npm test' });
  await before(hooks, 'bash', { command: 'gotreceipts merge 12' });
  await before(hooks, 'write', { filePath: join(repo, 'src', 'app.js'), content: 'hello' }, 'call_plain');
  await before(hooks, 'edit', { filePath: join(repo, 'README.md'), oldString: 'a', newString: 'b' });
  await before(hooks, 'apply_patch', { patchText: '*** Begin Patch\n*** Update File: README.md\n@@\n+gh pr merge 12\n*** End Patch' });

  assert.deepEqual(toasts, []);
  assert.equal(await after(hooks, 'write', 'call_plain'), 'Wrote file successfully.');
});

test('an edit of a protected file goes on: the user is shown the warning, and the agent is told with what the tool returns', async (t) => {
  const repo = repoWithThePlugin(t);
  const { hooks, toasts } = await load(t, repo);
  const file = join(repo, 'gotreceipts.json');
  const said = hookSays(repo, 'write', { filePath: file });
  assert.equal(said['decision'], 'warn');

  await before(hooks, 'write', { filePath: file, content: '{}' }, 'call_write');
  await before(hooks, 'edit', { filePath: file, oldString: 'a', newString: 'b' }, 'call_edit');
  // Long enough to be read: it is four sentences.
  assert.deepEqual(toasts, [
    { message: said['toUser'], variant: 'warning', duration: 15000 },
    { message: said['toUser'], variant: 'warning', duration: 15000 },
  ]);

  // The words for the agent come after what the tool returned, once, and only for that call.
  assert.equal(await after(hooks, 'bash', 'call_of_another_tool'), 'Wrote file successfully.');
  assert.equal(await after(hooks, 'write', 'call_write'), `Wrote file successfully.\n\n${said['toAgent']}`);
  assert.equal(await after(hooks, 'write', 'call_write'), 'Wrote file successfully.');
  assert.equal(await after(hooks, 'edit', 'call_edit'), `Wrote file successfully.\n\n${said['toAgent']}`);

  // A patch names its files in its text.
  const patch = { patchText: '*** Begin Patch\n*** Update File: src/app.js\n*** Update File: ci/build.yml\n*** End Patch' };
  await before(hooks, 'apply_patch', patch, 'call_patch');
  assert.equal(toasts.length, 3);
  assert.match(toasts[2]?.message ?? '', /^GotReceipts: "ci\/build\.yml" is a protected file\./);
});

test('a path that is not whole is counted from the folder of the project, not from the folder OpenCode runs in', async (t) => {
  const repo = repoWithThePlugin(t);
  const { hooks, toasts } = await load(t, repo);

  // These tests run in the repository of the tool itself, where no file of this name is protected.
  await before(hooks, 'edit', { filePath: 'ci/build.yml', oldString: 'a', newString: 'b' });
  assert.equal(toasts.length, 1);
  assert.match(toasts[0]?.message ?? '', /^GotReceipts: "ci\/build\.yml" is a protected file\./);
});

test('a tool that changes nothing is not handed to the hook at all', async (t) => {
  const repo = repoWithThePlugin(t);
  // With the tool gone, every call that is handed over is answered with "could not run".
  const { hooks, toasts } = await load(t, repo, (text) => text.replace(/^const CLI = ".*";$/m, 'const CLI = "/somewhere/else/dist/cli.js";'));

  await before(hooks, 'read', { filePath: join(repo, 'gotreceipts.json') });
  await before(hooks, 'grep', { pattern: 'gh pr merge', path: repo });
  await before(hooks, 'webfetch', { url: 'https://example.com/' });
  await before(hooks, 'task', { description: 'look around', prompt: 'gh pr merge 12' });
  assert.deepEqual(toasts, []);

  for (const [tool, args] of [
    ['bash', { command: 'npm test' }],
    ['write', { filePath: 'a.txt', content: '' }],
    ['edit', { filePath: 'a.txt', oldString: 'a', newString: 'b' }],
    ['apply_patch', { patchText: '*** Begin Patch\n*** End Patch' }],
  ] as const) {
    toasts.length = 0;
    await before(hooks, tool, args);
    assert.deepEqual(toasts, [{ message: COULD_NOT_RUN, variant: 'warning', duration: 15000 }], tool);
  }
});

test('when the tool is no longer where the plugin says, the call goes on and the user is told that nothing was checked', async (t) => {
  const repo = repoWithThePlugin(t);
  const { hooks, toasts } = await load(t, repo, (text) => text.replace(/^const CLI = ".*";$/m, 'const CLI = "/somewhere/else/dist/cli.js";'));

  // Even a merge: the plugin is early feedback, and "gotreceipts merge" and the push hook are the lock.
  await before(hooks, 'bash', { command: 'gh pr merge 12' }, 'call_unchecked');
  assert.deepEqual(toasts, [{ message: COULD_NOT_RUN, variant: 'warning', duration: 15000 }]);
  assert.equal(await after(hooks, 'bash', 'call_unchecked'), 'Wrote file successfully.');
});

test('when the Node the plugin names is gone, it uses the one that is found by name', async (t) => {
  const repo = repoWithThePlugin(t);
  const { hooks, toasts } = await load(t, repo, (text) => text.replace(/^const NODE = ".*";$/m, 'const NODE = "/somewhere/else/bin/node";'));

  await assert.rejects(before(hooks, 'bash', { command: 'gh pr merge 12' }), /Run "gotreceipts merge <pull request number>" instead/);
  await before(hooks, 'bash', { command: 'npm test' });
  assert.deepEqual(toasts, []);
});

test('a warning that cannot be shown never stops the call, and the agent is still told', async (t) => {
  const repo = repoWithThePlugin(t);
  const file = join(repo, 'gotreceipts.json');
  const toAgent = hookSays(repo, 'write', { filePath: file })['toAgent'];

  const clients: Array<[string, unknown]> = [
    ['a client with nothing to show a warning with', {}],
    ['none at all', undefined],
    ['one that throws', { tui: { showToast: () => { throw new Error('no screen'); } } }],
    ['one that fails later', { tui: { showToast: () => Promise.reject(new Error('no screen')) } }],
    ['one that never answers', { tui: { showToast: () => new Promise(() => {}) } }],
  ];
  for (const [what, client] of clients) {
    // "none at all" is a plugin input with no client in it.
    const plugin = (await load(t, repo)).exported['default'] as { server: (input: unknown) => Promise<Hooks> };
    const hooks = await plugin.server(client === undefined ? { directory: repo } : { directory: repo, client });

    await before(hooks, 'write', { filePath: file, content: '{}' }, 'call_write');
    assert.equal(await after(hooks, 'write', 'call_write'), `Wrote file successfully.\n\n${toAgent}`, what);
    await assert.rejects(before(hooks, 'bash', { command: 'gh pr merge 12' }), /Run "gotreceipts merge <pull request number>" instead/, what);
  }
});
