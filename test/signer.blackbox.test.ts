// Outside-in tests for "gotreceipts signer": the command that lists a signer in the policy
// file, and makes the approval key first when there is none.
//
// Every run here gets a home folder of its own, in a temporary place. The command looks for
// the key in the home folder of the person, and no test may come near a real one.
//
// What cannot be tried here: the making of a key. For that, ssh-keygen asks a person for a
// passphrase at a terminal, and a test has no terminal. What is tried is that the command
// refuses to make one without a terminal, and everything it does with a key that is there.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { parsePolicy } from '../src/policy/parse.ts';
import { gitIn, lastLine, runCli, tempFolder, tempRepo, testKey, writeIn, type RunResult } from './helpers/temp-repo.ts';

/** A policy as "init" leaves it: checks, branches, protected files, and no signer. */
const POLICY = {
  schema: 1,
  levels: [{ name: 'G0', checks: [{ name: 'pass', run: 'node checks/pass.js' }] }],
  tiers: [{ branch: '*', level: 'G0' }],
  protected: ['checks'],
};

interface Scene {
  readonly repo: string;
  /** Where the command looks for the key when no other file is named. */
  readonly defaultKey: string;
  /** Runs "gotreceipts signer" in the repository, with the home folder of this test. */
  signer(...args: string[]): RunResult;
  /** Runs another command of the tool the same way. */
  tool(...args: string[]): RunResult;
  /** The policy file, as text. */
  policyText(): string;
  /** The signers the policy file lists, read the way every door reads it. */
  signers(): readonly { readonly name: string; readonly key: string }[];
}

function scene(t: TestContext, policy: unknown = POLICY): Scene {
  const repo = tempRepo(t, { policy, branch: 'main' });
  const home = tempFolder(t, 'home');
  // Node reads the home folder from HOME on Linux and macOS and from USERPROFILE on Windows.
  const env = { HOME: home, USERPROFILE: home };
  const policyText = (): string => readFileSync(join(repo, 'gotreceipts.json'), 'utf8');
  return {
    repo,
    defaultKey: join(home, '.ssh', 'gotreceipts_approval'),
    signer: (...args) => runCli(repo, ['signer', ...args], env),
    tool: (...args) => runCli(repo, args, env),
    policyText,
    signers: () => {
      const parsed = parsePolicy(policyText());
      assert.ok(parsed.ok, parsed.ok ? '' : parsed.errors.join('\n'));
      return parsed.policy.approval?.signers ?? [];
    },
  };
}

/** A key as a person makes it: with a passphrase. This one is made up, and nothing but this file knows it. */
function keyWithPassphrase(file: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const made = spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', 'a made-up passphrase', '-C', 'gotreceipts', '-f', file], { encoding: 'utf8' });
  assert.equal(made.status, 0, `ssh-keygen could not make a test key: ${made.error?.message ?? made.stderr}`);
}

/** The public half as a policy lists it: the first two words of the ".pub" file. */
function publicHalf(keyFile: string): string {
  return readFileSync(`${keyFile}.pub`, 'utf8').trim().split(/\s+/).slice(0, 2).join(' ');
}

// --- a key that is there ---

test('with a key at the usual place, the command lists its public half under the given name, and touches no key file', (t) => {
  const s = scene(t);
  keyWithPassphrase(s.defaultKey);
  const before = { key: readFileSync(s.defaultKey, 'utf8'), pub: readFileSync(`${s.defaultKey}.pub`, 'utf8') };

  const result = s.signer('owner');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(s.signers(), [{ name: 'owner', key: publicHalf(s.defaultKey) }]);

  assert.match(result.stdout, /^gotreceipts signer: "owner"$/m);
  assert.ok(result.stdout.includes(`  key: ${s.defaultKey} (it was there already, and is not written again)\n`), result.stdout);
  assert.ok(result.stdout.includes(`  public half: ${publicHalf(s.defaultKey)}\n`), result.stdout);
  assert.match(result.stdout, /^ {2}written into gotreceipts\.json, under approval\.signers\. Nothing else in the file changed$/m);
  assert.match(result.stdout, /^VERDICT: LISTED \(signer "owner", in gotreceipts\.json\)$/m);
  // The comment of the ".pub" file is not written: it often holds a user name and the name of a machine.
  assert.doesNotMatch(s.policyText(), /gotreceipts"\s*\}/);
  // A key with a passphrase gets no warning.
  assert.doesNotMatch(result.stdout + result.stderr, /WARNING/);

  assert.equal(readFileSync(s.defaultKey, 'utf8'), before.key);
  assert.equal(readFileSync(`${s.defaultKey}.pub`, 'utf8'), before.pub);
});

test('the change to the policy file is the signer and nothing else, and the policy stays valid', (t) => {
  const s = scene(t);
  keyWithPassphrase(s.defaultKey);
  assert.equal(s.signer('owner').status, 0);

  // What git sees: one file, with lines added and the one comma in front of them.
  assert.equal(gitIn(s.repo, 'status', '--porcelain').stdout.trim(), 'M gotreceipts.json');
  assert.equal(gitIn(s.repo, 'diff', '--numstat').stdout.trim(), '6\t1\tgotreceipts.json');

  const policy = s.tool('policy');
  assert.equal(policy.status, 0, policy.stdout + policy.stderr);
  assert.match(policy.stdout, /^ {2}signers: owner$/m);
});

test('a first signer is told that the change gets in like any other, and what asks for a signature from then on', (t) => {
  const s = scene(t);
  keyWithPassphrase(s.defaultKey);

  const result = s.signer('owner');
  assert.match(result.stdout, /It counts once this change is on the branch a commit wants to enter/);
  assert.match(result.stdout, /It is the first signer\. Nothing asks for a signature yet, so this change gets in like any other/);
  assert.equal(lastLine(result.stdout), 'From then on, a change to a protected file needs a signature: gotreceipts approve');
});

test('a later signer is added after the ones that are there, and is told that a listed signer has to approve the change', (t) => {
  const s = scene(t);
  keyWithPassphrase(s.defaultKey);
  assert.equal(s.signer('owner').status, 0);
  assert.equal(gitIn(s.repo, 'commit', '--quiet', '--all', '-m', 'test: the first signer').status, 0);

  const second = join(tempFolder(t, 'key'), 'second');
  keyWithPassphrase(second);
  const result = s.signer('second', '--key', second);
  assert.equal(result.status, 0, result.stdout + result.stderr);

  assert.deepEqual(s.signers(), [
    { name: 'owner', key: publicHalf(s.defaultKey) },
    { name: 'second', key: publicHalf(second) },
  ]);
  // One line added, and a comma put behind the line before it.
  assert.equal(gitIn(s.repo, 'diff', '--numstat').stdout.trim(), '2\t1\tgotreceipts.json');
  assert.match(result.stdout, /^VERDICT: LISTED \(signer "second", in gotreceipts\.json\)$/m);
  assert.equal(
    lastLine(result.stdout),
    'The policy file is protected, and the policy lists a signer already (owner). So a listed signer has to approve this change: gotreceipts approve',
  );
});

test('a key without a passphrase is listed, with a warning that says what it means and how to give it one', (t) => {
  const s = scene(t);
  const open = testKey(t);

  const result = s.signer('owner', '--key', open.file);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(s.signers(), [{ name: 'owner', key: open.publicKey }]);
  assert.match(
    result.stdout,
    /^ {2}WARNING: this key has no passphrase\. Anything that runs on this machine can sign with it, and that includes a coding agent$/m,
  );
  assert.ok(result.stdout.includes(`  To give it one: ssh-keygen -p -f ${open.file}\n`), result.stdout);
});

// --- no key yet ---

test('without a terminal no key is made: ssh-keygen would make one with no passphrase, and say nothing', (t) => {
  const s = scene(t);
  const before = s.policyText();

  const result = s.signer('owner');
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.ok(result.stderr.includes(`gotreceipts signer: CANNOT RUN: there is no key at ${s.defaultKey}, and making one needs a terminal\n`), result.stderr);
  assert.match(result.stderr, /ssh-keygen asks for a passphrase there\. Without a terminal it makes a key that has none/);
  assert.match(result.stderr, /Run this command in your own terminal\. To list a key that is somewhere else: --key <file>/);
  assert.doesNotMatch(result.stdout, /VERDICT/);

  // Nothing was made, and nothing was written.
  assert.equal(existsSync(s.defaultKey), false);
  assert.equal(existsSync(`${s.defaultKey}.pub`), false);
  assert.equal(s.policyText(), before);
});

test('a key file that was named and is not there is not made: the command says so', (t) => {
  const s = scene(t);
  const missing = join(tempFolder(t, 'key'), 'nowhere');

  const result = s.signer('owner', '--key', missing);
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.ok(result.stderr.includes(`CANNOT RUN: there is no key at ${missing}, and making one needs a terminal\n`), result.stderr);
  assert.equal(existsSync(missing), false);
});

test('a key whose public half is not next to it cannot be listed', (t) => {
  const s = scene(t);
  const key = testKey(t);
  const alone = writeIn(tempFolder(t, 'key'), 'alone', readFileSync(key.file, 'utf8'));
  const before = s.policyText();

  const result = s.signer('owner', '--key', alone);
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.ok(result.stderr.includes(`CANNOT RUN: there is no ${alone}.pub. The public half of a key is the file next to it, with ".pub" at the end\n`), result.stderr);
  assert.equal(s.policyText(), before);
});

test('a ".pub" file that holds no public key is not written into the policy', (t) => {
  const s = scene(t);
  const key = testKey(t);
  const folder = tempFolder(t, 'key');
  const odd = writeIn(folder, 'odd', readFileSync(key.file, 'utf8'));
  writeIn(folder, 'odd.pub', 'these are notes, and no key\n');
  const before = s.policyText();

  const result = s.signer('owner', '--key', odd);
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.ok(result.stderr.includes(`CANNOT RUN: ${odd}.pub does not hold the public half of an SSH key\n`), result.stderr);
  assert.equal(s.policyText(), before);
});

test('no key is made for a name that is listed already: the answer comes before ssh-keygen is started', (t) => {
  const listed = testKey(t);
  const s = scene(t, { ...POLICY, approval: { signers: [{ name: 'owner', key: listed.publicKey }] } });
  const before = s.policyText();

  // There is no key at the usual place. A new one could never be the key "owner" stands for.
  const result = s.signer('owner');
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(
    lastLine(result.stdout),
    `VERDICT: REFUSED (a signer named "owner" is listed already, and there is no key at ${s.defaultKey}. A name stands for one key, so none is made)`,
  );
  assert.equal(existsSync(s.defaultKey), false);
  assert.equal(s.policyText(), before);
});

test('the public half itself, named as the key, is not taken: the command asks for the file without ".pub"', (t) => {
  const s = scene(t);
  const key = testKey(t);

  const result = s.signer('owner', '--key', `${key.file}.pub`);
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stderr, /CANNOT RUN: name the key file itself, the one without "\.pub"/);
});

// --- what is refused ---

test('a signer who is listed already, with the same key, changes nothing and is a pass', (t) => {
  const s = scene(t);
  keyWithPassphrase(s.defaultKey);
  assert.equal(s.signer('owner').status, 0);
  const before = s.policyText();

  const again = s.signer('owner');
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.equal(lastLine(again.stdout), 'VERDICT: LISTED (signer "owner" was in gotreceipts.json already. Nothing was changed)');
  assert.equal(s.policyText(), before);
});

test('a name that is taken by another key is refused, and so is a key that is listed under another name', (t) => {
  const s = scene(t);
  keyWithPassphrase(s.defaultKey);
  assert.equal(s.signer('owner').status, 0);
  const before = s.policyText();

  const other = testKey(t);
  const sameName = s.signer('owner', '--key', other.file);
  assert.equal(sameName.status, 1, sameName.stdout + sameName.stderr);
  assert.equal(lastLine(sameName.stdout), 'VERDICT: REFUSED (a signer named "owner" is listed already, with another key. A name stands for one key)');

  const sameKey = s.signer('somebody');
  assert.equal(sameKey.status, 1, sameKey.stdout + sameKey.stderr);
  assert.equal(lastLine(sameKey.stdout), 'VERDICT: REFUSED (this key is listed already, as "owner")');

  assert.equal(s.policyText(), before);
});

test('a name the policy would not accept is turned down before any key is looked at', (t) => {
  const s = scene(t);

  for (const name of ['two words', 'a/b', '-dash']) {
    const result = s.signer('--', name);
    assert.equal(result.status, 2, `${name}: ${result.stdout}${result.stderr}`);
    assert.match(result.stderr, /CANNOT RUN: the name of a signer is made of letters, digits, - and _, and starts with a letter or a digit/, name);
  }
});

test('one name has to be given, and only one', (t) => {
  const s = scene(t);

  const none = s.signer();
  assert.equal(none.status, 2);
  assert.match(none.stderr, /CANNOT RUN: give the name the signer is listed under, for example: gotreceipts signer owner/);

  const two = s.signer('one', 'two');
  assert.equal(two.status, 2);
  assert.match(two.stderr, /CANNOT RUN: give one name, not several/);
});

// --- the policy file it writes into ---

test('without a policy file there is nothing to list a signer in: the command names "init"', (t) => {
  const repo = tempRepo(t, { branch: 'main' });
  const home = tempFolder(t, 'home');

  const result = runCli(repo, ['signer', 'owner'], { HOME: home, USERPROFILE: home });
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stderr, /CANNOT RUN: there is no gotreceipts\.json at the top of this repository\. "gotreceipts init" writes one/);
});

test('a policy file that is not valid is not written into, and its errors are shown', (t) => {
  const s = scene(t, { ...POLICY, tiers: [{ branch: '*', level: 'G9' }] });
  keyWithPassphrase(s.defaultKey);
  const before = s.policyText();

  const result = s.signer('owner');
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stderr, /CANNOT RUN: gotreceipts\.json: tiers\[0\]\.level/);
  assert.equal(s.policyText(), before);
});

test('outside a git repository the command cannot run', (t) => {
  const folder = tempFolder(t, 'plain');
  const result = runCli(folder, ['signer', 'owner'], { HOME: folder, USERPROFILE: folder });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /CANNOT RUN: this folder is not inside a git repository/);
});

// --- the help, and the hints of the other commands ---

test('the help names the key file by its whole path, and says who the command is for', (t) => {
  const s = scene(t);

  const help = s.signer('--help');
  assert.equal(help.status, 0);
  assert.match(help.stdout, /^Usage: gotreceipts signer <name> \[options\]$/m);
  assert.ok(help.stdout.includes(`Default: ${s.defaultKey}\n`), help.stdout);
  // The help is laid out in lines, so a sentence of it can run over two.
  assert.match(help.stdout, /meant for a person,\s+in their own terminal, and not for a coding agent/);
  assert.match(help.stdout, /This tool\s+never sees what you type there/);
  assert.match(help.stdout, /A key is made only at a terminal/);
  // "~" means the home folder only in some shells.
  assert.doesNotMatch(help.stdout, /~[\\/]\.ssh/);

  const all = s.tool('--help');
  assert.match(all.stdout, /^ {2}signer\s+Make an approval key, and list its public half in the policy\. For a person, not an agent$/m);
});

test('where the tool says that no signer is listed, it names the command that lists one', (t) => {
  const s = scene(t);

  assert.match(s.tool('policy').stdout, /^ {2}To list a signer: gotreceipts signer <name>$/m);
  assert.match(s.tool('doctor').stdout, /to list one: gotreceipts signer <name>/);
  assert.match(s.tool('init', '--help').stdout, /"gotreceipts signer <name>" adds one/);
  assert.match(s.tool('approve', '--help').stdout, /To make a key and list it in the policy, in one step:\n {2}gotreceipts signer <name>\n/);
});
