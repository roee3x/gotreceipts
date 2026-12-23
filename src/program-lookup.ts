/**
 * Where Windows looks for a program that is started by its bare name.
 *
 * This tool starts git, ssh-keygen, gh and docker by name. Asked to start "git", Windows looks
 * in the folder it was started in before it looks on the search path. So a file named git.exe
 * in a repository would be started in place of git, by every command and by the push hook.
 * Anyone who can write a file into that folder can put one there, and it needs no commit.
 * Linux and macOS never look in that folder.
 *
 * Windows has a switch for this: with the environment variable below set, it looks on the
 * search path only, and Node obeys it. The switch counts in the process that starts a program.
 * Handing it only to the program that is started does nothing.
 *
 * Tried on 2026-12-21 with Node 24 on Windows 11: a planted git.exe was started from an
 * ordinary terminal and through the push hook, and no longer with the switch set this way.
 */
const SWITCH = 'NoDefaultCurrentDirectoryInExePath';

/** Set by `lookOnTheSearchPathOnly` when it turned the switch on itself. Then the project's own commands get it turned off again. */
let turnedOnHere = false;

/**
 * Makes Windows look for programs on the search path only, from here on. It is the first
 * thing the tool does. On Linux and macOS it does nothing.
 *
 * A user who has the switch set already keeps it as it is.
 */
export function lookOnTheSearchPathOnly(): void {
  if (process.platform !== 'win32' || process.env[SWITCH] !== undefined) return;
  process.env[SWITCH] = '1';
  turnedOnHere = true;
}

/**
 * The environment for a command that belongs to the project: a check of its policy.
 *
 * It is the environment the tool itself was started in. The switch is taken out again when the
 * tool turned it on, because a project may start a script of its own by its bare name on
 * purpose ("gradlew test"), and with the switch the Windows shell would not find it.
 */
export function environmentOfTheProject(): NodeJS.ProcessEnv {
  return turnedOnHere ? { ...process.env, [SWITCH]: undefined } : process.env;
}
