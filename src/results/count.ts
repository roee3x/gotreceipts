import { scanTags, type Tag } from './xml.ts';

/**
 * The count of the tests in a result file.
 *
 * Two formats are read: NUnit 3, which Unity writes, and JUnit, which most other test runners
 * can write. In both, every test case is counted by what the file says about that one test.
 *
 * A group of tests can fail without one of its tests failing: its clean-up throws after every
 * test passed. So a group that failed by itself is counted as a failure too.
 *
 * The totals a file states are never a reason to pass: a count is only as good as what it
 * counts. They can be a reason to fail. When the file itself says that the run failed, and
 * nothing in it was found that failed, the reader has missed something, and that is not a pass.
 */

export interface Counts {
  readonly format: 'NUnit' | 'JUnit';
  /** The tests that ran: the ones that passed and the ones that failed. */
  readonly ran: number;
  readonly passed: number;
  /**
   * Everything that did not pass: the tests that ran and did not pass, and the groups of tests
   * that failed by themselves. A test that ended without a result is one of the first.
   */
  readonly failed: number;
  /** How many of the failures are groups of tests, and not tests. */
  readonly failedGroups: number;
  /** The tests the runner left out. They did not run. */
  readonly skipped: number;
  /** The full name of every failed test and every failed group, in the order of the file. */
  readonly failedNames: readonly string[];
}

export type Read = { readonly ok: true; readonly counts: Counts } | { readonly ok: false; readonly problem: string };

type Outcome = 'passed' | 'failed' | 'skipped';

/** What a result file holds, as far as the count goes. */
interface Found {
  /** Every test, or what is wrong with the way the file describes one, and every group that failed by itself. */
  readonly entries: readonly Entry[];
  /** True when the file itself says, anywhere, that something in it failed. */
  readonly saysFailed: boolean;
}

type Entry =
  | { readonly kind: 'test'; readonly name: string; readonly outcome: Outcome }
  | { readonly kind: 'group'; readonly name: string }
  | { readonly kind: 'problem'; readonly problem: string };

/** The name of the failure that stands for a run that failed and does not say where. */
const WHOLE_RUN = 'the run as a whole (the file says that it failed, and names nothing that failed)';

/** Counts the tests in the text of a result file. */
export function countResults(text: string): Read {
  const scan = scanTags(text);
  if (!scan.ok) return { ok: false, problem: scan.problem };

  const top = scan.tags[0]?.name ?? '';
  if (top === 'test-run') return count('NUnit', nunit(scan.tags));
  if (top === 'testsuites' || top === 'testsuite') return count('JUnit', junit(scan.tags));
  return {
    ok: false,
    problem: `its top element is <${top}>. A result file starts with <test-run> (NUnit 3) or with <testsuites> or <testsuite> (JUnit)`,
  };
}

function count(format: Counts['format'], found: Found): Read {
  const tally: Record<Outcome, number> = { passed: 0, failed: 0, skipped: 0 };
  let failedGroups = 0;
  const failedNames: string[] = [];

  for (const entry of found.entries) {
    if (entry.kind === 'problem') return { ok: false, problem: entry.problem };
    if (entry.kind === 'group') {
      failedGroups += 1;
      failedNames.push(entry.name);
      continue;
    }
    tally[entry.outcome] += 1;
    if (entry.outcome === 'failed') failedNames.push(entry.name);
  }

  // The file says that the run failed, and nothing that failed was found in it.
  if (found.saysFailed && tally.failed + failedGroups === 0) {
    failedGroups += 1;
    failedNames.push(WHOLE_RUN);
  }

  return {
    ok: true,
    counts: {
      format,
      ran: tally.passed + tally.failed,
      passed: tally.passed,
      failed: tally.failed + failedGroups,
      failedGroups,
      skipped: tally.skipped,
      failedNames,
    },
  };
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

/**
 * Where an NUnit group can say it failed, and what that means for the count.
 *
 * "Child": one of its tests failed, and that test is counted by itself. "Parent": the group
 * around it failed, and that group is counted. Everything else is a failure of this group.
 * A group that failed and names no place failed as a whole: NUnit leaves the place out then.
 */
const NUNIT_GROUP_SITES: Readonly<Record<string, string | undefined>> = {
  Child: undefined,
  Parent: undefined,
  SetUp: 'the set-up before its tests failed',
  TearDown: 'the clean-up after its tests failed',
};
const NUNIT_GROUP_ITSELF = 'the group itself failed';

/**
 * In NUnit, a test is a <test-case> element and a group of tests is a <test-suite> element.
 * The result of each is an attribute of it. The run as a whole is the <test-run> element.
 */
function nunit(tags: readonly Tag[]): Found {
  const entries: Entry[] = [];
  let saysFailed = false;

  for (const tag of tags) {
    if (tag.kind !== 'open') continue;
    const result = tag.attributes['result'];

    if (tag.name === 'test-run' || tag.name === 'test-suite') {
      if (result === undefined || !result.startsWith('Failed')) continue;
      saysFailed = true;
      if (tag.name === 'test-run') continue;

      const site = tag.attributes['site'];
      const what = site === undefined ? NUNIT_GROUP_ITSELF : site in NUNIT_GROUP_SITES ? NUNIT_GROUP_SITES[site] : NUNIT_GROUP_ITSELF;
      if (what === undefined) continue;
      const name = tag.attributes['fullname'] ?? tag.attributes['name'] ?? '(a group without a name)';
      entries.push({ kind: 'group', name: `${name} (${what})` });
      continue;
    }

    if (tag.name !== 'test-case') continue;
    const name = tag.attributes['fullname'] ?? tag.attributes['name'] ?? '(a test without a name)';
    if (result === undefined) {
      entries.push({ kind: 'problem', problem: `the test "${name}" has no result` });
      continue;
    }
    const outcome = NUNIT_RESULTS[result];
    if (outcome === undefined) {
      // A result this tool does not know is never guessed to be a pass.
      entries.push({ kind: 'problem', problem: `the test "${name}" has the result "${result}", which this tool does not know` });
      continue;
    }
    entries.push({ kind: 'test', name: result === 'Inconclusive' ? `${name} (inconclusive)` : name, outcome });
  }

  return { entries, saysFailed };
}

// --- JUnit ---

/** True when an attribute of a suite states a number above zero, such as errors="2". */
function statesSome(value: string | undefined): boolean {
  return value !== undefined && Number(value) > 0;
}

/**
 * In JUnit, a test is a <testcase> element. It passed unless an element inside it says
 * otherwise: <failure> or <error> for a test that did not pass, <skipped> for one left out.
 *
 * A <failure> or an <error> that stands in a suite and in no test is a failure of the suite
 * itself. And a suite states how many of its tests failed, in its attributes "failures" and
 * "errors": a number above zero there means that the file says something failed.
 */
function junit(tags: readonly Tag[]): Found {
  const entries: Entry[] = [];
  let saysFailed = false;
  /** The suites that are open at this point, the innermost last. */
  const suites: string[] = [];
  /** The test case that is open at this point, with what was found inside it so far. */
  let current: { name: string; outcome: Outcome } | undefined;
  const close = (): void => {
    if (current !== undefined) entries.push({ kind: 'test', ...current });
    current = undefined;
  };

  for (const tag of tags) {
    if (tag.name === 'testsuite' || tag.name === 'testsuites') {
      if (tag.kind === 'close') {
        if (tag.name === 'testsuite') suites.pop();
        continue;
      }
      if (statesSome(tag.attributes['failures']) || statesSome(tag.attributes['errors'])) saysFailed = true;
      if (tag.name === 'testsuite' && !tag.selfClosing) suites.push(tag.attributes['name'] ?? '(a suite without a name)');
      continue;
    }

    if (tag.name === 'testcase') {
      if (tag.kind === 'close') {
        close();
        continue;
      }
      const { classname, name } = tag.attributes;
      current = { name: [classname, name ?? '(a test without a name)'].filter((part) => part !== undefined && part !== '').join('.'), outcome: 'passed' };
      if (tag.selfClosing) close();
      continue;
    }

    if (tag.kind !== 'open' || (tag.name !== 'failure' && tag.name !== 'error' && tag.name !== 'skipped')) continue;

    if (current === undefined) {
      // It stands in no test. A failure or an error there is one of the suite it stands in.
      if (tag.name !== 'skipped') {
        saysFailed = true;
        const suite = suites.at(-1);
        if (suite !== undefined) entries.push({ kind: 'group', name: `${suite} (the suite itself failed)` });
      }
      continue;
    }
    // A failure outweighs a skip: a test that failed while it was being left out has failed.
    if (tag.name === 'skipped') {
      if (current.outcome === 'passed') current.outcome = 'skipped';
    } else {
      current.outcome = 'failed';
    }
  }

  return { entries, saysFailed };
}
