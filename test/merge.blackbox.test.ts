// Outside-in tests for "gotreceipts merge".
//
// GitHub is played by a second repository and by a stand-in for the "gh" tool (helpers/fake-gh.ts).
// The stand-in writes down every request it gets, so the central claim can be checked directly:
// without a valid record, GitHub is never asked to merge.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

import { startChecksAgain } from '../src/approval/github-checks.ts';
import {
  addRemote,
  cliPath,
  cloneOf,
  commitAt,
  gitIn,
  head,
  lastLine,
  noTempFolder,
  receiptsOnRemote,
  runCli,
  tempRepo,
  testKey,
  writeIn,
  type TestKey,
} from './helpers/temp-repo.ts';

/** A feature branch needs G0. Entering main needs G1. The branch "notes" has no level. */
const POLICY = {
  schema: 1,
  levels: [
    { name: 'G0', checks: [{ name: 'build', run: 'node checks/pass.js' }] },
    { name: 'G1', checks: [{ name: 'extra', run: 'node checks/pass.js' }] },
  ],
  tiers: [
    { branch: 'feature/*', level: 'G0' },
    { branch: 'main', level: 'G1' },
  ],
};

const fakeGh = fileURLToPath(new URL('./helpers/fake-gh.ts', import.meta.url));

interface Scene {
  readonly repo: string;
  readonly remote: string;
  /** The commit the pull request would merge. */
  readonly head: string;
  /** The environment that makes the tool talk to the stand-in. */
  readonly env: Record<string, string>;
  /** Changes what the stand-in knows, as if something happened on GitHub. */
  change(update: (state: Record<string, any>) => void): void;
  /** What the stand-in knows now. */
  state(): Record<string, any>;
  /** Every request the stand-in got, as lists of arguments. */
  requests(): string[][];
  mergeRequests(): string[][];
}

/**
 * A repository with a feature branch one commit ahead of the target branch, both pushed,
 * and a pull request #7 from the one into the other.
 */
function scene(t: TestContext, base = 'main', withPolicy = true, policy: unknown = POLICY): Scene {
  const repo = tempRepo(t, withPolicy ? { policy } : {});
  const remote = addRemote(t, repo);
  assert.equal(gitIn(repo, 'push', '--quiet', 'origin', `feature/thing:${base}`).status, 0);

  writeIn(repo, 'data.txt', 'the change of the pull request\n');
  assert.equal(gitIn(repo, 'commit', '--quiet', '--all', '-m', 'test: the change').status, 0);
  assert.equal(gitIn(repo, 'push', '--quiet', 'origin', 'feature/thing').status, 0);

  const statePath = join(remote, 'fake-gh-state.json');
  const logPath = join(remote, 'fake-gh-log.txt');
  const state = {
    remote,
    log: logPath,
    pr: {
      number: 7,
      state: 'OPEN',
      isDraft: false,
      headRefName: 'feature/thing',
      baseRefName: base,
      url: 'https://github.com/example/demo/pull/7',
    },
  };
  writeFileSync(statePath, JSON.stringify(state, null, 2));

  const requests = (): string[][] =>
    existsSync(logPath)
      ? readFileSync(logPath, 'utf8')
          .split('\n')
          .filter((line) => line !== '')
          .map((line) => JSON.parse(line) as string[])
      : [];

  return {
    repo,
    remote,
    head: head(repo),
    env: { GOTRECEIPTS_GH_COMMAND: JSON.stringify([process.execPath, fakeGh]), FAKE_GH_STATE: statePath },
    change(update) {
      const current = JSON.parse(readFileSync(statePath, 'utf8')) as Record<string, any>;
      update(current);
      writeFileSync(statePath, JSON.stringify(current, null, 2));
    },
    state: () => JSON.parse(readFileSync(statePath, 'utf8')) as Record<string, any>,
    requests,
    mergeRequests: () => requests().filter((request) => request[1] === 'merge'),
  };
}

/** Adds a commit to a branch on the remote that the feature branch does not contain. */
function moveBase(s: Scene, file: string, content: string, base = 'main'): string {
  assert.equal(gitIn(s.repo, 'switch', '--quiet', '--detach', `origin/${base}`).status, 0);
  writeIn(s.repo, file, content);
  assert.equal(gitIn(s.repo, 'add', '--all').status, 0);
  assert.equal(gitIn(s.repo, 'commit', '--quiet', '-m', 'test: someone else got in first').status, 0);
  const commit = head(s.repo);
  assert.equal(gitIn(s.repo, 'switch', '--quiet', 'feature/thing').status, 0);
  return commit;
}

// --- the central claim ---

test('without a record, the merge is refused and GitHub is never asked to merge', (t) => {
  const s = scene(t);
  const before = commitAt(s.remote, 'refs/heads/main');

  const result = runCli(s.repo, ['merge', '7'], s.env);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /gotreceipts merge: pull request #7, feature\/thing into main/);
  assert.match(result.stdout, new RegExp(`commit ${s.head.slice(0, 7)} needs level G1`));
  assert.match(result.stdout, /VERDICT: REFUSED \(there is no record for this commit\)\. Nothing was merged\./);
  assert.equal(lastLine(result.stdout), 'To make a record: gotreceipts gate --for main');

  assert.deepEqual(s.mergeRequests(), []);
  assert.equal(commitAt(s.remote, 'refs/heads/main'), before);
});

test('a record of a lower level is not enough', (t) => {
  const s = scene(t);
  assert.equal(runCli(s.repo, ['gate']).status, 0, 'G0, the level of the feature branch');

  const result = runCli(s.repo, ['merge', '7'], s.env);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /G0 record, passed 0\.0 hours ago: its level is below G1/);
  assert.deepEqual(s.mergeRequests(), []);
});

test('with a valid record, the pull request is merged, pinned to the tested commit', (t) => {
  const s = scene(t);
  assert.equal(runCli(s.repo, ['gate', '--for', 'main']).status, 0);

  const result = runCli(s.repo, ['merge', '7'], s.env);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /G1 record, passed 0\.0 hours ago, under the current policy/);
  assert.match(result.stdout, new RegExp(`the merged result holds exactly the files of commit ${s.head.slice(0, 7)}`));
  assert.match(result.stdout, /gh: Merged pull request #7/);
  assert.match(result.stdout, /merged as \w{7}, which holds exactly the tested files/);
  assert.equal(lastLine(result.stdout), `VERDICT: MERGED (pull request #7, commit ${s.head.slice(0, 7)} into main)`);
  // A merge commit is what the audit knows, so there is nothing to say about the method.
  assert.doesNotMatch(result.stdout, /method:/);

  assert.deepEqual(s.mergeRequests(), [['pr', 'merge', '7', '--merge', '--match-head-commit', s.head]]);
  assert.equal(commitAt(s.remote, 'refs/heads/main^{tree}'), commitAt(s.repo, `${s.head}^{tree}`));
});

// --- the merged result ---

test('when the target branch holds changes the commit does not, the merge is refused before GitHub is asked', (t) => {
  const s = scene(t);
  assert.equal(runCli(s.repo, ['gate', '--for', 'main']).status, 0);
  const moved = moveBase(s, 'other.txt', 'a change the feature branch has never seen\n');
  assert.equal(gitIn(s.repo, 'push', '--quiet', 'origin', `${moved}:main`).status, 0);

  const result = runCli(s.repo, ['merge', '7'], s.env);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /VERDICT: REFUSED \(the merged result would not be what was tested\)\. Nothing was merged\./);
  assert.match(result.stdout, /"main" holds changes that commit \w{7} does not contain/);
  assert.equal(lastLine(result.stdout), 'Merge main into the branch, run the gate on the new commit, and merge again.');
  assert.deepEqual(s.mergeRequests(), []);
});

test('the newest state of the target branch is asked from the remote, not taken from an old download', (t) => {
  const s = scene(t);
  assert.equal(runCli(s.repo, ['gate', '--for', 'main']).status, 0);
  const moved = moveBase(s, 'other.txt', 'pushed without this clone noticing\n');
  // Pushed straight to the remote by commit id, then the local memory of it is wound back.
  assert.equal(gitIn(s.repo, 'push', '--quiet', 'origin', `${moved}:main`).status, 0);
  assert.equal(gitIn(s.repo, 'update-ref', 'refs/remotes/origin/main', `${s.head}~1`).status, 0);

  const result = runCli(s.repo, ['merge', '7'], s.env);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /the merged result would not be what was tested/);
});

test('a commit that conflicts with the target branch is refused', (t) => {
  const s = scene(t);
  assert.equal(runCli(s.repo, ['gate', '--for', 'main']).status, 0);
  const moved = moveBase(s, 'data.txt', 'a different change to the same line\n');
  assert.equal(gitIn(s.repo, 'push', '--quiet', 'origin', `${moved}:main`).status, 0);

  const result = runCli(s.repo, ['merge', '7'], s.env);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /VERDICT: REFUSED \(commit \w{7} conflicts with "main"\)\. Nothing was merged\./);
  assert.deepEqual(s.mergeRequests(), []);
});

test('when the target branch moves during the merge itself, the result is reported as not tested', (t) => {
  const s = scene(t);
  assert.equal(runCli(s.repo, ['gate', '--for', 'main']).status, 0);
  // The commit exists on the remote, but main only jumps to it at the moment of the merge.
  const moved = moveBase(s, 'other.txt', 'someone else, at the same moment\n');
  assert.equal(gitIn(s.repo, 'push', '--quiet', 'origin', `${moved}:refs/heads/waiting`).status, 0);
  s.change((state) => {
    state.moveBaseTo = moved;
  });

  const result = runCli(s.repo, ['merge', '7'], s.env);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /VERDICT: MERGED, BUT NOT AS TESTED \(commit \w{7} on main holds files that no gate has seen\)/);
  assert.match(result.stdout, /"main" moved in the moment between the check and the merge\./);
  assert.match(lastLine(result.stdout), /^Run the gate on it now: gotreceipts gate --for main {3}\(with commit \w{7} checked out\)$/);
  assert.equal(s.mergeRequests().length, 1);
});

test('when GitHub does not show the pull request as merged yet, the answer is "not confirmed", and never "merged"', (t) => {
  const s = scene(t);
  assert.equal(runCli(s.repo, ['gate', '--for', 'main']).status, 0);
  s.change((state) => {
    state.staysOpenAfterMerge = true;
  });

  const result = runCli(s.repo, ['merge', '7'], s.env);
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stdout, /gh: Merged pull request #7/);
  assert.match(result.stdout, /VERDICT: NOT CONFIRMED \(GitHub accepted the request, and does not show the pull request as merged yet\)/);
  assert.equal(lastLine(result.stdout), 'Look at it: gh pr view 7');
  assert.doesNotMatch(result.stdout, /VERDICT: MERGED/);
  assert.equal(s.mergeRequests().length, 1);
});

test('when the merge commit cannot be downloaded, the answer is "merged, not compared", and that is not a pass', (t) => {
  const s = scene(t);
  assert.equal(runCli(s.repo, ['gate', '--for', 'main']).status, 0);
  const notThere = 'a'.repeat(40);
  s.change((state) => {
    state.nameAsMergeCommit = notThere;
  });

  const result = runCli(s.repo, ['merge', '7'], s.env);
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.equal(
    lastLine(result.stdout),
    `VERDICT: MERGED, NOT COMPARED (commit ${notThere.slice(0, 7)} on main could not be downloaded to compare it with what was tested)`,
  );
  assert.doesNotMatch(result.stdout, /which holds exactly the tested files/);
  assert.equal(s.mergeRequests().length, 1);
});

// --- the pull request itself ---

test('a pull request that is not open, or is a draft, is refused', (t) => {
  const s = scene(t);
  assert.equal(runCli(s.repo, ['gate', '--for', 'main']).status, 0);

  for (const state of ['MERGED', 'CLOSED']) {
    s.change((current) => {
      current.pr.state = state;
    });
    const result = runCli(s.repo, ['merge', '7'], s.env);
    assert.equal(result.status, 1, state);
    assert.match(result.stdout, new RegExp(`pull request #7 is not open: GitHub shows it as ${state.toLowerCase()}`));
  }

  s.change((current) => {
    current.pr.state = 'OPEN';
    current.pr.isDraft = true;
  });
  const draft = runCli(s.repo, ['merge', '7'], s.env);
  assert.equal(draft.status, 1);
  assert.match(draft.stdout, /VERDICT: REFUSED \(pull request #7 is a draft\)/);
  assert.deepEqual(s.mergeRequests(), []);
});

test('the record must be of the commit GitHub has, not of the commit that is checked out', (t) => {
  const s = scene(t);
  // A newer commit is gated locally, and never pushed. The pull request still points to the older one.
  writeIn(s.repo, 'data.txt', 'a newer local change\n');
  gitIn(s.repo, 'commit', '--quiet', '--all', '-m', 'test: not pushed');
  assert.equal(runCli(s.repo, ['gate', '--for', 'main']).status, 0);

  const result = runCli(s.repo, ['merge', '7'], s.env);
  assert.equal(result.status, 1);
  assert.match(result.stdout, new RegExp(`commit ${s.head.slice(0, 7)} needs level G1`));
  assert.equal(lastLine(result.stdout), `To make a record: gotreceipts gate --for main   (with commit ${s.head.slice(0, 7)} checked out)`);
  assert.deepEqual(s.mergeRequests(), []);
});

test('a branch with no level is merged without a record, and the output says so', (t) => {
  const s = scene(t, 'notes');

  const result = runCli(s.repo, ['merge', '7'], s.env);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /the policy sets no level for "notes", so no record is needed/);
  assert.equal(lastLine(result.stdout), `VERDICT: MERGED (pull request #7, commit ${s.head.slice(0, 7)} into notes, a branch with no level)`);
  assert.deepEqual(s.mergeRequests(), [['pr', 'merge', '7', '--merge', '--match-head-commit', s.head]]);
});

test('when GitHub refuses the merge, the answer says so and gives its reason', (t) => {
  const s = scene(t);
  assert.equal(runCli(s.repo, ['gate', '--for', 'main']).status, 0);
  s.change((state) => {
    state.refuseMerge = 'GraphQL: Required status check "CI passed" is expected. (mergePullRequest)';
  });

  const result = runCli(s.repo, ['merge', '7'], s.env);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /VERDICT: REFUSED \(GitHub did not merge the pull request\)\. Nothing was merged\./);
  assert.equal(lastLine(result.stdout), 'GitHub said: GraphQL: Required status check "CI passed" is expected. (mergePullRequest)');
});

// --- options, and things that cannot run ---

test('the merge method and the commit message are handed on to GitHub', (t) => {
  const s = scene(t);
  assert.equal(runCli(s.repo, ['gate', '--for', 'main']).status, 0);

  const result = runCli(s.repo, ['merge', '#7', '--method', 'squash', '--subject', 'one line', '--body', 'more words'], s.env);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(s.mergeRequests(), [
    ['pr', 'merge', '7', '--squash', '--match-head-commit', s.head, '--subject', 'one line', '--body', 'more words'],
  ]);
  // What this method means for the audit is said before GitHub is asked, while it can still be stopped.
  assert.match(
    result.stdout,
    /\n {2}method: squash\. The audit knows a merge commit and a push: it will show this merge as a push without a record\n {2}asking GitHub to merge commit /,
  );
});

test('a missing or odd pull request number, or an unknown method, cannot run', (t) => {
  const s = scene(t);
  for (const args of [['merge'], ['merge', 'seven'], ['merge', '0'], ['merge', '7', '8'], ['merge', '7', '--method', 'fast']]) {
    const result = runCli(s.repo, args, s.env);
    assert.equal(result.status, 2, args.join(' '));
    assert.match(result.stderr, /CANNOT RUN/, args.join(' '));
  }
  assert.equal(runCli(s.repo, ['merge', '--help']).status, 0);
  assert.deepEqual(s.requests(), [], 'GitHub was not asked anything');
});

test('when the GitHub tool is missing or fails, the command cannot run', (t) => {
  const s = scene(t);
  assert.equal(runCli(s.repo, ['gate', '--for', 'main']).status, 0);

  const missing = runCli(s.repo, ['merge', '7'], { GOTRECEIPTS_GH_COMMAND: JSON.stringify([join(s.remote, 'no-such-program')]) });
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /CANNOT RUN: GitHub could not be asked about pull request #7: the GitHub command line tool "gh" could not be started/);

  s.change((state) => {
    state.failView = 'HTTP 401: Bad credentials';
  });
  const failing = runCli(s.repo, ['merge', '7'], s.env);
  assert.equal(failing.status, 2);
  assert.match(failing.stderr, /GitHub could not be asked about pull request #7: HTTP 401: Bad credentials/);
  assert.deepEqual(s.mergeRequests(), []);
});

test('without a committed policy the command cannot run', (t) => {
  const s = scene(t, 'main', false);
  const result = runCli(s.repo, ['merge', '7'], s.env);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /gotreceipts merge: CANNOT RUN: commit \w{7} holds no policy file \(gotreceipts\.json\)/);
  assert.deepEqual(s.mergeRequests(), []);
});

// --- which policy counts ---

test('a pull request that takes the level off its target branch is still judged by the policy on that branch', (t) => {
  const s = scene(t);
  // The pull request's own copy of the policy no longer sets a level for main.
  writeIn(s.repo, 'gotreceipts.json', `${JSON.stringify({ ...POLICY, tiers: [POLICY.tiers[0]] }, null, 2)}\n`);
  assert.equal(gitIn(s.repo, 'commit', '--quiet', '--all', '-m', 'test: main needs nothing').status, 0);
  assert.equal(gitIn(s.repo, 'push', '--quiet', 'origin', 'feature/thing').status, 0);

  const result = runCli(s.repo, ['merge', '7'], s.env);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /policy: the one on origin\/main, at commit \w{7}/);
  assert.match(result.stdout, /this commit changes the policy file\. It is judged by the policy that is already on origin\/main/);
  assert.match(result.stdout, /1 protected file is not the same as on origin\/main: gotreceipts\.json/);
  assert.match(result.stdout, /commit \w{7} needs level G1/);
  assert.match(result.stdout, /VERDICT: REFUSED \(there is no record for this commit\)\. Nothing was merged\./);
  assert.deepEqual(s.mergeRequests(), []);
});

test('a record made under the easier policy of the pull request itself does not merge it', (t) => {
  const s = scene(t);
  // The pull request swaps the check of G1 for another one, and gates itself under that.
  const easier = structuredClone(POLICY);
  easier.levels[1]!.checks[0]!.name = 'easier';
  writeIn(s.repo, 'gotreceipts.json', `${JSON.stringify(easier, null, 2)}\n`);
  assert.equal(gitIn(s.repo, 'commit', '--quiet', '--all', '-m', 'test: an easier G1').status, 0);
  assert.equal(gitIn(s.repo, 'push', '--quiet', 'origin', 'feature/thing').status, 0);
  assert.equal(runCli(s.repo, ['gate', '--level', 'G1']).status, 0, 'its own policy passes');

  const result = runCli(s.repo, ['merge', '7'], s.env);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /G1 record, passed 0\.0 hours ago: it was made under a different policy than the current one/);
  assert.equal(lastLine(result.stdout), 'To make a record: gotreceipts gate --for main');
  assert.deepEqual(s.mergeRequests(), []);
});

test('the policy is the one the remote has now, not the one this clone remembers', (t) => {
  const s = scene(t);
  assert.equal(runCli(s.repo, ['gate', '--for', 'main']).status, 0);
  // A stricter policy reaches main on the remote, and the local memory of main is wound back.
  const stricter = structuredClone(POLICY);
  stricter.levels[1]!.checks.push({ name: 'added-later', run: 'node checks/pass.js' });
  const moved = moveBase(s, 'gotreceipts.json', `${JSON.stringify(stricter, null, 2)}\n`);
  assert.equal(gitIn(s.repo, 'push', '--quiet', 'origin', `${moved}:main`).status, 0);
  assert.equal(gitIn(s.repo, 'update-ref', 'refs/remotes/origin/main', `${s.head}~1`).status, 0);

  const result = runCli(s.repo, ['merge', '7'], s.env);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, new RegExp(`policy: the one on origin/main, at commit ${moved.slice(0, 7)}`));
  assert.match(result.stdout, /it was made under a different policy than the current one/);
  assert.deepEqual(s.mergeRequests(), []);
});

// --- the approval ---

/** The same policy, with one signer, and with main asking for an approval of every commit. */
function approvalPolicy(owner: TestKey): unknown {
  return {
    ...POLICY,
    tiers: [POLICY.tiers[0], { branch: 'main', level: 'G1', needsApproval: true }],
    approval: { signers: [{ name: 'owner', key: owner.publicKey }] },
  };
}

test('into a branch that asks for an approval, nothing is merged without one, and GitHub is never asked', (t) => {
  const owner = testKey(t);
  const s = scene(t, 'main', true, approvalPolicy(owner));
  const short = s.head.slice(0, 7);
  assert.equal(runCli(s.repo, ['gate', '--for', 'main']).status, 0);

  const result = runCli(s.repo, ['merge', '7'], s.env);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /G1 record, passed 0\.0 hours ago, under the current policy/);
  assert.match(result.stdout, /approval: needed, because every commit that enters "main" needs one/);
  assert.match(result.stdout, /there is no approval of this commit for "main"/);
  assert.ok(
    result.stdout.includes(`VERDICT: REFUSED (commit ${short} has its record, and no valid approval for "main"). Nothing was merged.`),
    result.stdout,
  );
  assert.equal(lastLine(result.stdout), `  gotreceipts approve ${short} --for main`);
  assert.deepEqual(s.mergeRequests(), []);
});

test('the owner approves the pull request by its number, and then it is merged', (t) => {
  const owner = testKey(t);
  const s = scene(t, 'main', true, approvalPolicy(owner));
  const short = s.head.slice(0, 7);
  assert.equal(runCli(s.repo, ['gate', '--for', 'main']).status, 0);

  const approved = runCli(s.repo, ['approve', '--pr', '7', '--key', owner.file], s.env, 'approve\n');
  assert.equal(approved.status, 0, approved.stdout + approved.stderr);
  assert.ok(approved.stdout.includes(`gotreceipts approve: commit ${short} into "main"`), approved.stdout);
  assert.match(approved.stdout, /policy: the one on origin\/main, at commit \w{7}/);
  assert.equal(lastLine(approved.stdout), `VERDICT: APPROVED (commit ${short} into "main", by owner)`);

  const result = runCli(s.repo, ['merge', '7'], s.env);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /approved by owner, 0\.0 hours ago/);
  assert.equal(lastLine(result.stdout), `VERDICT: MERGED (pull request #7, commit ${short} into main)`);
  assert.deepEqual(s.mergeRequests(), [['pr', 'merge', '7', '--merge', '--match-head-commit', s.head]]);
});

test('when the signature cannot be checked, the merge cannot run, and GitHub is never asked to merge', (t) => {
  const owner = testKey(t);
  const s = scene(t, 'main', true, approvalPolicy(owner));
  assert.equal(runCli(s.repo, ['gate', '--for', 'main']).status, 0);
  assert.equal(runCli(s.repo, ['approve', '--pr', '7', '--key', owner.file], s.env, 'approve\n').status, 0);
  const before = commitAt(s.remote, 'refs/heads/main');

  // The approval is good. Only the check of its signature cannot be made.
  const result = runCli(s.repo, ['merge', '7'], { ...s.env, ...noTempFolder(t) });
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stderr, /gotreceipts merge: CANNOT RUN: the approval could not be checked: no temporary folder could be made: /);
  assert.match(result.stdout, /G1 record, passed 0\.0 hours ago, under the current policy/);
  assert.doesNotMatch(result.stdout, /VERDICT/);
  assert.deepEqual(s.mergeRequests(), []);
  assert.equal(commitAt(s.remote, 'refs/heads/main'), before);
});

test('"approve --pr" cannot run for a pull request that is closed, or that GitHub does not know', (t) => {
  const owner = testKey(t);
  const s = scene(t, 'main', true, approvalPolicy(owner));

  s.change((state) => {
    state['pr'].state = 'MERGED';
  });
  const closed = runCli(s.repo, ['approve', '--pr', '7', '--key', owner.file], s.env, 'approve\n');
  assert.equal(closed.status, 2);
  assert.match(closed.stderr, /CANNOT RUN: pull request #7 is not open: GitHub shows it as merged/);

  s.change((state) => {
    state['failView'] = 'no pull requests found';
  });
  const unknown = runCli(s.repo, ['approve', '--pr', '7', '--key', owner.file], s.env, 'approve\n');
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /CANNOT RUN: GitHub could not be asked about pull request #7/);
});

// --- records and approvals that travel ---

/** The approval policy, and the word that makes records and approvals travel. */
function travelPolicy(owner: TestKey): unknown {
  return { ...(approvalPolicy(owner) as Record<string, unknown>), travel: true };
}

test('with "travel", what opened the door is on the remote before the merge', (t) => {
  const owner = testKey(t);
  const s = scene(t, 'main', true, travelPolicy(owner));
  const short = s.head.slice(0, 7);
  assert.equal(runCli(s.repo, ['gate', '--for', 'main']).status, 0);

  // Without an approval the door stays shut, and nothing is sent for a merge that did not happen.
  const refused = runCli(s.repo, ['merge', '7'], s.env);
  assert.equal(refused.status, 1, refused.stdout + refused.stderr);
  assert.equal(receiptsOnRemote(s.remote, s.head), '');

  // "approve" sends as it signs. The name is then taken off the remote again, as if the
  // approval had been signed while the remote could not be reached: the merge must send it.
  const approved = runCli(s.repo, ['approve', '--pr', '7', '--key', owner.file], s.env, 'approve\n');
  assert.equal(approved.status, 0, approved.stdout + approved.stderr);
  assert.match(approved.stdout, /\n {2}sent to origin: 1 record and 1 approval\n/);
  assert.equal(gitIn(s.repo, 'push', '--quiet', 'origin', `:refs/gotreceipts/${s.head}`).status, 0);
  assert.equal(receiptsOnRemote(s.remote, s.head), '');

  const result = runCli(s.repo, ['merge', '7'], s.env);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /\n {2}sent to origin: 1 record and 1 approval\n {2}asking GitHub to merge commit/);
  assert.equal(lastLine(result.stdout), `VERDICT: MERGED (pull request #7, commit ${short} into main)`);
  assert.notEqual(receiptsOnRemote(s.remote, s.head), '');
  assert.deepEqual(
    gitIn(s.remote, 'ls-tree', '-r', '--name-only', `refs/gotreceipts/${s.head}`).stdout.trim().split('\n'),
    ['approvals/main.json', 'approvals/main.json.sig', 'records/G1.json'],
  );
});

test('with "travel", another clone merges with the record and the approval it gets from the remote', (t) => {
  const owner = testKey(t);
  const s = scene(t, 'main', true, travelPolicy(owner));
  const short = s.head.slice(0, 7);
  assert.equal(runCli(s.repo, ['gate', '--for', 'main']).status, 0);
  assert.equal(runCli(s.repo, ['approve', '--pr', '7', '--key', owner.file], s.env, 'approve\n').status, 0);

  const other = cloneOf(t, s.remote);

  const result = runCli(other, ['merge', '7'], s.env);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /\n {2}fetched from origin: 1 record and 1 approval\n/);
  assert.match(result.stdout, /G1 record, passed 0\.0 hours ago, under the current policy/);
  assert.match(result.stdout, /approved by owner, 0\.0 hours ago/);
  assert.match(result.stdout, /\n {2}origin already holds the records and approvals of this commit\n/);
  assert.equal(lastLine(result.stdout), `VERDICT: MERGED (pull request #7, commit ${short} into main)`);
});

test('without "travel", the merge asks the remote for nothing and sends nothing', (t) => {
  const owner = testKey(t);
  const s = scene(t, 'main', true, approvalPolicy(owner));
  assert.equal(runCli(s.repo, ['gate', '--for', 'main']).status, 0);
  assert.equal(runCli(s.repo, ['approve', '--pr', '7', '--key', owner.file], s.env, 'approve\n').status, 0);

  const result = runCli(s.repo, ['merge', '7'], s.env);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.doesNotMatch(result.stdout, /sent to|fetched from|already holds/);
  assert.equal(receiptsOnRemote(s.remote, s.head), '');
});

test('with "travel", a merge whose record cannot be sent still happens, and says loudly what is missing', (t) => {
  const owner = testKey(t);
  const s = scene(t, 'main', true, travelPolicy(owner));
  // A server that takes branches, and refuses the name the records are kept under.
  const hook = writeIn(s.remote, 'hooks/update', '#!/bin/sh\ncase "$1" in\n  refs/gotreceipts/*) echo "that name is not allowed here" >&2; exit 1 ;;\nesac\nexit 0\n');
  chmodSync(hook, 0o755);
  assert.equal(runCli(s.repo, ['gate', '--for', 'main']).status, 0);

  const approved = runCli(s.repo, ['approve', '--pr', '7', '--key', owner.file], s.env, 'approve\n');
  assert.equal(approved.status, 0, approved.stdout + approved.stderr);
  assert.match(approved.stdout, /\n {2}NOT SENT to the remote: /);

  // The door was opened by what this clone holds. Sending is not a check, so the merge goes on.
  const result = runCli(s.repo, ['merge', '7'], s.env);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /approved by owner, 0\.0 hours ago/);
  assert.match(result.stdout, /\n {2}NOT SENT to origin: /);
  assert.ok(
    result.stdout.includes(`  an audit on the remote will not find them. Send them: gotreceipts send ${s.head.slice(0, 7)}`),
    result.stdout,
  );
  assert.equal(lastLine(result.stdout), `VERDICT: MERGED (pull request #7, commit ${s.head.slice(0, 7)} into main)`);
  assert.equal(receiptsOnRemote(s.remote, s.head), '');
});

// --- after an approval, the checks on GitHub ---
//
// A check on GitHub that asks for the approval fails as long as the approval is not there.
// Sending the approval starts nothing on GitHub by itself. So "approve --pr" asks GitHub to
// start the failed runs of that commit again.

/** The workflow that runs for a pull request, and the one that runs for a push, by invented numbers. */
const FOR_PULL_REQUEST = { workflowDatabaseId: 11, event: 'pull_request' };
const FOR_PUSH = { workflowDatabaseId: 12, event: 'push' };

/**
 * One run of the checks of the head commit, as the stand-in knows it. A higher number is a
 * newer run: it is made that many minutes after ten o'clock.
 */
function checksRun(databaseId: number, status: string, conclusion: string, kind = FOR_PULL_REQUEST): Record<string, unknown> {
  const minutes = String(databaseId % 60).padStart(2, '0');
  return { databaseId, status, conclusion, ...kind, createdAt: `2026-01-31T10:${minutes}:00Z` };
}

/** The fields of a run the tool asks GitHub for. */
const RUN_FIELDS = 'databaseId,status,conclusion,workflowDatabaseId,event,createdAt';

/** What the tool asked GitHub about the runs of the checks. */
function runRequests(s: Scene): string[][] {
  return s.requests().filter((request) => request[0] === 'run');
}

function approveByNumber(s: Scene, owner: TestKey, ...more: string[]): ReturnType<typeof runCli> {
  return runCli(s.repo, ['approve', '--pr', '7', '--key', owner.file, ...more], s.env, 'approve\n');
}

/** How a run is started again by hand, as the tool says it. */
const BY_HAND = '"Re-run failed jobs", on the page of the pull request';

/**
 * What the tool says when GitHub lists no failed run. GitHub's list can be behind, so the
 * way by hand is named here too.
 */
const NOTHING_FAILED = `\n  on GitHub: no failed run of the checks of this commit was found, so nothing was started again\n      If a check there still waits for this approval: ${BY_HAND}\n`;

test('with "travel", "approve --pr" starts the failed runs of the checks on GitHub again, after the approval is on the remote', (t) => {
  const owner = testKey(t);
  const s = scene(t, 'main', true, travelPolicy(owner));
  assert.equal(runCli(s.repo, ['gate', '--for', 'main']).status, 0);
  // The run for the pull request failed, as it does while the approval is missing. The run for the push passed.
  s.change((state) => {
    state['runs'] = [checksRun(501, 'completed', 'failure'), checksRun(502, 'completed', 'success', FOR_PUSH)];
  });

  const approved = approveByNumber(s, owner);
  assert.equal(approved.status, 0, approved.stdout + approved.stderr);
  assert.match(
    approved.stdout,
    /\n {2}sent to origin: 1 record and 1 approval\n {2}on GitHub: 1 failed run of the checks of this commit was started again\n/,
  );
  assert.equal(lastLine(approved.stdout), `VERDICT: APPROVED (commit ${s.head.slice(0, 7)} into "main", by owner)`);

  // Only the failed run was started again.
  assert.deepEqual(runRequests(s), [
    ['run', 'list', '--commit', s.head, '--limit', '100', '--json', RUN_FIELDS],
    ['run', 'rerun', '501', '--failed'],
  ]);
  // And when it was, the remote already held the approval. A run that starts earlier would fail again.
  const restarted = (s.state()['runs'] as Record<string, any>[]).find((run) => run['databaseId'] === 501);
  assert.deepEqual(restarted?.['remoteHeldThen'], ['approvals/main.json', 'approvals/main.json.sig', 'records/G1.json']);
});

test('"approve --pr" counts the failed runs it started again', (t) => {
  const owner = testKey(t);
  const s = scene(t, 'main', true, travelPolicy(owner));
  assert.equal(runCli(s.repo, ['gate', '--for', 'main']).status, 0);
  // Two runs of different kinds: one for the pull request, one for the push of the same commit.
  s.change((state) => {
    state['runs'] = [checksRun(501, 'completed', 'failure'), checksRun(503, 'completed', 'failure', FOR_PUSH)];
  });

  const approved = approveByNumber(s, owner);
  assert.equal(approved.status, 0, approved.stdout + approved.stderr);
  assert.match(approved.stdout, /\n {2}on GitHub: 2 failed runs of the checks of this commit were started again\n/);
  assert.deepEqual(
    runRequests(s).filter((request) => request[1] === 'rerun'),
    [
      ['run', 'rerun', '501', '--failed'],
      ['run', 'rerun', '503', '--failed'],
    ],
  );
});

test('of several runs of one kind, only the newest counts: an older failed run is not started again', (t) => {
  const owner = testKey(t);
  const s = scene(t, 'main', true, travelPolicy(owner));
  assert.equal(runCli(s.repo, ['gate', '--for', 'main']).status, 0);
  const reruns = (): string[][] => runRequests(s).filter((request) => request[1] === 'rerun');

  // The pull request was closed and opened again: two failed runs of the same kind. GitHub
  // lists the newest first.
  s.change((state) => {
    state['runs'] = [checksRun(505, 'completed', 'failure'), checksRun(501, 'completed', 'failure')];
  });
  const twice = approveByNumber(s, owner);
  assert.equal(twice.status, 0, twice.stdout + twice.stderr);
  assert.match(twice.stdout, /\n {2}on GitHub: 1 failed run of the checks of this commit was started again\n/);
  assert.deepEqual(reruns(), [['run', 'rerun', '505', '--failed']]);

  // The newest run of that kind passed. The older failed one decides nothing any more.
  s.change((state) => {
    state['runs'] = [checksRun(507, 'completed', 'success'), checksRun(501, 'completed', 'failure')];
  });
  const passed = approveByNumber(s, owner);
  assert.equal(passed.status, 0, passed.stdout + passed.stderr);
  assert.ok(passed.stdout.includes(NOTHING_FAILED), passed.stdout);
  assert.deepEqual(reruns(), [['run', 'rerun', '505', '--failed']]);
});

// --- a run that is still going when the approval is sent ---
//
// GitHub does not start a run again before it is over. So "approve --pr" waits for it, and
// starts it again when it ends as failed. The tests wait for a second or so: the stand-in
// ends the run at the second request.

/** The line that says a run is still going, with what comes under it when the command waits. */
function stillGoing(minutes: string): string {
  return (
    '\n  on GitHub: 1 run of the checks of this commit is still going, and cannot be started again before it ends\n' +
    `      Waiting for it to end, for ${minutes} at most. The approval is signed and sent: Ctrl+C stops the waiting, and nothing else\n`
  );
}

/** A run that is going now, and over at the second time GitHub is asked. */
function endingRun(databaseId: number, endsAs: string): Record<string, unknown> {
  return { ...checksRun(databaseId, 'in_progress', ''), listsUntilItEnds: 2, endsAs };
}

test('"approve --pr" waits for a run that is still going, and starts it again when it ends as failed', (t) => {
  const owner = testKey(t);
  const s = scene(t, 'main', true, travelPolicy(owner));
  assert.equal(runCli(s.repo, ['gate', '--for', 'main']).status, 0);
  s.change((state) => {
    state['runs'] = [endingRun(501, 'failure')];
  });

  const approved = approveByNumber(s, owner, '--wait', '0.02');
  assert.equal(approved.status, 0, approved.stdout + approved.stderr);
  assert.ok(
    approved.stdout.includes(
      `${stillGoing('0.02 minutes')}  on GitHub: the run ended\n  on GitHub: 1 failed run of the checks of this commit was started again\n`,
    ),
    approved.stdout,
  );
  assert.equal(lastLine(approved.stdout), `VERDICT: APPROVED (commit ${s.head.slice(0, 7)} into "main", by owner)`);

  // It asked twice, and then started the run again. By then the remote held the approval.
  assert.deepEqual(
    runRequests(s).map((request) => request.slice(0, 3)),
    [
      ['run', 'list', '--commit'],
      ['run', 'list', '--commit'],
      ['run', 'rerun', '501'],
    ],
  );
  const held = (s.state()['runs'] as { remoteHeldThen: string[] }[])[0]?.remoteHeldThen ?? [];
  assert.ok(held.some((path) => path.startsWith('approvals/')), held.join('\n'));
});

test('a run that ends without failing during the wait is not started again', (t) => {
  const owner = testKey(t);
  const s = scene(t, 'main', true, travelPolicy(owner));
  assert.equal(runCli(s.repo, ['gate', '--for', 'main']).status, 0);
  s.change((state) => {
    state['runs'] = [endingRun(501, 'success')];
  });

  const approved = approveByNumber(s, owner, '--wait', '0.02');
  assert.equal(approved.status, 0, approved.stdout + approved.stderr);
  assert.ok(
    approved.stdout.includes(`${stillGoing('0.02 minutes')}  on GitHub: the run ended, and did not fail. Nothing was started again\n`),
    approved.stdout,
  );
  assert.deepEqual(
    runRequests(s).filter((request) => request[1] === 'rerun'),
    [],
  );
});

test('a failed run is started again at once, and a run that is still going is waited for', (t) => {
  const owner = testKey(t);
  const s = scene(t, 'main', true, travelPolicy(owner));
  assert.equal(runCli(s.repo, ['gate', '--for', 'main']).status, 0);
  s.change((state) => {
    state['runs'] = [checksRun(501, 'completed', 'failure'), { ...endingRun(502, 'failure'), ...FOR_PUSH }];
  });

  const approved = approveByNumber(s, owner, '--wait', '0.02');
  assert.equal(approved.status, 0, approved.stdout + approved.stderr);
  assert.ok(
    approved.stdout.includes(
      `\n  on GitHub: 1 failed run of the checks of this commit was started again${stillGoing('0.02 minutes')}  on GitHub: the run ended\n  on GitHub: 1 failed run of the checks of this commit was started again\n`,
    ),
    approved.stdout,
  );
  // The run that was started again first is going now. It is not waited for, and not started twice.
  assert.deepEqual(
    runRequests(s).filter((request) => request[1] === 'rerun'),
    [
      ['run', 'rerun', '501', '--failed'],
      ['run', 'rerun', '502', '--failed'],
    ],
  );
});

test('the waiting has a limit: a run that is still going then is left alone, and the approval stands', (t) => {
  const owner = testKey(t);
  const s = scene(t, 'main', true, travelPolicy(owner));
  assert.equal(runCli(s.repo, ['gate', '--for', 'main']).status, 0);
  s.change((state) => {
    state['runs'] = [checksRun(501, 'in_progress', '')];
  });

  const approved = approveByNumber(s, owner, '--wait', '0.01');
  assert.equal(approved.status, 0, approved.stdout + approved.stderr);
  assert.ok(
    approved.stdout.includes(
      `${stillGoing('0.01 minutes')}  on GitHub: after 0.01 minutes, 1 run of the checks of this commit is still going. The waiting ends here\n      If it then fails for the lack of this approval: ${BY_HAND}\n`,
    ),
    approved.stdout,
  );
  assert.equal(lastLine(approved.stdout), `VERDICT: APPROVED (commit ${s.head.slice(0, 7)} into "main", by owner)`);
  assert.deepEqual(
    runRequests(s).filter((request) => request[1] === 'rerun'),
    [],
  );
});

test('with "--wait 0", a run of the checks that is still going is left alone, and "approve --pr" says what to do if it fails', (t) => {
  const owner = testKey(t);
  const s = scene(t, 'main', true, travelPolicy(owner));
  assert.equal(runCli(s.repo, ['gate', '--for', 'main']).status, 0);
  s.change((state) => {
    state['runs'] = [checksRun(501, 'in_progress', '')];
  });

  const approved = approveByNumber(s, owner, '--wait', '0');
  assert.equal(approved.status, 0, approved.stdout + approved.stderr);
  assert.ok(
    approved.stdout.includes(
      `\n  on GitHub: 1 run of the checks of this commit is still going, and cannot be started again before it ends\n      If it then fails for the lack of this approval: ${BY_HAND}\n`,
    ),
    approved.stdout,
  );
  assert.doesNotMatch(approved.stdout, /Waiting/);
  // GitHub was asked once, and no second time.
  assert.equal(runRequests(s).length, 1);
});

test('"--wait" takes a number of minutes, and belongs to "--pr": anything else is turned down before a word is asked for', (t) => {
  const owner = testKey(t);
  const s = scene(t, 'main', true, travelPolicy(owner));
  assert.equal(runCli(s.repo, ['gate', '--for', 'main']).status, 0);

  for (const wait of ['--wait=soon', '--wait=-1', '--wait=']) {
    const result = approveByNumber(s, owner, wait);
    assert.equal(result.status, 2, `${wait}: ${result.stdout}${result.stderr}`);
    assert.match(result.stderr, /CANNOT RUN: --wait takes a number of minutes, 0 or more\. 0 means: do not wait/, wait);
    assert.doesNotMatch(result.stdout, /Type "approve"/, wait);
  }

  const withoutNumber = runCli(s.repo, ['approve', '--for', 'main', '--key', owner.file, '--wait', '5'], s.env, 'approve\n');
  assert.equal(withoutNumber.status, 2, withoutNumber.stdout + withoutNumber.stderr);
  assert.match(withoutNumber.stderr, /CANNOT RUN: --wait belongs to --pr: it is about the runs of the checks of a pull request on GitHub/);
});

test('Ctrl+C is caught before the waiting is announced, and no longer once the waiting is over', async (t) => {
  const owner = testKey(t);
  const s = scene(t, 'main', true, travelPolicy(owner));
  s.change((state) => {
    state['runs'] = [checksRun(501, 'in_progress', '')];
  });

  // This part of the tool is asked in the test's own process, so that the moment of each line
  // can be looked at: who catches Ctrl+C at the time the line is said. For that, this process
  // talks to the stand-in for "gh" too, for as long as the call lasts.
  const caughtBefore = process.listenerCount('SIGINT');
  const said: { line: string; caught: number }[] = [];
  const kept = Object.fromEntries(Object.keys(s.env).map((name) => [name, process.env[name]]));
  Object.assign(process.env, s.env);
  try {
    await startChecksAgain({
      root: s.repo,
      commit: s.head,
      waitMinutes: 0.01,
      say: (line) => said.push({ line, caught: process.listenerCount('SIGINT') }),
    });
  } finally {
    for (const [name, value] of Object.entries(kept)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }

  // The line tells the person that Ctrl+C stops the waiting. At that moment it has to be true:
  // a Ctrl+C that came between the line and the catching would end the command on the spot.
  const announced = said.find((each) => each.line.includes('Waiting for it to end'));
  assert.ok(announced !== undefined, said.map((each) => each.line).join('\n'));
  assert.equal(announced.caught, caughtBefore + 1, 'the waiting was announced before Ctrl+C was caught');
  assert.equal(process.listenerCount('SIGINT'), caughtBefore);
});

test(
  'Ctrl+C during the waiting stops the waiting and nothing else: the approval stands, and the command ends as a pass',
  // On Windows, one program cannot send Ctrl+C to another: "kill" ends it outright, and no
  // word of it could be checked. There it was tried by hand, at a real console.
  { skip: process.platform === 'win32' ? 'Ctrl+C cannot be sent to another program on Windows' : false },
  async (t) => {
    const owner = testKey(t);
    const s = scene(t, 'main', true, travelPolicy(owner));
    assert.equal(runCli(s.repo, ['gate', '--for', 'main']).status, 0);
    s.change((state) => {
      state['runs'] = [checksRun(501, 'in_progress', '')];
    });

    const child = spawn(process.execPath, [cliPath, 'approve', '--pr', '7', '--key', owner.file, '--wait', '2'], {
      cwd: s.repo,
      env: { ...process.env, ...s.env },
    });
    let stdout = '';
    let stopped = false;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
      if (!stopped && stdout.includes('Waiting for it to end')) {
        stopped = true;
        child.kill('SIGINT');
      }
    });
    child.stdin.end('approve\n');
    const code = await new Promise<number | null>((resolve) => child.on('close', resolve));

    assert.equal(code, 0, stdout);
    assert.ok(
      stdout.includes(`\n  on GitHub: the waiting was stopped\n      If the run then fails for the lack of this approval: ${BY_HAND}\n`),
      stdout,
    );
    assert.equal(lastLine(stdout), `VERDICT: APPROVED (commit ${s.head.slice(0, 7)} into "main", by owner)`);
  },
);

test('when no run of the checks failed, "approve --pr" starts nothing again, and says so', (t) => {
  const owner = testKey(t);
  const s = scene(t, 'main', true, travelPolicy(owner));
  assert.equal(runCli(s.repo, ['gate', '--for', 'main']).status, 0);
  s.change((state) => {
    state['runs'] = [checksRun(502, 'completed', 'success')];
  });

  const approved = approveByNumber(s, owner);
  assert.equal(approved.status, 0, approved.stdout + approved.stderr);
  assert.ok(approved.stdout.includes(NOTHING_FAILED), approved.stdout);
  assert.deepEqual(
    runRequests(s).filter((request) => request[1] === 'rerun'),
    [],
  );
});

test('the approval stands when GitHub cannot list the runs of the checks, or refuses to start one again', (t) => {
  const owner = testKey(t);
  const s = scene(t, 'main', true, travelPolicy(owner));
  const verdict = `VERDICT: APPROVED (commit ${s.head.slice(0, 7)} into "main", by owner)`;
  assert.equal(runCli(s.repo, ['gate', '--for', 'main']).status, 0);

  s.change((state) => {
    state['failRunList'] = 'HTTP 503: the service is not available';
  });
  const notListed = approveByNumber(s, owner);
  assert.equal(notListed.status, 0, notListed.stdout + notListed.stderr);
  assert.ok(
    notListed.stdout.includes(
      `\n  on GitHub: the runs of the checks could not be listed: HTTP 503: the service is not available\n      If a check there waits for this approval: ${BY_HAND}\n`,
    ),
    notListed.stdout,
  );
  assert.equal(lastLine(notListed.stdout), verdict);

  s.change((state) => {
    delete state['failRunList'];
    state['runs'] = [checksRun(501, 'completed', 'failure')];
    state['refuseRerun'] = 'run 501 cannot be rerun, its workflow file may be broken';
  });
  const notStarted = approveByNumber(s, owner);
  assert.equal(notStarted.status, 0, notStarted.stdout + notStarted.stderr);
  assert.ok(
    notStarted.stdout.includes(
      `\n  on GitHub: a failed run of the checks could not be started again: run 501 cannot be rerun, its workflow file may be broken\n      By hand: ${BY_HAND}\n`,
    ),
    notStarted.stdout,
  );
  assert.equal(lastLine(notStarted.stdout), verdict);
});

test('without "travel", "approve --pr" asks GitHub nothing about the checks: the approval is not on the remote', (t) => {
  const owner = testKey(t);
  const s = scene(t, 'main', true, approvalPolicy(owner));
  assert.equal(runCli(s.repo, ['gate', '--for', 'main']).status, 0);
  s.change((state) => {
    state['runs'] = [checksRun(501, 'completed', 'failure')];
  });

  const approved = approveByNumber(s, owner);
  assert.equal(approved.status, 0, approved.stdout + approved.stderr);
  assert.doesNotMatch(approved.stdout, /on GitHub:/);
  assert.deepEqual(runRequests(s), []);
});

test('an approval that names a commit, and no pull request, asks GitHub nothing', (t) => {
  const owner = testKey(t);
  const s = scene(t, 'main', true, travelPolicy(owner));
  assert.equal(runCli(s.repo, ['gate', '--for', 'main']).status, 0);
  s.change((state) => {
    state['runs'] = [checksRun(501, 'completed', 'failure')];
  });

  const approved = runCli(s.repo, ['approve', '--for', 'main', '--key', owner.file], s.env, 'approve\n');
  assert.equal(approved.status, 0, approved.stdout + approved.stderr);
  assert.match(approved.stdout, /\n {2}sent to origin: 1 record and 1 approval\n/);
  assert.doesNotMatch(approved.stdout, /on GitHub:/);
  assert.deepEqual(s.requests(), []);
});

test('with "travel", an approval that could not be sent starts nothing on GitHub again', (t) => {
  const owner = testKey(t);
  const s = scene(t, 'main', true, travelPolicy(owner));
  const hook = writeIn(s.remote, 'hooks/update', '#!/bin/sh\ncase "$1" in\n  refs/gotreceipts/*) echo "that name is not allowed here" >&2; exit 1 ;;\nesac\nexit 0\n');
  chmodSync(hook, 0o755);
  assert.equal(runCli(s.repo, ['gate', '--for', 'main']).status, 0);
  s.change((state) => {
    state['runs'] = [checksRun(501, 'completed', 'failure')];
  });

  const approved = approveByNumber(s, owner);
  assert.equal(approved.status, 0, approved.stdout + approved.stderr);
  assert.match(approved.stdout, /\n {2}NOT SENT to the remote: /);
  assert.doesNotMatch(approved.stdout, /on GitHub:/);
  assert.deepEqual(runRequests(s), []);
});
