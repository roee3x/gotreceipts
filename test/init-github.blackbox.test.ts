// Outside-in tests for "gotreceipts init --github": the option that writes the two workflow
// files for GitHub, the door for pull requests and the audit after each push.
//
// What these tests can show is what the files say. That GitHub runs them as meant was tried
// in a real repository, and is written down where the files are described.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { lastLine, runCli, tempRepo, writeIn } from './helpers/temp-repo.ts';

const DOOR = '.github/workflows/gotreceipts-door.yml';
const AUDIT = '.github/workflows/gotreceipts-audit.yml';

/** The version of the tool, as its own package.json says it. */
const VERSION = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;

function fileIn(repo: string, path: string): string {
  return readFileSync(join(repo, path), 'utf8');
}

/** The lines of a workflow file that are not comments, and not empty. */
function said(text: string): string[] {
  return text.split('\n').filter((line) => line.trim() !== '' && !line.trim().startsWith('#'));
}

/** The commands a workflow file runs: what stands after "run:" on its lines. */
function commands(text: string): string[] {
  return said(text).flatMap((line) => {
    const command = /^\s*(?:- )?run: (.*)$/.exec(line)?.[1];
    return command === undefined ? [] : [command];
  });
}

/** A policy the tool accepts, with these tiers: the one of the "generic" stack, with its own tiers taken out. */
function policyWithTiers(...branches: string[]): string {
  const shipped = readFileSync(new URL('../stacks/generic/policy.json', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const tiers = branches.map((branch) => `    { "branch": ${JSON.stringify(branch)}, "level": "G0" }`).join(',\n');
  const changed = shipped.replace(/ {2}"tiers": \[\n[\s\S]*?\n {2}\],/, `  "tiers": [\n${tiers}\n  ],`);
  assert.notEqual(changed, shipped, 'the tiers of the shipped policy were found');
  return changed;
}

/** A repository that the "python" stack recognises, with both files written. */
function written(t: Parameters<typeof tempRepo>[0]): { repo: string; stdout: string } {
  const repo = tempRepo(t);
  writeIn(repo, 'pyproject.toml', '[project]\nname = "sample"\n');
  const result = runCli(repo, ['init', '--github']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return { repo, stdout: result.stdout };
}

// --- what is written ---

test('init --github writes the policy and the two workflow files, and names each', (t) => {
  const { repo, stdout } = written(t);

  assert.match(stdout, /^Written: gotreceipts\.json$/m);
  assert.match(stdout, /^Written: \.github\/workflows\/gotreceipts-door\.yml$/m);
  assert.match(stdout, /^Written: \.github\/workflows\/gotreceipts-audit\.yml$/m);
  assert.ok(existsSync(join(repo, 'gotreceipts.json')));
  assert.ok(existsSync(join(repo, DOOR)));
  assert.ok(existsSync(join(repo, AUDIT)));

  // The policy part says what it says without the option.
  assert.match(stdout, /^gotreceipts init: this is a python project/m);
  assert.match(stdout, /gotreceipts gate/);
});

test('without the option, init writes nothing for GitHub', (t) => {
  const repo = tempRepo(t);
  assert.equal(runCli(repo, ['init', '--stack', 'generic']).status, 0);
  assert.equal(existsSync(join(repo, '.github')), false);
});

test('the files are written at the top of the repository, also from a folder below it', (t) => {
  const repo = tempRepo(t);
  const deep = join(repo, 'src', 'deep');
  mkdirSync(deep, { recursive: true });

  assert.equal(runCli(deep, ['init', '--stack', 'generic', '--github']).status, 0);
  assert.ok(existsSync(join(repo, DOOR)));
  assert.ok(existsSync(join(repo, AUDIT)));
  assert.equal(existsSync(join(deep, '.github')), false);
});

// --- the door ---

test('the door is a workflow that GitHub takes from the default branch, and from nowhere else', (t) => {
  const { repo } = written(t);
  const door = fileIn(repo, DOOR);
  const lines = said(door);

  // The one trigger: what stands under "on:", one step in. "pull_request" would be taken from
  // the pull request itself, and any second trigger would be a second way to start the door.
  const from = lines.indexOf('on:');
  const to = lines.indexOf('permissions:');
  assert.ok(from !== -1 && to > from, door);
  const triggers = lines.slice(from + 1, to).filter((line) => /^ {2}\S/.test(line));
  assert.deepEqual(triggers, ['  pull_request_target:']);

  // The name of the check that GitHub is told to require.
  assert.ok(lines.includes('    name: GotReceipts door'), door);
});

test('the door checks out nothing of the pull request, and runs nothing of it', (t) => {
  const { repo } = written(t);
  const door = fileIn(repo, DOOR);
  const text = said(door).join('\n');

  // A checkout with no "ref" is the default branch, under this trigger.
  assert.doesNotMatch(text, /^\s*ref:/m);
  assert.doesNotMatch(text, /refs\/pull\/[^"\s]*\/merge/);
  assert.doesNotMatch(text, /git (checkout|switch|merge|reset|worktree|restore)\b/);

  // What it runs, in order: the tool from npm, one download, and the two questions.
  assert.deepEqual(commands(door), [
    `npm install --global --ignore-scripts gotreceipts@${VERSION}`,
    'git fetch --no-tags origin "refs/pull/${PR_NUMBER}/head"',
    'gotreceipts fetch "$HEAD_SHA"',
    'gotreceipts verify "$HEAD_SHA" --for "$BASE_REF"',
  ]);
  // No command over several lines, which the list above would not show.
  assert.doesNotMatch(text, /run: *[|>]/);
});

test('a value that someone else chose never stands inside a command of the door or the audit', (t) => {
  const { repo } = written(t);
  for (const path of [DOOR, AUDIT]) {
    for (const command of commands(fileIn(repo, path))) {
      assert.doesNotMatch(command, /\$\{\{/, `${path}: ${command}`);
    }
  }
});

test('both files may read the code and nothing else, and name their actions by commit id', (t) => {
  const { repo } = written(t);
  for (const path of [DOOR, AUDIT]) {
    const lines = said(fileIn(repo, path));

    const at = lines.indexOf('permissions:');
    assert.notEqual(at, -1, `${path} sets its permissions`);
    assert.equal(lines[at + 1], '  contents: read', path);
    assert.doesNotMatch(lines[at + 2] ?? '', /^ {2}\S/, `${path} asks for one permission only`);
    assert.doesNotMatch(lines.join('\n'), /: write\b/, path);

    const uses = lines.filter((line) => /^\s*uses:/.test(line));
    assert.equal(uses.length, 2, path);
    for (const line of uses) assert.match(line, /^\s*uses: actions\/[a-z-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/, `${path}: ${line}`);
  }
});

// --- the audit ---

test('the audit runs after a push, with the tool from npm at the same fixed version', (t) => {
  const { repo } = written(t);
  const audit = fileIn(repo, AUDIT);
  const lines = said(audit);

  // Its one trigger, as for the door.
  const triggers = lines.slice(lines.indexOf('on:') + 1, lines.indexOf('permissions:')).filter((line) => /^ {2}\S/.test(line));
  assert.deepEqual(triggers, ['  push:']);
  assert.doesNotMatch(lines.join('\n'), /pull_request/);
  assert.ok(lines.includes('    name: GotReceipts audit'), audit);
  assert.deepEqual(commands(audit), [
    `npm install --global --ignore-scripts gotreceipts@${VERSION}`,
    'gotreceipts audit "$BRANCH" --since "$BEFORE"',
  ]);
  // The audit needs the whole history, and says so itself when it has less.
  assert.ok(lines.includes('          fetch-depth: 0'), audit);
});

test('the audit runs for the branches the policy names exactly, and the patterns are switched off', (t) => {
  const repo = tempRepo(t);
  writeIn(repo, 'gotreceipts.json', policyWithTiers('main', 'develop', 'version/*', 'feature/*', 'hot+fix', '*'));

  const result = runCli(repo, ['init', '--github']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const audit = fileIn(repo, AUDIT);

  // What GitHub reads: the two names, each in quotes, and nothing else.
  const lines = said(audit);
  const from = lines.indexOf('    branches:');
  assert.deepEqual(lines.slice(from + 1, lines.indexOf('permissions:')), ["      - 'main'", "      - 'develop'"]);

  // The patterns are there as comments, in GitHub's spelling: its "**" is the "*" of the policy.
  assert.match(audit, /^ {6}# - 'version\/\*\*'$/m);
  assert.match(audit, /^ {6}# - 'feature\/\*\*'$/m);
  assert.match(audit, /^ {6}# - '\*\*'$/m);
  // A name with a character that GitHub reads in its own way is not written at all, and is named.
  assert.doesNotMatch(audit, /hot\+fix/);

  assert.match(result.stdout, /^The audit runs after a push to: main, develop\.$/m);
  assert.match(result.stdout, /switched off: 'version\/\*\*', 'feature\/\*\*', '\*\*'\.$/m);
  assert.match(result.stdout, /^Not in the file, .*: "hot\+fix"\.$/m);
});

test('the policy of a stack gives an audit for "main", with the catch-all switched off', (t) => {
  const { repo, stdout } = written(t);
  const audit = fileIn(repo, AUDIT);
  const lines = said(audit);
  assert.deepEqual(lines.slice(lines.indexOf('    branches:') + 1, lines.indexOf('permissions:')), ["      - 'main'"]);
  assert.match(audit, /^ {6}# - '\*\*'$/m);
  assert.match(stdout, /^The audit runs after a push to: main\.$/m);
});

test('a policy that names no branch exactly gets the door, and no audit, and is told why', (t) => {
  const repo = tempRepo(t);
  writeIn(repo, 'gotreceipts.json', policyWithTiers('release/*', '*'));

  const result = runCli(repo, ['init', '--github']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^Written: \.github\/workflows\/gotreceipts-door\.yml$/m);
  assert.match(result.stdout, /^Not written: \.github\/workflows\/gotreceipts-audit\.yml$/m);
  assert.match(result.stdout, /this policy\n? *names none/);
  assert.ok(existsSync(join(repo, DOOR)));
  assert.equal(existsSync(join(repo, AUDIT)), false);
  // Nothing is said about the branches of an audit that was not written.
  assert.doesNotMatch(result.stdout, /The audit runs after a push to/);
});

test('the audit file says itself what a squash merge looks like to it', (t) => {
  const { repo } = written(t);
  assert.match(fileIn(repo, AUDIT), /^# .*squash or rebase merge/m);
});

// --- what the command says ---

test('the command says what GitHub has to be told, and where the commands for it are', (t) => {
  const { stdout } = written(t);

  // 1. The door has to be allowed to run at all.
  assert.match(stdout, /^ {2}1\. Allow the door to run\./m);
  assert.match(stdout, /"pull_request_target"/);
  // 2. The check has to be required, by the name the file gives it.
  assert.match(stdout, /^ {2}2\. Require the door\./m);
  assert.match(stdout, /the check "GotReceipts door"/);
  // 3. The words of the plan, for the branch that is deleted and pushed again.
  assert.match(stdout, /^ {2}3\. Forbid deleting your guarded branches on the host/m);

  // What the audit does with a squash merge is said when the file is written.
  assert.match(stdout, /squash or rebase merge/);
  // The version that both files install is said, because it is the user who moves it on.
  assert.match(stdout, new RegExp(`install gotreceipts ${VERSION.replace(/\./g, '\\.')} from npm`));
  // The door counts only from the default branch.
  assert.match(stdout, /until its file is on the default branch/);

  // The page with the commands is a file that came with the tool, and it has that part.
  const pages = [...stdout.matchAll(/^ {2}(\S.*README\.md)$/gm)].map((match) => match[1] ?? '');
  const page = pages.at(-1) ?? '';
  assert.ok(existsSync(page), `the page "${page}" exists`);
  assert.match(readFileSync(page, 'utf8'), /^### On the remote's side$/m);
  assert.match(stdout, /the part "On the remote's side" of/);
});

// --- what is already there ---

test('with a policy already there, only the two files are written, and the policy is left as it is', (t) => {
  const repo = tempRepo(t);
  // The user's own policy: not the text of any stack, down to its last blank lines.
  const own = `${policyWithTiers('main', '*')}\n\n`;
  writeFileSync(join(repo, 'gotreceipts.json'), own);

  const result = runCli(repo, ['init', '--github']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^gotreceipts init: gotreceipts\.json is already there, and is left as it is\.$/m);
  assert.doesNotMatch(result.stdout, /^Written: gotreceipts\.json$/m);
  assert.match(result.stdout, /^Written: \.github\/workflows\/gotreceipts-door\.yml$/m);
  assert.match(result.stdout, /^Written: \.github\/workflows\/gotreceipts-audit\.yml$/m);
  assert.equal(fileIn(repo, 'gotreceipts.json'), own);
});

test('with a policy that the tool cannot read, nothing is written, and that is "could not run"', (t) => {
  const repo = tempRepo(t);
  const own = '{ "this": "is not a policy" }\n';
  writeFileSync(join(repo, 'gotreceipts.json'), own);

  const result = runCli(repo, ['init', '--github']);
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stderr, /^gotreceipts init: CANNOT RUN: gotreceipts\.json: /m);
  assert.match(result.stderr, /the audit is written for the branches the policy names/);
  assert.equal(fileIn(repo, 'gotreceipts.json'), own);
  assert.equal(existsSync(join(repo, '.github')), false);
});

test('a workflow file that is already there is never overwritten, and the other one is still written', (t) => {
  const repo = tempRepo(t);
  const own = '# the user changed this door\n';
  writeIn(repo, DOOR, own);

  const result = runCli(repo, ['init', '--stack', 'generic', '--github']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^Already there, and left as it is: \.github\/workflows\/gotreceipts-door\.yml$/m);
  assert.match(result.stdout, /^Written: \.github\/workflows\/gotreceipts-audit\.yml$/m);
  assert.equal(fileIn(repo, DOOR), own);
  assert.ok(existsSync(join(repo, AUDIT)));
});

test('when all three are there, nothing is written, and that is a refusal', (t) => {
  const { repo } = written(t);
  const before = [fileIn(repo, 'gotreceipts.json'), fileIn(repo, DOOR), fileIn(repo, AUDIT)];

  const again = runCli(repo, ['init', '--github']);
  assert.equal(again.status, 1, again.stdout + again.stderr);
  assert.match(again.stdout, /^Already there, and left as it is: \.github\/workflows\/gotreceipts-door\.yml$/m);
  assert.match(again.stdout, /^Already there, and left as it is: \.github\/workflows\/gotreceipts-audit\.yml$/m);
  assert.match(again.stdout, /delete it and run this again/);
  assert.equal(lastLine(again.stdout), 'Nothing was written.');
  assert.deepEqual([fileIn(repo, 'gotreceipts.json'), fileIn(repo, DOOR), fileIn(repo, AUDIT)], before);
});

test('when no stack recognises the project, nothing at all is written, the two files included', (t) => {
  const repo = tempRepo(t);

  const result = runCli(repo, ['init', '--github']);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /"init" does not guess/);
  assert.equal(lastLine(result.stdout), 'Nothing was written.');
  assert.equal(existsSync(join(repo, 'gotreceipts.json')), false);
  assert.equal(existsSync(join(repo, '.github')), false);
});

// --- the help, and what does not go together ---

test('the help names the option, and --list does not go with it', (t) => {
  const repo = tempRepo(t);
  const help = runCli(repo, ['init', '--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /^ {2}--github {2,}\S/m);
  assert.match(help.stdout, /gotreceipts-door\.yml/);

  const both = runCli(repo, ['init', '--list', '--github']);
  assert.equal(both.status, 2, both.stdout + both.stderr);
  assert.match(both.stderr + both.stdout, /give --list or --github, not both/);
  assert.equal(existsSync(join(repo, '.github')), false);
});
