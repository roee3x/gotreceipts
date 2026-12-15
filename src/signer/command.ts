import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { DEFAULT_KEY, typed } from '../approval/key.ts';
import { makeKey, opensWithoutPassphrase } from '../approval/ssh.ts';
import { EXIT, type ExitCode } from '../exit-codes.ts';
import { repoRoot } from '../git.ts';
import type { Io } from '../main.ts';
import { readOptions } from '../options.ts';
import { isName, isPublicKey, parsePolicy } from '../policy/parse.ts';
import { POLICY_FILE_NAME, type Signer } from '../policy/policy.ts';
import { signerEntry, withSigner } from './policy-text.ts';

export const SIGNER_USAGE = [
  'Usage: gotreceipts signer <name> [options]',
  '',
  `Lists a signer in ${POLICY_FILE_NAME}: a name, and the public half of an approval key. When`,
  'there is no key yet, it is made first. Like "approve", this command is meant for a person,',
  'in their own terminal, and not for a coding agent.',
  '',
  'What it does:',
  '  1. The key. A key file that is there is used as it is, and never written again. When',
  '     there is none, ssh-keygen makes one, and asks you for a passphrase, twice. This tool',
  '     never sees what you type there. Give it one: a key without a passphrase can be used',
  '     by anything that runs on your machine, and that includes a coding agent.',
  '     A key is made only at a terminal. With nobody to ask, ssh-keygen makes a key that',
  '     has no passphrase, and says nothing about it.',
  '  2. The policy. The public half of the key is the file next to it, with ".pub" at the',
  `     end. Its type and its body are written into ${POLICY_FILE_NAME}, under approval.signers,`,
  '     with the name you gave. Nothing else in the file changes.',
  '',
  'Options:',
  `  --key <file>      The key file. Default: ${DEFAULT_KEY}`,
  '  -h, --help        Show this help',
  '',
  'The signer counts once that change is on the branch a commit wants to enter: every door',
  'reads the policy from the target branch. And the policy file is protected. So the first',
  'signer gets in like any other change, and every later one needs the approval of a signer',
  'who is listed already.',
  '',
  'Exit codes: 0 = the signer is listed, 1 = refused, 2 = the command could not run.',
].join('\n');

/** The public half as a policy lists it: the type and the body. The comment at the end often holds a user name and the name of a machine. */
function publicHalf(pubFile: string): string {
  return readFileSync(pubFile, 'utf8').trim().split(/\s+/).slice(0, 2).join(' ');
}

export async function signerCommand(args: readonly string[], io: Io): Promise<ExitCode> {
  const start = readOptions({ command: 'signer', usage: SIGNER_USAGE, values: ['key'], positionals: true }, args, io);
  if (start.done) return start.code;
  const { options, positionals, cannotRun } = start;

  const say = (line: string): void => io.out(`  ${line}`);
  /** "Could not run", with more lines under the reason. */
  const cannotRunWith = (reason: string, more: readonly string[]): ExitCode => {
    const code = cannotRun(reason);
    for (const line of more) io.err(line);
    return code;
  };

  // 1. The name.
  const [name, ...others] = positionals;
  if (name === undefined) return cannotRun('give the name the signer is listed under, for example: gotreceipts signer owner');
  if (others.length > 0) return cannotRun('give one name, not several');
  if (!isName(name)) return cannotRun('the name of a signer is made of letters, digits, - and _, and starts with a letter or a digit');

  // 2. The policy file it is written into. It has to be a valid policy before, and after.
  const root = repoRoot(process.cwd());
  if (root === undefined) return cannotRun('this folder is not inside a git repository');
  const policyFile = join(root, POLICY_FILE_NAME);
  if (!existsSync(policyFile)) {
    return cannotRun(`there is no ${POLICY_FILE_NAME} at the top of this repository. "gotreceipts init" writes one`);
  }
  const policyText = readFileSync(policyFile, 'utf8');
  const parsed = parsePolicy(policyText);
  if (!parsed.ok) return cannotRun(...parsed.errors.map((error) => `${POLICY_FILE_NAME}: ${error}`));
  const listed = parsed.policy.approval?.signers ?? [];

  // 3. The key. One that is there is never written again.
  if (options.key?.toLowerCase().endsWith('.pub') === true) {
    return cannotRun('name the key file itself, the one without ".pub". Its public half is the file next to it, and that is what gets listed');
  }
  const keyFile = options.key ?? DEFAULT_KEY;
  const wasThere = existsSync(keyFile);
  const sameName = listed.find((each) => each.name === name);

  // A key that is made now is a new one, so it can never be the key a listed name stands for.
  // This is said before ssh-keygen is started, and not after a passphrase was typed twice.
  if (!wasThere && sameName !== undefined) {
    io.out(`gotreceipts signer: "${name}"`);
    io.out(`VERDICT: REFUSED (a signer named "${name}" is listed already, and there is no key at ${keyFile}. A name stands for one key, so none is made)`);
    return EXIT.REFUSED;
  }

  if (!wasThere && process.stdin.isTTY !== true) {
    return cannotRunWith(`there is no key at ${keyFile}, and making one needs a terminal`, [
      'ssh-keygen asks for a passphrase there. Without a terminal it makes a key that has none, and says nothing about it.',
      'Run this command in your own terminal. To list a key that is somewhere else: --key <file>',
    ]);
  }

  io.out(`gotreceipts signer: "${name}"`);
  if (!wasThere) {
    say(`there is no key at ${keyFile} yet. ssh-keygen makes one now, and asks you for a passphrase, twice`);
    say('Give it one. A key without a passphrase can be used by anything that runs on this machine, and that includes a coding agent');
    say('This tool does not see what you type');
    io.out('');
    // ssh-keygen does not make the folder. A missing ".ssh" folder is what a first key usually fails on.
    mkdirSync(dirname(keyFile), { recursive: true, mode: 0o700 });
    const made = makeKey(keyFile);
    io.out('');
    if (!made.ok) return cannotRun(made.reason);
  }

  const pubFile = `${keyFile}.pub`;
  if (!existsSync(pubFile)) {
    return cannotRunWith(`there is no ${pubFile}. The public half of a key is the file next to it, with ".pub" at the end`, [
      `To write it again: ssh-keygen -y -f ${typed(keyFile)}, and put the line it prints into that file`,
    ]);
  }
  const signer: Signer = { name, key: publicHalf(pubFile) };
  if (!isPublicKey(signer.key)) {
    return cannotRunWith(`${pubFile} does not hold the public half of an SSH key`, [
      'It is one line: the type of the key and its body, such as "ssh-ed25519 AAAA...", and then a comment.',
      `To write it again: ssh-keygen -y -f ${typed(keyFile)}, and put the line it prints into that file`,
    ]);
  }
  say(`key: ${keyFile} (${wasThere ? 'it was there already, and is not written again' : 'made now'})`);
  say(`public half: ${signer.key}`);

  // 4. Is it listed already? A name stands for one key, and a key for one name.
  const sameKey = listed.find((each) => each.key === signer.key);
  if (sameName !== undefined && sameName.key === signer.key) {
    io.out(`VERDICT: LISTED (signer "${name}" was in ${POLICY_FILE_NAME} already. Nothing was changed)`);
    return EXIT.PASS;
  }
  if (sameName !== undefined) {
    io.out(`VERDICT: REFUSED (a signer named "${name}" is listed already, with another key. A name stands for one key)`);
    return EXIT.REFUSED;
  }
  if (sameKey !== undefined) {
    io.out(`VERDICT: REFUSED (this key is listed already, as "${sameKey.name}")`);
    return EXIT.REFUSED;
  }

  // 5. Write it. The new text is read as a policy first: the file is never left in a state no door could read.
  const written = withSigner(policyText, signer);
  const after = written === undefined ? undefined : parsePolicy(written);
  const isIn = after?.ok === true && (after.policy.approval?.signers ?? []).some((each) => each.name === signer.name && each.key === signer.key);
  if (written === undefined || !isIn) {
    return cannotRunWith(`the signer could not be written into ${POLICY_FILE_NAME} safely, so the file is as it was`, [
      ...(after !== undefined && !after.ok ? after.errors.map((error) => `  ${error}`) : []),
      'To list it by hand, this goes under approval.signers:',
      `  ${signerEntry(signer)}`,
    ]);
  }
  writeFileSync(policyFile, written);
  say(`written into ${POLICY_FILE_NAME}, under approval.signers. Nothing else in the file changed`);

  if (opensWithoutPassphrase(keyFile)) {
    say('WARNING: this key has no passphrase. Anything that runs on this machine can sign with it, and that includes a coding agent');
    say(`To give it one: ssh-keygen -p -f ${typed(keyFile)}`);
  }

  // 6. What is left to do. The signer counts on a branch once the policy on that branch lists it.
  io.out(`VERDICT: LISTED (signer "${name}", in ${POLICY_FILE_NAME})`);
  io.out('It counts once this change is on the branch a commit wants to enter: every door reads the policy from the target branch.');
  if (listed.length === 0) {
    io.out('It is the first signer. Nothing asks for a signature yet, so this change gets in like any other: commit it, run the gate, push.');
    io.out('From then on, a change to a protected file needs a signature: gotreceipts approve');
  } else {
    const names = listed.map((each) => each.name).join(', ');
    io.out(
      `The policy file is protected, and the policy lists ${listed.length === 1 ? 'a signer' : 'signers'} already (${names}). So a listed signer has to approve this change: gotreceipts approve`,
    );
  }
  return EXIT.PASS;
}
