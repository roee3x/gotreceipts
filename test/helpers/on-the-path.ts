// Puts commands on the path of a test, the way an installed tool is found by a shell.

import { chmodSync } from 'node:fs';
import { delimiter } from 'node:path';
import type { TestContext } from 'node:test';

import { tempFolder, writeIn } from './temp-repo.ts';

/**
 * The environment in which each given name is a command that runs the given script with Node.
 *
 * A check of a policy names its tools as commands, and the gate hands the line to the system
 * shell: cmd.exe on Windows, sh everywhere else. So each command is a small launcher file of
 * the kind that system looks for.
 *
 * On Windows there are two shells: cmd.exe, and the sh that git runs its hooks with. cmd.exe
 * finds the file that ends in ".cmd", and sh finds the one with no ending. So both are
 * written there, the way npm writes them for an installed tool.
 */
export function onThePath(t: TestContext, commands: Record<string, string>): Record<string, string> {
  const bin = tempFolder(t, 'bin');
  const forSh = (path: string): string => path.replace(/\\/g, '/');
  for (const [name, script] of Object.entries(commands)) {
    if (process.platform === 'win32') writeIn(bin, `${name}.cmd`, `@"${process.execPath}" "${script}" %*\r\n`);
    chmodSync(writeIn(bin, name, `#!/bin/sh\nexec "${forSh(process.execPath)}" "${forSh(script)}" "$@"\n`), 0o755);
  }
  // The name of the path variable is spelled differently on Windows, and there must be only one.
  const pathName = Object.keys(process.env).find((name) => name.toLowerCase() === 'path') ?? 'PATH';
  return { [pathName]: `${bin}${delimiter}${process.env[pathName] ?? ''}` };
}
