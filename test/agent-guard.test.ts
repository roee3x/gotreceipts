// Which shell commands the agent hook stops, and which it lets through.
// The tests come in the order of the three parts of the guard: a shell line cut into commands,
// the rules, and what the agent is told.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { forbiddenCommand, guardMessage, splitCommands } from '../src/agent/guard.ts';

// --- a shell line, cut into commands ---

test('a shell line is split into commands and words, with quotes kept together', () => {
  assert.deepEqual(splitCommands('git status'), [['git', 'status']]);
  assert.deepEqual(splitCommands('git commit -m "one two" && git push'), [
    ['git', 'commit', '-m', 'one two'],
    ['git', 'push'],
  ]);
  assert.deepEqual(splitCommands("echo 'a; b' ; ls | wc -l"), [['echo', 'a; b'], ['ls'], ['wc', '-l']]);
  assert.deepEqual(splitCommands('first\nsecond line'), [['first'], ['second', 'line']]);
  assert.deepEqual(splitCommands('echo $(date) `whoami`'), [['echo'], ['date'], ['whoami']]);
  assert.deepEqual(splitCommands('& "C:\\Program Files\\GitHub CLI\\gh.exe" pr list'), [
    ['C:\\Program Files\\GitHub CLI\\gh.exe', 'pr', 'list'],
  ]);
  assert.deepEqual(splitCommands('one \\\n two'), [['one', 'two']]);
  assert.deepEqual(splitCommands(''), []);
});

// --- the rules ---

const MERGES = [
  'gh pr merge 5',
  'gh pr merge 5 --merge --delete-branch',
  'gh pr merge',
  'gh.exe pr merge 5',
  '"C:\\Program Files\\GitHub CLI\\gh.exe" pr merge 12 --squash',
  '& "C:\\Program Files\\GitHub CLI\\gh.exe" pr merge 12',
  '/usr/local/bin/gh pr merge 5',
  'gh -R owner/repo pr merge 5',
  'gh --repo owner/repo pr merge 5',
  'gh pr -R owner/repo merge 5',
  'cd project && gh pr merge 5',
  'git status; gh pr merge 5',
  'GH_TOKEN=abc gh pr merge 5',
  'echo y | gh pr merge 5',
  'gh pr checks 5 --watch && gh pr merge 5 --merge',
  'bash -c "gh pr merge 5"',
  'sh -c \'cd x && gh pr merge 5\'',
  'powershell -Command "gh pr merge 5"',
  'pwsh -c "gh pr merge 5"',
  'cmd /c gh pr merge 5',
  'result=$(gh pr merge 5)',
  'echo `gh pr merge 5`',
  'gh pr\\\n  merge 5',
];

test('a bare "gh pr merge" is stopped, however it is written', () => {
  for (const line of MERGES) {
    assert.equal(forbiddenCommand(line), 'gh-pr-merge', line);
  }
});

test('a Unix shell that gets its line through options written together, such as "bash -lc", is looked into too', () => {
  // Codex starts its shell as "bash -lc". A shell takes "-c" together with its other one-letter options.
  for (const line of [
    'bash -lc "gh pr merge 5"',
    "sh -ec 'gh pr merge 5'",
    'zsh -ilc "cd x && gh pr merge 5"',
    'bash -cl "gh pr merge 5"',
    'bash -l -c "gh pr merge 5"',
    '/bin/bash -lc "gh pr merge 5"',
    'bash -lc "bash -lc \'gh pr merge 5\'"',
  ]) {
    assert.equal(forbiddenCommand(line), 'gh-pr-merge', line);
  }
  assert.equal(forbiddenCommand('bash -lc "git push --no-verify"'), 'push-no-verify');
  assert.equal(forbiddenCommand('bash -lc "gotreceipts uninstall"'), 'uninstall');

  for (const line of ['bash -lc "npm test"', 'bash -lc "gh pr view 5"', 'bash -x build.sh', 'echo -lc "gh pr merge 5"', 'bash --login -c "npm test"']) {
    assert.equal(forbiddenCommand(line), undefined, line);
  }
});

test('the same merge asked for through "gh api" is stopped', () => {
  for (const line of [
    'gh api -X PUT repos/owner/repo/pulls/5/merge',
    'gh api repos/owner/repo/pulls/5/merge --method PUT -f merge_method=merge',
    'gh api --method=put /repos/owner/repo/pulls/5/merge',
    'gh api -XPUT repos/owner/repo/pulls/5/merge',
    "gh api graphql -f query='mutation { mergePullRequest(input: {pullRequestId: \"x\"}) { clientMutationId } }'",
  ]) {
    assert.equal(forbiddenCommand(line), 'gh-api-merge', line);
  }
});

test('"git push --no-verify" is stopped', () => {
  for (const line of [
    'git push --no-verify',
    'git push origin main --no-verify',
    'git push --no-verify origin feature/x',
    'git -C sub/folder push --no-verify',
    'git -c core.sshCommand=ssh push origin x --no-verify',
    'npm test && git push --no-verify',
    'git.exe push --no-verify',
  ]) {
    assert.equal(forbiddenCommand(line), 'push-no-verify', line);
  }
});

test('a shortened "--no-verify" is stopped like the whole word: git takes a shortening that fits one option only', () => {
  for (const line of [
    // Tried with git 2.46: these two skip the hook exactly like the whole word.
    'git push --no-verif',
    'git push --no-veri origin main',
    'git push origin main --no-veri',
    'git -C sub/folder push --no-veri',
    'git -c core.sshCommand=ssh push origin x --no-verif',
    'bash -c "git push --no-veri"',
    'npm test && git.exe push --no-veri',
    // These also fit "--no-verbose", so git 2.46 refuses them as unclear. A git without that
    // option would take them. Too wide is the safe side here, and it costs nothing.
    'git push --no-ver',
    'git push --no-ve origin main',
    'git push --no-v',
  ]) {
    assert.equal(forbiddenCommand(line), 'push-no-verify', line);
  }
});

test('a push that names another hooks folder among its options is stopped: the installed hook would not run', () => {
  for (const line of [
    'git -c core.hooksPath=/dev/null push',
    'git -c core.hooksPath= push origin main',
    'git -c core.hooksPath=empty push origin feature/x',
    'git -c "core.hooksPath=C:/some folder" push',
    // Git does not tell capital letters apart in the name of a setting.
    'git -c CORE.HOOKSPATH=empty push origin main',
    'git -c core.hookspath=empty push',
    'git -c core.sshCommand=ssh -c core.hooksPath=empty push origin main',
    'git -C sub/folder -c core.hooksPath=empty push',
    // The same setting, with its value taken from the environment.
    'git --config-env=core.hooksPath=EMPTY_FOLDER push',
    'EMPTY_FOLDER=/tmp/none git --config-env=core.hooksPath=EMPTY_FOLDER push origin main',
    'cmd /c git -c core.hooksPath=empty push',
    'npm test; git.exe -c core.hooksPath=empty push',
  ]) {
    assert.equal(forbiddenCommand(line), 'push-hooks-path', line);
  }
});

test('"gotreceipts uninstall" is stopped: it takes the check before a push out of the clone', () => {
  for (const line of [
    'gotreceipts uninstall',
    'npx gotreceipts uninstall',
    'npx gotreceipts@0.6.0 uninstall',
    'node dist/cli.js uninstall',
    'node "C:/tools/gotreceipts/dist/cli.js" uninstall',
    'git status && gotreceipts.cmd uninstall',
    'bash -c "gotreceipts uninstall"',
    'powershell -Command "gotreceipts uninstall"',
  ]) {
    assert.equal(forbiddenCommand(line), 'uninstall', line);
  }

  const message = guardMessage('uninstall', 'node "/opt/tool/cli.js"');
  assert.match(message, /"gotreceipts uninstall" removes the check that runs before a push/);
  assert.match(message, /They run the command in their own terminal/);
  assert.match(message, /Do not look for another way to switch the hooks off/);
  // It names no command for the agent to run, so it does not say how to start the tool.
  assert.doesNotMatch(message, /start it as/);
});

test('"gotreceipts signer" is stopped: who may sign is for a person to say', () => {
  for (const line of [
    'gotreceipts signer owner',
    'gotreceipts signer owner --key ~/.ssh/some_key.pub',
    'npx gotreceipts signer me',
    'node dist/cli.js signer owner',
    'node "C:/tools/gotreceipts/dist/cli.js" signer owner --key keys/mine.pub',
    'git status; gotreceipts.cmd signer owner',
    'sh -c \'gotreceipts signer owner\'',
  ]) {
    assert.equal(forbiddenCommand(line), 'signer', line);
  }

  const message = guardMessage('signer', 'node "/opt/tool/cli.js"');
  assert.match(message, /"gotreceipts signer" lists the key whose signature counts/);
  assert.match(message, /They run the command in their own terminal/);
  assert.match(message, /Do not list a key yourself/);
  assert.doesNotMatch(message, /start it as/);
});

test('reading about those commands is not stopped, and neither are the same words in another place', () => {
  for (const line of [
    'gotreceipts uninstall --help',
    'gotreceipts uninstall -h',
    'gotreceipts signer --help',
    'node dist/cli.js signer -h',
    'gotreceipts install',
    'gotreceipts doctor',
    'gotreceipts policy',
    'npm uninstall gotreceipts',
    'npm uninstall -g gotreceipts',
    'git commit -m "docs: what uninstall does, and who the signer is"',
    'grep -rn "gotreceipts uninstall" README.md',
    'echo "gotreceipts signer owner"',
    // Another hooks folder, and no push: nothing goes anywhere.
    'git config core.hooksPath .githooks',
    'git -c core.hooksPath=empty status',
    'git -c core.hooksPath=empty commit -m "wip"',
    'git config --get core.hooksPath',
    'git log --grep "core.hooksPath="',
    // Other options of a push that start alike.
    'git push --no-verbose',
    'git push --no-thin origin main',
    'git push --no',
    'git push -n origin main',
    // The hook of a commit is not the check before a push.
    'git commit --no-veri -m "wip"',
  ]) {
    assert.equal(forbiddenCommand(line), undefined, line);
  }
});

test('everything else is let through', () => {
  for (const line of [
    '',
    'npm test',
    'gh pr view 5',
    'gh pr view 5 --json mergeable,mergeStateStatus',
    'gh pr list --search merge',
    'gh pr checks 5 --watch',
    'gh pr create --title "merge the things" --body "see gh pr merge"',
    'gh api repos/owner/repo/pulls/5/merge',
    'gh api repos/owner/repo/pulls/5',
    'gh run list --branch merge',
    'git push',
    'git push origin feature/x',
    'git push --force-with-lease',
    'git merge feature/x',
    'git commit --no-verify -m "wip"',
    'git commit -m "gh pr merge is not allowed here"',
    'git log --grep "push --no-verify"',
    'echo "git push --no-verify"',
    'grep -r "pr merge" docs/',
    'gotreceipts merge 5',
    'node dist/cli.js merge 5',
    'gotreceipts gate --for main',
  ]) {
    assert.equal(forbiddenCommand(line), undefined, line);
  }
});

test('"gotreceipts approve" is stopped: an approval is a person\'s signature', () => {
  for (const line of [
    'gotreceipts approve --for main',
    'gotreceipts approve abc1234 --for main --key ~/.ssh/some_key',
    'gotreceipts approve --pr 12',
    'npx gotreceipts approve --for main',
    'npx gotreceipts@0.3.0 approve --for main',
    'node "C:/tools/gotreceipts/dist/cli.js" approve --for main',
    'node dist/cli.js approve --for main',
    'echo approve | gotreceipts approve --for main',
    'git status && gotreceipts.cmd approve --for main',
    'bash -c "gotreceipts approve --for main"',
  ]) {
    assert.equal(forbiddenCommand(line), 'approve', line);
  }
});

test('reading about "approve" is not stopped, and neither is the word in another place', () => {
  for (const line of [
    'gotreceipts approve --help',
    'gotreceipts approve -h',
    'gotreceipts verify --for main',
    'gotreceipts gate --for approve',
    'git commit -m "docs: how to approve"',
    'node scripts/approve.js',
    'grep -r approve src',
  ]) {
    assert.equal(forbiddenCommand(line), undefined, line);
  }

  const message = guardMessage('approve', 'node "/opt/tool/cli.js"');
  assert.match(message, /an approval is the signature of an owner of this repository/);
  assert.match(message, /They run the command in their own terminal/);
  assert.match(message, /do not make or use a key for it/);
});

test('a word that every object answers to is a plain word, and not a shell', () => {
  // The shells are looked up by the word. A plain object also answers to "constructor" and "__proto__".
  for (const line of [
    'grep -rn constructor src',
    'ls constructor',
    'echo __proto__ x',
    'constructor -c "gh pr view 5"',
    '__proto__ -c x',
  ]) {
    assert.equal(forbiddenCommand(line), undefined, line);
  }

  // What is forbidden stays forbidden next to such a word.
  assert.equal(forbiddenCommand('grep -rn constructor src && gh pr merge 5'), 'gh-pr-merge');
  assert.equal(forbiddenCommand('echo __proto__ x; git push --no-verify'), 'push-no-verify');
});

test('when in doubt it stops: the words of a merge outside quotes are enough', () => {
  // Nothing would be merged here. The hook cannot know that, and a refusal with a clear message costs little.
  assert.equal(forbiddenCommand('echo gh pr merge 5'), 'gh-pr-merge');
});

// --- what the agent is told ---

test('the message names the command to use instead, and how to start the tool', () => {
  const merge = guardMessage('gh-pr-merge', 'node "/opt/tool/cli.js"');
  assert.match(merge, /Run "gotreceipts merge <pull request number>" instead/);
  assert.match(merge, /Do not look for another way to merge/);
  assert.match(merge, /start it as: node "\/opt\/tool\/cli\.js"$/);
  assert.equal(guardMessage('gh-api-merge', 'x'), guardMessage('gh-pr-merge', 'x'));

  const push = guardMessage('push-no-verify', 'node "/opt/tool/cli.js"');
  assert.match(push, /Push without that option/);
  assert.match(push, /run "gotreceipts gate" to make one/);

  const hooksPath = guardMessage('push-hooks-path', 'node "/opt/tool/cli.js"');
  assert.match(hooksPath, /a push with "core\.hooksPath" among its options runs other hooks than the installed ones/);
  assert.match(hooksPath, /Push without that option/);
  assert.match(hooksPath, /run "gotreceipts gate" to make one/);
  assert.match(hooksPath, /start it as: node "\/opt\/tool\/cli\.js"$/);
});
