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
  noTempFolder,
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

test('an entry whose signature cannot be checked is "not checked", and that is never a pass', (t) => {
  const s = scene(t);
  const commit = commitFile(s.work, 'data.txt', 'signed\n');
  assert.equal(runCli(s.work, ['gate', '--level', 'G0']).status, 0);
  // With "travel", the record and the approval go to the remote as the owner signs.
  const approved = runCli(s.work, ['approve', '--for', 'main', '--key', s.owner.file], {}, 'approve\n');
  assert.equal(approved.status, 0, approved.stdout + approved.stderr);
  const merge = mergeInto(s, 'main', commit);

  // Everything is in order: the same entry passes where the signature can be checked.
  assert.equal(audit(t, s, ['main', '--since', s.base]).status, 0);

  const result = runCli(cloneOf(t, s.remote), ['audit', 'main', '--since', s.base], noTempFolder(t));
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.ok(result.stdout.includes(`  ${merge.slice(0, 7)} merged commit ${commit.slice(0, 7)}: NOT CHECKED`), result.stdout);
  // Said once: the line does not start with a second "could not be checked".
  assert.match(result.stdout, /\n {6}the approval could not be checked: no temporary folder could be made: /);
  assert.equal(lastLine(result.stdout), 'VERDICT: NOT CHECKED (the entry into "main" could not be checked). That is never a pass.');
  assert.doesNotMatch(result.stdout, /VERDICT: PASS/);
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
  // A squash or rebase merge never leaves a commit with three parents, so that hint is not given here.
  assert.doesNotMatch(without.stdout, /squash/);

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
  // A squash or rebase merge leaves a commit like this one, and the red answer says so.
  assert.match(result.stdout, /\n {6}a squash or rebase merge shows like this too: the audit knows a merge commit and a push\n/);

  // The limit the help text states. Git does not write down when a push happened, so a record
  // that is made after the push cannot be told from one that was made before it.
  gateAndSend(s.work);
  const after = audit(t, s, ['develop', '--since', s.base]);
  assert.equal(after.status, 0);
  assert.doesNotMatch(after.stdout, /squash/);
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

// --- a new branch ---
//
// A branch that is made at a commit of "main" starts with what entered "main" back then.
// Nothing new entered anywhere. So that commit is judged as the entry it was: into "main".
// Judged as an entry into the new branch, it would lack a signature "for the new branch"
// that nobody was ever asked for.

/** What CI gives as "the commit before" for a branch that was not there before. */
const NEW_BRANCH = '0'.repeat(40);

/**
 * A policy with more than one rung. A version branch and develop ask for level G1. A release
 * branch and main ask for G1 too, and for an approval of every commit. A feature branch asks for G0.
 */
function rungsPolicyFor(owner: TestKey): Record<string, unknown> {
  const check = (name: string): Record<string, string> => ({ name, run: 'node checks/pass.js' });
  return ownerPolicy(owner, {
    protected: ['checks'],
    travel: true,
    levels: [
      { name: 'G0', checks: [check('build')] },
      { name: 'G1', checks: [check('extra')] },
    ],
    tiers: [
      { branch: 'feature/*', level: 'G0' },
      { branch: 'develop', level: 'G1' },
      { branch: 'version/*', level: 'G1' },
      { branch: 'release/*', level: 'G1', needsApproval: true },
      { branch: 'main', level: 'G1', needsApproval: true },
    ],
  });
}

/** Runs the gate at level G1 on the commit that is checked out, and sends its record to the remote. */
function gateHighAndSend(repo: string): void {
  const gated = runCli(repo, ['gate', '--level', 'G1']);
  assert.equal(gated.status, 0, gated.stdout + gated.stderr);
  const sent = runCli(repo, ['send']);
  assert.equal(sent.status, 0, sent.stdout + sent.stderr);
}

/** The owner signs the commit that is checked out for "main". With "travel", the approval goes to the remote. */
function approveForMain(s: Scene): void {
  const approved = runCli(s.work, ['approve', '--for', 'main', '--key', s.owner.file], {}, 'approve\n');
  assert.equal(approved.status, 0, approved.stdout + approved.stderr);
}

/** Makes a branch on the remote at a commit, the way a person makes a version branch. */
function newBranch(s: Scene, name: string, commit: string): void {
  const pushed = gitIn(s.work, 'push', '--quiet', 'origin', `${commit}:refs/heads/${name}`);
  assert.equal(pushed.status, 0, pushed.stderr);
}

/** The line that says a commit is judged as the entry into another branch that it was. */
function enteredBefore(other: string, branch: string): string {
  return `      this commit entered "${other}" before. It is judged as that entry: "${other}" asks for at least as much as "${branch}"\n`;
}

test('a new branch that starts at the newest commit of "main" holds nothing new: the commit is judged as the entry into "main" it was', (t) => {
  const s = scene(t, rungsPolicyFor);
  // A change to a protected file, with its record and the owner's signature for "main".
  const commit = commitFile(s.work, 'checks/pass.js', "console.log('another check');\n");
  gateHighAndSend(s.work);
  approveForMain(s);
  const merge = mergeInto(s, 'main', commit);
  assert.equal(audit(t, s, ['main', '--since', s.base]).status, 0);

  newBranch(s, 'version/1.0', merge);
  const result = audit(t, s, ['version/1.0', '--since', NEW_BRANCH]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(result.stdout.includes(`  ${merge.slice(0, 7)} merged commit ${commit.slice(0, 7)}: OK\n${enteredBefore('main', 'version/1.0')}`), result.stdout);
  assert.ok(result.stdout.includes(`      policy: the one "main" held before, at commit ${s.base.slice(0, 7)}\n`), result.stdout);
  assert.match(result.stdout, /\n {6}1 protected file is not the same as on "main" before: checks\/pass\.js\n/);
  assert.match(result.stdout, /\n {6}record: G1 record, passed 0\.0 hours before, as level G1 asked\n/);
  assert.match(
    result.stdout,
    /\n {6}approval: by owner, 0\.0 hours before\. Needed because every commit that enters "main" needs one, and it would change a protected file\n/,
  );
  assert.equal(lastLine(result.stdout), 'VERDICT: PASS (the entry into "version/1.0" had what the policy asked for)');
});

test('the same holds for a new branch that starts further back on "main"', (t) => {
  const s = scene(t, rungsPolicyFor);
  commitFile(s.work, 'checks/pass.js', "console.log('another check');\n");
  gateHighAndSend(s.work);
  approveForMain(s);
  const firstMerge = mergeInto(s, 'main', head(s.work));

  commitFile(s.work, 'data.txt', 'later\n');
  gateHighAndSend(s.work);
  approveForMain(s);
  mergeInto(s, 'main', head(s.work));

  // The branch is made at the commit "main" pointed to one merge ago.
  newBranch(s, 'version/1.0', firstMerge);
  const result = audit(t, s, ['version/1.0', '--since', NEW_BRANCH]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(result.stdout.includes(enteredBefore('main', 'version/1.0')), result.stdout);
  assert.equal(lastLine(result.stdout), 'VERDICT: PASS (the entry into "version/1.0" had what the policy asked for)');
});

test('a commit that came into "main" from the side was never what "main" pointed to: a new branch there is judged as its own entry', (t) => {
  const s = scene(t, rungsPolicyFor);
  const commit = commitFile(s.work, 'checks/pass.js', "console.log('another check');\n");
  gateHighAndSend(s.work);
  approveForMain(s);
  mergeInto(s, 'main', commit);

  // Not the merge: the commit that was merged in. "main" holds it, and never pointed to it.
  newBranch(s, 'version/1.0', commit);
  const result = audit(t, s, ['version/1.0', '--since', NEW_BRANCH]);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.doesNotMatch(result.stdout, /entered "main" before/);
  assert.match(
    result.stdout,
    /\n {6}approval: NONE THAT COUNTS \(there is no approval of this commit for "version\/1\.0"\)\. Needed because it would change a protected file\n/,
  );
});

test('a commit that entered "main" without its signature is not excused on a new branch', (t) => {
  const s = scene(t, rungsPolicyFor);
  // Merged around the tool: a record, and no signature.
  const commit = commitFile(s.work, 'checks/pass.js', "console.log('a weaker check');\n");
  gateHighAndSend(s.work);
  const merge = mergeInto(s, 'main', commit);
  assert.equal(audit(t, s, ['main', '--since', s.base]).status, 1);

  newBranch(s, 'version/1.0', merge);
  const result = audit(t, s, ['version/1.0', '--since', NEW_BRANCH]);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.ok(result.stdout.includes(`  ${merge.slice(0, 7)} merged commit ${commit.slice(0, 7)}: NOT AS ASKED`), result.stdout);
  assert.doesNotMatch(result.stdout, /entered "main" before/);
  assert.match(result.stdout, /approval: NONE THAT COUNTS \(there is no approval of this commit for "version\/1\.0"\)/);
  assert.match(result.stdout, /VERDICT: FAIL \(the entry into "version\/1\.0" had not what the policy asked for\)/);
});

test('a branch that asks for less does not speak for a new branch that asks for more', (t) => {
  const s = scene(t, rungsPolicyFor);
  // On a feature branch of the remote, with the record a feature branch needs and no more.
  const commit = commitFile(s.work, 'data.txt', 'changed\n');
  gateAndSend(s.work);
  assert.equal(gitIn(s.work, 'push', '--quiet', 'origin', 'feature/thing').status, 0);

  newBranch(s, 'version/1.0', commit);
  const result = audit(t, s, ['version/1.0', '--since', NEW_BRANCH]);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.doesNotMatch(result.stdout, /entered "feature\/thing" before/);
  assert.match(result.stdout, /\n {6}record: NONE THAT COUNTS for level G1 /);
});

test('a branch that asks for no approval does not speak for a new branch that asks for one of every commit', (t) => {
  const s = scene(t, rungsPolicyFor);
  const commit = commitFile(s.work, 'data.txt', 'changed\n');
  gateHighAndSend(s.work);
  const merge = mergeInto(s, 'develop', commit);
  assert.equal(audit(t, s, ['develop', '--since', s.base]).status, 0);

  newBranch(s, 'release/1', merge);
  const result = audit(t, s, ['release/1', '--since', NEW_BRANCH]);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.doesNotMatch(result.stdout, /entered "develop" before/);
  assert.match(
    result.stdout,
    /\n {6}approval: NONE THAT COUNTS \(there is no approval of this commit for "release\/1"\)\. Needed because every commit that enters "release\/1" needs one\n/,
  );

  // The other way round it holds: a version branch asks for no more than develop does.
  newBranch(s, 'version/1.0', merge);
  const lower = audit(t, s, ['version/1.0', '--since', NEW_BRANCH]);
  assert.equal(lower.status, 0, lower.stdout + lower.stderr);
  assert.ok(lower.stdout.includes(enteredBefore('develop', 'version/1.0')), lower.stdout);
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
