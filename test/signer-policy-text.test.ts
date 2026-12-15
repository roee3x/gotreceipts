// How a signer is written into the text of a policy file.
//
// The policy file is protected, and a person signs for a change to it. So the change has to be
// the signer and nothing else: no line of the file is laid out again, no setting moves.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { readStacks, stacksFolder } from '../src/init/stacks.ts';
import { parsePolicy } from '../src/policy/parse.ts';
import { withSigner } from '../src/signer/policy-text.ts';

const OWNER = { name: 'owner', key: `ssh-ed25519 ${'A'.repeat(68)}` };
const SECOND = { name: 'second', key: `ssh-ed25519 ${'B'.repeat(68)}` };

/** A signer as one line of a policy file. */
function line(signer: { name: string; key: string }): string {
  return `{ "name": "${signer.name}", "key": "${signer.key}" }`;
}

/** The section a policy gets with its first signer, and the comma in front of it. */
const FIRST_SECTION = `,\n  "approval": {\n    "signers": [\n      ${line(OWNER)}\n    ]\n  }`;

/** A small policy that lists nobody. One command of it holds the characters a careless reader of JSON trips over. */
const NO_SIGNER = [
  '{',
  '  "schema": 1,',
  '  "levels": [',
  '    {',
  '      "name": "G0",',
  '      "checks": [{ "name": "tests", "run": "node -e \\"console.log(\'] } , [ {\')\\"" }]',
  '    }',
  '  ],',
  '  "tiers": [{ "branch": "*", "level": "G0" }],',
  '  "protected": ["ci"]',
  '}',
  '',
].join('\n');

/** The same policy with one signer, laid out as the tool writes it. */
const ONE_SIGNER = NO_SIGNER.replace('  "protected": ["ci"]', `  "protected": ["ci"]${FIRST_SECTION}`);

/** The signers a policy text lists, read the way every door reads it. */
function signersOf(text: string): readonly { name: string; key: string }[] {
  const parsed = parsePolicy(text);
  assert.ok(parsed.ok, parsed.ok ? '' : parsed.errors.join('\n'));
  return parsed.policy.approval?.signers ?? [];
}

test('the first signer becomes a section "approval" at the end of the file, and no other character changes', () => {
  const written = withSigner(NO_SIGNER, OWNER);

  assert.equal(written, ONE_SIGNER);
  assert.deepEqual(signersOf(written ?? ''), [OWNER]);
});

test('the policy of every stack that ships takes a first signer, and stays the policy of that stack', () => {
  const read = readStacks(stacksFolder());
  assert.ok(read.ok);
  assert.ok(read.stacks.length >= 4);

  for (const stack of read.stacks) {
    const written = withSigner(stack.policyText, OWNER) ?? '';
    assert.deepEqual(signersOf(written), [OWNER], stack.name);
    // Take the section out again, and the file is the one that ships, letter for letter.
    assert.equal(written.replace(FIRST_SECTION, ''), stack.policyText, stack.name);
  }
});

test('a later signer gets a line of its own after the last one, and the rest of the file stays as it is', () => {
  const written = withSigner(ONE_SIGNER, SECOND);

  assert.equal(written, ONE_SIGNER.replace(line(OWNER), `${line(OWNER)},\n      ${line(SECOND)}`));
  assert.deepEqual(signersOf(written ?? ''), [OWNER, SECOND]);
});

test('settings that stand after the signers are kept where they are', () => {
  // The layout of a policy that was written by hand: the section is not the last one, and it holds a second setting.
  const byHand = NO_SIGNER.replace(
    '  "protected": ["ci"]',
    `  "approval": {\n    "signers": [\n      ${line(OWNER)}\n    ],\n    "maxAgeHours": 12\n  },\n  "protected": ["ci"]`,
  );
  const written = withSigner(byHand, SECOND) ?? '';

  assert.equal(written, byHand.replace(line(OWNER), `${line(OWNER)},\n      ${line(SECOND)}`));
  const parsed = parsePolicy(written);
  assert.ok(parsed.ok);
  assert.equal(parsed.policy.approval?.maxAgeHours, 12);
});

test('signers that stand on one line stay on one line', () => {
  const oneLine = NO_SIGNER.replace('  "protected": ["ci"]', `  "protected": ["ci"],\n  "approval": { "signers": [${line(OWNER)}] }`);
  const written = withSigner(oneLine, SECOND);

  assert.equal(written, oneLine.replace(line(OWNER), `${line(OWNER)}, ${line(SECOND)}`));
  assert.deepEqual(signersOf(written ?? ''), [OWNER, SECOND]);
});

test('a file with the line endings of Windows keeps them', () => {
  const windows = NO_SIGNER.replaceAll('\n', '\r\n');

  const first = withSigner(windows, OWNER) ?? '';
  assert.equal(first, ONE_SIGNER.replaceAll('\n', '\r\n'));
  const second = withSigner(first, SECOND) ?? '';
  assert.doesNotMatch(second, /[^\r]\n/);
  assert.deepEqual(signersOf(second), [OWNER, SECOND]);
});

test('the name and the key are written as JSON text, so no character in them can break the file', () => {
  const odd = { name: 'a"b\\c', key: OWNER.key };
  const written = withSigner(NO_SIGNER, odd) ?? '';

  const read = JSON.parse(written) as { approval: { signers: { name: string }[] } };
  assert.equal(read.approval.signers[0]?.name, odd.name);
});

test('a text it cannot place a signer in gets none: the answer is "not written", never a guess', () => {
  assert.equal(withSigner('not JSON at all', OWNER), undefined);
  assert.equal(withSigner('[]', OWNER), undefined);
  assert.equal(withSigner('{}', OWNER), undefined);
  // A section "approval" in a shape the policy does not allow.
  assert.equal(withSigner('{ "schema": 1, "approval": 5 }', OWNER), undefined);
  assert.equal(withSigner('{ "schema": 1, "approval": { "signers": "nobody" } }', OWNER), undefined);
  assert.equal(withSigner('{ "schema": 1, "approval": { "signers": [] } }', OWNER), undefined);
  assert.equal(withSigner('{ "schema": 1, "approval": { "maxAgeHours": 12 } }', OWNER), undefined);
});
