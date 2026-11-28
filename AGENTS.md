# codeatlas

- To build an atlas of another repository, load the `codebase-atlas` skill in `skills/codebase-atlas/`; it holds the pipeline. This file is for changing codeatlas itself.
- Install with `npm install`. There is no build step and no test suite; verify a change by running the CLI on an existing atlas: `node <path-to-codeatlas>/bin/atlas.mjs check` from the atlas directory must print no problems, then `build`, then look at the changed pages in a browser.
- The site's claim ids (`<slug>#<n>`) come from `citationGroups` in `lib/content.mjs`, which both `check` and the site use. Changing how claims are split renumbers ids, and audit rows then match by `key` or text, so keep the split stable.
- JS/TS analysis uses the TypeScript compiler API, pinned to typescript 6.x because TypeScript 7 (the native compiler) has no stable JS API. Do not add Babel or other parsers for JS/TS.
- Python helpers run with `python3 -I`; clustering runs through `uv run --with igraph --with leidenalg --with scikit-learn`. Keep both runnable without a project virtualenv.
- Briefs in `skills/codebase-atlas/briefs/` are prompts for subagents. `atlas brief` replaces `{{ATLAS}}`, `{{TARGET}}`, `{{READER}}` and `<codeatlas>`; keep each brief complete on its own, because the subagent sees nothing else.
