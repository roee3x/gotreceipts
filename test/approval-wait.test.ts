// The waiting of "approve --pr": a run on GitHub that is still going when the approval is
// sent cannot be started again before it ends. So the command waits for it.
//
// The waiting is tried here with a clock that is made up: no test waits for real.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { LOOK_EVERY_MS, stoppableByCtrlC, waitForRuns, type Waiting } from '../src/approval/github-checks.ts';
import type { Answer, ChecksRun } from '../src/merge/github.ts';

/** One run as GitHub lists it. A higher number is a newer run. */
function run(id: number, status: string, conclusion = '', workflow = 11): ChecksRun {
  return { id, status, conclusion, workflow, event: 'pull_request', createdAt: `2026-01-31T10:${String(id % 60).padStart(2, '0')}:00Z` };
}

const listed = (...runs: ChecksRun[]): Answer<ChecksRun[]> => ({ ok: true, value: runs });
const notListed = (error: string): Answer<ChecksRun[]> => ({ ok: false, error });

interface World {
  readonly waiting: Waiting;
  /** How long each pause was asked to be. */
  readonly pauses: number[];
  /** How often GitHub was asked. */
  looks(): number;
  /** From now on, the person has stopped the waiting. */
  stop(): void;
}

/** A clock that only moves when the waiting pauses, and a GitHub that gives these answers, the last one for ever. */
function world(...answers: Answer<ChecksRun[]>[]): World {
  let now = 1_000_000;
  let looks = 0;
  let stopped = false;
  const pauses: number[] = [];
  return {
    waiting: {
      look: () => {
        looks += 1;
        return answers[Math.min(looks, answers.length) - 1] as Answer<ChecksRun[]>;
      },
      pause: async (ms) => {
        pauses.push(ms);
        now += ms;
      },
      now: () => now,
      stopped: () => stopped,
    },
    pauses,
    looks: () => looks,
    stop: () => {
      stopped = true;
    },
  };
}

const MINUTE = 60_000;

test('it looks again every quarter of a minute, until the run it waits for is over', async () => {
  const w = world(listed(run(501, 'in_progress')), listed(run(501, 'in_progress')), listed(run(501, 'completed', 'failure')));

  const waited = await waitForRuns([501], 30 * MINUTE, w.waiting);
  assert.deepEqual(waited, { kind: 'ended', runs: [run(501, 'completed', 'failure')] });
  assert.equal(LOOK_EVERY_MS, 15_000);
  assert.deepEqual(w.pauses, [15_000, 15_000, 15_000]);
  assert.equal(w.looks(), 3);
});

test('the waiting has an end: at the limit it looks one last time, and says how many runs are still going', async () => {
  const w = world(listed(run(501, 'in_progress'), run(502, 'queued', '', 12)));

  const waited = await waitForRuns([501, 502], 40_000, w.waiting);
  assert.deepEqual(waited, { kind: 'still-going', going: 2, ended: [] });
  // The last pause is only as long as the time that is left.
  assert.deepEqual(w.pauses, [15_000, 15_000, 10_000]);
  assert.equal(w.looks(), 3);
});

test('at the limit, a run that did end is handed back with the count of the ones that did not', async () => {
  const w = world(listed(run(501, 'completed', 'failure'), run(502, 'in_progress', '', 12)));

  const waited = await waitForRuns([501, 502], 10_000, w.waiting);
  assert.deepEqual(waited, { kind: 'still-going', going: 1, ended: [run(501, 'completed', 'failure')] });
});

test('a limit shorter than one pause is one short pause and one look', async () => {
  const w = world(listed(run(501, 'completed', 'success')));

  const waited = await waitForRuns([501], 2_000, w.waiting);
  assert.deepEqual(waited, { kind: 'ended', runs: [run(501, 'completed', 'success')] });
  assert.deepEqual(w.pauses, [2_000]);
});

test('when the person stops the waiting, it ends at once and GitHub is not asked again', async () => {
  const w = world(listed(run(501, 'in_progress')));
  w.stop();

  const waited = await waitForRuns([501], 30 * MINUTE, w.waiting);
  assert.deepEqual(waited, { kind: 'stopped' });
  assert.equal(w.pauses.length, 1);
  assert.equal(w.looks(), 0);
});

test('one answer that GitHub does not give is not the end of the waiting', async () => {
  const w = world(notListed('HTTP 502: bad gateway'), listed(run(501, 'completed', 'failure')));

  const waited = await waitForRuns([501], 30 * MINUTE, w.waiting);
  assert.deepEqual(waited, { kind: 'ended', runs: [run(501, 'completed', 'failure')] });
  assert.equal(w.looks(), 2);
});

test('when GitHub still does not answer at the limit, the reason is given', async () => {
  const w = world(notListed('HTTP 503: the service is not available'));

  const waited = await waitForRuns([501], 20_000, w.waiting);
  assert.deepEqual(waited, { kind: 'not-listed', error: 'HTTP 503: the service is not available' });
  assert.deepEqual(w.pauses, [15_000, 5_000]);
});

test('only the runs it was asked to wait for hold it: a run that was started again meanwhile does not', async () => {
  // 501 was still going. 503 failed and was started again just before, so it is going now.
  const w = world(listed(run(501, 'completed', 'success'), run(503, 'queued', '', 12)));

  const waited = await waitForRuns([501], 30 * MINUTE, w.waiting);
  assert.deepEqual(waited, { kind: 'ended', runs: [run(501, 'completed', 'success')] });
  assert.equal(w.looks(), 1);
});

// --- Ctrl+C ---
//
// Node hands Ctrl+C to a program as the signal "SIGINT". The tests below hand that signal to
// this very process the way Node does, so they run the same on every system.

test('Ctrl+C ends a pause at once, and every pause after it is over before it starts', async () => {
  const before = process.listenerCount('SIGINT');
  const byCtrlC = stoppableByCtrlC();
  try {
    assert.equal(byCtrlC.stopped(), false);

    const started = Date.now();
    const pause = byCtrlC.pause(60_000);
    process.emit('SIGINT', 'SIGINT');
    await pause;
    await byCtrlC.pause(60_000);

    assert.equal(byCtrlC.stopped(), true);
    assert.ok(Date.now() - started < 5_000, 'the pauses were not ended');
  } finally {
    byCtrlC.done();
  }
  assert.equal(process.listenerCount('SIGINT'), before);
});

test('a pause that nobody stops lasts as long as it was asked to, and after the waiting Ctrl+C is no longer caught', async () => {
  const before = process.listenerCount('SIGINT');
  const byCtrlC = stoppableByCtrlC();
  assert.equal(process.listenerCount('SIGINT'), before + 1);

  const started = Date.now();
  await byCtrlC.pause(120);
  // A timer may fire a few milliseconds early.
  assert.ok(Date.now() - started >= 100);
  assert.equal(byCtrlC.stopped(), false);

  byCtrlC.done();
  assert.equal(process.listenerCount('SIGINT'), before);
});

test('a run that a newer run of the same kind took the place of is no longer waited for', async () => {
  // 504 is newer than 501 and of the same kind. GitHub shows the result of 504, so 501 decides nothing.
  const w = world(listed(run(501, 'in_progress'), run(504, 'in_progress')));

  const waited = await waitForRuns([501], 30 * MINUTE, w.waiting);
  assert.deepEqual(waited, { kind: 'ended', runs: [] });
});
