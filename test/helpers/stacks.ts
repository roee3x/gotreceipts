// Helpers for the tests of one stack: the stack as it ships with the tool, and output that was
// recorded from real runs of the tools of that stack on its sample project.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { readStacks, stacksFolder, type Stack } from '../../src/init/stacks.ts';
import { parsePolicy } from '../../src/policy/parse.ts';
import type { Check, Policy } from '../../src/policy/policy.ts';

export interface Shipped {
  readonly stack: Stack;
  /** The policy of the stack, read the way the gate reads a policy file. */
  readonly policy: Policy;
}

/** One of the stacks that ship with the tool. */
export function shipped(name: string): Shipped {
  const read = readStacks(stacksFolder());
  assert.ok(read.ok, read.ok ? '' : read.errors.join('\n'));
  const stack = read.stacks.find((each) => each.name === name);
  assert.ok(stack, `the stack "${name}" ships with the tool`);
  const parsed = parsePolicy(stack.policyText);
  assert.ok(parsed.ok, `stacks/${name}/policy.json is a valid policy`);
  return { stack, policy: parsed.policy };
}

/** Every check of a policy, in the order the gate runs them. */
export function checksOf(policy: Policy): readonly Check[] {
  return policy.levels.flatMap((level) => level.checks);
}

/** One check of a policy, by its name. */
export function checkNamed(policy: Policy, name: string): Check {
  const check = checksOf(policy).find((each) => each.name === name);
  assert.ok(check, `the policy has a check named "${name}"`);
  return check;
}

/**
 * Output that was recorded from a real run. It is kept in test/fixtures/stacks/<stack>/<file>,
 * word for word, so that a test tries a check on what the tool really prints.
 */
export function recorded(stack: string, file: string): string {
  return readFileSync(new URL(`../fixtures/stacks/${stack}/${file}`, import.meta.url), 'utf8');
}
