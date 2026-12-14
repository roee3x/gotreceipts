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

What `unity test` does, in real runs on the sample project of this stack. For some rows, one test file was added to the sample to make the case:

| Case | Its exit code | The result file |
|---|---|---|
| Every test passed | 0 | Written |
| A test failed | 8 | Written, and it names the test |
| **The project has no test** | **0** | **Written, and it says `result="Passed"`** |
| **Every test passed, and the clean-up after the tests threw an error** | **0** | **Written. Every test in it says "Passed", and the group of tests says "Failed"** |
| **Every test is marked `[Ignore]`** | **0** | **Written. No test ran** |
| The set-up before the tests threw an error | 8 | Written |
| A test ended without a result (`Assert.Inconclusive`) | 8 | Written |
| The code does not compile | 6 | Not written |
| The project is open in an Editor | 6 | Not written |

The three rows in bold are why the check does not take Unity's word for it.

**At least one test ran, and nothing failed.** `gotreceipts results` reads the result file and counts every test by itself. It fails when a test failed, when a group of tests failed by itself, and when no test ran. Its first line is what the gate then reads:

```
results: 3 ran, 3 passed, 0 failed, 0 skipped (NUnit, TestResults/edit-mode.xml)
```

```json
"expect": { "count": { "pattern": "results: (\\d+) ran, \\d+ passed, 0 failed", "atLeast": 1 } }
```

Raise `atLeast` to about the number of tests the project has. Then a commit that deletes half of them is noticed.

**A group of tests can fail by itself.** A test class can have a set-up that runs once before its tests, and a clean-up that runs once after them (`[OneTimeSetUp]`, `[OneTimeTearDown]`). When the clean-up throws, the run has failed, and every single test still says "Passed". `gotreceipts results` counts the group as one failure, and names it:

```
results: 4 ran, 4 passed, 1 failed, 0 skipped (NUnit, TestResults/edit-mode.xml)
  failed: Sample.Tests.CleanUpTests (the clean-up after its tests failed)
VERDICT: FAIL (1 group of tests failed by itself, although no test failed)
```

"ran" and "passed" count tests. "failed" counts everything that failed: tests, and groups.

**An ignored test is not judged.** A test marked `[Ignore]` does not run. It is counted as skipped, and it is no failure. So a test can be switched off without the gate failing. What notices that is the number in `atLeast`. A test that ends without a result (`Assert.Inconclusive`) is different: it ran and did not pass, so it counts as failed.

**The result is from this run.** A result file of yesterday, in which everything passed, must not be read today. `gotreceipts results --forget` deletes the file before Unity starts. So when Unity ends well and writes no file, there is none to read, and the check fails. (Code that does not compile fails one step earlier: Unity itself ends with an error.)

**When a test fails,** `unity test` ends with an error and the check stops there. The file is still written. To see which test it was:

```
gotreceipts results TestResults/edit-mode.xml
```

## A project with no play mode tests

`main` needs G1, and `play-mode-tests` fails when no play mode test ran. So with this policy as it is, a project without play mode tests can never enter `main`. That is on purpose: a check that passes on nothing proves nothing. No setting lets it pass with zero tests, because `gotreceipts results` itself fails then.

Two ways out:

- Write one play mode test. The sample project has a small one, in `Assets/Tests/PlayMode/`.
- Or take the level `G1` out of `levels`, and the tier of `main` out of `tiers`. Then every branch needs G0, `main` too:

```json
"tiers": [{ "branch": "*", "level": "G0" }]
```

## The Editor has to be closed, and what that costs

`unity test` starts an Editor of its own, without a window. Unity does not open one project twice. So while the project is open in your Editor, the check fails after a few seconds with exit code 6, and Unity's message says that the project `is already open in a running Editor`.

With this policy every branch needs G0. So every push needs a gate run, and every gate run needs the Editor closed. For someone who has the Editor open all day, that is the real price of this stack as it is. Two ways to live with it:

**1. A second folder for the gate.** git can give one repository a second working folder. The Editor keeps the first folder open, and the gate runs in the second:

```
git worktree add --detach ../my-game-gate
```

Then, for each commit that needs a record, in that second folder:

```
git checkout --detach <branch>
gotreceipts gate --for <branch>
```

The record is kept in the repository and not in a folder, so a push from the first folder finds it. The price: Unity builds a second `Library/` folder there. That costs disk space, and time on the first run. On Windows, read "Line endings" below first.

**2. Fewer branches that need a gate.** The last tier of this policy, `"*"`, is what asks every branch for a record. Name the guarded branches instead:

```json
"tiers": [
  { "branch": "main", "level": "G1" },
  { "branch": "develop", "level": "G0" }
]
```

A work branch is then pushed without a test run, and the tests run when the work is on its way into `develop` or `main`. The price is in that sentence: a commit with failing tests can sit on a work branch, and nobody is told.

## A Unity project in a subfolder

`init` looks for `ProjectSettings/ProjectVersion.txt` at the top of the repository. When the Unity project sits in a subfolder, `init` does not recognise it: it lists the stacks, and writes nothing. Ask for the stack by name:

```
gotreceipts init --stack unity
```

Then put the folder into three places of the policy. For a project in `game/`:

| Place | As written | For a project in `game/` |
|---|---|---|
| The project Unity opens, once in each check | `unity test .` | `unity test game` |
| The result file, three times in each check | `TestResults/edit-mode.xml` | `game/TestResults/edit-mode.xml` |
| The protected files | `ProjectSettings/ProjectVersion.txt` | `game/ProjectSettings/ProjectVersion.txt`, and the two files of `Packages/` in the same way |

`game/TestResults/` has to be ignored by git, as `TestResults/` is in a project at the top. Tried with the sample project in a subfolder: the gate passed at G1, and left no changed file.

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

- The Unity command line tool, `unity`. It comes from Unity, and not from GotReceipts. Unity's own install script puts it on the machine: `irm https://unity.com/install.ps1 | iex` in PowerShell on Windows, `curl -fsSL https://unity.com/install.sh | bash` on macOS and Linux. `unity --version` says whether it is there, and `unity preflight` says in one call whether it is signed in, has a licence, and which Editors are installed.
- The Editor version that `ProjectSettings/ProjectVersion.txt` names, with a licence that is active on the machine.
- `gotreceipts` as a command of its own, because the checks call it by name: `npm install -g gotreceipts`.
- `TestResults/` in the `.gitignore` of the project. The gate fails when a run leaves a changed file behind, and a result file that git sees is one.
- The Editor closed while the gate runs. See "The Editor has to be closed" above.
- On Windows: line endings that stay as Unity wrote them. See "Line endings" below.
- Time. On a new clone Unity first builds its `Library/` folder, and for a real project that takes long. Each check may run for 30 minutes: change `timeoutMinutes` if yours needs more.
- Tried with Unity 6000.3 and version 1.3 of the command line tool, on Windows. Not tried on macOS or Linux.

## Line endings, on Windows

Unity writes its own files with LF line endings. git for Windows, as it is installed, checks text files out with CRLF line endings (`core.autocrlf=true`). In a fresh clone, or in a second working folder, the first run of Unity then writes one settings file again, with LF. git calls that file changed, although `git diff` shows no difference. The tests pass, and the gate fails:

```
The commit or the files changed while the gate was running, so the result does not describe one commit.
   M ProjectSettings/ProjectSettings.asset
```

The cure is one line in a file named `.gitattributes` at the top of the repository, committed:

```
* text=auto eol=lf
```

With it, git keeps LF in the text files on every machine. The sample project has this file. Tried both ways on Windows: without the line, the gate failed in a fresh clone as shown above. With it, the gate passed in a fresh second folder.

When it has already happened: `git add ProjectSettings/ProjectSettings.asset` makes git read the file again. After that git no longer calls it changed, and there is nothing to commit.

## When a play mode run is stopped in the middle

Unity makes a scene file for a play mode run, and deletes it when the run ends. When the run is stopped before that, the file stays. Tried with the time limit of the check: the gate stopped Unity when the time was up, and two new files were left in `Assets/`:

```
?? Assets/InitTestScene<letters and digits>.unity
?? Assets/InitTestScene<letters and digits>.unity.meta
```

The gate names them, and the next run does not start: `there are uncommitted changes`. Delete the two files. After that the gate ran again, and passed.

## What it does not do

- It does not build the game. It runs the tests.
- It does not install Unity, and does not activate a licence.
- It does not protect the tests, or the files that say which code is test code (`.asmdef`). Deleting a test, or marking it `[Ignore]`, is a change like any other. The count is what notices it.
- It does not turn the lock on. For that, a key has to be listed in the policy: see "The lock" in the README of GotReceipts.

`gotreceipts policy` shows what the gate will do with the file as it is now.
