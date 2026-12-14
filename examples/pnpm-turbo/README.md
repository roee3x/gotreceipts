# Sample: pnpm and Turborepo

A small workspace for the [pnpm and Turborepo stack](../../stacks/pnpm-turbo/README.md). Two packages, and one uses the other, so that Turborepo has an order to work out.

| Package | What it is |
|---|---|
| `@sample/greeting` | A library with one function, `greeting(name)` |
| `@sample/hello` | A program that prints a greeting for each name it is given. It uses the library |

Every package has the four tasks the stack runs:

| Task | What it runs |
|---|---|
| `lint` | Biome |
| `check-types` | The TypeScript compiler, without writing files |
| `test` | Node's own test runner |
| `build` | The TypeScript compiler, into `dist/` |

## Try it

It needs Node 22.18 or newer, and pnpm.

Copy this folder out of the repository first, and make the copy a git repository whose first branch is `main` (`git init --initial-branch=main`). Inside this repository, `init` would find the policy of GotReceipts itself.

```
pnpm install
gotreceipts init
git add --all
git commit -m "a sample with its policy"
gotreceipts gate
```

- `init` sees `pnpm-lock.yaml` and `turbo.json`, and writes the policy of the stack.
- The gate runs on a commit, so everything is committed first.
- On `main` the gate runs all four checks. The last line is `VERDICT: PASS`.

CI does the same with `scripts/try-examples.ts` on every push, on Linux and on Windows.
