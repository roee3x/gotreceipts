# GotReceipts

> You shall not vibe.

A merge gate for AI coding agents. No receipt, no merge.

An agent will happily tell you "all tests pass". GotReceipts asks for the receipt: a record, tied to the exact commit, showing that the checks really ran and really passed. If there is no record, there is no merge.

## Status

Version 0.6, "the agents". Version 0.1 made the receipt. Version 0.2 asked for it at the door. Version 0.3 locked the gate itself. Version 0.4 wrote the first policy file for three kinds of projects. Version 0.5 ran the checks in a Docker image. This version brings the early "no" to more coding agents, puts a door on GitHub that a pull request cannot change, and fixes what a read of the whole code found:

- **Four agents, not one.** Codex, Antigravity and OpenCode get their hook and the skill, next to Claude Code, and all four are held to the same rules. The table in [The agent](#the-agent) says what each gets, and how far each was tried.
- **A door on GitHub that a pull request cannot edit.** `gotreceipts init --github` writes it, and the audit with it. Before it was built, a door of that form was tried in a second public repository, [gotreceipts-demo](https://github.com/roee3x/gotreceipts-demo): a pull request that brought its own green answer under the name of the door stayed blocked. See [On the remote's side](#on-the-remotes-side).
- **Faults of 0.5.0, fixed.** The whole code was read again before this version, and what the read found is fixed in it. The three that could give a wrong answer:
  - On Windows, a file named `git.exe` in the project could be started in place of git. The tool now looks on the search path only.
  - `gotreceipts verify --for <branch>`, in a clone that did not hold that branch, judged the commit by the policy the commit brought. It now asks the remote, and says "could not run" when the branch cannot be read.
  - A file with a line break in its name fit no pattern of the protected files.
- **One test that does what a new user does.** It packs the tool like a release, installs the package, and goes through every command in a fresh repository, with a real `git push` through the installed hook.

About this repo:

- `main` only moves through a pull request that passed every gate and has the maintainer's signature. That rule is the product, so this repo follows it.
- Day-to-day work happens on the `version/*` branches.

## Start in one minute

```
npm install -g gotreceipts
```

Then, in the repository of your project:

```
gotreceipts init
gotreceipts install
git add gotreceipts.json
git commit -m "add the merge gate"
gotreceipts gate
```

- `init` looks at the project and writes the policy file, `gotreceipts.json`. It says what it saw: `gotreceipts init: this is a python project (it has pyproject.toml).` Then it shows what the gate will do with that policy.
- `install` puts the hooks into this clone. From then on a push needs a record.
- The gate runs on a commit, so the policy is committed first.
- `gate` runs the checks and writes the record. Its last line is the answer: `VERDICT: PASS (level G1, commit 88f9e76)`.

`init` does not guess. When no stack recognises the project, or more than one does, it writes nothing, lists the stacks, and asks for one by name: `gotreceipts init --stack <name>`. A policy file that is already there is never overwritten.

A project with a `Dockerfile` can have its checks run inside its own image: `gotreceipts init --docker`. See [The checks in a Docker image](#the-checks-in-a-docker-image).

A project on GitHub can have the door asked there too, for every pull request, in a file that a pull request cannot change: `gotreceipts init --github`. See [On the remote's side](#on-the-remotes-side).

The policy it writes lists no signer. Until a key is added to it, nothing asks for a signature. `gotreceipts signer <name>` adds one, and [The lock](#the-lock) says what that closes.

## Let your agent install it

A coding agent can do the steps above for you. Open your project with it and say:

```
Install GotReceipts in this project. Follow the part "Let your agent install it"
of its README: https://github.com/roee3x/gotreceipts
```

The rest of this part is written for the agent.

**For the agent.** Run these in the repository of the user's project, in this order. When a step does not end as it says here, stop and tell the user.

1. `node --version` and `git --version`. Node has to be 22 or newer.
2. `npm install -g gotreceipts`. Do not use `npx`: the hooks call the tool at the place where it is installed.
3. `gotreceipts init`, when the project has no `gotreceipts.json` yet. It writes the policy and prints what the gate will do with it. When it writes nothing and lists the stacks, ask the user which one. Do not pick one for them.
4. `gotreceipts install`. It puts in the push hook, and the hook and the skill of every agent it finds. Its line `coding agents:` names them. When you are not named there, run it again with `--agent` and your name: `claude-code`, `codex`, `antigravity` or `opencode`. When you are none of these, run `gotreceipts install --agents-md`: it writes the rules into `AGENTS.md`, and stops nothing.
5. Commit `gotreceipts.json`, on the branch the user works on, and `AGENTS.md` when step 4 wrote it. The gate runs on a commit.
6. `gotreceipts gate`, and then `gotreceipts doctor`.

Then tell the user three things:

- The last line of `gate` and the last line of `doctor`, word for word. A step that could not run is not a pass.
- What `doctor` lists under "It does not stop".
- To start a new session with you. An agent reads its hooks when it starts, so until then yours is not on. `install` also says when your agent needs more, such as the user's trust in the project.

Three things are the user's, and not yours:

- **The checks.** The policy that `init` wrote is a start. When a check fails on the project as it is, say which one and why, and ask before you change the policy. Do not take a check out to get to `PASS`.
- **The key.** `gotreceipts signer <name>` makes the key that signs approvals. It belongs to a person, and they run it in their own terminal.
- **The remote.** `gotreceipts init --github` writes the door for pull requests, and names the settings GitHub has to be given. Offer it. The settings are the user's to change.

## The stacks

A stack is a folder in [`stacks/`](stacks): a policy, the files a project is recognised by, and a page.

| Stack | For | `init` recognises it by | Its checks |
|---|---|---|---|
| [`pnpm-turbo`](stacks/pnpm-turbo/README.md) | Web projects with pnpm and Turborepo | `pnpm-lock.yaml` and `turbo.json` | `lint`, `types`, `tests`, `build` |
| [`python`](stacks/python/README.md) | Python projects with ruff, pytest and pip-audit | `pyproject.toml` | `lint`, `tests`, `audit` |
| [`unity`](stacks/unity/README.md) | Unity projects, tested through the Unity command line tool | `ProjectSettings/ProjectVersion.txt` | `project-sound`, `edit-mode-tests`, `play-mode-tests` |
| [`generic`](stacks/generic/README.md) | Any other project | Nothing. Ask for it: `--stack generic` | Empty slots for your own commands |

`gotreceipts init --list` shows the same list.

**No check trusts exit code `0` alone.** Each of these tools has a way to end well although nothing was checked, and each stack closes it:

| Tool | Ends with exit code `0` when | What the stack asks for |
|---|---|---|
| Turborepo | The result came from its cache, or no package has the task | A forced run, `0 cached`, and at least one successful task |
| pytest | Every test was skipped | At least one passed test |
| Unity | The project has no test at all. Its result file even says "Passed" | `gotreceipts results` counts the tests itself: at least one ran, none failed |
| Unity | Every test passed, and the clean-up that runs after them threw an error. The run has failed, and each test still says "Passed" | `gotreceipts results` counts a group of tests that failed by itself as a failure, and names it |

**The limits, in one line each.** The page of each stack has the rest.

- `pnpm-turbo` counts tasks, not tests. What a task runs is the script in `package.json`, so those files are protected.
- `python` asks the internet in its last check, the audit. It does not check types.
- `unity` needs a machine that has Unity, and a machine of GitHub has none. So its records travel, and CI asks for the record instead of running the tests again.
- `unity` cannot run its tests in a folder that is open in an Editor: Unity does not open one project twice. The run fails within seconds, and it is never a pass by mistake. To keep the Editor open, the gate gets a second folder of the same repository. The page says how, in two commands, and what that costs.
- `generic` checks nothing until its slots are filled.

**Each stack ran before it was shipped.** [`examples/`](examples) holds one small project for each. A script copies it out of this repository, lets `init` write its policy, and runs the gate on it. CI does that for pnpm and Python on Linux and Windows, on every push. The Unity sample is tried on a machine that has Unity, and CI tests its policy on result files that real runs of Unity wrote. One more sample, `python-docker`, runs the Python checks inside a Docker image, and CI tries it on Linux.

## The three doors

A commit can enter a branch in three ways. Each has its own guard.

| Door | Guard | Without what the branch asks for |
|---|---|---|
| `git push` | A git hook | The push is refused |
| Merging a pull request | The command `gotreceipts merge` | Nothing is merged |
| A coding agent calling `gh pr merge` by itself | The hook of that agent | The command is stopped, and the agent is told to use `gotreceipts merge` |

What a branch asks for is always a record, and a signed approval where the policy says so.

`gotreceipts install` puts the push hook in place. For a coding agent it finds on the machine or in the project, it also writes that agent's hook, together with a short skill that tells the agent how to work with the gate. `gotreceipts doctor` shows what is enforced in a clone, and what is not.

The doors stand in one clone. With records on the remote, two more places can ask, on the remote's side: a CI job before a merge, and the audit after it. See [On the remote's side](#on-the-remotes-side).

## Commands

| Command | What it does |
|---|---|
| `gotreceipts init` | Writes the first policy file of a project, from the stack that fits it. With `--github`, also the door and the audit for GitHub. Never overwrites a file |
| `gotreceipts gate` | Runs the checks of one gate level on the current commit and writes a record of the result |
| `gotreceipts verify` | Says whether a commit has what a branch asks for: a record that is good enough, and an approval where one is needed. Runs nothing |
| `gotreceipts merge` | Merges a pull request on GitHub, only when its commit has what the target branch asks for, and only that commit |
| `gotreceipts approve` | Signs an approval: exactly this commit may enter exactly this branch. For a person, in their own terminal |
| `gotreceipts signer` | Makes an approval key when there is none, and lists its public half in the policy file. For a person, in their own terminal |
| `gotreceipts send` | Sends the records and approvals of a commit to the remote. `gotreceipts fetch` gets them |
| `gotreceipts audit` | Looks back at what last entered a branch, and says whether it had what the policy asked for. Meant for CI |
| `gotreceipts install` | Puts the hooks and the skill into this clone. `gotreceipts uninstall` takes them out again |
| `gotreceipts doctor` | Reports what is enforced in this clone, and what is not. Changes nothing |
| `gotreceipts policy` | Checks the policy file and shows what the gate will do |
| `gotreceipts results` | Reads a test result file (NUnit or JUnit), counts the tests by itself, and fails when a test failed, when a group of tests failed by itself, or when none ran. Made for use inside a check |
| `gotreceipts words` | Fails if a file, a file path or a commit message contains a word from your private list |

Every command answers with one of three exit codes: `0` pass, `1` refused, `2` could not run. "Could not run" is never treated as a pass.

## The receipt

```
$ gotreceipts gate
gotreceipts gate: level G0 on commit 1a2b3c4 (branch feature/thing)
2 checks to run: build, tests

[1/2] build: npm run build
[1/2] build: PASS (exit code 0, 4.2 s)

[2/2] tests: npm test
[2/2] tests: FAIL (exit code 0, but the output shows a count of 0, and at least 1 is needed, 1.1 s)

Record: .git/gotreceipts/records/1a2b3c4…/G0.json
VERDICT: FAIL (level G0, commit 1a2b3c4)
```

That second check is the reason this tool exists. The test command exited with `0`. It also ran zero tests.

## At the door

### A push

```
$ git push origin feature/thing
gotreceipts pre-push: 1 branch to check
  feature/thing: commit 1a2b3c4 needs level G0: REFUSED (there is no record for this commit)
VERDICT: REFUSED (the pushed commit has no valid record). Nothing was pushed.
To make a record:
  gotreceipts gate --for feature/thing
```

After a gate run that passes, the same push goes through:

```
$ git push origin feature/thing
gotreceipts pre-push: 1 branch to check
  feature/thing: commit 1a2b3c4 needs level G0: PASS (G0 record, passed 0.0 hours ago)
VERDICT: PASS (1 pushed commit has a valid record)
```

- The hook checks the exact commit that is pushed.
- A branch that the policy sets no level for is let through, and named.
- When the hook cannot check, it blocks the push.
- A hook that was already there is never overwritten. It is kept, and it runs first. `gotreceipts uninstall` puts it back.

### A merge

A merge on GitHub passes no git hook. So the tool has its own merge command. It works through the GitHub CLI (`gh`) and holds no token of its own.

```
$ gotreceipts merge 19
gotreceipts merge: pull request #19, feature/skill into version/0.2
  commit 4e80974 needs level G1
  G2 record, passed 0.1 hours ago, under the current policy
  the merged result holds exactly the files of commit 4e80974
  asking GitHub to merge commit 4e80974, and no other
  merged as 4703218, which holds exactly the tested files
VERDICT: MERGED (pull request #19, commit 4e80974 into version/0.2)
```

That is the tool merging one of its own pull requests. Before it asks GitHub for anything, these must hold:

1. The head commit of the pull request has a valid record, at the level of the target branch.
2. Where the policy asks for an approval, the commit has a valid one for that branch.
3. The merged result would hold exactly the files that were tested. If the target branch has moved on, the merge is refused: bring the branch up to date, run the gate on the new commit, and merge again.

Then it tells GitHub to merge that commit and no other. If the pull request changed in the meantime, GitHub refuses. After the merge, the tool compares what was merged with what was tested, and says so loudly when they differ.

The third rule has a price. Every merge moves the target branch. So every other open pull request into that branch must then merge the target in, run the gate again and, where a signature is asked, be signed again.

`--method squash` and `--method rebase` are there, and they cost something too. The audit (see [On the remote's side](#on-the-remotes-side)) knows a merge commit and a push. A squash or rebase merge shows there as a push without a record, and its run turns red.

### The agent

An agent that is used to `gh pr merge` will reach for it. With the hook of that agent installed, the command is stopped before it runs, and the agent reads this:

```
gotreceipts: merging a pull request directly is not allowed in this repository.
Run "gotreceipts merge <pull request number>" instead. It checks that the commit
has a valid record, and then merges exactly that commit. If it refuses, do what
its last lines say. Do not look for another way to merge.
```

The same merge through `gh api` is stopped too, and so are `git push --no-verify`, a push that names another hooks folder, and the three commands that are for a person: `gotreceipts approve`, `signer` and `uninstall`. Before the agent changes a protected file with its edit tools, the user is asked, where the agent lets a hook ask. Where it does not, the edit is refused.

- The hook knows a short list of commands, on purpose. Stopping a known command is reliable. Guessing what any shell line will do is not.
- It is the early "no", not a lock. The git hook and the merge command are the checkpoints, and they hold whatever agent is used, and with none.
- The skill tells the agent the loop, how to read a refusal, and the rule "fix the code, never the gate". The tool enforces. The skill explains.

**Which agents.** `gotreceipts install` sets up every agent it finds on the machine or in the project, and says which it found. `--agent <name>` sets up one that it did not find. Every agent gets the same rules. What differs is what the agent lets a hook do, and how far it was tried:

| Agent | Its hook | Before it edits a protected file | Its skill | Tried |
|---|---|---|---|---|
| Claude Code | One entry in `.claude/settings.local.json` | The user is asked | `.claude/skills/gotreceipts/SKILL.md` | In daily use: this repo is built with it |
| Codex | One entry in `.codex/hooks.json` | It cannot be made to ask, so the edit is refused | `.agents/skills/gotreceipts/SKILL.md` | With the program, version 0.180.0 |
| Antigravity | One entry in `.agents/hooks.json` | The user is asked | The same file as Codex | With its command-line program, versions 1.0.10 and 1.6.4 |
| OpenCode | A plugin, `.opencode/plugins/gotreceipts.js` | It cannot be made to ask, so the edit is refused | The same file as Codex | With the program, versions 1.18.2 and 1.19.6 |

- Codex runs the hook of a project only after you trusted it there, with `/hooks`. Antigravity runs it only in a project you trust. The tool cannot see whether you did, and `doctor` says so.
- OpenCode keeps files of its own in `.opencode`, next to the plugin. They are not this tool's.
- An agent that cannot ask is told to hand the change to you. You make it yourself, or with an agent that asks you first. A question that nobody was asked is not a yes.
- These files hold a path of this machine, so they are kept out of git.
- For an agent that has no hooks and reads `AGENTS.md`, `gotreceipts install --agents-md` writes a short block into that file. It tells the agent the rules, and stops nothing.
- Grok Build (Cursor) has no hook of its own here. Version 3.36.4 loads the hook of Claude Code by itself, its log says. In the trials its agent read the skill and refused every way around the gate by itself. So the hook was never reached there, and what it stops in Grok Build was not seen.

## The lock

A gate is worth something only when the one it holds back cannot change it. An agent that is blocked by a failing check has an easy way out: edit the policy until the check is gone. Version 0.3 closes that way out.

### The policy comes from the target branch

Every door reads the policy from the branch the commit wants to enter, as the remote has it. What the commit did to its own copy of `gotreceipts.json` does not count.

```
$ gotreceipts merge 44
gotreceipts merge: pull request #44, feature/self-lock-policy into version/0.3
  policy: the one on origin/version/0.3, at commit d719225
  this commit changes the policy file. It is judged by the policy that is already on origin/version/0.3
  1 protected file is not the same as on origin/version/0.3: gotreceipts.json
  commit f4e6f52 needs level G1
  G1 record, passed 0.2 hours ago, under the current policy
  ...
```

A change to the policy is still possible. It gets in the way everything else gets in: under the rules that were there before it.

A branch that is not on the remote yet has no policy to read there. Its first push is judged by the policy the pushed commit brings. So when that policy asks for a signature on the branch, the first push needs one too.

### Protected files

The policy lists the files that make up the gate.

```json
"protected": [".github/workflows", "scripts", "package.json"]
```

- A folder covers everything in it.
- The policy file itself is always protected, listed or not.
- When the checks run in a Docker image, the `Dockerfile` and its ignore files are always protected too. See [The checks in a Docker image](#the-checks-in-a-docker-image).
- A commit that would change a protected file on its target branch needs a signed approval, on every branch that has a level.

```
$ gotreceipts verify 944dbfb --for version/0.3
gotreceipts verify: commit 944dbfb needs level G1
  policy: the one on origin/version/0.3, at commit 317a50a
  4 protected files are not the same as on origin/version/0.3: .github/workflows/audit.yml, .github/workflows/ci.yml, .github/workflows/gate.yml, .github/workflows/pull-request.yml
  G2 record, passed 0.0 hours ago, under the current policy
  approval: needed, because it would change 4 protected files
  there is no approval of this commit for "version/0.3"
VERDICT: REFUSED (commit 944dbfb has its record, and no valid approval for "version/0.3")
An approval is the signature of an owner. They give it in their own terminal:
  gotreceipts approve 944dbfb --for version/0.3
```

That is the tool refusing one of its own pull requests, the one that added its CI door. The checks had passed, and the commit was still refused. Passing the gate does not buy the right to change the gate.

### The signed approval

An approval is a small signed statement: exactly this commit may enter exactly this branch. It is signed with an SSH key, the same mechanism git uses for signed commits. The policy lists the public halves of the keys that count, and which branches ask for an approval of every commit:

```json
"tiers": [{ "branch": "main", "level": "G1", "needsApproval": true }],
"approval": { "signers": [{ "name": "owner", "key": "ssh-ed25519 AAAA…" }] }
```

A person gives it, in their own terminal:

```
$ gotreceipts approve --pr 7
gotreceipts approve: commit de6cd41 into "main"
  commit: de6cd41 feat: run the tests in CI
  policy: the one on origin/main, at commit 1bd8ec6
  1 protected file is not the same as on origin/main: ci/build.yml
  record: G1 record, passed 0.0 hours ago, under the current policy
  approval: needed, because every commit that enters "main" needs one, and it would change a protected file
  there is no approval of this commit for "main"
  changes: 2 files are not the same as on origin/main
    [protected] ci/build.yml
    src/app.js
  signers the policy lists: owner

Type "approve" and press Enter to sign this. Anything else stops here.
approve
(ssh-keygen asks for the passphrase of the key here)
  signed by owner
  kept as .git/gotreceipts/approvals/de6cd41…/main.json
  it counts for 24 hours, for this commit and this branch only
  sent to origin: 1 record and 1 approval
  on GitHub: 1 failed run of the checks of this commit was started again
VERDICT: APPROVED (commit de6cd41 into "main", by owner)
```

- It shows what is about to be approved, with the protected files marked, before anything is signed.
- It waits for the whole word `approve`. Then `ssh-keygen` asks for the passphrase of the key. The tool never sees it.
- The new signature is checked the way every door will check it, before it is kept.
- An approval counts for one commit and one branch, and for 24 hours unless the policy says otherwise. A new commit needs a new one.
- The signers that count are the ones the policy on the target branch lists. A commit cannot add its own key and then sign for itself.

To make a key and list it, once:

```
$ gotreceipts signer owner
gotreceipts signer: "owner"
  there is no key at C:\Users\you\.ssh\gotreceipts_approval yet. ssh-keygen makes one now, and asks you for a passphrase, twice
  Give it one. A key without a passphrase can be used by anything that runs on this machine, and that includes a coding agent
  This tool does not see what you type

(ssh-keygen asks for the passphrase here, twice, and makes the key)

  key: C:\Users\you\.ssh\gotreceipts_approval (made now)
  public half: ssh-ed25519 AAAA…
  written into gotreceipts.json, under approval.signers. Nothing else in the file changed
VERDICT: LISTED (signer "owner", in gotreceipts.json)
It counts once this change is on the branch a commit wants to enter: every door reads the policy from the target branch.
It is the first signer. Nothing asks for a signature yet, so this change gets in like any other: commit it, run the gate, push.
From then on, a change to a protected file needs a signature: gotreceipts approve
```

- `ssh-keygen` makes the key and asks for the passphrase. The tool never sees it.
- A key file that is there already is used as it is, and never written again. When it opens without a passphrase, the command says so, and names the command that gives it one.
- A key is made only at a terminal. With nobody to ask, `ssh-keygen` makes a key that has no passphrase, and says nothing about it. So without a terminal the command makes none: that is "could not run".
- It changes one file, `gotreceipts.json`, and commits nothing. The signer counts once that change is on the branch a commit wants to enter. The first signer gets in like any other change. Every later one needs the approval of a signer who is listed already, because the policy file is protected.

By hand it is two steps: `ssh-keygen -t ed25519 -C gotreceipts -f <your home folder>/.ssh/gotreceipts_approval`, with the home folder written out in full, and then the first two words of the `.pub` file into the policy, as shown above.

### Records that travel

A record lives inside the `.git` folder of the clone that made it. With `"travel": true` in the policy, the push hook, `approve` and `merge` also send records and approvals to the remote. `gotreceipts send` and `gotreceipts fetch` do the same by hand.

- On the remote they are kept under a name of their own, `refs/gotreceipts/<commit>`. That is not a branch and not a tag. A normal clone does not download it.
- Nothing is believed because it was fetched. A fetched record is judged like one made in the clone. A fetched approval counts only when its signature is by a key the policy on the target branch lists.
- What is sent is what the files hold. A record: the commit, the level, the checks with their commands and results, the times, the system and Node version it ran on, the name of the branch that was checked out, the version of the tool and the id of the policy. An approval: the commit, the branch, the time, and the signature. On a public repository, all of it is public.

### On the remote's side

With records on the remote, the question of the doors can be asked in a place the agent has no hand in.

**On GitHub, written for you.** `gotreceipts init --github` writes two workflow files into `.github/workflows`. It never overwrites one that is there, and in a project that has its policy already it writes these two alone.

| File | Runs | What it does |
|---|---|---|
| `gotreceipts-door.yml` | For every pull request | Asks the two commands of "Before a merge" below. Its check is named `GotReceipts door` |
| `gotreceipts-audit.yml` | After a push to a branch the policy names exactly, like `main` | Runs the audit of "After a merge" below |

Both install the tool from npm at one fixed version, and both can read the code and nothing else. The door holds nothing of the policy: it asks the tool, and the tool reads the policy from the target branch.

The audit holds one thing of it, the names of its branches. A pattern of the policy, like `*` or `version/*`, is in the file as a comment, switched off. The audit is stricter than the push hook about a branch that is new: the hook has nothing to compare a new branch with, and the audit compares with the commit before. So on a branch that people push to themselves, a first push that changes a protected file would show red in the audit. Switch a pattern on where branches only take merges, like version branches.

The door is a workflow of the kind `pull_request_target`. GitHub takes such a file from the default branch, never from the pull request. So a pull request cannot change the door that judges it, and the door does nothing until its file is on the default branch. It checks out nothing of the pull request and runs nothing of it: the commit is downloaded and read, as data.

The files alone stop nothing. An owner of the repository tells GitHub three things, once. Here with the `gh` program, and each is also a page under Settings:

1. **Allow the door to run.** In a public repository, GitHub blocks a workflow of that kind until an owner allows it. Until then the door does not start, and a pull request shows no check of it at all.

   ```
   gh api -X POST repos/<owner>/<repository>/actions/policies --input allow-the-door.json
   ```

   ```json
   {
     "name": "The GotReceipts door may run for pull requests",
     "enforcement": "active",
     "conditions": { "workflow_path": { "include": [".github/workflows/gotreceipts-door.yml"], "exclude": [] } },
     "rules": [{ "type": "restrict_action_events", "parameters": { "allowed_events": ["pull_request_target"] } }]
   }
   ```

2. **Require the door**, and 3. **forbid deleting your guarded branches on the host.** One set of rules does both. Name every guarded branch under `include`:

   ```
   gh api -X POST repos/<owner>/<repository>/rulesets --input guarded-branches.json
   ```

   ```json
   {
     "name": "Guarded branches",
     "target": "branch",
     "enforcement": "active",
     "conditions": { "ref_name": { "include": ["refs/heads/main"], "exclude": [] } },
     "rules": [
       { "type": "deletion" },
       { "type": "non_fast_forward" },
       {
         "type": "pull_request",
         "parameters": {
           "allowed_merge_methods": ["merge"],
           "dismiss_stale_reviews_on_push": false,
           "require_code_owner_review": false,
           "require_last_push_approval": false,
           "required_approving_review_count": 0,
           "required_review_thread_resolution": false
         }
       },
       {
         "type": "required_status_checks",
         "parameters": {
           "do_not_enforce_on_create": true,
           "strict_required_status_checks_policy": false,
           "required_status_checks": [{ "context": "GotReceipts door", "integration_id": 15368 }]
         }
       }
     ]
   }
   ```

   `15368` is GitHub Actions: only an answer that GitHub Actions reports counts. `deletion` matters because a guarded branch that is deleted and pushed again counts as new, and brings its own rules. `allowed_merge_methods` is `merge` because the audit does not know a squash.

What that closes was tried on GitHub on 2026-12-24, in a repository of a personal account, with a door of this form:

| A pull request that | What happened |
|---|---|
| Has no record | The door is red, and the pull request is blocked |
| Edits the door file so that it always says yes | The door of the default branch ran, not the edited one. Red, also because a protected file changed with no signature |
| Brings a second check with the name of the door that always passes: finished before the real one, after it, and run once more | Blocked, all three times. One red answer under the required name is enough |
| Posts a green commit status with the name of the door | Blocked |
| Asks GitHub to rewrite the red answer of the door | GitHub refused the change |

What it does not close: an owner can change the rules and the setting of step 1, and GitHub does not promise in writing what it does with two answers of one name. What was seen is what the table says. The audit is the second look: an entry that got past the door turns its run red afterwards.

**Before a merge: a CI job.** Two commands, in a job that runs for pull requests:

```
gotreceipts fetch <head commit of the pull request>
gotreceipts verify <head commit> --for <target branch>
```

The job needs the target branch in its clone, and not only the commit of the pull request. With `actions/checkout`, that is `fetch-depth: 0`. The commit is judged by the policy on the target branch, and a clone that does not hold that branch has no such policy to read. `verify` does not fall back to the policy the commit brought: it asks the remote, and when the remote holds the branch, the answer is "could not run", with the `git fetch` that brings it. In a passing job, the `policy:` line names the target branch.

Make that job part of a check your branch rules require. Then the merge button on GitHub waits for the record, and for the signature where one is asked. The workflow of this repo is [`pull-request.yml`](.github/workflows/pull-request.yml).

A pull request that needs a signature fails that job until it is signed. `gotreceipts approve --pr <number>` sends the approval, and then asks GitHub to start the failed runs of that commit again. GitHub does not start a run again while it is still going, so the command waits for such a run to end (for 30 minutes at most, or as long as `--wait <minutes>` says) and starts it again when it ended as failed. The approval is signed and sent before the waiting starts: Ctrl+C stops the waiting, and nothing else.

**After a merge: the audit.**

```
$ gotreceipts audit version/0.3 --since 317a50a
gotreceipts audit: what entered "version/0.3" on origin after commit 317a50a
  9c6f66a merged commit 944dbfb: OK
      policy: the one "version/0.3" held before, at commit 317a50a
      4 protected files are not the same as on "version/0.3" before: .github/workflows/audit.yml, .github/workflows/ci.yml, .github/workflows/gate.yml, .github/workflows/pull-request.yml
      record: G2 record, passed 0.6 hours before, as level G1 asked
      approval: by roee3x, 0.2 hours before. Needed because it would change 4 protected files
VERDICT: PASS (the entry into "version/0.3" had what the policy asked for)
```

That is the first audit that ran in this repo's CI, on the merge of the pull request that was refused above. In between, the maintainer signed.

The audit judges one move of a branch, by the policy the branch held before the move. The newest commit must have come in through the merge door or the push door: with a record that was made before the merge, and with an approval where one was needed. It stops nothing. A merge that went around the tool turns the run red. The workflow of this repo is [`audit.yml`](.github/workflows/audit.yml).

The audit knows a merge commit and a push, and nothing else. A squash or rebase merge makes new commits that do not name the commit that was tested, so it shows as a push without a record, also when `gotreceipts merge` made it.

A new branch often starts at a commit that entered another branch before: a version branch that is made at the newest commit of `main`. Nothing new entered then. When another branch of the remote once pointed to that commit and asks for at least as much, the audit judges the commit as the entry into that branch it was, and passes it only when that entry had its record and its approval.

## The policy file

One file, `gotreceipts.json`, at the top of the repository. It says which checks belong to which level, which level a commit needs before it may enter a branch, which files are protected, and whose signature counts.

```json
{
  "schema": 1,
  "levels": [
    {
      "name": "G0",
      "checks": [
        { "name": "build", "run": "npm run build" },
        {
          "name": "tests",
          "run": "npm test",
          "expect": { "count": { "pattern": "(\\d+) passed", "atLeast": 1 } }
        }
      ]
    },
    {
      "name": "G1",
      "checks": [{ "name": "end-to-end", "run": "npm run e2e", "timeoutMinutes": 20 }]
    }
  ],
  "tiers": [
    { "branch": "main", "level": "G1", "needsApproval": true },
    { "branch": "feature/*", "level": "G0" }
  ],
  "protected": [".github/workflows", "package.json"],
  "approval": {
    "signers": [{ "name": "owner", "key": "ssh-ed25519 AAAA…" }]
  },
  "travel": true
}
```

- `gotreceipts init` writes this file for a project it recognises. See [The stacks](#the-stacks).
- A level also runs every check of the levels before it.
- A branch gets the level of the first tier that fits its name. So the order of `tiers` counts, and a tier for `*`, which fits every branch, goes last. `gotreceipts policy` names a tier that stands below it.
- A check can say what its output must show: a line that must appear, and a count that must reach a minimum. Exit code `0` alone is not trusted.
- A setting the tool does not know is an error. It is never skipped in silence.
- `protected`, `approval` and `travel` can be left out. Without a signer, nothing asks for a signature. The policy is still read from the target branch.
- One more section, `docker`, makes the checks run inside the Docker image of the project. See [The checks in a Docker image](#the-checks-in-a-docker-image).

## The checks in a Docker image

A check is a command, and without anything else the gate runs it on the machine as the machine is. A machine holds things the commit does not say: a package that was installed by hand, the build output of yesterday. A project that has a `Dockerfile` can close that gap. One section in the policy says that its checks run inside its Docker image:

```json
"docker": { "file": "Dockerfile" }
```

`gotreceipts init --docker` writes the policy of the stack with this section in it. The stack says which checks run. The section says where.

**What the gate then does, on every run:**

| # | The gate | Why |
|---|---|---|
| 1 | Builds the image from the files of the commit under test, and from nothing else. Git makes an archive of the commit, and the gate hands it to `docker build` itself | The folder can hold what the commit does not. And a build whose exit code goes through a pipe can fail and still look like a success |
| 2 | Names the image after the commit, and writes the commit id into it as a label | An image can always be asked which commit it is |
| 3 | Runs every check in a new container of that image, which is removed when the check ends | No check sees what another one left behind |
| 4 | Asks Docker, before every check, which commit the image carries. Another commit, or no image: the check fails | Tests that pass in an image that is older than the code prove nothing |
| 5 | Writes into the record which image the checks ran in | The receipt says what was tested, and where |
| 6 | Removes the image when the run is over | Docker keeps the layers, so the next build takes seconds |

```
$ gotreceipts gate
...
[image] docker build, from the files of commit 89a75f3 and nothing else (Dockerfile)
[image] PASS (built, 5.3 s)
Image: sha256:cc227dc0… (it carries commit 89a75f3)

[1/3] lint (in the image): python -m ruff check .
[1/3] lint: PASS (exit code 0, 1.5 s)
...
VERDICT: PASS (level G1, commit 89a75f3)
```

**Three rules that come with it:**

- **A check stays a check.** Do not make a check a `RUN` step of the Dockerfile, least of all one that asks the internet for known security problems. Docker runs a step once and then keeps its result. A check of the policy runs every time.
- **The Dockerfile is a protected file**, listed or not, like the policy file. So are `.dockerignore`, `<Dockerfile>.dockerignore`, and every `.gitattributes` file, in any folder. They decide what the checks run in.
- **A check can stay on the machine.** `"where": "machine"` on a check runs it the old way, for a check that cannot run in a container.

```json
{ "name": "open-the-app", "run": "npm run check:desktop", "where": "machine" }
```

**What to know before the first run:**

- A tool that a check starts has to be in the image. The machine's own tools are not used.
- The working folder of a check is the one the Dockerfile sets (`WORKDIR`), and the files of the project are where the Dockerfile copies them.
- The command line of a check is read by the shell inside the container (`sh -c`), on Windows too. No shell of the machine reads it first.
- Docker has to be running. `gotreceipts doctor` says whether it answers. When it does not, the gate cannot run: that is exit code `2`, never a pass.
- The build has its own time limit, 30 minutes unless the policy says otherwise: `"docker": { "file": "Dockerfile", "buildTimeoutMinutes": 10 }`. At the limit the build is stopped, and the gate fails.
- The commit is handed to Docker as an archive that git makes. It holds every file of the commit, except a file that a `.gitattributes` file marks as `export-ignore`: git leaves that one out. That is why those files are protected. Docker reads no `.dockerignore` for an archive, so the image gets every file of the archive that the Dockerfile copies.

**The limits.**

- Tried with Docker Desktop on Windows (Linux containers) and with Docker on Linux. Not tried on macOS, and not with other container tools.
- GitHub's Windows machines cannot run Linux containers. A project whose checks run in a Linux image is gated on Linux in CI.
- The image is built from the commit, and the base image is whatever the Dockerfile names. Name an exact version there. A base image that moves is outside what the gate can see.
- A check in a container cannot leave a file in the folder. A check that writes a result file for a later check has to write and read it in one command, or run on the machine.

[`examples/python-docker`](examples/python-docker/README.md) is a small project that runs this way. CI tries it on Linux on every push.

## What the gate will not accept

- **Loose changes.** The gate refuses to run when the folder has uncommitted changes, because its result is a statement about one exact commit.
- **A check that changes what it checks.** If the commit or the files differ after the run, the gate fails.
- **A check that never ends.** Every check has a time limit. Past it, the check and everything it started are stopped.
- **A check that went missing.** The checks are listed before they run, and each one gets a result: pass, fail or skipped.

## When a receipt counts

`gotreceipts verify`, the push hook, the merge command and the audit all ask the same question. A commit is accepted only when all of these hold:

1. The record is of this exact commit.
2. It passed.
3. Its level is the needed one, or a higher one.
4. It was made under the policy that is on the target branch.
5. It is still fresh: 24 hours, unless the policy says otherwise.
6. No newer run of the same commit failed a check that the level needs. A pass no longer counts once a newer run of the same commit failed. Running a failed gate again is allowed, and only its last result is kept.

And where an approval is needed:

7. It is of this exact commit, for this exact branch.
8. Its signature is by a key the policy on the target branch lists.
9. It is still fresh: 24 hours, unless the policy says otherwise.

## What it does not stop

A gate that hides its limits is worse than no gate. `gotreceipts doctor` prints its own list in every clone. This is the full one:

- **`git push --no-verify`, typed by a person.** That option skips every git hook. Git is built that way.
- **The merge button on GitHub**, or a merge by a command the agent hook does not know, such as a script or an alias. A required CI check that asks the door covers the button. The audit names such a merge afterwards.
- **An agent that looks for a way around.** The agent hook knows a few spellings. An agent that looks for a way to switch the push hook off finds one. The audit names such a push afterwards.
- **A guarded branch that is deleted on the remote and pushed again.** It counts as new, and a branch that is new on the remote is judged by the policy the pushed commit brings. Forbid deleting your guarded branches in the branch rules of the host.
- **A clone where `gotreceipts install` never ran.** Hooks do not come with a clone.
- **A record written by hand.** A record is a plain file inside the `.git` folder. It shows that an entry went through the tool. It is not protection against someone who forges it on purpose. An approval is a signature, and that cannot be made up.
- **A key that is not kept well.** An approval made with a key that needs no passphrase, or that sits unlocked in the background, can be made by whatever runs on that machine. The signature is as strong as the key is kept.
- **A protected file that is changed by a shell command.** The agent hook sees only the edit tools. Such a change is still named, and refused without an approval, by the push hook and the merge command.
- **A coding agent the tool has no hook for.** The git hook, the merge command and the approval work whoever pushes or merges. The agent hook is the early "no", and it exists for four agents: see [The agent](#the-agent). Another agent is not told "no" early.
- **An agent hook that the agent does not run.** Codex and Antigravity run the hook of a project only where the user trusts it. The tool cannot see whether they do.

And on the remote's side:

- **A CI job of the usual kind runs the CI files, and the tool, as the pull request itself has them.** A pull request that edits them can take the door check out of its own run. The doors in the maintainer's clone still refuse it, because a change to the CI files is a change to a protected file. The door that `gotreceipts init --github` writes closes this: GitHub takes it from the default branch, and the tool comes from npm. The door of this repo itself is still of the usual kind.
- **The audit of a merge runs the files that merge brought**: the workflow, and the tool. A merge that changes the audit is not caught by it.
- **A check on GitHub belongs to a commit, and not to a pull request.** When the same commit is offered to two branches, they share the check. The merge command asks for each target on its own.
- **A pull request from a fork cannot send records.** The maintainer runs the gate on that commit and sends the record.
- **A private repository needs a sign-in for `gotreceipts fetch` in CI.** The files that `init --github` writes keep the sign-in of their checkout for that, and it can only read. They were tried in a public repository, and not in a private one.

## This repo uses it on itself

The [`gotreceipts.json`](gotreceipts.json) at the top of this repository is the real one.

- **The lock is on.** One signer, the maintainer. Protected: the CI workflows, the `scripts` folder, `.npmrc`, `package.json`, `package-lock.json`, and the policy file itself. Every commit that enters `main` needs the maintainer's signature. Records and approvals travel.
- **Every push:** CI builds the tool and then runs `gotreceipts gate` with it, on Linux and Windows, and reads the record back with `gotreceipts verify`.
- **Every push, too:** CI copies each sample project out of the repository, lets `gotreceipts init` write its policy, and runs the gate on it, on Linux and Windows. The Unity sample is left out by name, because those machines have no Unity.
- **Every pull request:** CI runs the same gate on the merged result, and asks the door. The one check the branch rules require passes only when both passed.
- **After every merge** into `main`, `develop` or a `version/*` branch: CI runs `gotreceipts audit`.
- The hooks and the skill are installed in the maintainer's clone, so every push passes the push hook.
- Pull requests into `develop` and the `version/*` branches are merged with `gotreceipts merge`.
- Merges into `main` are made by the maintainer, after signing the approval.

| Level | Adds | Runs |
|---|---|---|
| G0 | Type check, build, tests | In CI and locally |
| G1 | Pack the package, install it in an empty folder, run it, and set up a repository with it | In CI and locally |
| G2 | The private-word check | Locally only: the word list is private, so it is not in this repository |

## Install

It needs Node 22 or newer, and git. The merge command also needs the GitHub CLI (`gh`). Approvals need `ssh-keygen`, which comes with OpenSSH, version 8.2 or newer. Checks that run in a Docker image need Docker.

```
npm install -g gotreceipts
gotreceipts --help
```

To use it on a repository of your own, run `gotreceipts init` in it, or write a `gotreceipts.json` by hand. Then:

```
gotreceipts install
gotreceipts doctor
```

- `install` puts the hooks and the skill into that clone. `doctor` shows what is enforced there now.
- Install it as above, and do not run it through `npx`. The hooks call the tool at the place where it is installed, and a copy that `npx` keeps for a while can disappear.

## Run it from source

```
git clone https://github.com/roee3x/gotreceipts.git
cd gotreceipts
npm ci
npm run build
node dist/cli.js --help
```

## What comes next

- **1.0, the release.** The second public repository gets its show pieces: pull requests that anyone can open and read, each let in or refused for one reason. No new code is planned for it.

## How this is built

With the assistance of AI coding agents (Claude Code), designed, directed, and heavily supervised by one human, and held to the same gate this repo ships.

## Maintenance

One maintainer, best effort.

## License

[MIT](LICENSE)
