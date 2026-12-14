# Sample: Python

A small package for the [Python stack](../../stacks/python/README.md): one function, `greeting(name)`, and three tests.

| Part | Where |
|---|---|
| The package | `src/greeting/` |
| The tests | `tests/` |
| The settings of pytest and ruff | `pyproject.toml` |
| The tools of the gate, at fixed versions | `requirements-dev.txt` |

## Try it

It needs Python 3.11 or newer.

Copy this folder out of the repository first, and make the copy a git repository whose first branch is `main` (`git init --initial-branch=main`). Inside this repository, `init` would find the policy of GotReceipts itself.

Make a virtual environment and switch it on, then:

```
python -m pip install --upgrade pip
python -m pip install --requirement requirements-dev.txt
gotreceipts init
git add --all
git commit -m "a sample with its policy"
gotreceipts gate
```

- `init` sees `pyproject.toml`, and writes the policy of the stack.
- The gate runs on a commit, so everything is committed first.
- On `main` the gate runs all three checks: `lint`, `tests` and `audit`. The last line is `VERDICT: PASS`.
- `pip` is upgraded first, because the check `audit` looks at every package of the environment, and `pip` is one of them.

CI does the same with `scripts/try-examples.ts` on every push, on Linux and on Windows.
