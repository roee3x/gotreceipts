import { scanTags, type Tag } from './xml.ts';

/**
 * The count of the tests in a result file.
 *
 * Two formats are read: NUnit 3, which Unity writes, and JUnit, which most other test runners
 * can write. In both, every test case is counted by what the file says about that one test.
 * The totals a file states at its top are not read: a count is only as good as what it counts.
 */

export interface Counts {
  readonly format: 'NUnit' | 'JUnit';
  /** The tests that ran: the ones that passed and the ones that failed. */
  readonly ran: number;
  readonly passed: number;
  /** The tests that ran and did not pass. A test that ended without a result is one of them. */
  readonly failed: number;
  /** The tests the runner left out. They did not run. */
  readonly skipped: number;
  /** The full name of every failed test, in the order of the file. */
  readonly failedNames: readonly string[];
}

export type Read = { readonly ok: true; readonly counts: Counts } | { readonly ok: false; readonly problem: string };

type Outcome = 'passed' | 'failed' | 'skipped';

/** Counts the tests in the text of a result file. */
export function countResults(text: string): Read {
  const scan = scanTags(text);
  if (!scan.ok) return { ok: false, problem: scan.problem };

  const top = scan.tags[0]?.name ?? '';
  if (top === 'test-run') return count('NUnit', nunitCases(scan.tags));
  if (top === 'testsuites' || top === 'testsuite') return count('JUnit', junitCases(scan.tags));
  return {
    ok: false,
    problem: `its top element is <${top}>. A result file starts with <test-run> (NUnit 3) or with <testsuites> or <testsuite> (JUnit)`,
  };
}

/** One test of a result file, or what is wrong with the way the file describes it. */
type Case = { readonly name: string; readonly outcome: Outcome } | { readonly problem: string };

function count(format: Counts['format'], cases: readonly Case[]): Read {
  const tally: Record<Outcome, number> = { passed: 0, failed: 0, skipped: 0 };
  const failedNames: string[] = [];
  for (const one of cases) {
    if ('problem' in one) return { ok: false, problem: one.problem };
    tally[one.outcome] += 1;
    if (one.outcome === 'failed') failedNames.push(one.name);
  }
  return { ok: true, counts: { format, ran: tally.passed + tally.failed, ...tally, failedNames } };
}

// --- NUnit 3 ---

/**
 * What the result of an NUnit test case means here. "Inconclusive" is a test that ran and
 * ended without a result. It did not pass, so it is not counted as passed.
 */
const NUNIT_RESULTS: Readonly<Record<string, Outcome>> = {
  Passed: 'passed',
  Warning: 'passed',
  Failed: 'failed',
  Inconclusive: 'failed',
  Skipped: 'skipped',
};

/** In NUnit, a test is a <test-case> element, and its result is an attribute of it. */
function nunitCases(tags: readonly Tag[]): Case[] {
  return tags.flatMap((tag): Case[] => {
    if (tag.kind !== 'open' || tag.name !== 'test-case') return [];
    const name = tag.attributes['fullname'] ?? tag.attributes['name'] ?? '(a test without a name)';
    const result = tag.attributes['result'];
    if (result === undefined) return [{ problem: `the test "${name}" has no result` }];
    const outcome = NUNIT_RESULTS[result];
    // A result this tool does not know is never guessed to be a pass.
    if (outcome === undefined) return [{ problem: `the test "${name}" has the result "${result}", which this tool does not know` }];
    return [{ name: result === 'Inconclusive' ? `${name} (inconclusive)` : name, outcome }];
  });
}

// --- JUnit ---

/**
 * In JUnit, a test is a <testcase> element. It passed unless an element inside it says
 * otherwise: <failure> or <error> for a test that did not pass, <skipped> for one left out.
 */
function junitCases(tags: readonly Tag[]): Case[] {
  const cases: Case[] = [];
  /** The test case that is open at this point, with what was found inside it so far. */
  let current: { name: string; outcome: Outcome } | undefined;
  const close = (): void => {
    if (current !== undefined) cases.push(current);
    current = undefined;
  };

  for (const tag of tags) {
    if (tag.name === 'testcase') {
      if (tag.kind === 'close') {
        close();
        continue;
      }
      const { classname, name } = tag.attributes;
      current = { name: [classname, name ?? '(a test without a name)'].filter((part) => part !== undefined && part !== '').join('.'), outcome: 'passed' };
      if (tag.selfClosing) close();
    } else if (tag.kind === 'open' && current !== undefined) {
      // A failure outweighs a skip: a test that failed while it was being left out has failed.
      if (tag.name === 'failure' || tag.name === 'error') current.outcome = 'failed';
      if (tag.name === 'skipped' && current.outcome === 'passed') current.outcome = 'skipped';
    }
  }
  return cases;
}
