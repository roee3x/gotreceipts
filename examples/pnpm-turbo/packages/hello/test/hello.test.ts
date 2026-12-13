import assert from 'node:assert/strict';
import { test } from 'node:test';

import { lines } from '../src/hello.ts';

test('every name gets a line', () => {
  assert.deepEqual(lines(['Ada', 'Grace']), ['Hello, Ada.', 'Hello, Grace.']);
});

test('no name gets one line for everybody', () => {
  assert.deepEqual(lines([]), ['Hello, everybody.']);
});
