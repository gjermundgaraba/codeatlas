# codeatlas

- To build an atlas of another repository, load the `codebase-atlas` skill in `skills/codebase-atlas/`; it holds the pipeline. This file is for changing codeatlas itself.
- Install with `npm install`. There is no build step: Node runs `bin/` and `lib/` as TypeScript by stripping the types, and `npm run check` type-checks them with `tsc`. The site's browser code in `site/src/` is Effect UI, type-checked by `site/tsconfig.json` (Effect UI needs `exactOptionalPropertyTypes`) and bundled with esbuild when `atlas build` runs. `npm test` (about a minute) type-checks, then runs `test/*.test.mjs` against a small TypeScript fixture repo that `test/fixture.mjs` creates in a temp dir; add a case there when a change fixes how stages hand off or how `check` judges content. Verify a change end to end with the `verify-codeatlas` skill.
- The site's claim ids (`<slug>#<n>`) come from `citationGroups` in `lib/content.ts`, which both `check` and the site use. Changing how claims are split renumbers ids, and audit rows then match by `key` or text, so keep the split stable.
- JS/TS analysis uses the TypeScript compiler API, pinned to typescript 6.x because TypeScript 7 (the native compiler) has no stable JS API. Do not add Babel or other parsers for JS/TS.
- Python helpers run with `python3 -I`; clustering runs through `uv run --with igraph --with leidenalg --with scikit-learn`. Keep both runnable without a project virtualenv.
- Briefs in `skills/codebase-atlas/briefs/` are prompts for subagents. `atlas brief` replaces `{{ATLAS}}`, `{{TARGET}}`, `{{READER}}` and `<codeatlas>`; keep each brief complete on its own, because the subagent sees nothing else.

## Skills

`skills/codebase-atlas/` is the product: the skill atlas authors' agents load, linked from `.agents/skills/codebase-atlas` so agents here find it. Every other skill in `.agents/skills/` is for changing codeatlas itself and never ships with the product; the product skill and its briefs do not name them.

## Changes

Every change goes through a PR; never push to `main`. Issues live in the codeatlas project of the gg team in Linear, as the `linear-issues` skill says. Start a change with the `ticket-spec` skill, which decides whether it needs a reviewed spec, and land it with the `landing-a-change` skill, which ends with you merging the PR once it is ready. Handle review findings with the `review-findings` skill. When another change lands first, the one that lands second adapts to it.

Pick the clean, pragmatic design, and don't avoid one because it churns code: rewrite every caller and delete the old way. Nothing is kept for backwards compatibility, not atlases already built and not anything else; a change that alters what an atlas holds says what to rerun. codeatlas is built on Effect, used where it makes the code better: commands, I/O through Effect's services, typed errors and the site's UI. Pure computation stays plain functions; Effect is not a rule for every function.

Code carries as few comments as possible. A reason goes into a name, a data shape, a test or an `atlas check` rule first. A comment stays only for what none of those can hold: a quirk of a dependency, platform or protocol we can't change, a doc comment on a public API, a license header, the version tag after a pinned commit SHA, or a link to the issue or RFC behind a constraint. The `no-comments` skill applies this rule; run its helper's tests with `python3 -I -m unittest discover -s .agents/skills/no-comments/scripts` after changing it.

Tests are as few as possible too. A test stays only when it is the one check that fails on a regression a caller or user would notice and that the other tests and `atlas check` miss. Test each behavior once, through the most outward interface that still shows what broke (usually the `atlas` CLI on the fixture), and write no test for an unlikely corner case that breaches no hard boundary (what `check` verifies, the stage handoffs, or an atlas's content), for what a dependency already guarantees, or for call order, mock interactions or incidental wording. The `deslop` skill applies this rule to tests.

## Questions for Gjermund

Ask Gjermund one question at a time, in plain words: the context and any examples worth seeing, your recommendation, why, and the tradeoffs he should know. Say what changes in practice; he answers "i dont understand" to a question put in the code's terms.
