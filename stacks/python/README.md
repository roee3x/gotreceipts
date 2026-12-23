# The Python stack

For a Python project that is checked with ruff, tested with pytest, and audited with pip-audit.

```
gotreceipts init
```

`init` picks this stack when the top folder of the project holds `pyproject.toml`. `gotreceipts init --stack python` asks for it by name.

## What it writes

| Level | Check | Command |
|---|---|---|
| G0 | `lint` | `python -m ruff check .` |
| G0 | `tests` | `python -m pytest` |
| G1 | `audit` | `python -m pip_audit --progress-spinner off` |

- `main` needs G1. Every other branch needs G0.
- No signer is listed, so nothing asks for a signature yet.

Every tool is started as `python -m ...`. So the gate uses the tools of the Python that is active, which is the virtual environment of the project when it is switched on, and the same line works on Windows, Linux and macOS.

## What each check proves, beyond "exit code 0"

**`tests`: at least one test passed.** pytest ends with exit code 0 when every test was skipped. The check reads the number in pytest's last line, `3 passed in 0.07s`, and asks for at least 1:

```json
"expect": { "count": { "pattern": "(\\d+) passed", "atLeast": 1 } }
```

Raise `atLeast` to about the number of tests the project has. Then a commit that deletes half of them is noticed.

**`audit`: the audit really ran.** The output must hold pip-audit's line `No known vulnerabilities found`.

**`lint`** has nothing to add: ruff ends with an error when it finds something, and that is all there is to know.

## The audit asks the internet

`pip-audit` compares every package of the active environment with a public list of known security problems.

- It is at the second level, so a push to a feature branch does not depend on it. `main` does.
- It can fail on a commit that changed nothing, on the day a problem in one of your dependencies becomes known. That is what it is for: the fix is an upgrade of that package.
- It looks at the environment, not at a file. `pip` itself is a package of the environment, so an old `pip` can fail the audit. Upgrade it: `python -m pip install --upgrade pip`.
- To audit a list of requirements, change the command: `python -m pip_audit --progress-spinner off --requirement requirements.txt`.

## Protected files

```json
"protected": [".github/workflows", "*pyproject.toml", "*ruff.toml", "*pytest.ini", "*pytest.toml", "tox.ini", "setup.cfg"]
```

These are the files that can change what the three commands do: which rules ruff applies, and which tests pytest collects. Some of them do not exist in your project. They are listed anyway, because a new `pytest.ini` wins over the settings in `pyproject.toml`, and ruff reads a `ruff.toml` in any folder. Once a signer is listed, creating one needs a signature too.

The price: `pyproject.toml` usually holds the dependencies as well, so adding a package needs a signature.

A file of fixed versions is not in the list: `requirements.txt`, or the lock file of the tool you install with. It is the file that decides which code gets installed. To protect it, add its name to `protected`, for example `"requirements*.txt"`. Then an update of a version needs a signature too.

## What it needs

- Python, with the virtual environment of the project switched on.
- ruff, pytest and pip-audit installed in it.
- Tried with ruff 0.17, pytest 9 and pip-audit 2.10. The lines the checks read are the summary lines of pytest and pip-audit. If a later version words them differently, the checks fail, they do not pass by mistake.

## What it does not do

- It does not make or switch on a virtual environment, and installs nothing.
- It does not check types. Add a check for mypy or pyright if the project uses one.
- It does not protect the tests. Deleting a test is a change like any other. The count in `tests` is what notices it.
- It does not turn the lock on. For that, a key has to be listed in the policy: see "The lock" in the README of GotReceipts.

`gotreceipts policy` shows what the gate will do with the file as it is now.
