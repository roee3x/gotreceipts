# Sample: Python, with the checks in a Docker image

The same small package as the [Python sample](../python/README.md): one function, `greeting(name)`, and three tests. The difference is where the checks run. Here they run inside the Docker image of the project, which the gate builds from the commit under test.

| Part | Where |
|---|---|
| The package | `src/greeting/` |
| The tests | `tests/` |
| The settings of pytest and ruff | `pyproject.toml` |
| The tools of the gate, at fixed versions | `requirements-dev.txt` |
| The image the checks run in | `Dockerfile` |

It proves the [Python stack](../../stacks/python/README.md) together with the option `--docker` of `init`. It is not a stack of its own: the stack says which checks run, and the option says where.

## Try it

It needs Docker, running, and nothing else. No Python on the machine, and no virtual environment: the tools are in the image.

Copy this folder out of the repository first, and make the copy a git repository whose first branch is `main` (`git init --initial-branch=main`). Inside this repository, `init` would find the policy of GotReceipts itself.

```
gotreceipts init --docker
git add --all
git commit -m "a sample with its policy"
gotreceipts gate
```

- `init` sees `pyproject.toml`, and writes the policy of the Python stack. Because of `--docker`, the policy gets one more section: `"docker": { "file": "Dockerfile" }`.
- The gate runs on a commit, so everything is committed first.
- The gate builds the image from the files of that commit, and from nothing else. A file that is in the folder and not in the commit is not in the image.
- On `main` the gate runs all three checks, each in a new container of that image: `lint`, `tests` and `audit`. The last line is `VERDICT: PASS`.
- When the run is over, the gate removes the image. Docker keeps the layers, so the next build takes seconds.

## What the Dockerfile shows

- **An exact version of the base image.** So that Python is the same tomorrow. The publisher can still publish that name again with other content. To rule that out, add the digest: `python:3.14.5-slim@sha256:…`.
- **The tools are a layer of their own, in front of the code.** Docker builds that layer again only when `requirements-dev.txt` changes.
- **No check is a step of the build.** The check `audit` asks the internet for known security problems. As a `RUN` step it would run once, and Docker would then keep its result for every later build. As a check of the policy it runs every time.
- `pip` is upgraded first, because `audit` looks at every package in the image, and `pip` is one of them. That line moves on purpose: it installs the pip that is newest on the day of the build, so two builds of one commit can hold two versions of pip.

CI does the same with `scripts/try-examples.ts` on every push, on Linux. On GitHub's Windows machines it is left out by name: they cannot run Linux containers.
