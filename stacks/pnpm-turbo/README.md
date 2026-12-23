# The pnpm and Turborepo stack

For a web project that installs with pnpm and runs its tasks with Turborepo.

```
gotreceipts init
```

`init` picks this stack when the top folder of the project holds `pnpm-lock.yaml` and `turbo.json`. `gotreceipts init --stack pnpm-turbo` asks for it by name.

## What it writes

| Level | Check | Command |
|---|---|---|
| G0 | `lint` | `pnpm turbo run lint --force` |
| G0 | `types` | `pnpm turbo run check-types --force` |
| G0 | `tests` | `pnpm turbo run test --force` |
| G1 | `build` | `pnpm turbo run build --force` |

- `main` needs G1. Every other branch needs G0.
- No signer is listed, so nothing asks for a signature yet.

The task names `lint`, `check-types`, `test` and `build` are the ones Turborepo's own starter projects use. If yours have other names, change them in `gotreceipts.json`. A task that `turbo.json` does not know fails the check: Turborepo ends with an error.

## What each check proves, beyond "exit code 0"

Turborepo has two ways to end with exit code 0 although nothing was checked. Each check closes both.

**1. A result from the cache.** Turborepo remembers the result of a task and replays it when it thinks nothing changed. A replayed log is not a run on this commit. So:

- every command has `--force`, which makes Turborepo run the task again, and
- the output must hold the line `Cached:    0 cached`. If somebody takes `--force` out, the first cached run fails the check.

**2. A task nobody has.** When no package has a script for a task, Turborepo runs nothing and ends with exit code 0. So the number in `Tasks:    2 successful` must be at least 1.

```json
"expect": {
  "output": "Cached:\\s+0 cached",
  "count": { "pattern": "Tasks:\\s+(\\d+) successful", "atLeast": 1 }
}
```

Raise `atLeast` to the number of tasks your project really has. Then a package that loses its `test` script is noticed too.

The number counts tasks, not tests. See [What it does not do](#what-it-does-not-do).

## Protected files

```json
"protected": [".github/workflows", "package.json", "*/package.json", "pnpm-workspace.yaml", "turbo.json", ".npmrc"]
```

These files decide what the four commands really do: `turbo.json` says what a task is, and the `scripts` in each `package.json` say what it runs. A check is only as good as the script behind it, so a change to one of them needs a signature, once a signer is listed.

The price: `package.json` also holds the dependencies, so adding a package needs a signature too. If that is too much for your project, take the two `package.json` lines out, and know that the scripts are then open.

The lock file, `pnpm-lock.yaml`, is not in the list, and it is the file that decides which code `pnpm install` downloads. To protect it, add `"pnpm-lock.yaml"` to `protected`. Then an update that changes only the lock file needs a signature too.

## What it needs

- pnpm and Node on the machine, and the dependencies installed: `pnpm install`.
- `turbo` as a dependency of the project, so that `pnpm turbo` finds it.
- Written for Turborepo 2 (tried with 2.11) and pnpm 12. The two lines the checks read are Turborepo's summary at the end of a run. If a later Turborepo words them differently, the checks fail, they do not pass by mistake.

## What it does not do

- It does not count tests. A package whose tests were all deleted still passes, if its test runner ends with exit code 0 on zero tests. `node --test` does. To close that, give the package a `test` script that fails when no test ran.
- It does not install the dependencies. A gate that changes `node_modules` would test something else than the commit.
- It does not look into the tasks. A `lint` script that is `echo ok` passes. Protecting `package.json` is what stands against that.
- It does not use Turborepo's remote cache, and does not switch it off for your other runs. `--force` applies to the gate's runs only.
- It does not turn the lock on. For that, a key has to be listed in the policy: see "The lock" in the README of GotReceipts.

`gotreceipts policy` shows what the gate will do with the file as it is now.
