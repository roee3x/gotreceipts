import { newestOfEachKind, runsOfCommit, startFailedJobsAgain, type Answer, type ChecksRun } from '../merge/github.ts';

/**
 * The checks on GitHub, after an approval is on the remote.
 *
 * A check on GitHub that asks for the approval failed as long as the approval was missing,
 * and sending the approval starts nothing there. So the failed runs of the commit are started
 * again, now that the remote holds it. Only the newest run of each kind is looked at: an
 * older one no longer decides anything.
 *
 * GitHub does not start a run again while it is still going. So such a run is waited for,
 * and started again when it ends as failed.
 *
 * Nothing here changes the approval: it is signed, kept and sent before any of this. The
 * lines only say what was done on GitHub, and what is left to do by hand.
 */

/** How a run is started again by hand. */
const BY_HAND = '"Re-run failed jobs", on the page of the pull request';

/** How often GitHub is asked while the command waits. */
export const LOOK_EVERY_MS = 15_000;

/** How long the command waits for a run that is still going, when nothing else is said. */
export const DEFAULT_WAIT_MINUTES = 30;

const isGoing = (run: ChecksRun): boolean => run.status !== 'completed';
const hasFailed = (run: ChecksRun): boolean => run.status === 'completed' && run.conclusion === 'failure';

// --- waiting ---

/** What the waiting needs from the world. The tests hand in a clock and a GitHub of their own. */
export interface Waiting {
  /** Asks GitHub for the runs of the commit, as they are now. */
  readonly look: () => Answer<ChecksRun[]>;
  /** Lets this much time pass. It ends sooner when the person stops the waiting. */
  readonly pause: (ms: number) => Promise<void>;
  readonly now: () => number;
  /** True once the person has stopped the waiting. */
  readonly stopped: () => boolean;
}

export type Waited =
  /** Every run that was waited for is over, or no longer counts. `runs`: the ones that still count, as they ended. */
  | { readonly kind: 'ended'; readonly runs: readonly ChecksRun[] }
  /** The time is up. `going`: how many runs are still going. `ended`: the ones that are over. */
  | { readonly kind: 'still-going'; readonly going: number; readonly ended: readonly ChecksRun[] }
  /** The person stopped the waiting. */
  | { readonly kind: 'stopped' }
  /** The time is up, and GitHub did not say how the runs stand. */
  | { readonly kind: 'not-listed'; readonly error: string };

/**
 * Waits until the runs with these ids are over, for `limitMs` at most.
 *
 * GitHub is asked every quarter of a minute, and one last time when the time is up. A run
 * counts only while it is the newest of its kind: when a newer one took its place, GitHub
 * shows the result of that one, and the old run is no longer waited for.
 */
export async function waitForRuns(ids: readonly number[], limitMs: number, waiting: Waiting): Promise<Waited> {
  const until = waiting.now() + limitMs;
  for (;;) {
    await waiting.pause(Math.min(LOOK_EVERY_MS, Math.max(until - waiting.now(), 0)));
    if (waiting.stopped()) return { kind: 'stopped' };

    const listed = waiting.look();
    const ours = listed.ok ? newestOfEachKind(listed.value).filter((run) => ids.includes(run.id)) : [];
    const going = ours.filter(isGoing);
    if (listed.ok && going.length === 0) return { kind: 'ended', runs: ours };

    // One answer that does not come is not the end of the waiting: GitHub is asked again at
    // the next look. Only when the time is up does it count.
    if (waiting.now() >= until) {
      if (!listed.ok) return { kind: 'not-listed', error: listed.error };
      return { kind: 'still-going', going: going.length, ended: ours.filter((run) => !isGoing(run)) };
    }
  }
}

/** A pause that Ctrl+C ends, and the answer to "was it stopped". `done` takes the Ctrl+C handler away again. */
export type Stoppable = Pick<Waiting, 'pause' | 'stopped'> & { readonly done: () => void };

/**
 * Makes Ctrl+C the way to stop the waiting, and nothing more than that.
 *
 * Without this, Ctrl+C would end the command on the spot: no verdict line, and an exit code
 * that says "failed" for an approval that is signed and sent. Node hands Ctrl+C over as the
 * signal "SIGINT", on Windows too.
 */
export function stoppableByCtrlC(): Stoppable {
  let stopped = false;
  let wake: (() => void) | undefined;
  const onStop = (): void => {
    stopped = true;
    wake?.();
  };
  process.once('SIGINT', onStop);

  return {
    pause: (ms) =>
      new Promise<void>((resolve) => {
        // Stopped while GitHub was being asked: the next pause is over before it starts.
        if (stopped) {
          resolve();
          return;
        }
        const timer = setTimeout(resolve, ms);
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
      }),
    stopped: () => stopped,
    done: () => {
      process.removeListener('SIGINT', onStop);
    },
  };
}

// --- what is said ---

function runsCounted(count: number, kind: '' | 'failed '): string {
  return `${count} ${kind}${count === 1 ? 'run' : 'runs'} of the checks of this commit`;
}

function minutesCounted(minutes: number): string {
  return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
}

/** Asks GitHub to start each of these failed runs again, and says how that went. */
function startAgain(root: string, failed: readonly ChecksRun[]): string[] {
  const lines: string[] = [];
  let started = 0;
  for (const run of failed) {
    const again = startFailedJobsAgain(root, run.id);
    if (again.ok) started += 1;
    else lines.push(`on GitHub: a failed run of the checks could not be started again: ${again.error}`, `    By hand: ${BY_HAND}`);
  }
  if (started > 0) lines.unshift(`on GitHub: ${runsCounted(started, 'failed ')} ${started === 1 ? 'was' : 'were'} started again`);
  return lines;
}

export interface ChecksAgain {
  readonly root: string;
  readonly commit: string;
  /** How long a run that is still going is waited for, in minutes. 0: not at all. */
  readonly waitMinutes: number;
  /** Prints one line. Each line is printed when it is known, so the person sees why the command waits. */
  readonly say: (line: string) => void;
}

/**
 * Starts the failed runs of the checks of `commit` again, and waits for the ones that are
 * still going, to start those again too when they end as failed.
 */
export async function startChecksAgain({ root, commit, waitMinutes, say }: ChecksAgain): Promise<void> {
  const sayAll = (lines: readonly string[]): void => {
    for (const line of lines) say(line);
  };
  const notListed = (error: string): string[] => [
    `on GitHub: the runs of the checks could not be listed: ${error}`,
    `    If a check there waits for this approval: ${BY_HAND}`,
  ];

  const listed = runsOfCommit(root, commit);
  if (!listed.ok) {
    sayAll(notListed(listed.error));
    return;
  }
  const counting = newestOfEachKind(listed.value);
  const going = counting.filter(isGoing);

  // 1. The runs that failed are started again at once.
  const startedNow = startAgain(root, counting.filter(hasFailed));
  sayAll(startedNow);

  if (going.length === 0) {
    if (startedNow.length === 0) {
      // GitHub's list can be behind what its pages show, so the way by hand is named here too.
      sayAll([
        'on GitHub: no failed run of the checks of this commit was found, so nothing was started again',
        `    If a check there still waits for this approval: ${BY_HAND}`,
      ]);
    }
    return;
  }

  // 2. The runs that are still going cannot be started again before they end.
  const one = going.length === 1;
  say(`on GitHub: ${runsCounted(going.length, '')} ${one ? 'is' : 'are'} still going, and cannot be started again before ${one ? 'it ends' : 'they end'}`);
  if (waitMinutes === 0) {
    say(`    If ${one ? 'it' : 'one'} then fails for the lack of this approval: ${BY_HAND}`);
    return;
  }

  // Ctrl+C is caught first, and only then is the waiting announced. The other way round, a
  // Ctrl+C that came between the two would end the command on the spot, with no verdict line,
  // right after the line that says it stops the waiting and nothing else.
  const byCtrlC = stoppableByCtrlC();
  let waited: Waited;
  try {
    say(
      `    Waiting for ${one ? 'it' : 'them'} to end, for ${minutesCounted(waitMinutes)} at most. The approval is signed and sent: Ctrl+C stops the waiting, and nothing else`,
    );
    // The real clock, the real GitHub, and Ctrl+C as the way to stop.
    waited = await waitForRuns(
      going.map((run) => run.id),
      waitMinutes * 60_000,
      { look: () => runsOfCommit(root, commit), pause: byCtrlC.pause, now: () => Date.now(), stopped: byCtrlC.stopped },
    );
  } finally {
    byCtrlC.done();
  }

  // 3. What came of the waiting.
  switch (waited.kind) {
    case 'ended': {
      const failed = waited.runs.filter(hasFailed);
      if (failed.length === 0) {
        say(`on GitHub: ${one ? 'the run ended, and did not fail' : `the ${going.length} runs ended, and none failed`}. Nothing was started again`);
        return;
      }
      say(`on GitHub: ${one ? 'the run' : `the ${going.length} runs`} ended`);
      sayAll(startAgain(root, failed));
      return;
    }
    case 'still-going': {
      // A run that did end in that time, and failed, is started again all the same.
      sayAll(startAgain(root, waited.ended.filter(hasFailed)));
      const oneLeft = waited.going === 1;
      say(`on GitHub: after ${minutesCounted(waitMinutes)}, ${runsCounted(waited.going, '')} ${oneLeft ? 'is' : 'are'} still going. The waiting ends here`);
      say(`    If ${oneLeft ? 'it' : 'one'} then fails for the lack of this approval: ${BY_HAND}`);
      return;
    }
    case 'stopped':
      say('on GitHub: the waiting was stopped');
      say(`    If ${one ? 'the run' : 'a run'} then fails for the lack of this approval: ${BY_HAND}`);
      return;
    case 'not-listed':
      sayAll(notListed(waited.error));
  }
}
