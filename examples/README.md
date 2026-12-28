# Sample projects

One small project for each stack, and one for the checks in a Docker image. A stack is a ready-made policy for one kind of project, and a policy that never ran on such a project is a guess. These are the projects the policies run on.

| Sample | Its stack | What it is |
|---|---|---|
| [`pnpm-turbo`](pnpm-turbo/README.md) | [pnpm and Turborepo](../stacks/pnpm-turbo/README.md) | A workspace of two TypeScript packages |
| [`python`](python/README.md) | [Python](../stacks/python/README.md) | A package with one function and its tests |
| [`python-docker`](python-docker/README.md) | [Python](../stacks/python/README.md), with `init --docker` | The same package, with a `Dockerfile`: the checks run inside its image |
| [`unity`](unity/README.md) | [Unity](../stacks/unity/README.md) | A Unity project with tests in both of Unity's test modes |

## The rules of this folder

- **One folder for each sample, named after its stack.** `examples/<name>` is tried with the policy in `stacks/<name>`.
- **A sample can prove a stack together with an option of `init`.** Then it has a name of its own, and its entry in [`trials.json`](trials.json) names the stack, the option, and what the option adds to the policy. `python-docker` is the one such sample.
- **A sample stands alone.** It uses nothing from the rest of this repository, and nothing from another sample. Copy its folder anywhere and it still works. So `python-docker` holds its own copy of the small package, and a test keeps the two copies the same.
- **A sample holds no policy file.** `gotreceipts init` writes it. That the tool recognises the project and picks the right policy is part of what is tried.
- **Every name in a sample is made up.**

## How a sample is tried

`scripts/try-examples.ts` does with each sample what a user would do with a project of their own:

1. It copies the sample out of this repository, into a repository of its own.
2. It installs what the sample needs. Those commands are in [`trials.json`](trials.json), one entry for each sample.
3. It runs `gotreceipts init`, with the option of the entry when it has one, and checks that the policy of the right stack was written. With an option, the policy has to be that policy plus exactly what the entry says is added.
4. It commits, and runs `gotreceipts gate` at the level `main` needs. The gate has to pass.

```
npm run build
node scripts/try-examples.ts
```

- `node scripts/try-examples.ts <name>` tries one sample.
- `--without <name>` leaves one out, for a sample whose tools are not on the machine. The last line names every sample that was not tried.
- The tools of a sample must be on the machine: the script installs the sample's dependencies, not the tools themselves. Each sample's own page says what it needs. For `python-docker` that is Docker, running, and nothing else.
- The `python` sample installs its tools into the Python that is active, with `pip`. That changes your own Python. Switch a virtual environment on first, or leave the sample out with `--without python`.

CI tries every sample it has the tools for, on every push and every pull request.

| Sample | Linux | Windows |
|---|---|---|
| `pnpm-turbo` | tried | tried |
| `python` | tried | tried |
| `python-docker` | tried | left out by name: GitHub's Windows machines cannot run Linux containers |
| `unity` | left out by name | left out by name |

The machines of CI have no Unity, so the `unity` sample is tried on a machine that has it, and CI tests the policy of that stack on result files that real runs of Unity wrote.
