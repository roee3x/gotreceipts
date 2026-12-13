// What pack-smoke and try-examples share: running a command line, and getting the tool the
// way a user gets it. That is packed like a release, and installed from that package.

import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Something that makes a script fail. Its message is what the last line of the script shows. */
export class Failure extends Error {}

/**
 * Runs one command line through the system shell, in `cwd`, and returns what it printed.
 * A command that could not start, or that ended with another exit code than 0, is a failure.
 * `extraEnv` is added to the environment of this process.
 */
export function run(commandLine: string, cwd: string, extraEnv: Record<string, string> = {}): string {
  const env = { ...process.env, ...extraEnv };
  const result = spawnSync(commandLine, { cwd, shell: true, encoding: 'utf8', windowsHide: true, env });
  if (result.error !== undefined) {
    throw new Failure(`could not start: ${commandLine} (${result.error.message})`);
  }
  if (result.status !== 0) {
    throw new Failure(`exit code ${result.status} from: ${commandLine}\n${result.stdout}${result.stderr}`);
  }
  return result.stdout;
}

/** The tool as a package file. */
export interface Packed {
  /** The package file. */
  readonly file: string;
  /** Every file in it, as a path from its top, with forward slashes. */
  readonly paths: readonly string[];
}

/** Packs the tool in `root` the way a release would. The package is written into `into`, never into the repository. */
export function pack(root: string, into: string): Packed {
  const packed = JSON.parse(run(`npm pack --json --pack-destination "${into}"`, root)) as Array<{
    filename: string;
    files: Array<{ path: string }>;
  }>;
  const only = packed[0];
  if (only === undefined) throw new Failure('npm pack reported no package');
  return { file: join(into, only.filename), paths: only.files.map((file) => file.path.replace(/\\/g, '/')) };
}

/**
 * Installs a packed tool into `project`, a folder that is made here and holds nothing else.
 * Returns the folder its command is in. The command is the small launcher file a user's shell would find.
 */
export function install(packed: Packed, project: string): string {
  mkdirSync(project);
  writeFileSync(join(project, 'package.json'), '{ "private": true }\n');
  run(`npm install --no-audit --no-fund --ignore-scripts --no-package-lock "${packed.file}"`, project);
  return join(project, 'node_modules', '.bin');
}

/**
 * An environment in which git reads no settings of the person or the machine running the script.
 * `folder` is a place for the empty settings file.
 */
export function gitWithoutSettings(folder: string): Record<string, string> {
  const noSettings = join(folder, 'gitconfig');
  writeFileSync(noSettings, '');
  return { GIT_CONFIG_GLOBAL: noSettings, GIT_CONFIG_NOSYSTEM: '1', XDG_CONFIG_HOME: folder };
}
