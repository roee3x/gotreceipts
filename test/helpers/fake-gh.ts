// A stand-in for GitHub's command line tool, "gh", for the tests of "gotreceipts merge".
//
// It knows one pull request, described in a small JSON file, and it keeps a list of everything
// it was asked. A merge request is carried out for real in the test's second repository, the
// way GitHub would: a merge commit on the target branch. So the tests can check both what the
// tool asked for and what came of it.
//
// It also knows the runs of the checks of the pull request's head commit, when the file lists
// some: it gives them back, and it starts one again when asked. A run that is still going can
// be told to end after a number of requests, the way a run on GitHub ends while one waits.
//
// The file it reads is named by the environment variable FAKE_GH_STATE.

import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';

interface State {
  /** The folder of the repository that plays GitHub. */
  remote: string;
  /** Every call is written here, one JSON list of arguments per line. */
  log: string;
  pr: {
    number: number;
    state: string;
    isDraft: boolean;
    headRefName: string;
    baseRefName: string;
    url: string;
    mergeCommit?: { oid: string };
  };
  /** When set, "pr view" fails with this message. */
  failView?: string;
  /** When set, "pr merge" is refused with this message. */
  refuseMerge?: string;
  /** When set, the target branch jumps to this commit just before the merge, as if someone else got in first. */
  moveBaseTo?: string;
  /** When true, the merge is carried out, and the pull request is still shown as open afterwards, as GitHub does for a moment. */
  staysOpenAfterMerge?: boolean;
  /** When set, the merge commit that is named afterwards is this one: a commit the remote does not hold. */
  nameAsMergeCommit?: string;
  /** The runs of the checks GitHub knows for the head commit of the pull request. */
  runs?: CheckRun[];
  /** When set, "run list" fails with this message. */
  failRunList?: string;
  /** When set, "run rerun" is refused with this message. */
  refuseRerun?: string;
}

interface CheckRun {
  databaseId: number;
  status: string;
  conclusion: string;
  workflowDatabaseId: number;
  event: string;
  createdAt: string;
  /** Written by "run rerun": the files the remote held for the commit at that moment. */
  remoteHeldThen?: string[];
  /**
   * For a run that is still going: the run is over at this many "run list" requests from
   * now. With 2, the next request still shows it as going, and the one after that as over.
   */
  listsUntilItEnds?: number;
  /** How that run ends: "failure", "success". */
  endsAs?: string;
}

const statePath = process.env['FAKE_GH_STATE'] ?? '';
const state = JSON.parse(readFileSync(statePath, 'utf8')) as State;
const args = process.argv.slice(2);
appendFileSync(state.log, `${JSON.stringify(args)}\n`);

function gitInRemote(...gitArgs: string[]): string {
  const result = spawnSync('git', ['-c', 'user.name=Fake GitHub', '-c', 'user.email=fake@example.com', ...gitArgs], {
    cwd: state.remote,
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    console.error(`fake gh: git ${gitArgs.join(' ')} failed: ${result.stderr}`);
    process.exit(70);
  }
  return result.stdout.trim();
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function valueAfter(flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
}

const headNow = (): string => gitInRemote('rev-parse', `refs/heads/${state.pr.headRefName}`);

if (args[0] === 'pr' && args[1] === 'view') {
  if (state.failView !== undefined) fail(state.failView);
  if (args[2] !== String(state.pr.number)) fail(`GraphQL: Could not resolve to a PullRequest with the number of ${args[2]}.`);
  const all: Record<string, unknown> = { ...state.pr, headRefOid: headNow(), mergeCommit: state.pr.mergeCommit ?? null };
  const wanted = (valueAfter('--json') ?? '').split(',');
  console.log(JSON.stringify(Object.fromEntries(wanted.map((name) => [name, all[name]]))));
  process.exit(0);
}

if (args[0] === 'pr' && args[1] === 'merge') {
  if (state.refuseMerge !== undefined) fail(state.refuseMerge);
  const head = headNow();
  if (valueAfter('--match-head-commit') !== head) {
    fail('GraphQL: Head branch was modified. Review and try the merge again. (mergePullRequest)');
  }
  const baseRef = `refs/heads/${state.pr.baseRefName}`;
  if (state.moveBaseTo !== undefined) gitInRemote('update-ref', baseRef, state.moveBaseTo);
  const base = gitInRemote('rev-parse', baseRef);
  const tree = gitInRemote('merge-tree', '--write-tree', '--no-messages', base, head).split('\n')[0] ?? '';
  const subject = valueAfter('--subject') ?? `Merge pull request #${state.pr.number}`;
  const commit = gitInRemote('commit-tree', tree, '-p', base, '-p', head, '-m', subject);
  gitInRemote('update-ref', baseRef, commit);

  if (state.staysOpenAfterMerge !== true) {
    state.pr.state = 'MERGED';
    state.pr.mergeCommit = { oid: state.nameAsMergeCommit ?? commit };
  }
  writeFileSync(statePath, JSON.stringify(state, null, 2));
  console.log(`Merged pull request #${state.pr.number}`);
  process.exit(0);
}

if (args[0] === 'run' && args[1] === 'list') {
  if (state.failRunList !== undefined) fail(state.failRunList);
  // Like GitHub, it knows runs by the commit they ran on.
  const runs = valueAfter('--commit') === headNow() ? (state.runs ?? []) : [];
  // Time passes between two requests: a run that is going comes nearer to its end, and ends.
  for (const run of runs) {
    if (run.listsUntilItEnds === undefined) continue;
    run.listsUntilItEnds -= 1;
    if (run.listsUntilItEnds > 0) continue;
    run.status = 'completed';
    run.conclusion = run.endsAs ?? 'success';
    delete run.listsUntilItEnds;
    delete run.endsAs;
  }
  writeFileSync(statePath, JSON.stringify(state, null, 2));
  const wanted = (valueAfter('--json') ?? '').split(',');
  const asked = runs.map((run) => Object.fromEntries(wanted.map((name) => [name, (run as unknown as Record<string, unknown>)[name]])));
  console.log(JSON.stringify(asked));
  process.exit(0);
}

if (args[0] === 'run' && args[1] === 'rerun') {
  if (state.refuseRerun !== undefined) fail(state.refuseRerun);
  const run = (state.runs ?? []).find((each) => String(each.databaseId) === args[2]);
  if (run === undefined) fail(`could not find any workflow run with ID ${args[2]}`);
  // A run that starts again reads what the remote holds now. So that is written down.
  const held = spawnSync('git', ['ls-tree', '-r', '--name-only', `refs/gotreceipts/${headNow()}`], { cwd: state.remote, encoding: 'utf8' });
  run.remoteHeldThen = held.status === 0 ? held.stdout.trim().split('\n') : [];
  run.status = 'queued';
  run.conclusion = '';
  writeFileSync(statePath, JSON.stringify(state, null, 2));
  process.exit(0);
}

fail(`fake gh: this stand-in does not know: gh ${args.join(' ')}`);
