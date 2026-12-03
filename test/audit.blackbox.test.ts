// Outside-in tests for "gotreceipts audit": looking back at what last entered a branch.
//
// A server is played by a bare repository. The work happens in one clone. The audit runs in
// another, fresh one, the way a CI machine would: it holds the history and nothing else.
//
// One run of the audit judges one move of the branch, by its newest commit. That commit must
// have come through one of the two doors: as a merge of a commit that had its record before
// the merge, or as a push with a record of its own.

import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { commitFile, gate, ownerPolicy, served } from './helpers/scene.ts';
import {
  addRemote,
  cloneOf,
  gitIn,
  gitInEnv,
  head,
  installPushHook,
  lastLine,
  runCli,
  tempRepo,
  testKey,
  writeIn,
  type RunResult,
  type TestKey,
} from './helpers/temp-repo.ts';

/**
 * The shared policy with an owner: develop needs a record, and main also asks for an approval
 * of every commit. Here the folder of the checks is protected, and records and approvals travel.
 */
function policyFor(owner: TestKey): Record<string, unknown> {
  return ownerPolicy(owner, { protected: ['checks'], travel: true });
}

interface Scene {
  /** The clone the work is done in, on feature/thing. No hook is installed in it. */
  readonly work: string;
  readonly remote: string;
  readonly owner: TestKey;
  /** The commit main and develop point to on the remote at the start. */
  readonly base: string;
}

function scene(t: TestContext, policy: (owner: TestKey) => Record<string, unknown> = policyFor): Scene {
  const owner = testKey(t);
  const { repo, remote, base } = served(t, policy(owner));
  return { work: repo, remote, owner, base };
}

/** The same policy, with a check that can be made to fail from outside. */
function flakyPolicyFor(owner: TestKey): Record<string, unknown> {
  return ownerPolicy(owner, { travel: true, levels: [{ name: 'G0', checks: [{ name: 'build', run: 'node checks/flaky.js' }] }] });
}

/** Commits a change to data.txt on the branch that is checked out, dated `when`, and returns the new commit. */
function commitDated(repo: string, when: Date): string {
  const date = when.toISOString();
  writeIn(repo, 'data.txt', `changed at ${date}\n`);
  assert.equal(gitIn(repo, 'add', '--all').status, 0);
  const commit = gitInEnv(repo, { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }, 'commit', '--quiet', '-m', 'test: a dated commit');
  assert.equal(commit.status, 0, commit.stderr);
  return head(repo);
}

/** Runs the gate on the commit that is checked out, and sends its record to the remote. */
function gateAndSend(repo: string): void {
  gate(repo);
  const sent = runCli(repo, ['send']);
  assert.equal(sent.status, 0, sent.stdout + sent.stderr);
}

/**
 * Merges a commit into a branch of the remote with plain git, the way a merge button would:
 * nothing of this tool is asked. `when` dates the merge commit, for a merge that happened earlier.
 */
function mergeInto(s: Scene, branch: string, commit: string, when?: Date): string {
  const date = when?.toISOString();
  const dated = date === undefined ? {} : { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
  assert.equal(gitIn(s.work, 'switch', '--quiet', '--detach', `origin/${branch}`).status, 0);
  const merged = gitInEnv(s.work, dated, 'merge', '--quiet', '--no-ff', '-m', 'test: a merge', commit);
  assert.equal(merged.status, 0, merged.stderr);
  const made = head(s.work);
  assert.equal(gitIn(s.work, 'push', '--quiet', 'origin', `HEAD:${branch}`).status, 0);
  assert.equal(gitIn(s.work, 'switch', '--quiet', 'feature/thing').status, 0);
  assert.equal(gitIn(s.work, 'fetch', '--quiet', 'origin').status, 0);
  return made;
}

/** Runs the audit in a fresh clone of the remote, as a CI machine would. */
function audit(t: TestContext, s: Scene, args: string[], cloneArgs: string[] = []): RunResult {
  return runCli(cloneOf(t, s.remote, ...cloneArgs), ['audit', ...args]);
}

// --- the central claim ---

test('a merge that went through the doors passes the audit', (t) => {
  const s = scene(t);
  const commit = commitFile(s.work, 'data.txt', 'changed\n');
  gateAndSend(s.work);
  const merge = mergeInto(s, 'develop', commit);

  const result = audit(t, s, ['develop', '--since', s.base]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(result.stdout.includes(`gotreceipts audit: what entered "develop" on origin after commit ${s.base.slice(0, 7)}`), result.stdout);
  assert.ok(result.stdout.includes(`  ${merge.slice(0, 7)} merged commit ${commit.slice(0, 7)}: OK`), result.stdout);
  assert.ok(result.stdout.includes(`      policy: the one "develop" held before, at commit ${s.base.slice(0, 7)}`), result.stdout);
  assert.match(result.stdout, /\n {6}record: G0 record, passed 0\.0 hours before, as level G0 asked\n/);
  assert.doesNotMatch(result.stdout, /approval/);
  assert.equal(lastLine(result.stdout), 'VERDICT: PASS (the entry into "develop" had what the policy asked for)');
});

test('a merge that went around the tool is named, and a record that was made in time and never sent can still be sent', (t) => {
  const s = scene(t);
  const commit = commitFile(s.work, 'data.txt', 'changed\n');
  assert.equal(runCli(s.work, ['gate', '--level', 'G0']).status, 0);
  // The record exists in the clone. Nobody sent it, and the merge did not go through the tool.
  const merge = mergeInto(s, 'develop', commit);

  const result = audit(t, s, ['develop', '--since', s.base]);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.ok(result.stdout.includes(`  ${merge.slice(0, 7)} merged commit ${commit.slice(0, 7)}: NOT AS ASKED`), result.stdout);
  assert.match(result.stdout, /\n {6}record: NONE THAT COUNTS for level G0 \(there is no record for this commit\)\n/);
  // It came through neither door: the merge commit has no record of its own either.
  assert.ok(
    result.stdout.includes(
      `      and as a push of the merge commit ${merge.slice(0, 7)} itself:\n      record: NONE THAT COUNTS for level G0 (there is no record for this commit)\n`,
    ),
    result.stdout,
  );
  assert.match(result.stdout, /VERDICT: FAIL \(the entry into "develop" had not what the policy asked for\)/);
  assert.equal(lastLine(result.stdout), 'gotreceipts send <commit>, in the clone that holds it. Then run the audit again.');

  assert.equal(runCli(s.work, ['send']).status, 0);
  assert.equal(audit(t, s, ['develop', '--since', s.base]).status, 0);
});

test('a record that is made after the commit was already in does not count', (t) => {
  const s = scene(t);
  const commit = commitFile(s.work, 'data.txt', 'changed\n');
  // The merge happened an hour ago, with no record. The gate is run only now.
  mergeInto(s, 'develop', commit, new Date(Date.now() - 3_600_000));
  gateAndSend(s.work);

  const result = audit(t, s, ['develop', '--since', s.base]);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /record: NONE THAT COUNTS for level G0/);
  assert.match(result.stdout, /it was made after the commit had already entered the branch/);
  // The time is said as of the merge, not as of now.
  assert.match(result.stdout, /\n {8}G0 record, passed 1\.0 hours after: it was made after the commit had already entered the branch\n/);
});

test('a record that does not count is described as of the merge: how long before it', (t) => {
  const s = scene(t, flakyPolicyFor);
  const commit = commitFile(s.work, 'data.txt', 'changed\n');
  assert.equal(runCli(s.work, ['gate', '--level', 'G0'], { GOTRECEIPTS_TEST_FAIL: '1' }).status, 1);
  assert.equal(runCli(s.work, ['send']).status, 0);
  // The merge is dated an hour after the run that failed.
  mergeInto(s, 'develop', commit, new Date(Date.now() + 3_600_000));

  const result = audit(t, s, ['develop', '--since', s.base]);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /\n {8}G0 record, failed 1\.0 hours before: the check "build" failed: exit code 1\n/);
  assert.doesNotMatch(result.stdout, /hours ago/);
});

// --- the approval ---

test('into a branch that asks for an approval, an entry without a signature is named, and one with it passes', (t) => {
  const s = scene(t);

  // The first commit has its record and no approval. The audit runs after its merge, as CI would.
  const first = commitFile(s.work, 'data.txt', 'first\n');
  gateAndSend(s.work);
  const firstMerge = mergeInto(s, 'main', first);

  const unsigned = audit(t, s, ['main', '--since', s.base]);
  assert.equal(unsigned.status, 1, unsigned.stdout + unsigned.stderr);
  assert.ok(unsigned.stdout.includes(`  ${firstMerge.slice(0, 7)} merged commit ${first.slice(0, 7)}: NOT AS ASKED`), unsigned.stdout);
  assert.match(
    unsigned.stdout,
    /\n {6}approval: NONE THAT COUNTS \(there is no approval of this commit for "main"\)\. Needed because every commit that enters "main" needs one\n/,
  );
  assert.match(unsigned.stdout, /VERDICT: FAIL \(the entry into "main" had not what the policy asked for\)/);

  // The second one is approved. With "travel", the approval goes to the remote as it is signed.
  const second = commitFile(s.work, 'data.txt', 'second\n');
  assert.equal(runCli(s.work, ['gate', '--level', 'G0']).status, 0);
  const approved = runCli(s.work, ['approve', '--for', 'main', '--key', s.owner.file], {}, 'approve\n');
  assert.equal(approved.status, 0, approved.stdout + approved.stderr);
  const secondMerge = mergeInto(s, 'main', second);

  // The audit after the second merge, as CI runs it after that push.
  const signed = audit(t, s, ['main', '--since', firstMerge]);
  assert.equal(signed.status, 0, signed.stdout + signed.stderr);
  assert.ok(signed.stdout.includes(`  ${secondMerge.slice(0, 7)} merged commit ${second.slice(0, 7)}: OK`), signed.stdout);
  assert.match(signed.stdout, /\n {6}approval: by owner, 0\.0 hours before\. Needed because every commit that enters "main" needs one\n/);
  assert.equal(lastLine(signed.stdout), 'VERDICT: PASS (the entry into "main" had what the policy asked for)');

  // One run judges the newest commit only, and says so when more than one entered. The merge
  // without a signature was a matter for the run after its own push.
  const both = audit(t, s, ['main', '--since', s.base]);
  assert.equal(both.status, 0, both.stdout + both.stderr);
  assert.ok(both.stdout.includes(`  ${secondMerge.slice(0, 7)} merged commit ${second.slice(0, 7)}: OK`), both.stdout);
  assert.ok(
    both.stdout.includes(`      the newest of 2 commits on the branch after commit ${s.base.slice(0, 7)}. One run judges the newest only\n`),
    both.stdout,
  );
  assert.doesNotMatch(both.stdout, /NOT AS ASKED/);
});

test('a change to a protected file that entered without a signature is named, file by file', (t) => {
  const s = scene(t);
  const commit = commitFile(s.work, 'checks/pass.js', "console.log('a weaker check');\n");
  gateAndSend(s.work);
  mergeInto(s, 'develop', commit);

  const result = audit(t, s, ['develop', '--since', s.base]);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /\n {6}1 protected file is not the same as on "develop" before: checks\/pass\.js\n/);
  assert.match(result.stdout, /\n {6}record: G0 record, passed 0\.0 hours before, as level G0 asked\n/);
  assert.match(
    result.stdout,
    /\n {6}approval: NONE THAT COUNTS \(there is no approval of this commit for "develop"\)\. Needed because it would change a protected file\n/,
  );
});

// --- pushes without a merge ---

test('a push through the hook leaves its record on the remote, and the audit finds it', (t) => {
  const s = scene(t);
  installPushHook(s.work);
  commitFile(s.work, 'data.txt', 'one\n');
  const newest = commitFile(s.work, 'data.txt', 'two\n');
  assert.equal(runCli(s.work, ['gate', '--level', 'G0']).status, 0);

  const pushed = gitIn(s.work, 'push', 'origin', 'feature/thing:develop');
  assert.equal(pushed.status, 0, pushed.stdout + pushed.stderr);
  assert.match(pushed.stdout + pushed.stderr, /develop: sent to the remote: 1 record/);

  const result = audit(t, s, ['develop', '--since', s.base]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(result.stdout.includes(`  ${newest.slice(0, 7)} pushed straight onto the branch (2 commits): OK`), result.stdout);
  // For a push the question is asked as of now, in the words the push hook uses.
  assert.match(result.stdout, /\n {6}record: G0 record, passed 0\.0 hours ago, as level G0 asked\n/);
});

test('a push whose record was made well after the commit passes: a gate takes its time', (t) => {
  const s = scene(t);
  installPushHook(s.work);
  // The commit is ten minutes old when its gate finishes, as it is after a gate that runs for ten minutes.
  const commit = commitDated(s.work, new Date(Date.now() - 600_000));
  gate(s.work);
  const pushed = gitIn(s.work, 'push', 'origin', 'feature/thing:develop');
  assert.equal(pushed.status, 0, pushed.stdout + pushed.stderr);

  const result = audit(t, s, ['develop', '--since', s.base]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(result.stdout.includes(`  ${commit.slice(0, 7)} pushed straight onto the branch (1 commit): OK`), result.stdout);
  assert.equal(lastLine(result.stdout), 'VERDICT: PASS (the entry into "develop" had what the policy asked for)');
});

test('a merge that was made in a clone and pushed through the hook passes, as the hook let it through', (t) => {
  const s = scene(t);
  installPushHook(s.work);
  // The merge is made here, not on the server. What is gated and pushed is the merge commit
  // itself. The commit that is merged in was never gated.
  const side = commitFile(s.work, 'data.txt', 'changed\n');
  assert.equal(gitIn(s.work, 'switch', '--quiet', '--detach', 'origin/develop').status, 0);
  assert.equal(gitIn(s.work, 'merge', '--quiet', '--no-ff', '-m', 'test: a merge made here', side).status, 0);
  const merge = head(s.work);
  gate(s.work);
  const pushed = gitIn(s.work, 'push', 'origin', 'HEAD:develop');
  assert.equal(pushed.status, 0, pushed.stdout + pushed.stderr);
  assert.match(pushed.stdout + pushed.stderr, /VERDICT: PASS \(1 pushed commit has a valid record\)/);

  const result = audit(t, s, ['develop', '--since', s.base]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(result.stdout.includes(`  ${merge.slice(0, 7)} pushed straight onto the branch (1 commit): OK`), result.stdout);
  assert.equal(lastLine(result.stdout), 'VERDICT: PASS (the entry into "develop" had what the policy asked for)');
});

test('a merge of more than two lines of history counts by a record of its own, like any push', (t) => {
  const s = scene(t);
  const one = commitFile(s.work, 'one.txt', 'one\n');
  assert.equal(gitIn(s.work, 'switch', '--quiet', '--detach', 'origin/develop').status, 0);
  const two = commitFile(s.work, 'two.txt', 'two\n');
  assert.equal(gitIn(s.work, 'switch', '--quiet', '--detach', 'origin/develop').status, 0);
  // With "--no-ff" git keeps the branch itself as a parent, next to the two that come in.
  assert.equal(gitIn(s.work, 'merge', '--quiet', '--no-ff', '-m', 'test: three lines meet', one, two).status, 0);
  const merge = head(s.work);
  assert.equal(gitIn(s.work, 'rev-list', '--parents', '--max-count=1', merge).stdout.trim().split(' ').length, 4, 'the merge has three parents');
  assert.equal(gitIn(s.work, 'push', '--quiet', 'origin', 'HEAD:develop').status, 0);

  const without = audit(t, s, ['develop', '--since', s.base]);
  assert.equal(without.status, 1, without.stdout + without.stderr);
  assert.ok(without.stdout.includes(`  ${merge.slice(0, 7)} pushed straight onto the branch (1 commit): NOT AS ASKED`), without.stdout);
  assert.match(without.stdout, /\n {6}more than two lines of history meet in this commit, so only a record of its own can count\n/);

  gateAndSend(s.work);
  assert.equal(audit(t, s, ['develop', '--since', s.base]).status, 0);
});

test('the policy that counts is the one the branch held before the move, also when the move itself changes it', (t) => {
  const s = scene(t);
  // One push brings two commits, and no hook is asked. The first takes the level of "develop"
  // out of the policy. The second is a merge of a commit that was never gated.
  const side = commitFile(s.work, 'data.txt', 'changed\n');
  assert.equal(gitIn(s.work, 'switch', '--quiet', '--detach', 'origin/develop').status, 0);
  const weaker = { ...policyFor(s.owner), tiers: [{ branch: 'feature/*', level: 'G0' }] };
  commitFile(s.work, 'gotreceipts.json', `${JSON.stringify(weaker, null, 2)}\n`);
  assert.equal(gitIn(s.work, 'merge', '--quiet', '--no-ff', '-m', 'test: a merge made here', side).status, 0);
  const merge = head(s.work);
  assert.equal(gitIn(s.work, 'push', '--quiet', 'origin', 'HEAD:develop').status, 0);

  // The audit of that push, as CI runs it: from the commit the branch pointed to before.
  const result = audit(t, s, ['develop', '--since', s.base]);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.ok(result.stdout.includes(`  ${merge.slice(0, 7)} merged commit ${side.slice(0, 7)}: NOT AS ASKED`), result.stdout);
  assert.ok(result.stdout.includes(`      policy: the one "develop" held before, at commit ${s.base.slice(0, 7)}`), result.stdout);
  assert.match(result.stdout, /\n {6}1 protected file is not the same as on "develop" before: gotreceipts\.json\n/);
  assert.match(result.stdout, /\n {6}record: NONE THAT COUNTS for level G0 \(there is no record for this commit\)\n/);
});

test('a push that skipped the hook is named', (t) => {
  const s = scene(t);
  const commit = commitFile(s.work, 'data.txt', 'not gated\n');
  assert.equal(gitIn(s.work, 'push', '--quiet', 'origin', 'feature/thing:develop').status, 0);

  const result = audit(t, s, ['develop', '--since', s.base]);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.ok(result.stdout.includes(`  ${commit.slice(0, 7)} pushed straight onto the branch (1 commit): NOT AS ASKED`), result.stdout);

  // The limit the help text states. Git does not write down when a push happened, so a record
  // that is made after the push cannot be told from one that was made before it.
  gateAndSend(s.work);
  assert.equal(audit(t, s, ['develop', '--since', s.base]).status, 0);
});

// --- what landed is what was tested ---

test('a merge whose result is not the commit that was merged in is named', (t) => {
  const s = scene(t);
  // The commit that wants in is gated. Meanwhile the branch moves, and nobody gates the merged result.
  const commit = commitFile(s.work, 'data.txt', 'changed\n');
  gateAndSend(s.work);
  assert.equal(gitIn(s.work, 'switch', '--quiet', '--detach', 'origin/develop').status, 0);
  const moved = commitFile(s.work, 'other.txt', 'someone else got in first\n');
  assert.equal(runCli(s.work, ['gate', '--level', 'G0']).status, 0);
  assert.equal(runCli(s.work, ['send']).status, 0);
  assert.equal(gitIn(s.work, 'push', '--quiet', 'origin', 'HEAD:develop').status, 0);
  assert.equal(gitIn(s.work, 'switch', '--quiet', 'feature/thing').status, 0);
  assert.equal(gitIn(s.work, 'fetch', '--quiet', 'origin').status, 0);
  mergeInto(s, 'develop', commit);

  const result = audit(t, s, ['develop', '--since', moved]);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.ok(
    result.stdout.includes(`      result: NOT WHAT WAS TESTED. The merge holds files that are not the same as in commit ${commit.slice(0, 7)}`),
    result.stdout,
  );
  assert.match(result.stdout, /\n {6}record: G0 record, passed/);
});

// --- the edges ---

test('before the branch held a policy, nothing was asked', (t) => {
  const work = tempRepo(t, {});
  const remote = addRemote(t, work);
  assert.equal(gitIn(work, 'push', '--quiet', 'origin', 'feature/thing:main').status, 0);
  const base = head(work);
  const owner = testKey(t);
  commitFile(work, 'gotreceipts.json', `${JSON.stringify(policyFor(owner), null, 2)}\n`);
  assert.equal(gitIn(work, 'push', '--quiet', 'origin', 'feature/thing:main').status, 0);

  const result = audit(t, { work, remote, owner, base }, ['main', '--since', base]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /pushed straight onto the branch \(1 commit\): OK\n {6}"main" held no policy before this, so nothing was asked\n/);
});

test('without "--since" only the newest commit is looked at, and an id of zeros means the same', (t) => {
  const s = scene(t);
  const first = commitFile(s.work, 'data.txt', 'first\n');
  mergeInto(s, 'develop', first);
  const second = commitFile(s.work, 'data.txt', 'second\n');
  gateAndSend(s.work);
  const secondMerge = mergeInto(s, 'develop', second);

  for (const args of [['develop'], ['develop', '--since', '0'.repeat(40)]]) {
    const result = audit(t, s, args);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /^gotreceipts audit: the last entry into "develop" on origin\n/);
    assert.ok(result.stdout.includes(`  ${secondMerge.slice(0, 7)} merged commit ${second.slice(0, 7)}: OK`), result.stdout);
    assert.doesNotMatch(result.stdout, new RegExp(first.slice(0, 7)));
  }

  const nothing = audit(t, s, ['develop', '--since', secondMerge]);
  assert.equal(nothing.status, 0, nothing.stdout + nothing.stderr);
  assert.equal(lastLine(nothing.stdout), `VERDICT: PASS (nothing entered "develop" after commit ${secondMerge.slice(0, 7)})`);
});

test('the audit cannot run on part of the history, or from a commit that is not on the branch', (t) => {
  const s = scene(t);
  const commit = commitFile(s.work, 'data.txt', 'changed\n');
  gateAndSend(s.work);
  mergeInto(s, 'develop', commit);

  // A clone with only the newest commit, as a CI checkout is unless it is told otherwise.
  const address = `file:///${s.remote.replace(/\\/g, '/').replace(/^\//, '')}`;
  const folder = cloneOf(t, address, '--depth', '1', '--branch', 'develop');
  const shallow = runCli(folder, ['audit', 'develop']);
  assert.equal(shallow.status, 2, shallow.stdout + shallow.stderr);
  assert.match(shallow.stderr, /CANNOT RUN: this clone holds only part of the history, so what entered the branch cannot be read/);
  assert.match(shallow.stderr, /fetch-depth: 0/);

  // The commit that was merged in came from the side. It is not on the branch's own line.
  const side = audit(t, s, ['develop', '--since', commit]);
  assert.equal(side.status, 2, side.stdout + side.stderr);
  assert.match(side.stderr, new RegExp(`CANNOT RUN: commit ${commit.slice(0, 7)} is not on the branch's own line`));

  const noBranch = audit(t, s, []);
  assert.equal(noBranch.status, 2);
  assert.match(noBranch.stderr, /CANNOT RUN: name one branch, for example: gotreceipts audit main/);

  const unknownBranch = audit(t, s, ['no-such-branch']);
  assert.equal(unknownBranch.status, 2);
  assert.match(unknownBranch.stderr, /CANNOT RUN: the remote "origin" holds no branch "no-such-branch", or did not answer/);

  const unknownCommit = audit(t, s, ['develop', '--since', 'no-such-commit']);
  assert.equal(unknownCommit.status, 2);
  assert.match(unknownCommit.stderr, /CANNOT RUN: there is no commit "no-such-commit"/);

  const help = audit(t, s, ['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /^Usage: gotreceipts audit <branch> \[options\]/);
});
