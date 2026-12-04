---
name: verify-codeatlas
description: "Check a codeatlas change end to end the way an atlas author meets it: the CLI on a disposable atlas, the built site in a browser, and a stage run for changes to the codebase-atlas skill or its briefs, and capture proof. Use when a change to bin/, lib/, site/ or skills/codebase-atlas/ needs evidence beyond npm test, and for landing-a-change's first step."
---

# Verify codeatlas

An atlas author meets codeatlas through the `atlas` CLI, the stage briefs their agent follows, and the static site `atlas build` writes. Prove a change on the surface it changes, from the repository root.

## Launch

There is no service to keep running. Run `npm ci` once; the CLI is `node bin/atlas.ts`, run as TypeScript with no build step. Each CLI drive runs in its own disposable atlas, as the section below says. The site is static files: serve a built atlas's site in the background with `python3 -m http.server -d "$ATLAS/build/site" <port> >/tmp/site.log 2>&1 &` and wait until `curl -sf http://127.0.0.1:<port>/index.html` succeeds. Teardown is stopping that server and deleting the fixture as "A disposable atlas" says.

codeatlas has no deployed service: in production an author's agent runs the CLI from a checkout on their own machine or CI, on their own repository, and they serve the site from a static host they choose. This environment doesn't reproduce their machine, CI, agent and model, or host; the fixture repo, or a real one as below, stands in for theirs, and `python3 -m http.server` for their host.

## Doctor

Run it before the first drive and after any drive that fails unexpectedly; each line rules out the environment, not the code:

- `node --version` meets `engines` in `package.json`; older Node fails every command with `ERR_UNKNOWN_FILE_EXTENSION` for `bin/atlas.ts`.
- `node bin/atlas.ts --help` exits 0; `ERR_MODULE_NOT_FOUND` means `npm ci` has not run or `node_modules` is stale.
- In the atlas, `node <repo>/bin/atlas.ts status` exits 0; `no atlas.json in …` means the directory or `--atlas` is wrong or the atlas was deleted, and `target … is not a git checkout` means its target moved.

## Tests

Run `npm test` for every change. It passing is necessary, not proof: it shows the handoffs and `check` cases it covers still hold, not that the change does what was asked.

## Feature map

[`features/README.md`](features/README.md) indexes the author-facing features, each with the recipe that drives it on the disposable atlas below. Drive every feature file a change touches, each of its entry points.

## A disposable atlas

`test/fixture.mjs` builds a small TypeScript monorepo with git history and an initialized atlas for it in a fresh temp directory. Use it for CLI and site changes:

```sh
ATLAS=$(node --input-type=module -e 'const { makeFixture } = await import("./test/fixture.mjs"); console.log(makeFixture().dir)')
A="node $PWD/bin/atlas.ts"
(cd "$ATLAS" && $A analyze && $A check && $A build)
```

`check` must print `no problems`. Add the content the change affects, starting from the feature map's baseline, then rerun `check` and `build`. For a change to what `check` rejects, also write content it must reject and show the problem it prints.

Delete the fixture when done: `rm -rf "$(dirname "$ATLAS")"`.

## A real repository

The fixture is small and TypeScript only. When a change depends on scale, on another language's analysis, or on a real history, run it on a real repository too, such as a clone of one the requester named, or on an atlas someone already built: `atlas check` there must print no problems, then `build`.

## Stage briefs and the skill

A change to `skills/codebase-atlas/` changes what an agent does, which no test runs. Run each affected stage the way the skill says, with `atlas brief <stage>` handed to a subagent, on the disposable atlas or a real one, then `atlas check` and `build`. Compare its output with what the change meant it to produce.

## The site

Serve the site as Launch says and open the changed pages with agent-browser at a 2x viewport. Screenshot each state the change affects and inspect every screenshot before citing it.

## Evidence

Save screenshots and command output under `.verify-codeatlas/`, which `.gitignore` lists. Report the commands you ran with their decisive output, the screenshots, and what you could not run and why.
