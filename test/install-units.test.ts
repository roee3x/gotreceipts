// The text of the hook file, and the small questions asked about it.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import { cliOfCommandLine, hookCommandLine, isHookCommandLine } from '../src/install/agent.ts';
import { cliOfHook, hookScript, isManagedHook, keptName, looksTemporary } from '../src/install/hook-script.ts';
import { callsTheTool, sharedHookFile } from '../src/install/hooks.ts';

const LAUNCHER = { node: '/usr/bin/node', cli: '/opt/tool/dist/cli.js' };

test('the hook file says it was written by this tool, and a file of another origin does not', () => {
  assert.equal(isManagedHook(hookScript('pre-push', LAUNCHER)), true);
  assert.equal(isManagedHook('#!/bin/sh\nnpm test\n'), false);
  assert.equal(isManagedHook(''), false);
});

test('the hook file is a shell script with plain line endings', () => {
  const script = hookScript('pre-push', LAUNCHER);
  assert.ok(script.startsWith('#!/bin/sh\n'));
  assert.equal(script.includes('\r'), false);
  assert.ok(script.endsWith('\n'));
});

test('the hook calls the tool with the name of the hook, and hands git\'s arguments on', () => {
  const script = hookScript('pre-push', LAUNCHER);
  assert.match(script, /"\$node" "\$cli" hook pre-push "\$@"\n$/);
});

test('an older hook is kept under a second name, and the hook file runs it first', () => {
  assert.equal(keptName('pre-push'), 'pre-push.local');
  const script = hookScript('pre-push', LAUNCHER);
  const older = script.indexOf('pre-push.local" "$@"');
  const own = script.indexOf('hook pre-push "$@"');
  assert.ok(older !== -1 && own !== -1 && older < own);
});

test('the place of the tool can be read back from the hook file', () => {
  assert.equal(cliOfHook(hookScript('pre-push', LAUNCHER)), '/opt/tool/dist/cli.js');
  assert.equal(cliOfHook('#!/bin/sh\nnpm test\n'), undefined);
});

test('a Windows path is written with forward slashes, which the shell understands', () => {
  const script = hookScript('pre-push', { node: 'C:\\Program Files\\nodejs\\node.exe', cli: 'C:\\Tools\\got receipts\\dist\\cli.js' });
  assert.match(script, /^node='C:\/Program Files\/nodejs\/node\.exe'$/m);
  assert.equal(cliOfHook(script), 'C:/Tools/got receipts/dist/cli.js');
});

test('a path with a quote in it survives being written and read back', () => {
  const script = hookScript('pre-push', { node: '/usr/bin/node', cli: "/home/o'neil/tool/cli.js" });
  assert.equal(cliOfHook(script), "/home/o'neil/tool/cli.js");
});

// --- a hook in a folder that is shared through git ---

test('a shared hook calls the tool when one of its lines runs "gotreceipts hook pre-push"', () => {
  for (const text of [
    'gotreceipts hook pre-push "$@"',
    '#!/bin/sh\nnpm test\n  npx gotreceipts hook pre-push "$@"\n',
    'pnpm exec gotreceipts hook pre-push "$@" || exit 1',
    'node_modules/.bin/gotreceipts hook pre-push "$@"\r\n',
    'exec gotreceipts   hook   pre-push "$@"',
  ]) {
    assert.equal(callsTheTool(text, 'pre-push'), true, text);
  }
});

test('a line that is commented out, another hook, or another command is no call of the tool', () => {
  for (const text of [
    '',
    '#!/bin/sh\nnpm test\n',
    '# gotreceipts hook pre-push "$@"',
    '   #gotreceipts hook pre-push',
    'gotreceipts hook pre-commit "$@"',
    'gotreceipts hook pre-pushed',
    'gotreceipts doctor',
    'hook pre-push',
  ]) {
    assert.equal(callsTheTool(text, 'pre-push'), false, text);
  }
});

test('the shared hook a person edits is in the folder git reads, or one folder up with the layout of husky', () => {
  assert.equal(sharedHookFile(join('project', '.githooks'), 'pre-push'), join('project', '.githooks', 'pre-push'));
  // husky points git at ".husky/_", a folder of files it makes itself.
  assert.equal(sharedHookFile(join('project', '.husky', '_'), 'pre-push'), join('project', '.husky', 'pre-push'));
});

// --- the line an agent runs for its hook ---

test('the line an agent runs names the place of the tool and the hook, and both can be read back', () => {
  const line = hookCommandLine({ node: 'C:\\Program Files\\nodejs\\node.exe', cli: 'C:\\Tools\\got receipts\\dist\\cli.js' }, 'claude-code');
  assert.equal(line, 'node "C:/Tools/got receipts/dist/cli.js" hook claude-code');
  assert.equal(isHookCommandLine(line, 'claude-code'), true);
  assert.equal(cliOfCommandLine(line ?? '', 'claude-code'), 'C:/Tools/got receipts/dist/cli.js');
});

test('a line of another program, or for another hook, is not taken for one of this tool', () => {
  assert.equal(isHookCommandLine('node "/opt/tool/dist/cli.js" hook claude-code  ', 'claude-code'), true);
  assert.equal(isHookCommandLine('node "/opt/tool/dist/cli.js" hook other-agent', 'claude-code'), false);
  assert.equal(isHookCommandLine('npm test', 'claude-code'), false);
  assert.equal(isHookCommandLine(undefined, 'claude-code'), false);
  assert.equal(isHookCommandLine(7, 'claude-code'), false);
  // Written by hand in another form: it is ours by its ending, and its place cannot be read.
  assert.equal(isHookCommandLine('gotreceipts hook claude-code', 'claude-code'), true);
  assert.equal(cliOfCommandLine('gotreceipts hook claude-code', 'claude-code'), undefined);
});

test('a place of the tool that would break out of its quotes gives no line at all', () => {
  assert.equal(hookCommandLine({ node: '/usr/bin/node', cli: '/home/a"b/cli.js' }, 'claude-code'), undefined);
  assert.equal(hookCommandLine({ node: '/usr/bin/node', cli: '/home/$HOME/cli.js' }, 'claude-code'), undefined);
});

test('a tool that runs from the folder npx downloads into is recognised as temporary', () => {
  assert.equal(looksTemporary('C:\\Users\\someone\\AppData\\Local\\npm-cache\\_npx\\1a2b3c\\node_modules\\gotreceipts\\dist\\cli.js'), true);
  assert.equal(looksTemporary('/home/someone/.npm/_npx/1a2b3c/node_modules/gotreceipts/dist/cli.js'), true);
  assert.equal(looksTemporary('/home/someone/project/node_modules/gotreceipts/dist/cli.js'), false);
  assert.equal(looksTemporary('C:\\Tools\\gotreceipts\\dist\\cli.js'), false);
});
