import { spawnSync, type ChildProcess } from 'node:child_process';

/**
 * How a process has to be started for `killTree` to reach everything it starts: as the leader
 * of its own process group. Windows keeps track of this by itself and needs nothing.
 */
export const OWN_GROUP = { detached: process.platform !== 'win32' } as const;

/**
 * Stops a process and everything it started.
 *
 * Ending the process alone is not enough. A shell leaves the command it started running, and
 * "docker build" on Windows leaves the program that does the building.
 */
export function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
    return;
  }
  try {
    // The process was started as the leader of its own process group, so this reaches its children too.
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    child.kill('SIGKILL');
  }
}
