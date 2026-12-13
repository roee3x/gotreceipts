# Sample projects

One small project for each stack. A stack is a ready-made policy for one kind of project, and a policy that never ran on such a project is a guess. These are the projects the policies run on.

| Sample | Its stack | What it is |
|---|---|---|
| [`pnpm-turbo`](pnpm-turbo/README.md) | [pnpm and Turborepo](../stacks/pnpm-turbo/README.md) | A workspace of two TypeScript packages |
| [`python`](python/README.md) | [Python](../stacks/python/README.md) | A package with one function and its tests |
| [`unity`](unity/README.md) | [Unity](../stacks/unity/README.md) | A Unity project with tests in both of Unity's test modes |

## The rules of this folder

- **One folder for each sample, named after its stack.** `examples/<name>` is tried with the policy in `stacks/<name>`.
- **A sample stands alone.** It uses nothing from the rest of this repository, and nothing from another sample. Copy its folder anywhere and it still works.
- **A sample holds no policy file.** `gotreceipts init` writes it. That the tool recognises the project and picks the right policy is part of what is tried.
- **Every name in a sample is made up.**

## How a sample is tried

`scripts/try-examples.ts` does with each sample what a user would do with a project of their own:

1. It copies the sample out of this repository, into a repository of its own.
2. It installs what the sample needs. Those commands are in [`trials.json`](trials.json), one entry for each sample.
3. It runs `gotreceipts init`, and checks that the policy of the right stack was written.
4. It commits, and runs `gotreceipts gate` at the level `main` needs. The gate has to pass.

```
npm run build
node scripts/try-examples.ts
```

- `node scripts/try-examples.ts <name>` tries one sample.
- `--without <name>` leaves one out, for a sample whose tools are not on the machine. The last line names every sample that was not tried.
- The tools of a sample must be on the machine: the script installs the sample's dependencies, not the tools themselves. Each sample's own page says what it needs.

CI tries every sample it has the tools for, on every push and every pull request, on Linux and Windows. That is `pnpm-turbo` and `python`. The machines of CI have no Unity, so the `unity` sample is tried on a machine that has it, and CI tests the policy of that stack on result files that real runs of Unity wrote.
