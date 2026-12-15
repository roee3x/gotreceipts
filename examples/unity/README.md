# Sample: Unity

A small Unity project for the [Unity stack](../../stacks/unity/README.md). It has no scene and no art: only code, and tests in both of Unity's test modes.

| Part | Where | What it is |
|---|---|---|
| `Greeting` | `Assets/Greeting/Greeting.cs` | Plain code: the greeting for a name |
| `Greeter` | `Assets/Greeting/Greeter.cs` | A component that has its greeting after the first frame |
| Edit mode tests | `Assets/Tests/EditMode/` | Three tests of `Greeting`. They need no running game |
| Play mode tests | `Assets/Tests/PlayMode/` | One test that puts a `Greeter` into a scene and waits a frame |

The `.meta` files and the folder `ProjectSettings/` were written by the Unity Editor, as in every Unity project. `Packages/manifest.json` asks for one package, Unity's test framework.

`.gitattributes` keeps the line endings as Unity writes them, on every machine. The page of the stack says why that matters on Windows, under "Line endings".

## Try it

It needs:

- the Unity Editor 6000.3.28f1, the version `ProjectSettings/ProjectVersion.txt` names,
- the Unity command line tool, `unity`.

Copy this folder out of the repository first, and make the copy a git repository whose first branch is `main` (`git init --initial-branch=main`). Inside this repository, `init` would find the policy of GotReceipts itself.

```
gotreceipts init
git add --all
git commit -m "a sample with its policy"
gotreceipts gate
```

- `init` sees `ProjectSettings/ProjectVersion.txt`, and writes the policy of the stack.
- The gate runs on a commit, so everything is committed first.
- On `main` the gate runs three checks: Unity's own look at the project files, and then the tests of both modes. The last line is `VERDICT: PASS`.
- The first run takes a minute or two longer: Unity builds its `Library/` folder for the new copy.
- The gate cannot run in a folder that is open in a Unity Editor. To look at the sample in the Editor and run the gate too, give the gate a second folder: the page of the stack says how, under "While the Editor is open".

CI has no Unity, so this sample is not tried there. On a machine that has it:

```
npm run build
node scripts/try-examples.ts unity
```
