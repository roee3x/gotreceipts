import { notCounting, type ApprovalDecision } from '../approval/judge.ts';
import { hoursSince, shownAge } from '../clock.ts';
import { proofOf, rulesFor, type Rules } from '../door/judge.ts';
import { approvalNotChecked } from '../door/report.ts';
import { EXIT, type ExitCode } from '../exit-codes.ts';
import { branchRef, isNoCommit, isOnOwnLine, obtainCommit, remoteBranch, remoteBranches, repoRoot, resolveCommit, shortId, treeOf } from '../git.ts';
import type { Io } from '../main.ts';
import { readOptions } from '../options.ts';
import { protectedLine } from '../policy/committed.ts';
import { levelRank, tierForBranch } from '../policy/policy.ts';
import type { GateRecord } from '../record/record.ts';
import { fetchReceipts, pickRemote } from '../travel/remote.ts';
import { detailOf, type Decision } from '../verify/decide.ts';
import { commitTime, isShallow, lastEntry, type Entry } from './entries.ts';

export const AUDIT_USAGE = [
  'Usage: gotreceipts audit <branch> [options]',
  '',
  'Looks back at what last entered a branch, and says whether it had what the policy asked for.',
  'It changes nothing and stops nothing: it reports.',
  '',
  'It is meant to run on the remote\'s side, in CI, after every push to a guarded branch. A merge',
  'that went around the tool, through the merge button or a push without the hook, then turns',
  'the run red.',
  '',
  'One run judges one move of the branch: from the commit it pointed to before, to the commit it',
  'points to now. It asks what the doors of this tool ask, by the policy the branch held before.',
  'The newest commit must have come through one of the two:',
  '  - The merge door. It is a merge of a commit that had a valid record, at the level the',
  '    branch needs. And the result holds exactly the files of that commit.',
  '  - The push door. It has a valid record of its own, at the level the branch needs.',
  'Through either door it also needs a valid signed approval, when the branch asks for one or a',
  'protected file changed.',
  '',
  'The audit knows a merge commit and a push, and nothing else. A squash or rebase merge makes',
  'new commits that do not name the commit that was tested. So it shows here as a push without',
  'a record, also when "gotreceipts merge" made it.',
  '',
  'For a merge, the record and the approval must have been made before the merge commit was.',
  'For a push that cannot be asked, because git does not write down when a push happened. There',
  'the question is asked as of the time the audit runs. So a record that is made after the push',
  'cannot be told from one that was made before it. Run the audit right after the push, as CI does.',
  '',
  'A new branch often starts at a commit that entered another branch before: a version branch',
  'that is made at the newest commit of "main". Nothing new entered then. So when the move is',
  'the newest commit alone, and another branch of the remote once pointed to that commit and',
  'asks for at least as much, the commit is judged as the entry into that branch it was. It',
  'passes only when that entry had its record and its approval. Otherwise it is judged as an',
  'entry into the branch that was named, as ever.',
  '',
  'The records and approvals are the ones the remote holds. A policy that says "travel": true',
  'has the push hook, "approve" and "merge" send them there. A record is a plain file, so a',
  'record alone shows that the entry went through the tool, not that nobody could have made it',
  'up. The approval is a signature, and that cannot be made up.',
  '',
  'Options:',
  '  --since <commit>  The commit the branch pointed to before the push. CI knows it. Without it,',
  '                    the move is taken to be the newest commit alone. An id of only zeros,',
  '                    which CI gives for a new branch, counts as "without it"',
  '  --remote <name>   The remote to ask. Default: "origin", or the only remote there is',
  '  -h, --help        Show this help',
  '',
  'It needs the whole history. In CI, check out with all of it (for GitHub: fetch-depth: 0).',
  '',
  'Exit codes: 0 = the entry had what was asked, 1 = it had not, 2 = it could not be checked.',
].join('\n');

// --- what was found, and how it is said ---

/** "ok": it had what was asked. "lacking": it had not. "unchecked": it could not be found out, which is never a pass. */
type Outcome = 'ok' | 'lacking' | 'unchecked';

/** What was found out about one of the things that are asked: the outcome, and the lines that say it. */
interface Judged {
  readonly outcome: Outcome;
  readonly lines: readonly string[];
}

const NOTHING_TO_SAY: Judged = { outcome: 'ok', lines: [] };

function notChecked(reason: string): string {
  return `could not be checked: ${reason}`;
}

function unchecked(reason: string): Judged {
  return { outcome: 'unchecked', lines: [notChecked(reason)] };
}

/**
 * Puts the parts of a judgement together, in their order. A part that could not be checked
 * ends it: the whole is then not checked, whatever the other parts say.
 */
function together(parts: readonly Judged[]): Judged {
  const lines: string[] = [];
  let outcome: Outcome = 'ok';
  for (const part of parts) {
    lines.push(...part.lines);
    if (part.outcome === 'unchecked') return { outcome: 'unchecked', lines };
    if (part.outcome === 'lacking') outcome = 'lacking';
  }
  return { outcome, lines };
}

/**
 * The two doors a commit can have come through. Both ask the one question (door/judge.ts).
 * They ask it as of different times:
 *
 *   merge   As of the time of the merge commit. What was made after it did not open the door.
 *   push    As of the time the audit runs. Git does not write down when a push happened, so
 *           there is no earlier time to ask for. It is the question "verify" asks.
 */
type Door = 'merge' | 'push';

/** How each door says when something was made: before the merge, or before now. */
const HOURS: Readonly<Record<Door, string>> = { merge: 'hours before', push: 'hours ago' };

/**
 * The one question calls a record "dated in the future" when it was made after the time that
 * is asked for. At the merge door that time is the merge, so there it means: made too late.
 * The audit says that in its own sentence, picked by the reason's code.
 */
const MADE_TOO_LATE = 'it was made after the commit had already entered the branch';

/** A record as the merge door sees it: "G0 record, passed 1.0 hours before", or "... hours after". */
function seenFromTheMerge(record: GateRecord, when: number): string {
  const hours = hoursSince(Date.parse(record.finishedAt), when);
  const verb = record.result === 'pass' ? 'passed' : 'failed';
  return `${record.level} record, ${verb} ${shownAge(Math.abs(hours))} hours ${hours < 0 ? 'after' : 'before'}`;
}

function recordFound(record: Decision, level: string, door: Door, when: number): Judged {
  if (record.ok) {
    return { outcome: 'ok', lines: [`record: ${record.record.level} record, passed ${shownAge(record.ageHours)} ${HOURS[door]}, as level ${level} asked`] };
  }
  // The push door asks as of now, so the lines of the one question are right as they are.
  const details =
    door === 'push'
      ? record.details
      : record.looked.map((looked) =>
          detailOf({
            about: seenFromTheMerge(looked.record, when),
            sentence: looked.problem === 'from-the-future' ? MADE_TOO_LATE : looked.sentence,
          }),
        );
  return {
    outcome: 'lacking',
    lines: [`record: NONE THAT COUNTS for level ${level} (${record.summary})`, ...details.map((detail) => `  ${detail}`)],
  };
}

function approvalFound(approval: ApprovalDecision, door: Door): Judged {
  switch (approval.kind) {
    case 'not-needed':
      return NOTHING_TO_SAY;
    case 'not-locked':
      return {
        outcome: 'ok',
        lines: ['approval: not asked for. That policy listed no signer, so a change to a protected file needed nobody\'s signature'],
      };
    case 'approved':
      return {
        outcome: 'ok',
        lines: [`approval: by ${approval.signer}, ${shownAge(approval.ageHours)} ${HOURS[door]}. Needed because ${approval.reasons.join(', and ')}`],
      };
    case 'refused': {
      const why = door === 'merge' && approval.problem === 'from-the-future' ? notCounting(MADE_TOO_LATE) : approval.detail;
      return { outcome: 'lacking', lines: [`approval: NONE THAT COUNTS (${why}). Needed because ${approval.reasons.join(', and ')}`] };
    }
    case 'cannot-check':
      // That sentence says "could not be checked" itself, so it is not put behind those words again.
      return { outcome: 'unchecked', lines: [approvalNotChecked(approval.reason)] };
  }
}

// --- the two doors ---

/** What both doors need: where to ask, and the rules the entry is judged by. */
interface Asking {
  readonly root: string;
  readonly remote: string;
  readonly branch: string;
  readonly rules: Pick<Rules, 'policy' | 'source'>;
  /** The level those rules ask of the branch. */
  readonly level: string;
}

/**
 * Asks one door about one commit: does it have a valid record, and a valid approval when one
 * is needed, as of `when`?
 *
 * First it takes what the remote holds for the commit. Nothing is believed because it is
 * there: the record and the approval are judged like any other.
 */
function through(door: Door, asking: Asking, commit: string, when: number): Judged {
  const { root, remote, branch, rules, level } = asking;
  const got = fetchReceipts(root, remote, commit, Date.now());
  if (got.kind === 'error') return unchecked(`${remote} could not be asked for the record of commit ${shortId(commit)}: ${got.reason}`);
  const proof = proofOf(root, rules, { commit, level, branch, now: when });
  return together([recordFound(proof.record, level, door, when), approvalFound(proof.approval, door)]);
}

/** Whether a merge holds exactly the files of the commit that was merged in. */
function resultFound(root: string, merge: string, mergedIn: string): Judged {
  const result = treeOf(root, merge);
  const tested = treeOf(root, mergedIn);
  if (result === undefined || tested === undefined) return unchecked('git could not read the files of the merge');
  if (result === tested) return NOTHING_TO_SAY;
  return {
    outcome: 'lacking',
    lines: [`result: NOT WHAT WAS TESTED. The merge holds files that are not the same as in commit ${shortId(mergedIn)}`],
  };
}

/**
 * The merge door, as "gotreceipts merge" keeps it: the commit that was merged in had its
 * record and its approval before the merge, and the result is exactly that commit's files.
 */
function mergeDoor(asking: Asking, merge: string, mergedIn: string): Judged {
  const when = commitTime(asking.root, merge);
  if (when === undefined) return unchecked(`git could not say when commit ${shortId(merge)} was made`);
  return together([resultFound(asking.root, merge, mergedIn), through('merge', asking, mergedIn, when)]);
}

// --- judging the entry ---

/** What the audit says about the entry. */
interface Report extends Judged {
  /** What the newest commit is taken for: "merged commit 1a2b3c4", or "pushed straight onto the branch (2 commits)". */
  readonly what: string;
}

const MANY_PARENTS = 'more than two lines of history meet in this commit, so only a record of its own can count';

/**
 * Said under a commit that is no merge and lacks what was asked. A squash or rebase merge leaves
 * such a commit, also when "gotreceipts merge" made it and said MERGED: the new commit does not
 * name the one that was tested, so there is nothing to find that record by.
 */
const ALSO_A_SQUASH = 'a squash or rebase merge shows like this too: the audit knows a merge commit and a push';

/**
 * Judges the entry: one move of the branch, by its newest commit. `now` is the time the audit
 * runs, in milliseconds. It reads the remote and the repository, and prints nothing.
 */
function judgeEntry(root: string, remote: string, branch: string, entry: Entry, now: number): Report {
  // The commit that was merged in, when the newest commit is a merge of two lines of history.
  const [, second, ...more] = entry.parents;
  const mergedIn = more.length === 0 ? second : undefined;

  const pushed = `pushed straight onto the branch (${entry.commits === 1 ? '1 commit' : `${entry.commits} commits`})`;
  const what = mergedIn === undefined ? pushed : `merged commit ${shortId(mergedIn)}`;
  const nothingAsked = (...lines: readonly string[]): Report => ({ outcome: 'ok', what, lines });

  if (entry.before === undefined) return nothingAsked('the history of the branch starts here. Nothing was there to ask');

  // 1. The rules: the policy the branch held before the move. What the move itself did to
  //    the policy file does not count.
  const shown = `"${branch}" before`;
  const rules = rulesFor(root, entry.on, { branch, commit: entry.before, shown });
  if (!rules.ok) return { outcome: 'unchecked', what, lines: rules.errors.map(notChecked) };
  const { source, tier } = rules;
  if (source.kind === 'own') return nothingAsked(`"${branch}" held no policy before this, so nothing was asked`);
  const policyLine = `policy: the one "${branch}" held before, at commit ${shortId(entry.before)}`;
  if (tier === undefined) return nothingAsked(policyLine, `that policy set no level for "${branch}", so nothing was asked`);
  const asked = [policyLine, ...(source.protectedChanged.length > 0 ? [protectedLine(source.protectedChanged, shown)] : [])];
  const asking: Asking = { root, remote, branch, rules, level: tier.level };

  // 2. The push door: the newest commit has a record of its own. For a commit that is no merge
  //    of two, it is the only door there is.
  const pushDoor = (): Judged => through('push', asking, entry.on, now);
  if (mergedIn === undefined) {
    const push = pushDoor();
    const manyParents = entry.parents.length > 2;
    const hint = push.outcome === 'lacking' && !manyParents ? [ALSO_A_SQUASH] : [];
    return { outcome: push.outcome, what, lines: [...(manyParents ? [MANY_PARENTS] : []), ...asked, ...push.lines, ...hint] };
  }

  // 3. A merge of two is asked at the merge door first. That door knows its time, so it is
  //    the stricter one.
  const stretch =
    entry.commits > 1
      ? [`the newest of ${entry.commits} commits on the branch after commit ${shortId(entry.before)}. One run judges the newest only`]
      : [];
  const merge = mergeDoor(asking, entry.on, mergedIn);
  if (merge.outcome === 'ok') return { outcome: 'ok', what, lines: [...stretch, ...asked, ...merge.lines] };

  // 4. Then at the push door. A merge that was made in a clone and pushed through the hook
  //    has a record of its own, and the commit that was merged in may have none.
  const push = pushDoor();
  if (push.outcome === 'ok') return { outcome: 'ok', what: pushed, lines: [...asked, ...push.lines] };

  // 5. It came through neither. What each door lacks is said, the merge door first.
  return {
    outcome: merge.outcome === 'unchecked' || push.outcome === 'unchecked' ? 'unchecked' : 'lacking',
    what,
    lines: [...stretch, ...asked, ...merge.lines, `and as a push of the merge commit ${shortId(entry.on)} itself:`, ...push.lines],
  };
}

// --- a commit that entered another branch before ---

/**
 * For a move that is the newest commit alone: looks whether that commit entered another
 * branch before, and if so, judges it as that entry. The report of that entry when it had what
 * was asked, and nothing otherwise: then the commit is judged as an entry into `branch`, as ever.
 *
 * Why: a branch that is made at a commit of "main" starts with what entered "main" back then.
 * Nothing new entered anywhere. Judged as an entry into the new branch, that commit would need
 * a signature "for the new branch" that nobody was ever asked for, and the run would be red
 * for work that went through every door.
 *
 * What makes it safe to judge it as the other entry:
 *   - The other branch once pointed to the commit. A commit that only came in from the side
 *     was never what that branch held, and does not count.
 *   - The other branch asks for at least as much: the same level or a higher one, and an
 *     approval of every commit when `branch` asks for that. Both are read from one policy,
 *     the one this audit would judge by anyway.
 *   - Nothing is taken on trust. The entry into the other branch is judged now, in full: its
 *     record, and its signature where one was needed. Only an entry that had both counts.
 */
function enteredBefore(root: string, remote: string, branch: string, entry: Entry, now: number): Report | undefined {
  if (entry.before === undefined) return undefined;
  const rules = rulesFor(root, entry.on, { branch, commit: entry.before, shown: `"${branch}" before` });
  if (!rules.ok || rules.source.kind === 'own' || rules.tier === undefined) return undefined;
  const { policy, tier } = rules;

  for (const other of remoteBranches(root, remote) ?? []) {
    if (other.name === branch) continue;
    const otherTier = tierForBranch(policy, other.name);
    if (otherTier === undefined) continue;
    if (levelRank(policy, otherTier.level) < levelRank(policy, tier.level)) continue;
    if (tier.needsApproval === true && otherTier.needsApproval !== true) continue;

    if (!obtainCommit(root, remote, branchRef(other.name), other.commit)) continue;
    if (!isOnOwnLine(root, entry.on, other.commit)) continue;

    const report = judgeEntry(root, remote, other.name, entry, now);
    if (report.outcome !== 'ok') continue;
    return {
      ...report,
      lines: [
        `this commit entered "${other.name}" before. It is judged as that entry: "${other.name}" asks for at least as much as "${branch}"`,
        ...report.lines,
      ],
    };
  }
  return undefined;
}

// --- the report ---

const MARK: Readonly<Record<Outcome, string>> = { ok: 'OK', lacking: 'NOT AS ASKED', unchecked: 'NOT CHECKED' };

function verdict(io: Io, branch: string, outcome: Outcome): ExitCode {
  switch (outcome) {
    case 'unchecked':
      io.out(`VERDICT: NOT CHECKED (the entry into "${branch}" could not be checked). That is never a pass.`);
      return EXIT.CANNOT_RUN;
    case 'lacking':
      io.out(`VERDICT: FAIL (the entry into "${branch}" had not what the policy asked for)`);
      io.out('What entered is already on the branch. A record or an approval made now is not what opened the door:');
      io.out('do not make one to turn this green. One that was made in time and never sent counts:');
      io.out('gotreceipts send <commit>, in the clone that holds it. Then run the audit again.');
      return EXIT.REFUSED;
    case 'ok':
      io.out(`VERDICT: PASS (the entry into "${branch}" had what the policy asked for)`);
      return EXIT.PASS;
  }
}

export async function auditCommand(args: readonly string[], io: Io): Promise<ExitCode> {
  const start = readOptions({ command: 'audit', usage: AUDIT_USAGE, values: ['since', 'remote'], positionals: true }, args, io);
  if (start.done) return start.code;
  const { options, positionals, cannotRun } = start;

  const branch = positionals[0];
  if (positionals.length !== 1 || branch === undefined) return cannotRun('name one branch, for example: gotreceipts audit main');

  const root = repoRoot(process.cwd());
  if (root === undefined) return cannotRun('this folder is not inside a git repository');
  // In a clone with only part of the history, a commit can look as if it had no parent. An
  // audit that read that as "the history starts here" would pass everything.
  if (isShallow(root)) {
    return cannotRun(
      'this clone holds only part of the history, so what entered the branch cannot be read. Get all of it first (git fetch --unshallow; in a GitHub workflow: fetch-depth: 0)',
    );
  }

  const picked = pickRemote(root, options.remote);
  if (!picked.ok) return cannotRun(picked.reason);
  const remote = picked.name;

  // 1. The branch as the remote has it now, asked from the remote itself.
  const onRemote = remoteBranch(root, remote, branch);
  if (onRemote.kind === 'unknown') return cannotRun(`the remote "${remote}" holds no branch "${branch}", or did not answer`);
  if (onRemote.kind === 'not-downloaded') return cannotRun(`the newest commit of "${branch}" could not be downloaded`);
  const tip = onRemote.commit;

  // 2. The move it made: from `--since` to that commit, or else the newest commit alone.
  let since: string | undefined;
  if (options.since !== undefined && !isNoCommit(options.since)) {
    since = resolveCommit(root, options.since);
    if (since === undefined) return cannotRun(`there is no commit "${options.since}"`);
  }
  const read = lastEntry(root, tip, since);
  if (!read.ok) return cannotRun(read.reason);
  const { entry } = read;

  io.out(
    since === undefined
      ? `gotreceipts audit: the last entry into "${branch}" on ${remote}`
      : `gotreceipts audit: what entered "${branch}" on ${remote} after commit ${shortId(since)}`,
  );
  if (entry.commits === 0) {
    io.out(`VERDICT: PASS (nothing entered "${branch}" after commit ${shortId(tip)})`);
    return EXIT.PASS;
  }

  // 3. Judged, and then printed. When the move is the newest commit alone, that commit may have
  //    entered another branch before: a new branch starts at a commit of an older one.
  const now = Date.now();
  const report = (since === undefined ? enteredBefore(root, remote, branch, entry, now) : undefined) ?? judgeEntry(root, remote, branch, entry, now);
  io.out(`  ${shortId(entry.on)} ${report.what}: ${MARK[report.outcome]}`);
  for (const each of report.lines) io.out(`      ${each}`);
  return verdict(io, branch, report.outcome);
}
