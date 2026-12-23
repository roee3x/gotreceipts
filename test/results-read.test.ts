// How a test result file is read: the tags of the XML text, and the count of the tests in it.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { countResults, type Counts } from '../src/results/count.ts';
import { scanTags } from '../src/results/xml.ts';

/**
 * A result file that a real test runner wrote. The Unity files come from the Unity Editor and
 * its command line tool, the pytest files from pytest, each on a small project made for the
 * case. Only the paths of the machine were replaced. They are kept in test/fixtures/results.
 */
function recorded(file: string): string {
  return readFileSync(new URL(`./fixtures/results/${file}`, import.meta.url), 'utf8');
}

// --- the tags of an XML text ---

function tagsOf(text: string): string[] {
  const scan = scanTags(text);
  assert.ok(scan.ok, scan.ok ? '' : scan.problem);
  return scan.tags.map((tag) => (tag.kind === 'close' ? `/${tag.name}` : `${tag.name}${tag.selfClosing ? '/' : ''}`));
}

function problemOf(text: string): string {
  const scan = scanTags(text);
  assert.equal(scan.ok, false, 'expected the text to be refused');
  return scan.ok ? '' : scan.problem;
}

test('the tags come back in the order they stand in the text', () => {
  assert.deepEqual(tagsOf('<?xml version="1.0"?>\n<a>\n  <b x="1"/>\n  <c>text</c>\n</a>\n'), ['a', 'b/', 'c', '/c', '/a']);
});

test('attributes are read with either kind of quote, and what XML writes in code is turned back', () => {
  const scan = scanTags(`<a one="1" two='2' three = "a &lt; b &amp; c &gt; d &quot;e&quot; &apos;f&apos; &#65;&#x42;"/>`);
  assert.ok(scan.ok);
  const [tag] = scan.tags;
  assert.ok(tag?.kind === 'open');
  assert.deepEqual({ ...tag.attributes }, { one: '1', two: '2', three: `a < b & c > d "e" 'f' AB` });
});

test('a ">" inside an attribute does not end the tag', () => {
  const scan = scanTags('<a name="x > y"><b/></a>');
  assert.ok(scan.ok);
  assert.equal(scan.tags.length, 3);
  assert.ok(scan.tags[0]?.kind === 'open' && scan.tags[0].attributes['name'] === 'x > y');
});

test('what looks like a tag inside a comment or a CDATA block is not one', () => {
  const text = '<a><!-- <fake/> --><b><![CDATA[ <fake> ]] > </b> ]]></b><?note <fake/> ?></a>';
  assert.deepEqual(tagsOf(text), ['a', 'b', '/b', '/a']);
});

test('the invisible mark some programs put in front of a file is not part of it', () => {
  assert.deepEqual(tagsOf('\uFEFF<a/>'), ['a/']);
});

test('a text that is cut off, or whose tags do not fit, is refused', () => {
  assert.match(problemOf('<a><b></b>'), /<a> is never closed/);
  assert.match(problemOf('<a><b></a>'), /<\/a> closes <b>/);
  assert.match(problemOf('<a name="never ends'), /ends in the middle of a tag/);
  assert.match(problemOf('<a><!-- never ends'), /ends in the middle of a comment/);
  assert.match(problemOf('<a><![CDATA[ never ends'), /ends in the middle of a CDATA block/);
  assert.match(problemOf('</a>'), /<\/a> closes nothing/);
  assert.match(problemOf(''), /holds no element/);
  assert.match(problemOf('just some text'), /holds no element/);
  assert.match(problemOf('<a/><b/>'), /more than one top element/);
});

// --- the count ---

function countsOf(text: string): Counts {
  const read = countResults(text);
  assert.ok(read.ok, read.ok ? '' : read.problem);
  return read.counts;
}

/** A result file the way Unity writes it: NUnit 3, with suites inside suites. */
const NUNIT = `<?xml version="1.0" encoding="utf-8"?>
<test-run id="2" testcasecount="5" result="Failed(Child)" total="5" passed="2" failed="1" inconclusive="1" skipped="1" asserts="0">
  <test-suite type="TestSuite" id="1000" name="Sample" fullname="Sample" result="Failed" site="Child">
    <test-suite type="Assembly" id="1001" name="Sample.Tests.dll" fullname="Sample.Tests.dll" result="Failed" site="Child">
      <test-suite type="TestFixture" id="1002" name="CounterTests" fullname="Sample.Tests.CounterTests" result="Failed" site="Child">
        <test-case id="1003" name="StartsAtZero" fullname="Sample.Tests.CounterTests.StartsAtZero" result="Passed" duration="0.01"/>
        <test-case id="1004" name="CountsUp" fullname="Sample.Tests.CounterTests.CountsUp" result="Passed" duration="0.01">
          <output><![CDATA[a line that mentions <test-case result="Failed"/> and is only text]]></output>
        </test-case>
        <test-case id="1005" name="NeverBelowZero" fullname="Sample.Tests.CounterTests.NeverBelowZero" result="Failed" duration="0.02">
          <failure>
            <message><![CDATA[  Expected: 0
  But was:  -1
]]></message>
          </failure>
        </test-case>
        <test-case id="1006" name="NotDecided" fullname="Sample.Tests.CounterTests.NotDecided" result="Inconclusive" duration="0.01"/>
        <test-case id="1007" name="LeftOut" fullname="Sample.Tests.CounterTests.LeftOut" result="Skipped" label="Ignored" duration="0"/>
      </test-suite>
    </test-suite>
  </test-suite>
</test-run>
`;

test('NUnit: every test case is counted by its own result, whatever the line at the top says', () => {
  const counts = countsOf(NUNIT.replace('total="5" passed="2" failed="1"', 'total="5" passed="5" failed="0"'));
  assert.equal(counts.format, 'NUnit');
  assert.equal(counts.ran, 4);
  assert.equal(counts.passed, 2);
  assert.equal(counts.failed, 2);
  assert.equal(counts.skipped, 1);
});

test('NUnit: a test that ended without a result counts as failed, and both are named', () => {
  assert.deepEqual(countsOf(NUNIT).failedNames, ['Sample.Tests.CounterTests.NeverBelowZero', 'Sample.Tests.CounterTests.NotDecided (inconclusive)']);
});

test('NUnit: a group that failed because one of its tests failed is not counted a second time', () => {
  const counts = countsOf(NUNIT);
  assert.equal(counts.failed, 2);
  assert.equal(counts.failedGroups, 0);
});

/**
 * One group of tests in the NUnit format. `group` is what the file says about the group itself,
 * `cases` is the result of each of its tests, and `run` is the result at the top of the file.
 */
function nunitGroup(run: string, group: string, ...cases: string[]): string {
  return [
    `<test-run id="2" result="${run}">`,
    `  <test-suite type="TestFixture" name="TidyTests" fullname="Sample.Tests.TidyTests" ${group}>`,
    ...cases.map((result, index) => `    <test-case fullname="Sample.Tests.TidyTests.Test${index + 1}" result="${result}"/>`),
    '  </test-suite>',
    '</test-run>',
  ].join('\n');
}

test('NUnit: a group whose clean-up failed is a failure, although every test in it passed', () => {
  const counts = countsOf(nunitGroup('Failed(Child)', 'result="Failed" label="Error" site="TearDown"', 'Passed', 'Passed'));
  assert.equal(counts.ran, 2);
  assert.equal(counts.passed, 2);
  assert.equal(counts.failed, 1);
  assert.equal(counts.failedGroups, 1);
  assert.deepEqual(counts.failedNames, ['Sample.Tests.TidyTests (the clean-up after its tests failed)']);
});

test('NUnit: a group whose set-up failed is a failure of its own, next to the tests it took down', () => {
  const counts = countsOf(nunitGroup('Failed(Child)', 'result="Failed" label="Error" site="SetUp"', 'Failed', 'Failed'));
  assert.equal(counts.ran, 2);
  assert.equal(counts.failed, 3);
  assert.equal(counts.failedGroups, 1);
  assert.equal(counts.failedNames[0], 'Sample.Tests.TidyTests (the set-up before its tests failed)');
});

test('NUnit: a group that failed and does not say where is a failure of the group itself', () => {
  const counts = countsOf(nunitGroup('Failed(Child)', 'result="Failed"', 'Passed'));
  assert.equal(counts.failedGroups, 1);
  assert.deepEqual(counts.failedNames, ['Sample.Tests.TidyTests (the group itself failed)']);
});

test('NUnit: a group that failed only because the group around it failed is not counted again', () => {
  const counts = countsOf(nunitGroup('Failed(Child)', 'result="Failed" site="Parent"', 'Failed'));
  assert.equal(counts.failed, 1);
  assert.equal(counts.failedGroups, 0);
});

test('NUnit: when the file says the run failed and nothing in it failed, that is a failure and never a pass', () => {
  const counts = countsOf(nunitGroup('Failed(Child)', 'result="Passed"', 'Passed', 'Passed'));
  assert.equal(counts.passed, 2);
  assert.equal(counts.failed, 1);
  assert.equal(counts.failedGroups, 1);
  assert.deepEqual(counts.failedNames, ['the run as a whole (the file says that it failed, and names nothing that failed)']);

  const inside = countsOf(nunitGroup('Passed', 'result="Failed" site="Child"', 'Passed'));
  assert.equal(inside.failed, 1, 'a group that says "a test of mine failed" while none did');
});

test('NUnit: a run with no test case at all has run nothing', () => {
  const counts = countsOf('<test-run id="2" testcasecount="0" result="Passed" total="0" passed="0" failed="0"><test-suite type="TestSuite" name="Empty" result="Passed"/></test-run>');
  assert.deepEqual({ ran: counts.ran, passed: counts.passed, failed: counts.failed, skipped: counts.skipped }, { ran: 0, passed: 0, failed: 0, skipped: 0 });
});

test('NUnit: a result this tool does not know is refused, never counted as passed', () => {
  const read = countResults('<test-run><test-case fullname="A.B" result="Sideways"/></test-run>');
  assert.equal(read.ok, false);
  assert.match(read.ok ? '' : read.problem, /the test "A\.B" has the result "Sideways"/);

  const none = countResults('<test-run><test-case fullname="A.B"/></test-run>');
  assert.match(none.ok ? '' : none.problem, /the test "A\.B" has no result/);
});

/** A result file the way pytest writes it: JUnit. */
const JUNIT = `<?xml version="1.0" encoding="utf-8"?>
<testsuites name="pytest tests">
  <testsuite name="pytest" errors="1" failures="1" skipped="1" tests="5" time="0.05">
    <testcase classname="tests.test_greeting" name="test_a_name_is_greeted" time="0.001"/>
    <testcase classname="tests.test_greeting" name="test_passes_with_output" time="0.001">
      <system-out>printed &lt;testcase&gt; as text</system-out>
    </testcase>
    <testcase classname="tests.test_greeting" name="test_wrong" time="0.001">
      <failure message="assert 1 == 2">def test_wrong(): ...</failure>
    </testcase>
    <testcase classname="tests.test_greeting" name="test_broken" time="0.001">
      <error message="failed on setup">fixture missing</error>
    </testcase>
    <testcase classname="tests.test_greeting" name="test_left_out" time="0.0">
      <skipped type="pytest.skip" message="not today"/>
    </testcase>
  </testsuite>
</testsuites>
`;

test('JUnit: every test case is counted by what is inside it', () => {
  const counts = countsOf(JUNIT);
  assert.equal(counts.format, 'JUnit');
  assert.equal(counts.ran, 4);
  assert.equal(counts.passed, 2);
  assert.equal(counts.failed, 2);
  assert.equal(counts.skipped, 1);
  assert.deepEqual(counts.failedNames, ['tests.test_greeting.test_wrong', 'tests.test_greeting.test_broken']);
});

test('JUnit: a file whose top element is one suite is read too, and suites inside suites count once', () => {
  const single = countsOf('<testsuite name="one" tests="1"><testcase classname="a" name="b"/></testsuite>');
  assert.equal(single.ran, 1);

  const nested = countsOf('<testsuites><testsuite name="outer" tests="2"><testsuite name="inner" tests="2"><testcase name="x"/><testcase name="y"/></testsuite></testsuite></testsuites>');
  assert.equal(nested.ran, 2);
  assert.deepEqual(nested.failedNames, []);
});

test('JUnit: an error that belongs to a suite and to no test is a failure of its own', () => {
  const counts = countsOf(
    '<testsuites><testsuite name="tidy" tests="2" errors="1"><error message="the clean-up failed"/><testcase classname="a" name="one"/><testcase classname="a" name="two"/></testsuite></testsuites>',
  );
  assert.equal(counts.ran, 2);
  assert.equal(counts.passed, 2);
  assert.equal(counts.failed, 1);
  assert.equal(counts.failedGroups, 1);
  assert.deepEqual(counts.failedNames, ['tidy (the suite itself failed)']);
});

test('JUnit: when a suite says that it has errors or failures and no test holds one, that is a failure and never a pass', () => {
  for (const says of ['errors="1" failures="0"', 'errors="0" failures="2"']) {
    const counts = countsOf(`<testsuites><testsuite name="tidy" tests="1" ${says}><testcase classname="a" name="one"/></testsuite></testsuites>`);
    assert.equal(counts.passed, 1, says);
    assert.equal(counts.failed, 1, says);
    assert.deepEqual(counts.failedNames, ['the run as a whole (the file says that it failed, and names nothing that failed)'], says);
  }

  const fine = countsOf('<testsuites><testsuite name="tidy" tests="1" errors="0" failures="0"><testcase classname="a" name="one"/></testsuite></testsuites>');
  assert.equal(fine.failed, 0);
});

// --- what real test runners wrote ---

test('Unity: the clean-up of a group threw after its one test passed. Unity ended with exit code 0, and the run has failed', () => {
  const counts = countsOf(recorded('unity-clean-up-failed.xml'));
  assert.equal(counts.format, 'NUnit');
  assert.equal(counts.ran, 1);
  assert.equal(counts.passed, 1);
  assert.equal(counts.failed, 1);
  assert.equal(counts.failedGroups, 1);
  assert.deepEqual(counts.failedNames, ['Sample.Tests.CleanUpTests (the clean-up after its tests failed)']);
});

test('Unity: the clean-up of a whole namespace threw after its one test passed. Exit code 0 again, and the run has failed', () => {
  const counts = countsOf(recorded('unity-namespace-clean-up-failed.xml'));
  assert.equal(counts.passed, 1);
  assert.equal(counts.failed, 1);
  assert.deepEqual(counts.failedNames, ['Sample.Tests.Guarded.GuardedSetUp (the clean-up after its tests failed)']);
});

test('Unity: the set-up of a group threw. Its two tests failed with it, and the group is named first', () => {
  const counts = countsOf(recorded('unity-set-up-failed.xml'));
  assert.equal(counts.passed, 0);
  assert.equal(counts.failed, 3);
  assert.equal(counts.failedGroups, 1);
  assert.deepEqual(counts.failedNames, [
    'Sample.Tests.SetUpTests (the set-up before its tests failed)',
    'Sample.Tests.SetUpTests.FirstTest',
    'Sample.Tests.SetUpTests.SecondTest',
  ]);
});

test('Unity: an ignored test did not run, and a test without a result did not pass', () => {
  const counts = countsOf(recorded('unity-ignored-and-inconclusive.xml'));
  assert.deepEqual(
    { ran: counts.ran, passed: counts.passed, failed: counts.failed, skipped: counts.skipped },
    { ran: 2, passed: 1, failed: 1, skipped: 1 },
  );
  assert.deepEqual(counts.failedNames, ['Sample.Tests.LeftOutTests.ThisTestIsNotDecided (inconclusive)']);
});

test('Unity: a run in which every test is ignored has run nothing, and nothing failed in it', () => {
  const counts = countsOf(recorded('unity-only-ignored.xml'));
  assert.deepEqual(
    { ran: counts.ran, passed: counts.passed, failed: counts.failed, skipped: counts.skipped },
    { ran: 0, passed: 0, failed: 0, skipped: 2 },
  );
});

test('Unity: the JUnit file its tool writes does not hold a failed clean-up, so nothing can read it from there', () => {
  // The same run as in the first test of this part, written as JUnit. The failure is not in the
  // file: no error, and failures="0". This test says what the limit is, it does not approve of it.
  // The Unity stack reads the NUnit file, in which the failure stands.
  const counts = countsOf(recorded('unity-clean-up-failed.junit.xml'));
  assert.equal(counts.format, 'JUnit');
  assert.deepEqual({ ran: counts.ran, passed: counts.passed, failed: counts.failed }, { ran: 1, passed: 1, failed: 0 });
});

test('pytest: a clean-up that raised is written into the last test, and counts as a failure', () => {
  const counts = countsOf(recorded('pytest-clean-up-failed.xml'));
  assert.equal(counts.format, 'JUnit');
  assert.deepEqual({ ran: counts.ran, passed: counts.passed, failed: counts.failed, failedGroups: counts.failedGroups }, { ran: 2, passed: 1, failed: 1, failedGroups: 0 });
  assert.deepEqual(counts.failedNames, ['test_module_clean_up.test_second']);
});

test('pytest: a set-up that raised fails every test of the module', () => {
  const counts = countsOf(recorded('pytest-set-up-failed.xml'));
  assert.deepEqual({ ran: counts.ran, passed: counts.passed, failed: counts.failed }, { ran: 2, passed: 0, failed: 2 });
});

test('a file that is not a test result is refused, and so is one that is not XML', () => {
  const other = countResults('<html><body/></html>');
  assert.equal(other.ok, false);
  assert.match(other.ok ? '' : other.problem, /its top element is <html>/);

  const broken = countResults('<test-run><test-case fullname="A.B" result="Passed"/>');
  assert.equal(broken.ok, false);
  assert.match(broken.ok ? '' : broken.problem, /<test-run> is never closed/);
});
