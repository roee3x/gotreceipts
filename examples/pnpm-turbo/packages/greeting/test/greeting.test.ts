import assert from 'node:assert/strict';
import { test } from 'node:test';

import { greeting } from '../src/greeting.ts';

test('a name is greeted', () => {
  assert.equal(greeting('Ada'), 'Hello, Ada.');
});

test('spaces around a name are left out', () => {
  assert.equal(greeting('  Ada  '), 'Hello, Ada.');
});

test('no name greets everybody', () => {
  assert.equal(greeting(''), 'Hello, everybody.');
});
