// What "gotreceipts signer" asks of ssh-keygen: the making of a key, and the question whether
// a key can be used without a passphrase.
//
// The making itself cannot be tried here: ssh-keygen asks a person for the passphrase at a
// terminal. What is held is what the program is given, and above all what it is not given.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';

import { keyMakingArguments, keyMakingCommand, opensWithoutPassphrase } from '../src/approval/ssh.ts';
import { tempFolder, testKey, writeIn } from './helpers/temp-repo.ts';

test('ssh-keygen is given the kind of key, a label and the file, and never a passphrase', () => {
  const given = keyMakingArguments('some folder/key');

  assert.deepEqual(given, ['-t', 'ed25519', '-C', 'gotreceipts', '-f', 'some folder/key']);
  // "-N" and "-P" hand a passphrase over on the command line. Then this tool would have seen it.
  assert.equal(given.includes('-N'), false);
  assert.equal(given.includes('-P'), false);
});

test('the command a person can type is the same, with a path that holds a space in quotes', () => {
  assert.equal(keyMakingCommand('/home/someone/.ssh/key'), 'ssh-keygen -t ed25519 -C gotreceipts -f /home/someone/.ssh/key');
  assert.equal(keyMakingCommand('/home/first last/.ssh/key'), 'ssh-keygen -t ed25519 -C gotreceipts -f "/home/first last/.ssh/key"');
});

test('a key without a passphrase is known as one, and a key with a passphrase is not', (t) => {
  const open = testKey(t);
  assert.equal(opensWithoutPassphrase(open.file), true);

  const locked = join(tempFolder(t, 'key'), 'locked');
  const made = spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', 'a made-up passphrase', '-C', '', '-f', locked], { encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr);
  assert.equal(opensWithoutPassphrase(locked), false);
});

test('a file that is no key, and a file that is not there, are not called a key without a passphrase', (t) => {
  const folder = tempFolder(t, 'key');
  assert.equal(opensWithoutPassphrase(writeIn(folder, 'notes.txt', 'this is no key\n')), false);
  assert.equal(opensWithoutPassphrase(join(folder, 'nowhere')), false);
});
