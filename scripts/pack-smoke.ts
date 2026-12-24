// Packs the package the way a release would, installs it in an empty folder, and runs it.
//
// The build and the tests only prove that the code in this folder works.
// This proves that what a user would download works: the right files are in the package,
// nothing else is, and the installed command starts.
//
// It ends with one line: "pack-smoke: PASS ..." or "pack-smoke: FAIL ...".

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Failure, gitWithoutSettings, install, pack, run } from './packed-tool.ts';

const root = fileURLToPath(new URL('..', import.meta.url));

/** The skill that "gotreceipts install" copies into a project. It ships next to the code. */
const SKILL = 'skills/gotreceipts/SKILL.md';
/** The stack "gotreceipts init" can always write. Every stack is a folder of these three files. */
const GENERIC_STACK = ['stacks/generic/stack.json', 'stacks/generic/policy.json', 'stacks/generic/README.md'];
const FILE_OF_A_STACK = /^stacks\/[a-z0-9][a-z0-9-]*\/(?:stack\.json|policy\.json|README\.md)$/;
/** The only files a published package may hold, apart from everything under dist/ and the files of the stacks. */
const ALLOWED_OUTSIDE_DIST = ['package.json', 'README.md', 'LICENSE', SKILL];
/** The files it must hold. */
const REQUIRED = ['package.json', 'README.md', 'LICENSE', 'dist/cli.js', SKILL, ...GENERIC_STACK];

function smoke(work: string): string {
  const expectedVersion = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string }).version;

  if (!existsSync(join(root, 'dist', 'cli.js'))) {
    throw new Failure('dist/cli.js does not exist. Build first: npm run build');
  }

  // 1. Pack. The package is written to the temporary folder, never into the repository.
  const packed = pack(root, work);
  const { paths } = packed;

  // 2. The package holds what it must, and nothing it must not.
  for (const required of REQUIRED) {
    if (!paths.includes(required)) throw new Failure(`the package is missing ${required}`);
  }
  const unexpected = paths.filter((path) => !path.startsWith('dist/') && !FILE_OF_A_STACK.test(path) && !ALLOWED_OUTSIDE_DIST.includes(path));
  if (unexpected.length > 0) {
    throw new Failure(`the package holds files it should not: ${unexpected.join(', ')}`);
  }

  // 3. Install it in an empty project.
  const project = join(work, 'project');
  const bin = install(packed, project);

  // 4. Run the installed command, through the same small launcher file a user's shell would use.
  const launcher = join(bin, process.platform === 'win32' ? 'gotreceipts.cmd' : 'gotreceipts');
  const version = run(`"${launcher}" --version`, project).trim();
  if (version !== expectedVersion) {
    throw new Failure(`the installed command reports version "${version}", expected "${expectedVersion}"`);
  }
  const help = run(`"${launcher}" --help`, project);
  if (!help.includes('Usage: gotreceipts')) {
    throw new Failure('the installed command did not print its help');
  }

  // 5. Let the installed command start a repository: "init" writes the policy, "install" puts
  //    the hooks and the skill in. This proves that it finds the stacks and the skill that
  //    came in the package, from the place a user's copy of the tool is in.
  //    The agents are named, with "--agent all". Left to itself, "install" sets up the agents
  //    it finds on the machine. A machine with no coding agent, such as one of CI, then gets
  //    no skill, and this check failed there while it passed on the machine of the builder.
  //    Git is told to read no settings of the person or the machine running this.
  const gitEnv = gitWithoutSettings(work);
  run('git init --quiet', project, gitEnv);
  const written = run(`"${launcher}" init --stack generic`, project, gitEnv);
  if (!written.includes('Written: gotreceipts.json') || !existsSync(join(project, 'gotreceipts.json'))) {
    throw new Failure(`the installed command could not write a policy from its stacks:\n${written}`);
  }
  const setUp = run(`"${launcher}" install --agent all`, project, gitEnv);
  if (!setUp.includes('VERDICT: PASS')) {
    throw new Failure(`the installed command could not set up a repository:\n${setUp}`);
  }
  const skill = join(project, '.claude', 'skills', 'gotreceipts', 'SKILL.md');
  if (!existsSync(skill) || !readFileSync(skill, 'utf8').startsWith('---\nname: gotreceipts\n')) {
    throw new Failure('the installed command did not write its skill into the repository');
  }

  return `installed gotreceipts ${version} from a package of ${paths.length} files, ran it, and started a repository with it`;
}

const work = mkdtempSync(join(tmpdir(), 'gotreceipts-smoke-'));
try {
  console.log(`pack-smoke: PASS (${smoke(work)})`);
} catch (error) {
  // An unexpected error is a failure too. It is never allowed to look like a pass.
  console.log(`pack-smoke: FAIL (${error instanceof Error ? error.message : String(error)})`);
  process.exitCode = 1;
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
