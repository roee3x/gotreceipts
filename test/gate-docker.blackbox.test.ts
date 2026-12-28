// Outside-in tests for "gotreceipts gate" when the policy runs the checks in a Docker image.
//
// Docker itself is not here: a stand-in plays it (helpers/fake-docker.ts). It keeps what it
// was handed and what it was asked, so these tests can check the rules the gate promises:
// the image is built from the commit and from nothing else, it carries the commit, every check
// gets a new container, a stale image fails the check, and the record says where the checks ran.
//
// That real Docker does the same is proven by the sample project, which CI tries on Linux.

import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

import { gitIn, head, lastLine, runCli, shortHead, tempFolder, tempRepo, writeIn, type RunResult } from './helpers/temp-repo.ts';

const fakeDocker = fileURLToPath(new URL('./helpers/fake-docker.ts', import.meta.url));

interface CheckSpec {
  name: string;
  run: string;
  timeoutMinutes?: number;
  where?: string;
  expect?: unknown;
}

/** A policy whose checks run in the image that the file "Dockerfile" builds. */
function policy(checks: CheckSpec[], docker: Record<string, unknown> = { file: 'Dockerfile' }): unknown {
  return {
    schema: 1,
    levels: [{ name: 'G0', checks }],
    docker,
    tiers: [{ branch: 'feature/*', level: 'G0' }],
  };
}

const PASS: CheckSpec = { name: 'build', run: 'node checks/pass.js' };

/** A repository with a Dockerfile and a policy, and the stand-in for Docker. */
interface Scene {
  readonly repo: string;
  /** The folder the stand-in keeps its images, its containers and its notes in. */
  readonly store: string;
  /** Runs the gate with the stand-in as Docker. */
  gate(...args: string[]): RunResult;
  /** Everything the stand-in was asked, in order: one list of arguments per call. */
  asked(): string[][];
  /** The calls that start with these words. */
  calls(...words: string[]): string[][];
  /** The files of the one image the stand-in holds, as paths with forward slashes. */
  filesOfTheImage(): string[];
  /** How many images the stand-in holds now. */
  images(): number;
  /** The record of the last gate run at G0. */
  record(): Record<string, unknown>;
}

function scene(t: TestContext, checks: CheckSpec[], behaviour: Record<string, unknown> = {}, docker?: Record<string, unknown>): Scene {
  const repo = tempRepo(t, { policy: policy(checks, docker), commit: false });
  writeIn(repo, 'Dockerfile', 'FROM scratch\nCOPY . .\n');
  assert.equal(gitIn(repo, 'add', '--all').status, 0);
  assert.equal(gitIn(repo, 'commit', '--quiet', '-m', 'test: starting point').status, 0);

  const store = tempFolder(t, 'docker');
  const log = join(store, 'asked.jsonl');
  writeFileSync(log, '');
  const statePath = join(store, 'state.json');
  writeFileSync(statePath, JSON.stringify({ log, store, ...behaviour }));
  const env = { GOTRECEIPTS_DOCKER_COMMAND: JSON.stringify([process.execPath, fakeDocker]), FAKE_DOCKER_STATE: statePath };

  const asked = (): string[][] =>
    readFileSync(log, 'utf8')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as string[]);
  const imagesFolder = join(store, 'images');
  const filesIn = (folder: string, under = ''): string[] =>
    readdirSync(folder, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory() ? filesIn(join(folder, entry.name), `${under}${entry.name}/`) : [`${under}${entry.name}`],
    );

  return {
    repo,
    store,
    gate: (...args) => runCli(repo, ['gate', ...args], env),
    asked,
    calls: (...words) => asked().filter((call) => words.every((word, index) => call[index] === word)),
    filesOfTheImage: () => {
      const [only, ...more] = existsSync(imagesFolder) ? readdirSync(imagesFolder) : [];
      assert.ok(only !== undefined && more.length === 0, 'the stand-in holds exactly one image');
      return filesIn(join(imagesFolder, only, 'files')).sort();
    },
    images: () => (existsSync(imagesFolder) ? readdirSync(imagesFolder).length : 0),
    record: () => JSON.parse(readFileSync(join(repo, '.git', 'gotreceipts', 'records', head(repo), 'G0.json'), 'utf8')) as Record<string, unknown>,
  };
}

/** The value that follows a flag in one call. */
function after(call: readonly string[] | undefined, flag: string): string | undefined {
  const index = call?.indexOf(flag) ?? -1;
  return index === -1 ? undefined : call?.[index + 1];
}

// --- the run that passes ---

test('with a "docker" section, the gate builds the image and runs every check in a container of it', (t) => {
  const s = scene(t, [PASS, { name: 'second', run: 'node checks/pass.js' }]);
  const commit = shortHead(s.repo);

  const result = s.gate();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, new RegExp(`\\[image\\] docker build, from the files of commit ${commit} and nothing else \\(Dockerfile\\)`));
  assert.match(result.stdout, /\[image\] PASS \(built, \d+\.\d s\)/);
  assert.match(result.stdout, new RegExp(`Image: sha256:[0-9a-f]{64} \\(it carries commit ${commit}\\)`));
  assert.match(result.stdout, /\[1\/2\] build \(in the image\): node checks\/pass\.js/);
  assert.match(result.stdout, /all good/);
  assert.match(result.stdout, /\[1\/2\] build: PASS \(exit code 0, /);
  assert.match(result.stdout, /\[2\/2\] second: PASS/);
  assert.equal(lastLine(result.stdout), `VERDICT: PASS (level G0, commit ${commit})`);

  // What Docker was asked, in order: is it there, build, and for each check: which commit, run. Then: remove.
  assert.deepEqual(
    s.asked().map((call) => (call[0] === 'image' ? `image ${call[1]}` : call[0])),
    ['version', 'build', 'image inspect', 'run', 'image inspect', 'run', 'image rm'],
  );
});

test('the gate says so when Docker is started as another command than "docker"', (t) => {
  const s = scene(t, [PASS]);
  assert.match(s.gate().stdout, /Docker is started as another command than "docker", because GOTRECEIPTS_DOCKER_COMMAND is set\./);
});

// --- rule 1: the image is built from the commit, and the build is not piped ---

test('the image is built from the files of the commit, not from the folder', (t) => {
  // The stand-in keeps the image here, so that the test can look into it after the run.
  const s = scene(t, [PASS], { failRemove: true });
  // A file that git ignores: the folder holds it, the commit does not, and the gate still runs.
  writeIn(s.repo, '.git/info/exclude', 'left-on-the-machine.txt\n');
  writeIn(s.repo, 'left-on-the-machine.txt', 'not committed\n');

  const result = s.gate();
  assert.equal(result.status, 0, result.stdout + result.stderr);

  const files = s.filesOfTheImage();
  assert.ok(files.includes('Dockerfile') && files.includes('data.txt') && files.includes('checks/pass.js'), files.join(', '));
  assert.ok(!files.includes('left-on-the-machine.txt'), 'a file of the folder got into the image');
  assert.ok(!files.some((file) => file.startsWith('.git/')), 'the .git folder got into the image');
});

test('a .gitattributes file can keep a file of the commit out of the image, and so it is a protected file', (t) => {
  const s = scene(t, [PASS], { failRemove: true });
  // Git reads such a file in every folder, and leaves what it marks out of the archive it makes.
  writeIn(s.repo, '.gitattributes', 'data.txt export-ignore\n');
  writeIn(s.repo, 'checks/.gitattributes', 'fail.js export-ignore\n');
  assert.equal(gitIn(s.repo, 'add', '--all').status, 0);
  assert.equal(gitIn(s.repo, 'commit', '--quiet', '-m', 'test: two files are marked as not for export').status, 0);

  const result = s.gate();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const files = s.filesOfTheImage();
  assert.ok(files.includes('Dockerfile') && files.includes('checks/pass.js'), files.join(', '));
  assert.ok(!files.includes('data.txt') && !files.includes('checks/fail.js'), `git no longer leaves them out: ${files.join(', ')}`);

  // So a commit that changes one needs the signature of an owner, like one that changes the Dockerfile.
  const shown = runCli(s.repo, ['policy']);
  assert.equal(shown.status, 0, shown.stderr);
  assert.match(shown.stdout, /^ {2}\.gitattributes {3}\(always: it can keep files of the commit out of the image\)$/m);
  assert.match(shown.stdout, /^ {2}\*\/\.gitattributes {3}\(always: it can keep files of the commit out of the image\)$/m);
});

test('the build is handed an archive directly: its last argument is "-", and no shell stands between', (t) => {
  const s = scene(t, [PASS]);
  s.gate();
  const [build] = s.calls('build');
  assert.equal(build?.at(-1), '-');
  assert.equal(after(build, '--file'), 'Dockerfile');
});

test('a build that fails is a failed gate: its exit code is shown, no check runs, and the failure has a record', (t) => {
  const s = scene(t, [PASS, { name: 'second', run: 'node checks/pass.js' }], { failBuild: 3 });

  const result = s.gate();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /\[image\] FAIL \(the image could not be built \(exit code 3\), \d+\.\d s\)/);
  assert.match(result.stdout, /\[1\/2\] build: SKIPPED \(the image could not be built\)/);
  assert.match(result.stdout, /\[2\/2\] second: SKIPPED \(the image could not be built\)/);
  assert.match(lastLine(result.stdout), /^VERDICT: FAIL \(level G0, commit [0-9a-f]{7}\)$/);
  assert.equal(s.calls('run').length, 0);

  const record = s.record();
  assert.equal(record['result'], 'fail');
  assert.equal(record['reason'], 'the image could not be built (exit code 3)');
  assert.equal(record['image'], undefined);
});

/** True while a process with this id is there. */
function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test('a build that takes longer than the policy allows is stopped at the limit, with the program that does the building', async (t) => {
  // The build of the stand-in would go on for two minutes. The policy gives it about a second.
  const s = scene(t, [PASS], { hangBuild: true }, { file: 'Dockerfile', buildTimeoutMinutes: 0.02 });

  const started = Date.now();
  const result = s.gate();
  const took = Date.now() - started;
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /\[image\] FAIL \(the build of the image timed out after 0\.02 minutes, \d+\.\d s\)/);
  assert.match(result.stdout, /\[1\/1\] build: SKIPPED \(the image could not be built\)/);
  assert.match(lastLine(result.stdout), /^VERDICT: FAIL \(level G0, commit [0-9a-f]{7}\)$/);
  assert.equal(s.record()['reason'], 'the build of the image timed out after 0.02 minutes');
  // The gate answers at the limit. It does not wait until the build ends by itself.
  assert.ok(took < 60_000, `the gate took ${took} ms`);

  // Ending "docker" alone is not enough: the program it handed the work to is stopped as well.
  const builder = Number(readFileSync(join(s.store, 'builder.pid'), 'utf8'));
  for (let waited = 0; isRunning(builder) && waited < 10_000; waited += 100) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(isRunning(builder), false, 'the program that builds is still running');

  // A build that is stopped late can have left an image under the name, so the gate asks for it to be removed.
  assert.deepEqual(
    s.calls('image', 'rm').map((call) => call.at(-1)),
    [`gotreceipts-gate:${head(s.repo)}`],
  );
});

test('the Dockerfile the policy names is the one that builds, also in a subfolder', (t) => {
  const repo = tempRepo(t, { policy: policy([PASS], { file: 'docker/gate.Dockerfile' }), commit: false });
  writeIn(repo, 'docker/gate.Dockerfile', 'FROM scratch\n');
  assert.equal(gitIn(repo, 'add', '--all').status, 0);
  assert.equal(gitIn(repo, 'commit', '--quiet', '-m', 'test: starting point').status, 0);
  const store = tempFolder(t, 'docker');
  writeFileSync(join(store, 'asked.jsonl'), '');
  writeFileSync(join(store, 'state.json'), JSON.stringify({ log: join(store, 'asked.jsonl'), store }));
  const env = { GOTRECEIPTS_DOCKER_COMMAND: JSON.stringify([process.execPath, fakeDocker]), FAKE_DOCKER_STATE: join(store, 'state.json') };

  const result = runCli(repo, ['gate'], env);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /\(docker\/gate\.Dockerfile\)/);
  assert.match(readFileSync(join(store, 'asked.jsonl'), 'utf8'), /"--file","docker\/gate\.Dockerfile"/);
});

test('a policy that names a Dockerfile the commit does not hold fails at the build', (t) => {
  const s = scene(t, [PASS], {}, { file: 'no-such.Dockerfile' });
  const result = s.gate();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /\[image\] FAIL \(the image could not be built \(exit code 1\)/);
});

// --- rule 2: the image carries the commit ---

test('the image is named after the commit, and carries its id as a label', (t) => {
  const s = scene(t, [PASS]);
  s.gate();
  const [build] = s.calls('build');
  assert.equal(after(build, '--tag'), `gotreceipts-gate:${head(s.repo)}`);
  assert.equal(after(build, '--label'), `gotreceipts.commit=${head(s.repo)}`);
});

// --- rule 3: a new container for every check ---

test('every check gets a container of its own, which is removed when the check ends', (t) => {
  const s = scene(t, [
    { name: 'leaves-a-file', run: 'node -e "require(\'node:fs\').writeFileSync(\'left-behind.txt\', \'x\')"' },
    { name: 'looks-for-it', run: 'node -e "process.exit(require(\'node:fs\').existsSync(\'left-behind.txt\') ? 1 : 0)"' },
  ]);

  const result = s.gate();
  assert.equal(result.status, 0, result.stdout + result.stderr);

  const runs = s.calls('run');
  assert.equal(runs.length, 2);
  for (const run of runs) assert.ok(run.includes('--rm'), 'a container that is not removed');
  const names = runs.map((run) => after(run, '--name'));
  assert.match(names[0] ?? '', /^gotreceipts-[0-9a-f]{12}$/);
  assert.notEqual(names[0], names[1]);
});

test('a check in the image that writes a file does not change the folder, so the run still describes one commit', (t) => {
  // On the machine, this check would fail the gate: it changes a tracked file.
  const s = scene(t, [{ name: 'format', run: 'node checks/touch.js' }]);
  const result = s.gate();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(readFileSync(join(s.repo, 'data.txt'), 'utf8'), 'original\n');
});

test('the container is started from the image by its id, and the command line reaches it as one piece', (t) => {
  const commandLine = 'node -e "console.log(\'it is $HOME && done\')"';
  const s = scene(t, [{ name: 'quoted', run: commandLine }]);
  const result = s.gate();

  const [run] = s.calls('run');
  const id = /Image: (sha256:[0-9a-f]{64})/.exec(result.stdout)?.[1];
  assert.ok(id !== undefined, result.stdout);
  // The whole call, word for word. A word more would be a folder of the machine in the container,
  // or its network, or a container that stays: each of them breaks what the README promises.
  assert.deepEqual(run, ['run', '--rm', '--name', after(run, '--name'), id, 'sh', '-c', commandLine]);
});

test('a failing check in the image: its exit code is shown, and the checks after it are skipped', (t) => {
  const s = scene(t, [{ name: 'lint', run: 'node checks/fail.js' }, PASS]);
  const result = s.gate();
  assert.equal(result.status, 1);
  assert.match(result.stdout, /\[1\/2\] lint: FAIL \(exit code 3, /);
  assert.match(result.stdout, /\[2\/2\] build: SKIPPED \(an earlier check failed\)/);
  assert.equal(s.calls('run').length, 1);
});

test('exit code 0 is not enough in the image either: the expected count still has to be there', (t) => {
  const s = scene(t, [{ name: 'tests', run: 'node checks/count.js 0', expect: { count: { pattern: '(\\d+) ran', atLeast: 1 } } }]);
  const result = s.gate();
  assert.equal(result.status, 1);
  assert.match(result.stdout, /tests: FAIL \(exit code 0, but the output shows a count of 0, and at least 1 is needed/);
});

// --- rule 4: the stale image ---

test('an image that says another commit fails the check before it starts', (t) => {
  const other = 'b'.repeat(40);
  const s = scene(t, [PASS, { name: 'second', run: 'node checks/pass.js' }], { saysCommit: other });

  const result = s.gate();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /\[1\/2\] build: FAIL \(the image was built from another commit \(bbbbbbb\), and not from the one under test, /);
  assert.match(result.stdout, /\[2\/2\] second: SKIPPED \(an earlier check failed\)/);
  assert.equal(s.calls('run').length, 0, 'a check ran in a stale image');
});

test('an image that is not there after a build that ended well fails the check, and the likely cause is named', (t) => {
  const s = scene(t, [PASS], { keepsNoImage: true });
  const result = s.gate();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /\[1\/1\] build: FAIL \(Docker does not have the image, or the image does not say which commit it was built from/);
  assert.equal(s.calls('run').length, 0);
});

test('the image is asked for its commit before every check, not once', (t) => {
  const s = scene(t, [PASS, { name: 'second', run: 'node checks/pass.js' }, { name: 'third', run: 'node checks/pass.js' }]);
  s.gate();
  assert.equal(s.calls('image', 'inspect').length, 3);
});

// --- rule 5: the record says where ---

test('the record says which image the checks ran in, and for each check that it ran there', (t) => {
  const s = scene(t, [PASS]);
  const result = s.gate();
  const id = /Image: (sha256:[0-9a-f]{64})/.exec(result.stdout)?.[1];

  const record = s.record();
  assert.deepEqual(record['image'], { id, file: 'Dockerfile' });
  assert.deepEqual(
    (record['checks'] as Array<Record<string, unknown>>).map((check) => [check['name'], check['where'], check['status']]),
    [['build', 'image', 'pass']],
  );

  const verified = runCli(s.repo, ['verify']);
  assert.equal(verified.status, 0, verified.stdout + verified.stderr);
});

// --- a check on the machine ---

test('a check that says "where": "machine" runs on the machine, and the others in the image', (t) => {
  const s = scene(t, [{ name: 'on-the-machine', run: 'node checks/pass.js', where: 'machine' }, PASS]);

  const result = s.gate();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /\[1\/2\] on-the-machine: node checks\/pass\.js/);
  assert.match(result.stdout, /\[2\/2\] build \(in the image\): node checks\/pass\.js/);
  assert.equal(s.calls('run').length, 1);

  const checks = s.record()['checks'] as Array<Record<string, unknown>>;
  assert.deepEqual(
    checks.map((check) => [check['name'], check['where']]),
    [
      ['on-the-machine', undefined],
      ['build', 'image'],
    ],
  );
});

test('when every check of the level runs on the machine, no image is built and Docker is not asked', (t) => {
  const s = scene(t, [{ name: 'on-the-machine', run: 'node checks/pass.js', where: 'machine' }]);
  const result = s.gate();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(s.asked(), []);
  assert.equal(s.record()['image'], undefined);
});

// --- a check that runs too long ---

test('a check in the image that runs too long: its container is stopped, and the check fails', (t) => {
  const s = scene(t, [{ name: 'hang', run: 'node checks/slow.js', timeoutMinutes: 0.02 }]);

  const result = s.gate();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /\[1\/1\] hang: FAIL \(timed out after 0\.02 minutes, /);

  const [run] = s.calls('run');
  const [kill] = s.calls('kill');
  assert.ok(kill !== undefined, 'the container was not stopped');
  assert.equal(kill[1], after(run, '--name'));
});

// --- the image does not stay ---

test('the image is removed after the run, also when a check failed', (t) => {
  const passed = scene(t, [PASS]);
  passed.gate();
  assert.equal(passed.calls('image', 'rm').length, 1);
  assert.equal(passed.images(), 0);

  const failed = scene(t, [{ name: 'lint', run: 'node checks/fail.js' }]);
  failed.gate();
  assert.equal(failed.calls('image', 'rm').length, 1);
  assert.equal(failed.images(), 0);
});

test('an image that cannot be removed is said, with the command that removes it, and the verdict stays', (t) => {
  const s = scene(t, [PASS], { failRemove: true });
  const result = s.gate();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, new RegExp(`could not be removed\\. To remove it: docker image rm gotreceipts-gate:${head(s.repo)}`));
  assert.match(lastLine(result.stdout), /^VERDICT: PASS/);
});

// --- Docker is not there ---

test('a Docker server that does not answer: the gate cannot run, exit 2, and there is no record', (t) => {
  const s = scene(t, [PASS], { noServer: 'Cannot connect to the Docker daemon. Is the docker daemon running?' });
  const result = s.gate();
  assert.equal(result.status, 2);
  assert.match(result.stderr, /gotreceipts gate: CANNOT RUN: Docker is installed, and its server does not answer\. Is Docker running\?/);
  assert.match(result.stderr, /The policy runs its checks in a Docker image, so the gate needs Docker/);
  assert.ok(!existsSync(join(s.repo, '.git', 'gotreceipts', 'records')));
});

test('no Docker on the machine: the gate cannot run, and says what is missing', (t) => {
  const s = scene(t, [PASS]);
  const result = runCli(s.repo, ['gate'], { GOTRECEIPTS_DOCKER_COMMAND: JSON.stringify([join(s.repo, 'no-such-program')]) });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /CANNOT RUN: the command ".*no-such-program" could not be started\. Is Docker installed\?/);
});

test('a GOTRECEIPTS_DOCKER_COMMAND that is not a list of strings: the gate cannot run', (t) => {
  const s = scene(t, [PASS]);
  const result = runCli(s.repo, ['gate'], { GOTRECEIPTS_DOCKER_COMMAND: 'docker' });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /CANNOT RUN: GOTRECEIPTS_DOCKER_COMMAND must be a JSON list of strings/);
});

// --- without the section, nothing changes ---

test('a policy without a "docker" section never asks Docker, and its record has no image', (t) => {
  const repo = tempRepo(t, { policy: { schema: 1, levels: [{ name: 'G0', checks: [PASS] }], tiers: [{ branch: 'feature/*', level: 'G0' }] } });
  const result = runCli(repo, ['gate'], { GOTRECEIPTS_DOCKER_COMMAND: JSON.stringify([join(repo, 'no-such-program')]) });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.doesNotMatch(result.stdout, /\[image\]|in the image|Docker/);
  const record = JSON.parse(readFileSync(join(repo, '.git', 'gotreceipts', 'records', head(repo), 'G0.json'), 'utf8')) as Record<string, unknown>;
  assert.equal(record['image'], undefined);
  assert.equal((record['checks'] as Array<Record<string, unknown>>)[0]?.['where'], undefined);
});
