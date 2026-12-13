# The Unity stack

For a Unity project whose tests are run with the Unity command line tool, `unity`.

```
gotreceipts init
```

`init` picks this stack when the project holds `ProjectSettings/ProjectVersion.txt`. `gotreceipts init --stack unity` asks for it by name.

## What it writes

| Level | Check | What it runs |
|---|---|---|
| G0 | `edit-mode-tests` | The tests that need no running game |
| G1 | `play-mode-tests` | The tests that run inside the running game |

- `main` needs G1. Every other branch needs G0.
- Records travel: a push sends the record of the commit to the remote. Why is below.
- No signer is listed, so nothing asks for a signature yet.

Each check is three commands in a row. For the edit mode tests:

```
gotreceipts results --forget TestResults/edit-mode.xml
unity test . --mode EditMode --output TestResults/edit-mode.xml
gotreceipts results TestResults/edit-mode.xml
```

In the policy they are one line, joined with `&&`: the next command runs only when the one before it ended well. `&&` means the same in the shell of Windows and in the shells of Linux and macOS.

## What each check proves, beyond "exit code 0"

What `unity test` does, in real runs on the sample project of this stack:

| Case | Its exit code | The result file |
|---|---|---|
| Every test passed | 0 | Written |
| A test failed | 8 | Written, and it names the test |
| **The project has no test** | **0** | **Written, and it says `result="Passed"`** |
| The code does not compile | 6 | Not written |
| The project is open in an Editor | 6 | Not written |

The third row is why the check does not take Unity's word for it.

**At least one test ran, and none failed.** `gotreceipts results` reads the result file and counts every test by itself. It fails when a test failed, and when no test ran. Its first line is what the gate then reads:

```
results: 3 ran, 3 passed, 0 failed, 0 skipped (NUnit, TestResults/edit-mode.xml)
```

```json
"expect": { "count": { "pattern": "results: (\\d+) ran, \\d+ passed, 0 failed", "atLeast": 1 } }
```

Raise `atLeast` to about the number of tests the project has. Then a commit that deletes half of them is noticed.

**The result is from this run.** A result file of yesterday, in which everything passed, must not be read today. `gotreceipts results --forget` deletes the file before Unity starts. When Unity then writes none, for example because the code does not compile, the check fails.

**When a test fails,** `unity test` ends with an error and the check stops there. The file is still written. To see which test it was:

```
gotreceipts results TestResults/edit-mode.xml
```

## Why records travel

The other stacks can be checked again by CI, on a machine of GitHub. This one usually cannot: such a machine has no Unity Editor and no Unity licence. What CI can do is ask whether the commit has its record, made on a machine that has Unity:

```
gotreceipts fetch <commit>
gotreceipts verify <commit> --for <target branch>
```

That only works when the record is on the remote. So this policy has `"travel": true`, and the push hook sends the record with the push. See "Records that travel" in the README of GotReceipts for what is sent, and where it is kept.

## Protected files

```json
"protected": [".github/workflows", "ProjectSettings/ProjectVersion.txt", "Packages/manifest.json", "Packages/packages-lock.json"]
```

- `ProjectSettings/ProjectVersion.txt` names the Editor version the tests run in.
- `Packages/manifest.json` and `Packages/packages-lock.json` name the packages, and Unity's test framework is one of them.

The price: adding a package needs a signature, once a signer is listed.

## What it needs

- The Unity command line tool, `unity`, and the Editor version that `ProjectSettings/ProjectVersion.txt` names, with a licence that is active on the machine.
- `gotreceipts` as a command of its own, because the checks call it by name: `npm install -g gotreceipts`.
- `TestResults/` in the `.gitignore` of the project. The gate fails when a run leaves a changed file behind, and a result file that git sees is one.
- The Editor closed while the gate runs. Unity does not open one project twice: the check fails after a few seconds, and Unity's message says that the project is already open.
- Time. On a new clone Unity first builds its `Library/` folder, and for a real project that takes long. Each check may run for 30 minutes: change `timeoutMinutes` if yours needs more.
- Tried with Unity 6000.3 and version 1.3 of the command line tool.

## What it does not do

- It does not build the game. It runs the tests.
- It does not install Unity, and does not activate a licence.
- It does not protect the tests, or the files that say which code is test code (`.asmdef`). Deleting a test is a change like any other. The count is what notices it.
- It does not turn the lock on. For that, a key has to be listed in the policy: see "The lock" in the README of GotReceipts.

`gotreceipts policy` shows what the gate will do with the file as it is now.
