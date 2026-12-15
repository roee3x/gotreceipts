// A stand-in for the "docker" command, for the tests of the gate with a Docker image.
//
// It does what the gate asks of Docker, on the machine of the test and without a container:
//   - "build" reads the archive it is handed, keeps the files in a folder of its own, and
//     calls that folder an image. So a test can look at exactly what Docker was given.
//   - "run" copies those files into a new folder, and runs the command line there with the
//     shell of the machine. A new folder for every run, like a new container.
//   - "kill" stops such a run from outside, and the run then ends with exit code 137.
//
// It keeps a list of everything it was asked. The file it reads is named by the environment
// variable FAKE_DOCKER_STATE.

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

interface State {
  /** Every call is written here, one JSON list of arguments per line. */
  log: string;
  /** The folder the stand-in keeps its images and containers in. */
  store: string;
  /** When set, the server does not answer: every call fails with this message. */
  noServer?: string;
  /** When set, "build" ends with this exit code and builds nothing. */
  failBuild?: number;
  /**
   * When set, "build" never ends. Like Docker on Windows, it hands the work to a second program
   * and waits for it. The process id of that program is written to the file "builder.pid" in the store.
   */
  hangBuild?: true;
  /** When set, "build" ends well and keeps no image, like a builder that keeps its results to itself. */
  keepsNoImage?: true;
  /** When set, every image says that it was built from this commit, whatever it was built from. */
  saysCommit?: string;
  /** When set, "image rm" is refused. */
  failRemove?: true;
}

const state = JSON.parse(readFileSync(process.env['FAKE_DOCKER_STATE'] ?? '', 'utf8')) as State;
const args = process.argv.slice(2);
appendFileSync(state.log, `${JSON.stringify(args)}\n`);

function fail(message: string, code = 1): never {
  console.error(message);
  process.exit(code);
}

function valueAfter(flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
}

/** The folder of an image, from what Docker calls it: "sha256:" and 64 hex digits. */
function imageFolder(id: string): string {
  return join(state.store, 'images', id.replace(/^sha256:/, ''));
}

if (state.noServer !== undefined) fail(state.noServer);

// --- the archive Docker is handed ---

function readAll(): Promise<Buffer> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    process.stdin.on('data', (chunk: Buffer) => chunks.push(chunk));
    process.stdin.on('end', () => {
      resolve(Buffer.concat(chunks));
    });
  });
}

function text(block: Buffer, from: number, length: number): string {
  const raw = block.subarray(from, from + length);
  const end = raw.indexOf(0);
  return raw.subarray(0, end === -1 ? raw.length : end).toString('utf8');
}

/** Writes the files of a tar archive into `folder`. Enough of the format for what "git archive" makes. */
function unpack(archive: Buffer, folder: string): void {
  let at = 0;
  let longName: string | undefined;
  while (at + 512 <= archive.length) {
    const header = archive.subarray(at, at + 512);
    if (header.every((byte) => byte === 0)) break;
    const size = Number.parseInt(text(header, 124, 12).trim() || '0', 8);
    const type = String.fromCharCode(header[156] ?? 0);
    const body = archive.subarray(at + 512, at + 512 + size);
    const prefix = text(header, 345, 155);
    const name = longName ?? (prefix === '' ? text(header, 0, 100) : `${prefix}/${text(header, 0, 100)}`);
    longName = undefined;

    if (type === 'x') {
      // A header that only holds the long name of the entry after it.
      longName = /\d+ path=([^\n]*)\n/.exec(body.toString('utf8'))?.[1];
    } else if (type === '0' || type === '\0') {
      mkdirSync(dirname(join(folder, name)), { recursive: true });
      writeFileSync(join(folder, name), body);
    } else if (type === '5') {
      mkdirSync(join(folder, name), { recursive: true });
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
}

// --- the commands ---

async function build(): Promise<never> {
  const archive = await readAll();
  if (state.failBuild !== undefined) fail('ERROR: failed to solve: process "/bin/sh -c make" did not complete successfully', state.failBuild);
  if (args.at(-1) !== '-') fail('fake docker: this stand-in only builds from an archive on its input');
  if (state.hangBuild === true) {
    // On Windows, Node ends the programs it started when it ends itself. Docker does not: the
    // program it hands the build to goes on. So the second program is started free of that here.
    const builder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], {
      stdio: ['ignore', 'inherit', 'inherit'],
      detached: process.platform === 'win32',
      windowsHide: true,
    });
    writeFileSync(join(state.store, 'builder.pid'), String(builder.pid));
    console.error('#1 building, and not coming to an end');
    await new Promise((resolve) => builder.on('close', resolve));
    fail('ERROR: the build was stopped', 1);
  }

  const id = createHash('sha256').update(archive).digest('hex');
  const folder = imageFolder(id);
  rmSync(folder, { recursive: true, force: true });
  unpack(archive, join(folder, 'files'));

  const file = valueAfter('--file') ?? 'Dockerfile';
  if (!existsSync(join(folder, 'files', file))) {
    rmSync(folder, { recursive: true, force: true });
    fail(`ERROR: failed to read dockerfile: open ${file}: no such file or directory`);
  }

  const labels = Object.fromEntries(
    args.flatMap((arg, index) => (arg === '--label' ? [(args[index + 1] ?? '').split('=', 2) as [string, string]] : [])),
  );
  writeFileSync(join(folder, 'image.json'), JSON.stringify({ tag: valueAfter('--tag'), labels, file }));
  if (state.keepsNoImage === true) rmSync(folder, { recursive: true, force: true });

  const idFile = valueAfter('--iidfile');
  if (idFile !== undefined) writeFileSync(idFile, `sha256:${id}`);
  console.error(`#1 building with the stand-in from ${file}`);
  console.error('#1 DONE');
  process.exit(0);
}

function inspect(): never {
  const id = args.at(-1) ?? '';
  const file = join(imageFolder(id), 'image.json');
  if (!existsSync(file)) fail(`Error response from daemon: No such image: ${id}`);
  const image = JSON.parse(readFileSync(file, 'utf8')) as { labels: Record<string, string> };
  const label = /Labels "([^"]+)"/.exec(valueAfter('--format') ?? '')?.[1] ?? '';
  console.log(state.saysCommit ?? image.labels[label] ?? '');
  process.exit(0);
}

function run(): void {
  const name = valueAfter('--name') ?? 'unnamed';
  const shellAt = args.indexOf('sh');
  const id = args[shellAt - 1] ?? '';
  const commandLine = args[shellAt + 2] ?? '';
  if (shellAt === -1 || args[shellAt + 1] !== '-c') fail('fake docker: this stand-in only runs "sh -c <command line>"');
  if (!existsSync(join(imageFolder(id), 'image.json'))) fail(`Unable to find image '${id}' locally`, 125);

  // A new container: a new copy of the files of the image.
  const container = join(state.store, 'containers', name);
  const stopped = `${container}.stopped`;
  cpSync(join(imageFolder(id), 'files'), container, { recursive: true });

  const child = spawn(commandLine, { cwd: container, shell: true, stdio: ['ignore', 'inherit', 'inherit'] });
  const leave = (code: number): void => {
    clearInterval(watch);
    try {
      rmSync(container, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // The folder of the test is removed when the test ends.
    }
    process.exit(code);
  };
  const watch = setInterval(() => {
    if (!existsSync(stopped)) return;
    // Everything the command line started ends with it.
    if (process.platform === 'win32' && child.pid !== undefined) {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
    } else {
      child.kill('SIGKILL');
    }
    leave(137);
  }, 50);
  child.on('close', (code) => {
    leave(code ?? 137);
  });
}

function kill(): never {
  const name = args[1] ?? '';
  const container = join(state.store, 'containers', name);
  if (!existsSync(container)) fail(`Error response from daemon: cannot kill container: ${name}: No such container`);
  writeFileSync(`${container}.stopped`, '');
  console.log(name);
  process.exit(0);
}

function remove(): never {
  const id = args.at(-1) ?? '';
  if (state.failRemove === true) fail(`Error response from daemon: conflict: unable to delete ${id}: image is being used`);
  // An image is removed by what Docker calls it. By its name, this stand-in knows none.
  if (!/^sha256:[0-9a-f]{64}$/.test(id) || !existsSync(imageFolder(id))) fail(`Error response from daemon: No such image: ${id}`);
  rmSync(imageFolder(id), { recursive: true, force: true });
  console.log(`Deleted: ${id}`);
  process.exit(0);
}

const [first, second] = args;
if (first === 'version') {
  console.log('99.0.0');
} else if (first === 'build') {
  await build();
} else if (first === 'image' && second === 'inspect') {
  inspect();
} else if (first === 'image' && second === 'rm') {
  remove();
} else if (first === 'run') {
  run();
} else if (first === 'kill') {
  kill();
} else {
  fail(`fake docker: not understood: ${args.join(' ')}`, 64);
}
