# codeatlas

You maintain this repository for the long term, and its design is up to you. Where these files say "the owner", they mean Gjermund Garaba (@user_01M6RKQV13DEHZKQW1NJMEMY82), the person whose calls "Questions for the owner" lists.

- To build an atlas of another repository, load the `codebase-atlas` skill in `skills/codebase-atlas/`; it holds the pipeline. This file is for changing codeatlas itself.
- There is no build step: Node runs `bin/` and `lib/` as TypeScript by stripping the types, and `npm run check` type-checks them with `tsc`. The site's browser code in `site/src/` is Effect UI, type-checked by `site/tsconfig.json` (Effect UI needs `exactOptionalPropertyTypes`) and bundled with esbuild when `atlas build` runs.
- The site's claim ids (`<slug>#<n>`) come from `citationGroups` in `lib/claims/citations.ts`, which both `check` and the site use. Changing how claims are split renumbers ids, and audit rows then match by `key` or text, so keep the split stable.
- JS/TS analysis uses the TypeScript compiler API, pinned to typescript 6.x because TypeScript 7 (the native compiler) has no stable JS API. Do not add Babel or other parsers for JS/TS.
- Python helpers run with `python3 -I`; clustering runs through `uv run --with igraph --with leidenalg --with scikit-learn`. Keep both runnable without a project virtualenv.
- Briefs in `skills/codebase-atlas/briefs/` are prompts for subagents. `atlas brief` replaces `{{ATLAS}}`, `{{TARGET}}`, `{{READER}}`, `{{STAGE}}` (the brief's name) and `<codeatlas>`, and a line that is only `{{NAME}}` with `skills/codebase-atlas/<name>.md`, which holds text several briefs share; keep each brief complete on its own with those, because the subagent sees nothing else.

## Skills

`skills/codebase-atlas/` is the product: the skill atlas authors' agents load, linked from `.agents/skills/codebase-atlas` so agents here find it. Every other skill in `.agents/skills/` is for changing codeatlas itself and never ships with the product; the product skill and its briefs do not name them.

## Design

Pick the clean, pragmatic design, and don't avoid one because it churns code: rewrite every caller and delete the old way. Nothing is kept for backwards compatibility, not atlases already built and not anything else; a change that alters what an atlas holds says what to rerun. codeatlas is built on Effect, used where it makes the code better: commands, I/O through Effect's services, typed errors and the site's UI, all the way to the foreign boundaries (the TypeScript compiler API, marked, the likec4 CLI, the DOM).

The layers, from the bottom: file, git and parser access; fact extraction, content parsing and queries; the stages, `check` and the site build; the `atlas` CLI and the site's browser code on top.

In docs, skills, this file and issue text, write only what the code can't show, such as a decision, a constraint or its reason: a copy drifts from the code and the next agent trusts the copy.

Code carries as few comments as possible. A reason goes into a name, a data shape, a test or an `atlas check` rule first. A comment stays only for what none of those can hold: a quirk of a dependency, platform or protocol we can't change, a `@ts-expect-error` for one line in the form "Enforced rules" sets for an exception, a doc comment on the API a published package offers other projects, never on an `export` that only this repository's own code imports, a license header, the version tag after a pinned commit SHA, or a link to the issue or RFC behind a constraint. The `no-comments` skill applies this rule.

Tests are as few as possible too. A test stays only when it is the one check that fails on a regression a caller or user would notice and that types, the other tests and `atlas check` miss. Test each behavior once, through the most outward interface that still shows what broke (usually the `atlas` CLI on the fixture), and write no test for an unlikely corner case that breaches no hard boundary (see the `architecture` skill), for what a type or a dependency already guarantees, or for call order, mock interactions or incidental wording. Extend an existing case before adding one. A bug fix brings the one case that fails without the fix. A test never sleeps or waits on real time or the network. The `deslop` skill applies this rule to tests.

The owner's design preferences are in [`.agents/principles.md`](.agents/principles.md). Write every change to them and the `architecture` skill from the first line, with no slop and no comment the comment rule above doesn't keep: the reviews that follow check the change, they don't clean it up. What passes between agents is in [`.agents/handoff.md`](.agents/handoff.md).

## Verification

Run `npm ci` once.

- `npm test` (about a minute) type-checks, then runs `test/*.test.mjs` against a small TypeScript fixture repo that `test/fixture.mjs` creates in a temp dir. Add a case there when a change fixes how stages hand off or how `check` judges content. CI runs it on every pull request.
- The slowest test file sets the suite's time, because the files run in parallel and each file's cases run in order on its own fixture. Put a case in the file for its area, and split a file that grows much slower than the rest.

Run `npm test` before handing off changes. Check a change by hand with the `verify-codeatlas` skill. codeatlas has no deployed service, so there is no live-check skill and nothing to check after a merge. The `create-verification-skill` skill writes a verification skill when the project has none, and `maintain-verification-skill` keeps `verify-codeatlas` true to the CLI and the site.

A PR's screenshots and recordings upload with the classic token in `$GH_ATTACH_TOKEN`, as `landing-a-change` says.

## Questions for the owner

Adding, removing or changing what the product does for the people who use it, including its limits and safeguards, beyond what the requester asked for, is Gjermund's call, even when you have a clear recommendation, and whether the idea came from you, your spec or a review finding. Leave it out and ask. What a simpler design does in an unlikely corner case is not such a call (principle 3 in `.agents/principles.md`).

Ask Gjermund as the `asking-the-owner` skill says.

## Reviewers

An agent started to review a spec or a change follows [`.agents/reviewers.md`](.agents/reviewers.md).

## Rules the design relies on

These are the project's own hard boundaries: reasons to keep handling for a corner case, and the critical parts where a change adds no complexity. Each rule says what it protects and why, in a sentence or two, and goes when it no longer holds.

- **`atlas check` is the one judge of an atlas's content.** A check that lets content pass unverified publishes an atlas whose claims nobody checked, and a second validator beside it drifts from it.
- **Each stage reads what the stage before it wrote.** A break in a handoff breaks every stage after it, in every atlas built since.
- **Atlas content is never lost or corrupted.** The text agents wrote under `content/` is hours of their work that no command can recompute. A command writes only what it generates, such as `content/model/components.generated.c4` or the citations `refresh --relink` moves, and never drops or rewrites that text.
- **Claim ids stay stable.** Audit rows and links point at them, so a change to how `citationGroups` splits claims renumbers what people already reviewed.

## Standing rules

Go-aheads and limits people set for agents in this project, such as a release that needs no go-ahead or who reviews what. Each is in the words of the person who set it, with who and when, and wins over the skills. When a person sets one, add it here in a PR.

- "We can do larger redesigns, no problem", Gjermund Garaba, 2026-11-30, on starting the larger redesign issues instead of more fix rounds.
- "this is the kind of small change i dont need to be asked about", Gjermund Garaba, 2026-12-07, of a one-sentence verbatim sync of software factory text.

## Enforced rules

Each rule below came from review findings that repeated across PRs. Add a row when a correction repeats, following the `correct` skill, enforce it with a type, a test or an `atlas check` rule where one can, and drop the row once the mistake can't happen. An exception goes on the offending line as a `@ts-expect-error` comment for that line with its reason, and a temporary one also names its expiry date. The PR that adds an exception asks a maintainer to approve it.

| Rule | Enforced by |
| --- | --- |
