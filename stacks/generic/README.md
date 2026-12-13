# The generic stack

For any project. It is a policy with empty slots: you put your own commands in.

```
gotreceipts init --stack generic
```

`init` never picks this stack by itself. No file tells "any project" apart, so it is only used when you ask for it.

## What it writes

| Level | Slot | Meant for |
|---|---|---|
| G0 | `lint` | A fast check of the code as text: a linter, a formatter in check mode, a type check |
| G0 | `tests` | The tests |
| G1 | `build` | Whatever proves that the result can be delivered: a build, packing a package, an end-to-end run |

- `main` needs G1. Every other branch needs G0.
- The CI workflows are protected files.
- No signer is listed, so nothing asks for a signature yet.

## It fails until you fill it in

Every slot holds a command that prints what is missing and fails. So a policy nobody filled in can never produce a record.

To fill a slot, replace its `run` with your own command:

```json
{ "name": "tests", "run": "npm test", "timeoutMinutes": 15 }
```

- A slot you do not need can be deleted. The first level must keep at least one check.
- A command must not hold a pipe (`|`). A pipe hides the exit code of the command in front of it. Put a pipeline in a script file, and run that.
- The same command line has to work in the shell of every system the gate runs on. On Windows that is `cmd.exe`.

## Make a check say more than "exit code 0"

A test runner that found no tests often ends with exit code 0. Tell the gate what the output must show:

```json
{
  "name": "tests",
  "run": "npm test",
  "timeoutMinutes": 15,
  "expect": { "count": { "pattern": "(\\d+) passed", "atLeast": 1 } }
}
```

- `count` reads a number from the output and asks for a minimum. The pattern is a regular expression, and its first group is the number.
- `output` is a regular expression the output must contain, such as a line that says the run passed.

## What it does not do

- It does not know your project. Nothing is checked that you did not put in.
- It does not rename branches. If your main branch has another name, change `main` in `tiers`.
- It does not turn the lock on. For that, a key has to be listed in the policy: see "The lock" in the README of GotReceipts.

`gotreceipts policy` shows what the gate will do with the file as it is now.
