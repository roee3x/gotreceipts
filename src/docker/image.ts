import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { killTree, OWN_GROUP } from '../kill-tree.ts';
import type { DockerSettings } from '../policy/policy.ts';

/**
 * The image the checks of a commit run in.
 *
 * The gate builds it from the files of the commit, and from nothing else: not from the folder,
 * which can hold what the commit does not say. The image carries the id of the commit, so that
 * it can always be asked which commit it is.
 *
 * Every call of Docker here is started directly, with no shell and no pipe of a shell behind
 * it, and its exit code is read from the process itself.
 */

/** The label of an image that holds the id of the commit it was built from. */
export const COMMIT_LABEL = 'gotreceipts.commit';

/** Names another command to start instead of "docker", as a JSON list. The tests use it. */
export const DOCKER_COMMAND_VARIABLE = 'GOTRECEIPTS_DOCKER_COMMAND';

/** The name an image gets: one name for one commit. */
export function imageName(commit: string): string {
  return `gotreceipts-gate:${commit}`;
}

/** What Docker calls an image: "sha256:" and 64 hex digits. */
const IMAGE_ID = /^sha256:[0-9a-f]{64}$/;

/** Docker as it is started on this machine. */
export interface DockerTool {
  readonly program: string;
  /** The arguments that come before every other one. Empty for "docker" itself. */
  readonly first: readonly string[];
  /** True when the environment named another command than "docker". */
  readonly replaced: boolean;
  /** The version of the Docker server that answered. */
  readonly version: string;
}

export type Found = { readonly ok: true; readonly docker: DockerTool } | { readonly ok: false; readonly problem: string };

function commandFromEnvironment(): { readonly parts: readonly string[]; readonly replaced: boolean } | undefined {
  const named = process.env[DOCKER_COMMAND_VARIABLE];
  if (named === undefined || named === '') return { parts: ['docker'], replaced: false };
  try {
    const parsed: unknown = JSON.parse(named);
    if (Array.isArray(parsed) && parsed.length > 0 && parsed.every((part) => typeof part === 'string' && part !== '')) {
      return { parts: parsed as string[], replaced: true };
    }
  } catch {
    // Reported by the caller.
  }
  return undefined;
}

/**
 * Finds Docker and asks its server for its version. No answer means that no image can be
 * built, and the reason is said in words.
 */
export function findDocker(): Found {
  const command = commandFromEnvironment();
  if (command === undefined) return { ok: false, problem: `${DOCKER_COMMAND_VARIABLE} must be a JSON list of strings, for example ["docker"].` };
  const [program = 'docker', ...first] = command.parts;

  const asked = spawnSync(program, [...first, 'version', '--format', '{{.Server.Version}}'], { encoding: 'utf8', windowsHide: true });
  if (asked.error !== undefined) return { ok: false, problem: `the command "${program}" could not be started. Is Docker installed?` };
  const version = asked.stdout.trim();
  if (asked.status !== 0 || version === '') return { ok: false, problem: 'Docker is installed, and its server does not answer. Is Docker running?' };
  return { ok: true, docker: { program, first, replaced: command.replaced, version } };
}

/** Asks Docker something that has a short answer, and waits for it. */
function ask(docker: DockerTool, args: readonly string[]): { readonly ok: boolean; readonly out: string } {
  const asked = spawnSync(docker.program, [...docker.first, ...args], { encoding: 'utf8', windowsHide: true });
  return { ok: asked.error === undefined && asked.status === 0, out: asked.stdout };
}

export type Built =
  | { readonly ok: true; readonly id: string; readonly durationMs: number }
  | { readonly ok: false; readonly reason: string; readonly durationMs: number };

/**
 * Builds the image of a commit.
 *
 * What Docker gets to build from is an archive of the commit that git makes, handed over
 * directly. A file that is in the folder and not in the commit is never in it.
 */
export function buildImage(
  docker: DockerTool,
  root: string,
  commit: string,
  settings: DockerSettings,
  onOutput: (chunk: string) => void,
): Promise<Built> {
  return new Promise((resolve) => {
    const started = Date.now();
    const folder = mkdtempSync(join(tmpdir(), 'gotreceipts-image-'));
    const idFile = join(folder, 'id.txt');

    let settled = false;
    let archiveCode: number | null | undefined;
    let buildCode: number | null | undefined;
    let startProblem: string | undefined;

    // The files of the commit as one archive, with the line endings they have in the commit.
    const archive = spawn('git', ['-c', 'core.autocrlf=false', 'archive', '--format=tar', commit], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const build = spawn(
      docker.program,
      [...docker.first, 'build', '--file', settings.file, '--tag', imageName(commit), '--label', `${COMMIT_LABEL}=${commit}`, '--iidfile', idFile, '-'],
      { cwd: root, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, ...OWN_GROUP },
    );

    const finish = (built: { ok: true; id: string } | { ok: false; reason: string }): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rmSync(folder, { recursive: true, force: true });
      resolve({ ...built, durationMs: Date.now() - started });
    };

    const timer = setTimeout(() => {
      // The build is stopped with everything it started. On Windows, "docker build" hands the
      // work to a second program, and ending "docker" alone would leave that one building.
      archive.kill();
      killTree(build);
      // The answer is given now, and not when the last of them has closed its output.
      for (const stream of [archive.stdout, archive.stderr, build.stdin, build.stdout, build.stderr]) stream.destroy();
      finish({ ok: false, reason: `the build of the image timed out after ${settings.buildTimeoutMinutes} minutes` });
    }, settings.buildTimeoutMinutes * 60_000);

    const decide = (): void => {
      if (archiveCode === undefined || buildCode === undefined) return;
      if (startProblem !== undefined) return finish({ ok: false, reason: startProblem });
      // The build is asked first: when it stops early, git is cut off, and that is no news.
      if (buildCode !== 0) return finish({ ok: false, reason: `the image could not be built (exit code ${buildCode ?? 'none, the build was killed'})` });
      if (archiveCode !== 0) return finish({ ok: false, reason: 'git could not hand the files of the commit to Docker' });

      let id = '';
      try {
        id = readFileSync(idFile, 'utf8').trim();
      } catch {
        // No file: the next line says so.
      }
      if (!IMAGE_ID.test(id)) return finish({ ok: false, reason: 'the build ended well, and Docker did not say which image it built' });
      finish({ ok: true, id });
    };

    archive.stdout.pipe(build.stdin);
    // When the build ends before it has read everything, its own exit code says why.
    build.stdin.on('error', () => undefined);
    archive.stderr.setEncoding('utf8').on('data', onOutput);
    build.stdout.setEncoding('utf8').on('data', onOutput);
    build.stderr.setEncoding('utf8').on('data', onOutput);

    archive.on('error', (error) => {
      startProblem ??= `git could not be started: ${error.message}`;
      archiveCode = null;
      build.kill();
      decide();
    });
    build.on('error', (error) => {
      startProblem ??= `Docker could not be started: ${error.message}`;
      buildCode = null;
      archive.kill();
      decide();
    });
    archive.on('close', (code) => {
      archiveCode = code;
      decide();
    });
    build.on('close', (code) => {
      buildCode = code;
      decide();
    });
  });
}

/** The commit an image says it was built from. Undefined when Docker does not have the image, or it carries no commit. */
export function commitOfImage(docker: DockerTool, id: string): string | undefined {
  const asked = ask(docker, ['image', 'inspect', '--format', `{{ index .Config.Labels "${COMMIT_LABEL}" }}`, id]);
  const commit = asked.out.trim();
  return asked.ok && commit !== '' ? commit : undefined;
}

/** Takes an image off the machine, by what Docker calls it or by its name. True when Docker did it. */
export function removeImage(docker: DockerTool, idOrName: string): boolean {
  return ask(docker, ['image', 'rm', '--force', idOrName]).ok;
}

/** Stops a container from outside. Ending the "docker run" that started it does not stop it. */
export function stopContainer(docker: DockerTool, name: string): void {
  ask(docker, ['kill', name]);
}

/** The arguments that start one command line in a new container of an image, which is removed when it ends. */
export function runArguments(docker: DockerTool, name: string, id: string, commandLine: string): string[] {
  return [...docker.first, 'run', '--rm', '--name', name, id, 'sh', '-c', commandLine];
}
