import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';

import { EXIT, type ExitCode } from '../exit-codes.ts';
import type { Io } from '../main.ts';
import { readOptions } from '../options.ts';
import { countResults, type Counts } from './count.ts';

/**
 * "results": reads a test result file, and says how many tests ran, passed and failed.
 *
 * It is made to stand inside a check of the policy. Some test runners write their results
 * into a file, and end with exit code 0 although a test failed or none ran. A check that
 * ends with this command fails then, because this command does.
 */

export const RESULTS_USAGE = [
  'Usage: gotreceipts results [options] <file>',
  '',
  'Reads a test result file, and says how many tests ran, passed and failed:',
  '',
  '  results: 12 ran, 12 passed, 0 failed, 1 skipped',
  '',
  'It is for a test runner that writes its results into a file, and whose exit code alone',
  'cannot be trusted. Two formats are read: NUnit 3, which Unity writes, and JUnit, which most',
  'other test runners can write.',
  '',
  'It fails when a test failed, and when no test ran: zero tests is a failure, not a pass.',
  'A test that ended without a result ("inconclusive") counts as failed. A skipped test did',
  'not run, and is not counted as one that ran.',
  '',
  'It also fails when a group of tests failed by itself: its set-up or its clean-up threw,',
  'although every test in it passed. Such a group is counted as one failure and named. And',
  'when the file itself says that the run failed, the answer is never a pass.',
  '',
  'Options:',
  '  --forget     Delete the file, and read nothing. Put this in front of the test run. Then',
  '               a file left over from an earlier run can never be read as the result of',
  '               this one. In one check of a policy:',
  '                 gotreceipts results --forget out.xml && <the test command> && gotreceipts results out.xml',
  '  -h, --help   Show this help',
  '',
  'Exit codes: 0 = tests ran and nothing failed, 1 = a test or a group of tests failed, or no test ran,',
  '            2 = the file could not be read.',
].join('\n');

/** The most failed tests that are named. A run where everything failed must not bury its own last line. */
const MOST_NAMES = 20;

/** The one line a check of the policy can read a count from. Its wording does not change between versions. */
export function countLine(counts: Counts): string {
  return `results: ${counts.ran} ran, ${counts.passed} passed, ${counts.failed} failed, ${counts.skipped} skipped`;
}

function tests(count: number): string {
  return count === 1 ? '1 test' : `${count} tests`;
}

/** Why a run with failures failed, in one sentence part: its failed tests, its failed groups, or both. */
function whatFailed(counts: Counts): string {
  const failedTests = counts.failed - counts.failedGroups;
  const groups = counts.failedGroups === 1 ? '1 group of tests failed by itself' : `${counts.failedGroups} groups of tests failed by themselves`;
  if (counts.failedGroups === 0) return `${failedTests} of ${tests(counts.ran)} failed`;
  if (failedTests === 0) return `${groups}, although no test failed`;
  return `${failedTests} of ${tests(counts.ran)} failed, and ${groups}`;
}

export async function resultsCommand(args: readonly string[], io: Io): Promise<ExitCode> {
  const start = readOptions({ command: 'results', usage: RESULTS_USAGE, switches: ['forget'], positionals: true }, args, io);
  if (start.done) return start.code;
  const { options, positionals, cannotRun } = start;

  const [file, ...more] = positionals;
  if (file === undefined) return cannotRun('name the result file');
  if (more.length > 0) return cannotRun('name one result file, not several');
  if (existsSync(file) && statSync(file).isDirectory()) return cannotRun(`${file} is a folder, not a result file`);

  if (options.forget === true) {
    if (!existsSync(file)) {
      io.out(`results: there is no ${file} to forget.`);
      return EXIT.PASS;
    }
    try {
      rmSync(file);
    } catch (error) {
      return cannotRun(`${file} could not be deleted: ${error instanceof Error ? error.message : String(error)}`);
    }
    io.out(`results: forgot ${file}, so that only a new run can write it.`);
    return EXIT.PASS;
  }

  // No file means the test run wrote none. That is not a pass, and it is not "0 failed" either.
  if (!existsSync(file)) return cannotRun(`there is no result file at ${file}. A test run that wrote no result has not passed`);

  const read = countResults(readFileSync(file, 'utf8'));
  if (!read.ok) return cannotRun(`${file} could not be read as a test result: ${read.problem}`);
  const { counts } = read;

  io.out(`${countLine(counts)} (${counts.format}, ${file})`);
  for (const name of counts.failedNames.slice(0, MOST_NAMES)) io.out(`  failed: ${name}`);
  if (counts.failedNames.length > MOST_NAMES) io.out(`  and ${counts.failedNames.length - MOST_NAMES} more`);

  if (counts.failed > 0) {
    io.out(`VERDICT: FAIL (${whatFailed(counts)})`);
    return EXIT.REFUSED;
  }
  if (counts.ran === 0) {
    io.out('VERDICT: FAIL (no test ran. Zero tests is a failure, not a pass)');
    return EXIT.REFUSED;
  }
  io.out(`VERDICT: PASS (${tests(counts.ran)} ran, none failed)`);
  return EXIT.PASS;
}
