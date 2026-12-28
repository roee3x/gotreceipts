// Tests for what an answer about the approval means at a door. They need no repository and no key.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ApprovalDecision } from '../src/approval/judge.ts';
import { approvalAtTheDoor } from '../src/door/judge.ts';

const REASONS = ['every commit that enters "main" needs one'];

test('the door is open for a commit that needs no approval, and for one that has it', () => {
  const open: ApprovalDecision[] = [
    { kind: 'not-needed' },
    { kind: 'not-locked' },
    { kind: 'approved', reasons: REASONS, signer: 'owner', ageHours: 1 },
  ];
  for (const approval of open) assert.deepEqual(approvalAtTheDoor(approval), { is: 'open' }, approval.kind);
});

test('an approval that is missing, or that does not count, is lacking', () => {
  const refused: ApprovalDecision = { kind: 'refused', reasons: REASONS, problem: 'missing', detail: 'there is no approval of this commit for "main"' };
  assert.deepEqual(approvalAtTheDoor(refused), { is: 'lacking' });
});

test('an approval that could not be checked is neither: it is unchecked, with the reason', () => {
  const cannot: ApprovalDecision = { kind: 'cannot-check', reasons: REASONS, reason: 'the program "ssh-keygen" was not found' };
  assert.deepEqual(approvalAtTheDoor(cannot), { is: 'unchecked', reason: 'the program "ssh-keygen" was not found' });
});
