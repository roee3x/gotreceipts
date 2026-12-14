// Tries the sample projects in examples/ for real.
//
// A stack is a ready-made policy for one kind of project. A policy that never ran on a project
// of that kind is a guess. So each stack has a small sample project, named after it, and this
// script does with every sample what a user would do with a project of their own:
//
//   1. It copies the sample out of this repository, into a repository of its own.
//   2. It installs what the sample needs. The commands are in examples/trials.json.
//   3. It runs "gotreceipts init". The tool has to recognise the project by itself, and write
//      the policy of the stack the sample is named after.
//   4. It commits, and runs "gotreceipts gate" on the branch "main". The gate has to pass at
//      the last level of that policy.
//
// A sample can also prove a stack together with an option of "init". Its entry in
// examples/trials.json then says three things: "stack" (the stack it proves, when the sample
// is not named after it), "init" (the options "init" gets, such as "--docker"), and "adds"
// (what the written policy holds beyond the policy of the stack). The Docker sample is one:
// it needs nothing installed but Docker, because its checks run inside its image.
//
// The tool it uses is the packed one, installed the way a user installs it.
//
// Usage: node scripts/try-examples.ts [options] [<sample> ...]
//   (no sample named)   every sample
//   <sample> ...        only these
//   --without <sample>  not this one. For a sample whose tools are not on this machine.
//                       Can be given more than once
//   --examples <folder> the folder of the samples, when it is not examples/ of this
//                       repository. The tests of this script use it
//
// It ends with one line: "try-examples: PASS ..." or "try-examples: FAIL ...".
// A sample that was not tried is named in that line. Nothing is left out in silence.

import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { Failure, gitWithoutSettings, install, pack, run } from './packed-tool.ts';

const root = fileURLToPath(new URL('..', import.meta.url));

/** The name and address on the one commit of a trial. No setting of the machine is needed for it. */
const COMMIT_IDENTITY = {
  GIT_AUTHOR_NAME: 'Sample Author',
  GIT_AUTHOR_EMAIL: 'sample@example.com',
  GIT_COMMITTER_NAME: 'Sample Author',
  GIT_COMMITTER_EMAIL: 'sample@example.com',
};

// --- what was asked for ---

interface Asked {
  readonly examples: string;
  /** The samples to try, by name. Empty: every sample. */
  readonly only: readonly string[];
  readonly without: readonly string[];
}

function readAsked(): Asked {
  let parsed;
  try {
    parsed = parseArgs({
      options: { without: { type: 'string', multiple: true }, examples: { type: 'string' } },
      allowPositionals: true,
      strict: true,
    });
  } catch (error) {
    throw new Failure(error instanceof Error ? error.message : String(error));
  }
  return {
    examples: parsed.values.examples ?? join(root, 'examples'),
    only: parsed.positionals,
    without: parsed.values.without ?? [],
  };
}

// --- the samples, and what each needs ---

interface Sample {
  readonly name: string;
  /** The command lines that install what the sample needs, run in the copy, in this order. */
  readonly prepare: readonly string[];
  /** The stack whose policy "init" has to write for it. The sample's own name, unless its entry names another. */
  readonly stack: string;
  /** The options "gotreceipts init" gets for it, such as "--docker". Empty: none. */
  readonly init: string;
  /** What its policy holds beyond the policy of the stack: whole settings, by name. Empty: nothing. */
  readonly adds: Readonly<Record<string, unknown>>;
}

/** The settings of one entry in trials.json. Any other is a mistake, and is named. */
const ENTRY_SETTINGS = ['prepare', 'stack', 'init', 'adds'];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The folders in `folder`, by name, in the order of their names. */
function foldersIn(folder: string): string[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

/**
 * Reads examples/trials.json, and checks it against the folders: every sample has an entry,
 * every entry has its sample, and every sample proves a stack that exists. That is the stack
 * it is named after, unless its entry names another one.
 */
function readSamples(examples: string): Sample[] {
  const folders = foldersIn(examples);
  const file = join(examples, 'trials.json');
  if (!existsSync(file)) throw new Failure(`there is no ${file}. It lists what each sample needs before it can be tried`);

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Failure(`trials.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Failure('trials.json must be a JSON object, with one entry for each sample');
  const entries = raw as Record<string, unknown>;

  const withoutEntry = folders.filter((name) => !(name in entries));
  if (withoutEntry.length > 0) throw new Failure(`a sample without an entry in trials.json: ${withoutEntry.join(', ')}`);
  const withoutFolder = Object.keys(entries).filter((name) => !folders.includes(name));
  if (withoutFolder.length > 0) throw new Failure(`an entry in trials.json without a sample folder: ${withoutFolder.join(', ')}`);

  const stacks = foldersIn(join(root, 'stacks'));
  const samples = folders.map((name) => readSample(name, entries[name]));

  const withoutStack = samples.filter((sample) => sample.stack === sample.name && !stacks.includes(sample.stack));
  if (withoutStack.length > 0) {
    throw new Failure(`a sample is named after the stack it proves, and there is no stack named: ${withoutStack.map((sample) => sample.name).join(', ')}`);
  }
  const wrongStack = samples.find((sample) => !stacks.includes(sample.stack));
  if (wrongStack !== undefined) {
    throw new Failure(`trials.json: "${wrongStack.name}" names the stack "${wrongStack.stack}", and there is no such stack`);
  }
  return samples;
}

/** One entry of trials.json, checked. */
function readSample(name: string, entry: unknown): Sample {
  const raw = isPlainObject(entry) ? entry : {};
  const unknown = Object.keys(raw).filter((setting) => !ENTRY_SETTINGS.includes(setting));
  if (unknown.length > 0) {
    throw new Failure(`trials.json: "${name}" has a setting this script does not know: ${unknown.join(', ')}. It knows: ${ENTRY_SETTINGS.join(', ')}`);
  }

  const { prepare } = raw;
  if (!Array.isArray(prepare) || prepare.some((line) => typeof line !== 'string' || line.trim() === '')) {
    throw new Failure(`trials.json: "${name}" must have "prepare": a list of command lines. An empty list when the sample needs nothing`);
  }

  const stack = raw['stack'] ?? name;
  if (typeof stack !== 'string' || stack.trim() === '') {
    throw new Failure(`trials.json: "${name}": "stack" must be the name of a stack`);
  }

  const init = raw['init'] ?? '';
  if (typeof init !== 'string' || ('init' in raw && init.trim() === '')) {
    throw new Failure(`trials.json: "${name}": "init" must be the options for "gotreceipts init", such as "--docker"`);
  }

  const adds = raw['adds'] ?? {};
  if (!isPlainObject(adds) || ('adds' in raw && Object.keys(adds).length === 0)) {
    throw new Failure(`trials.json: "${name}": "adds" must be the settings its policy holds beyond the policy of the stack`);
  }

  return { name, prepare: prepare as string[], stack, init: init.trim(), adds };
}

/** Which of the samples are tried in this run, and which are named as not tried. */
function choose(samples: readonly Sample[], asked: Asked): { readonly tried: Sample[]; readonly notTried: string[] } {
  const names = samples.map((sample) => sample.name);
  const unknown = asked.only.filter((name) => !names.includes(name));
  if (unknown.length > 0) throw new Failure(`there is no sample named: ${unknown.join(', ')}. The samples: ${names.join(', ') || 'none yet'}`);

  const wanted = (name: string): boolean => (asked.only.length === 0 || asked.only.includes(name)) && !asked.without.includes(name);
  const tried = samples.filter((sample) => wanted(sample.name));
  const notTried = names.filter((name) => !wanted(name));
  if (samples.length > 0 && tried.length === 0) throw new Failure(`nothing was tried. Every sample was left out: ${notTried.join(', ')}`);
  return { tried, notTried };
}

// --- one trial ---

/**
 * Copies a sample into `copy`: the files git would commit, and nothing else. What a tool wrote
 * into the sample on this machine (installed packages, caches, build output) stays behind,
 * because the sample's own ignore file names it.
 */
function copySample(sample: string, copy: string): void {
  const listed = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: sample, encoding: 'utf8', windowsHide: true });
  if (listed.status !== 0) throw new Failure(`git could not list the files of ${sample}: ${listed.error?.message ?? listed.stderr}`);
  const files = listed.stdout.split('\0').filter((file) => file !== '' && existsSync(join(sample, file)));
  if (files.length === 0) throw new Failure(`the sample ${sample} holds no file`);
  for (const file of files) {
    mkdirSync(dirname(join(copy, file)), { recursive: true });
    cpSync(join(sample, file), join(copy, file));
  }
}

/** The policy of a stack as it ships, and the name of its last level. */
function shippedPolicy(stack: string): { readonly text: string; readonly lastLevel: string } {
  const text = readFileSync(join(root, 'stacks', stack, 'policy.json'), 'utf8').replace(/\r\n/g, '\n');
  const levels = (JSON.parse(text) as { levels: Array<{ name: string }> }).levels;
  return { text, lastLevel: levels.at(-1)?.name ?? '' };
}

/** Tries one sample, and returns one line about what was proven. Anything that goes wrong is a failure. */
function tryOut(sample: Sample, examples: string, work: string, env: Record<string, string>): string {
  const copy = join(work, sample.name);
  copySample(join(examples, sample.name), copy);
  run('git init --quiet --initial-branch=main', copy, env);

  for (const line of sample.prepare) run(line, copy, env);

  // The tool looks at the project. No stack is named here: recognising it is part of the proof.
  const init = sample.init === '' ? 'gotreceipts init' : `gotreceipts init ${sample.init}`;
  run(init, copy, env);
  const { text, lastLevel } = shippedPolicy(sample.stack);
  const wrote = wrotePolicy(readFileSync(join(copy, 'gotreceipts.json'), 'utf8'), text, sample.adds);
  if (wrote !== undefined) throw new Failure(`"${init}" did not write the policy of the stack ${sample.stack}: ${wrote}`);

  run('git add --all', copy, env);
  run('git commit --quiet -m "sample: the project, with its policy"', copy, env);

  // On "main", the gate runs the level "main" needs: the last one.
  const gate = run('gotreceipts gate', copy, env);
  if (!gate.includes(`VERDICT: PASS (level ${lastLevel},`)) {
    throw new Failure(`the gate did not pass at level ${lastLevel}:\n${gate}`);
  }
  const checks = /^\[\d+\/(\d+)\]/m.exec(gate)?.[1] ?? '?';
  const added = Object.keys(sample.adds);
  const policy = added.length === 0 ? `the policy of the stack ${sample.stack}` : `the policy of the stack ${sample.stack}, and with it: ${added.join(', ')}`;
  return `"${init}" recognised it and wrote ${policy}. The gate passed at level ${lastLevel}, ${checks} checks`;
}

/**
 * Says what is wrong with the policy "init" wrote, or nothing when it is right.
 *
 * Without additions, it has to be the policy of the stack as it ships, letter for letter.
 * With additions, it has to hold each of them exactly as trials.json states it, and what is
 * left without them has to be the policy of the stack: the same settings, in the same order,
 * with the same values.
 */
function wrotePolicy(written: string, shipped: string, adds: Readonly<Record<string, unknown>>): string | undefined {
  const added = Object.keys(adds);
  if (added.length === 0) return written === shipped ? undefined : 'the file is not the policy as it ships, letter for letter';

  let policy: unknown;
  try {
    policy = JSON.parse(written);
  } catch {
    return 'the file is not valid JSON';
  }
  if (!isPlainObject(policy)) return 'the file is not a JSON object';

  for (const setting of added) {
    if (!(setting in policy)) return `the setting "${setting}" is missing`;
    if (JSON.stringify(policy[setting]) !== JSON.stringify(adds[setting])) {
      return `the setting "${setting}" is ${JSON.stringify(policy[setting])}, and trials.json states ${JSON.stringify(adds[setting])}`;
    }
  }
  const rest = Object.fromEntries(Object.entries(policy).filter(([setting]) => !added.includes(setting)));
  return JSON.stringify(rest) === JSON.stringify(JSON.parse(shipped)) ? undefined : `without ${added.join(', ')}, it is not the policy as it ships`;
}

// --- the run ---

function tryAll(work: string): string {
  const asked = readAsked();
  const { tried, notTried } = choose(readSamples(asked.examples), asked);
  const left = notTried.length === 0 ? '' : `. Not tried here: ${notTried.join(', ')}`;
  if (tried.length === 0) return `there is no sample project to try yet${left}`;

  if (!existsSync(join(root, 'dist', 'cli.js'))) throw new Failure('dist/cli.js does not exist. Build first: npm run build');
  const bin = install(pack(root, work), join(work, 'tool'));
  // The name of the path variable is spelled differently on Windows, and there must be only one.
  const pathName = Object.keys(process.env).find((name) => name.toLowerCase() === 'path') ?? 'PATH';
  const env = { ...gitWithoutSettings(work), ...COMMIT_IDENTITY, [pathName]: `${bin}${delimiter}${process.env[pathName] ?? ''}` };

  for (const sample of tried) {
    console.log(`try-examples: ${sample.name}: trying`);
    try {
      console.log(`try-examples: ${sample.name}: ${tryOut(sample, asked.examples, work, env)}`);
    } catch (error) {
      throw new Failure(`${sample.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return `${tried.length} tried: ${tried.map((sample) => sample.name).join(', ')}${left}`;
}

const work = mkdtempSync(join(tmpdir(), 'gotreceipts-examples-'));
try {
  console.log(`try-examples: PASS (${tryAll(work)})`);
} catch (error) {
  // An unexpected error is a failure too. It is never allowed to look like a pass.
  console.log(`try-examples: FAIL (${error instanceof Error ? error.message : String(error)})`);
  process.exitCode = 1;
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
