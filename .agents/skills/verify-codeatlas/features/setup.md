# Set up an atlas

An author points `atlas init` at a git checkout to get an atlas directory, runs `atlas analyze` to compute the facts every stage reads, checks progress with `atlas status`, and hands each stage's brief to a subagent with `atlas brief <stage>`.

## Sub-features

- `init-create` creates the atlas directory with `facts/`, the `content/` folders, `work/`, `atlas.json` and a `.gitignore`.
- `init-refuse` refuses a target that is not a git checkout and an `--out` that already holds an atlas.
- `analyze-facts` writes `facts/` (inventory, graph, repo map, git signals, clusters, `SUMMARY.md`), the starter `content/model/system.c4` when it is missing, and `content/model/components.generated.c4` every time.
- `analyze-keeps-edits` leaves hand-edited model files untouched on a rerun.
- `status-rows` lists what exists and what is missing.
- `brief-fill` prints a stage brief with the atlas, target, reader and codeatlas path filled in.
- `atlas-dir` finds the atlas from `--atlas`, `$ATLAS_DIR`, or the working directory and its parents.

## How to get to it (user POV)

- `atlas init <target-repo> [--out <dir>] [--name <name>] [--repo-url <url>]`; `--out` defaults to `./atlas-<target name>`, and `repoUrl` to the target's GitHub `origin`.
- `atlas analyze`, `atlas status` and `atlas brief <stage>` from inside the atlas, or from anywhere with `--atlas <dir>` or `ATLAS_DIR=<dir>`.

## Driving it with the atlas CLI and agent-browser

Preconditions:

- A disposable atlas from the fixture, which has run `init` but not `analyze`: set `$ATLAS` and `$A` as `../SKILL.md` says, set `REPO="$(dirname "$ATLAS")/shop"`, `cd "$ATLAS"`, and stop there.
- Doctor passes.

- **Status before analyze.** Run `$A status`. Exit 0; `facts (atlas analyze)` reads `MISSING`, `model (.c4 files)` reads `0` and `built site` reads `no`.
- **Analyze.** Run `$A analyze`. Exit 0; its `graph:` line counts the fixture's 4 files and 2 import edges, and its `model:` line names `content/model/components.generated.c4`. `facts/SUMMARY.md`, `content/model/system.c4` and `content/model/components.generated.c4` exist.
- **Status after analyze.** Run `$A status`. `facts (atlas analyze)` reads `yes` and `model (.c4 files)` reads `2`.
- **Hand edits survive.** Change the `description` line in `content/model/system.c4`, rerun `$A analyze`, and grep for the new text. It is still there.
- **Brief.** Run `$A brief rules | sed -n 3p`. It names `$REPO` and `$ATLAS/content/rules.md`. `$A brief rules | grep -cE '\{\{(ATLAS|TARGET|READER)\}\}|<codeatlas>'` prints `0`. `$A brief nope` exits 1 and lists the valid stages.
- **Find the atlas.** From `/tmp`, run `ATLAS_DIR="$ATLAS" $A status` and `$A --atlas "$ATLAS" status`. Both print the same rows as inside the atlas. From `/tmp` without either, `$A status` exits 1 with `atlas: no atlas.json in /tmp or its parents; …`.
- **Init a second atlas.** Run `$A init "$REPO" --out "$(dirname "$ATLAS")/second"`. It prints `atlas: created …/second`; the new `atlas.json` has name `shop`, target `../shop` and `repoUrl` `""`. Rerunning it exits 1 with `…/second/atlas.json exists`. `$A init "$(dirname "$ATLAS")" --out "$(dirname "$ATLAS")/x"` exits 1 with `… is not a git checkout`.

## Gotchas

- The fixture already ran `init`; drive `init` with a second `--out` inside the fixture's temp root so cleanup removes it.
- `analyze` clusters through `uv`: without it, it prints `clusters: skipped (uv not found)`, and when the script fails, `clusters: FAILED …`; both still exit 0.
- `head -3` of a brief misses later placeholders; check the whole output for `{{…}}` and `<codeatlas>`.
