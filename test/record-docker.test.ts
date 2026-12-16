// Tests for what a record says about a Docker image: which image the checks ran in, and for
// each check that it ran there. A record without these is read exactly as before.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseRecord, type GateRecord } from '../src/record/record.ts';

const IMAGE = { id: `sha256:${'d'.repeat(64)}`, file: 'Dockerfile' };

/** A complete, valid record of a run in an image. Tests copy it and break one thing. */
function recordWithImage(): Record<string, any> {
  const record: GateRecord = {
    schema: 1,
    tool: { name: 'gotreceipts', version: '0.5.0' },
    commit: 'a'.repeat(40),
    tree: 'b'.repeat(40),
    branch: 'feature/thing',
    level: 'G0',
    policyId: `sha256:${'c'.repeat(64)}`,
    result: 'pass',
    reason: 'all 2 checks passed',
    startedAt: '2026-01-31T12:00:00.000Z',
    finishedAt: '2026-01-31T12:00:05.000Z',
    checks: [
      { name: 'on-the-machine', command: 'git --version', status: 'pass', exitCode: 0, timedOut: false, durationMs: 100, reason: 'exit code 0' },
      { name: 'tests', command: 'npm test', where: 'image', status: 'pass', exitCode: 0, timedOut: false, durationMs: 4000, reason: 'exit code 0' },
    ],
    platform: { os: 'linux', arch: 'x64', node: 'v24.0.0' },
    image: IMAGE,
  };
  return structuredClone(record) as Record<string, any>;
}

function errorOf(raw: unknown): string {
  const result = parseRecord(JSON.stringify(raw));
  assert.equal(result.ok, false, 'the record was accepted but should have been refused');
  return result.ok ? '' : result.error;
}

test('a record of a run in an image is read back unchanged', () => {
  const raw = recordWithImage();
  const result = parseRecord(JSON.stringify(raw));
  assert.ok(result.ok, result.ok ? '' : result.error);
  assert.deepEqual(result.record, raw);
  assert.deepEqual(result.record.image, IMAGE);
  assert.deepEqual(
    result.record.checks.map((check) => check.where),
    [undefined, 'image'],
  );
});

test('the image of a record is what Docker calls it and the file that built it, or the record is not one', () => {
  for (const image of [true, 'sha256:abc', {}, { id: IMAGE.id }, { file: 'Dockerfile' }, { id: 'latest', file: 'Dockerfile' }, { id: IMAGE.id, file: '' }, { id: IMAGE.id.toUpperCase(), file: 'Dockerfile' }]) {
    const raw = recordWithImage();
    raw['image'] = image;
    assert.match(errorOf(raw), /the field "image" is missing or malformed/, JSON.stringify(image));
  }
});

test('where a check ran is "image" or not written, and nothing else', () => {
  for (const where of ['machine', 'container', true, null]) {
    const raw = recordWithImage();
    raw['checks'][1].where = where;
    assert.match(errorOf(raw), /the field "checks" is missing or malformed/, JSON.stringify(where));
  }
});

test('a record whose check ran in an image has to name the image', () => {
  const raw = recordWithImage();
  delete raw['image'];
  assert.match(errorOf(raw), /a check in it says that it ran in an image, and it names no image/);
});

test('a record can name an image although no check ran in it: the build was good and the first check never started', () => {
  const raw = recordWithImage();
  raw['result'] = 'fail';
  raw['reason'] = 'the check "tests" failed: the image was built from another commit';
  raw['checks'] = [raw['checks'][0]];
  assert.ok(parseRecord(JSON.stringify(raw)).ok);
});
