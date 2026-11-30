# codeatlas

Point an agent at this project and a target repository, and get a verified, browsable atlas of that codebase: an architecture guide, a grounded wiki, a LikeC4 architecture model with diagrams, step-by-step flow walkthroughs, git-history facts (hotspots, hidden coupling, ownership, clusters), drafted agent context files, and the audits and evals that say how far to trust each part. Everything renders as one static site.

It combines six experiments run on one real TypeScript monorepo; `skills/codebase-atlas/SKILL.md` lists what each showed and how the pipeline answers it. [docs/originals.md](docs/originals.md) links the tools, papers and posts the techniques come from.

## How it splits the work

- **The CLI computes facts** (`bin/atlas.ts analyze`): inventory, import graph for JS/TS (TypeScript compiler API, with a declaration-level reference graph), Python and Go, Effect services, layers and entry points, a PageRank repo map, git hotspots and co-change coupling, Leiden clusters, and generated model components: from folders by default, or with `"model": {"componentsFrom": "units"}` in atlas.json, from the units a framework declares (a component per service and its layers, entry points, requirement edges, and external systems from required platform services). Agents read these instead of rediscovering them.
- **Agents write content** under `<atlas>/content/`, all plain text: Markdown pages, walkthrough JSON, `.c4` model files, HTML views, audit JSONL, agent files and eval tables. Each stage has a brief (`atlas brief <stage>`) that is a complete subagent prompt.
- **The CLI gates and renders** (`atlas check`, `atlas build`): every `⟦path#La-Lb⟧` citation, walkthrough snippet and model evidence path is checked against the pinned commit, and the site shows each claim's evidence in a popover with its audit verdict.
- **The CLI checks architecture rules** (`atlas rules`, and on every `atlas check`): invariants such as "domain code never touches the database" or "the web app never imports server code", which an agent proposes from the repository's guidance and the dependency graph confirms. Each has a reason with a citation, known exceptions are listed with theirs, and any other violation fails the check. The site's Invariants page shows each rule with its evidence.
- **The CLI answers structural questions** (`atlas query path|who-provides|uses|blast|why|cycles|entries|map|matrix`), for agents (`--json`) and people. The site asks the same questions in the browser with the same code (`lib/query-core.ts`): an Explore page, a dependency matrix ordered by layers (upward dependencies and cycles stand out), and `query:` embeds that pin one answer in a page.
- **The CLI checks the model against the code** (`atlas reflexion`): a reflexion model that sorts every arrow between components and containers into convergence, divergence or absence, with the `file:line` evidence behind it, shown on the site's "Declared vs actual" page and as `atlas check` warnings.
- **The CLI derives flow skeletons** (`atlas flow <entry> [--to <thing>]`): call sites from the TypeScript compiler (Effect services resolved to their layers) or Python's ast become a traced tree with checked code ranges that crosses queue tables, passed-in handlers, RPC contracts, library callbacks, and a definition's functions in the order they name each other, on its own, and marks each crossing; an agent chooses the steps and writes the text.
- **The CLI describes code changes** (`atlas diff <base>..<head>`), with no agent and no analysis run first: it analyses both commits in temporary clones and draws the architecture delta (the components the change touches, their neighbors, and the dependencies it adds or removes, each arrow opening its import line), the blast radius up to entry points, and the risks: new cycles, newly broken rules, new dependencies the model does not declare, files changed without their usual co-change partners, and atlas claims whose lines it edits. Files come in review order, the components others depend on first, with their hunks. It writes `build/changes/<id>.html` as one self-contained file, and `atlas build` adds the page to the site. An agent can then narrate it with `atlas brief change`: the intent, chapters in reading order and review callouts in `content/changes/<id>.json`, each sentence cited at the change's head commit and checked by `atlas check`.
- **The CLI tracks drift** (`atlas refresh`): which claims still hold, only moved, or went stale after new commits.

## Quick start

```sh
npm install                       # in this directory; Node 22.18+, git, python3; uv for clustering
node bin/atlas.ts init ../some-repo --out ../atlas-some-repo
cd ../atlas-some-repo
node ../codeatlas/bin/atlas.ts analyze
node ../codeatlas/bin/atlas.ts status
```

Then give an agent this prompt from the atlas directory:

```text copy Copy Agent Prompt
Build the codebase atlas in this directory with the codebase-atlas skill in <path to codeatlas>/skills/codebase-atlas. Run every stage, use subagents with the stage briefs, and finish with a passing `atlas build`.
```

Serve the result with any static server, such as `python3 -m http.server -d build/site 8080`.

## Layout

- `bin/atlas.ts`: the CLI.
- `lib/analyze/`: fact extraction (`graph.ts`, `ts.ts` for JS/TS, `effect.ts` for Effect units, `calls.ts` for call sites, `python.py` for Python definitions, imports and call sites, `git_signals.py`, `cluster.py`, `summary.ts`, `model.ts`, `units-model.ts` for components from framework units).
- `lib/rules.ts`, `lib/rules-site.ts`: architecture rules and the Invariants page.
- `lib/check.ts`, `lib/refresh.ts`, `lib/content.ts`, `lib/query.ts`, `lib/query-core.ts`, `lib/explore.ts`: the gate, drift tracking, content conventions, structural queries (the core runs in Node and in the browser), and the Explore and matrix pages with `query:` embeds.
- `lib/reflexion.ts`, `lib/reflexion-site.ts`: the declared-vs-actual comparison and its page.
- `lib/flow.ts`: flow skeletons for walkthroughs.
- `lib/site.ts`, `site/assets/`, `site/src/`: the static site, including the walkthrough player and the embedded LikeC4 viewer. Its interactive parts (citation popovers, diagrams, theme and filters) are Effect UI components in `site/src/`, which `atlas build` bundles with esbuild into `assets/site.js`.
- `skills/codebase-atlas/`: the skill (`SKILL.md`) and the stage briefs (`briefs/*.md`). `.agents/skills/codebase-atlas` links to it so agents working in this directory find it.
- `.agents/skills/` (other than that link): skills for agents changing codeatlas itself, such as specs, reviews and landing a PR. They are not part of the product.
- `templates/walkthrough.example.json`: the walkthrough schema by example.
- `lib/diff.ts`, `lib/diff-site.ts`: `atlas diff` and its page.
- `examples/atlas-ci.yml`: a CI job that publishes the change page for each pull request and keeps an atlas honest as the target changes.

## Content conventions

- Pages: `content/pages/<slug>.md`, with optional frontmatter `kind` (overview, guide, wiki, flow, decision, eval, agents, note), `title`, `navTitle`, `group`, `order`, `featured`, `summary`, `requireCitations`. Subfolders become slug prefixes.
- Diagrams: `content/views/<name>.json`, a `flow` or `sequence` diagram whose every edge cites the line behind it (`lib/content.ts` `parseDiagram` has the format); the site draws it inline and `atlas check` verifies every edge. LikeC4 views also render inline. `atlas check` fails a diagram or model view over 12 nodes or with more edges than twice its nodes (sequence diagrams: 8 lanes and 30 messages), and `atlas analyze` generates component views small enough to read at page width; a hub may appear in several of them.
- Embeds, each on its own line: `![cap](view:name)` (a checked diagram, or `content/views/name.html` in an iframe), `![cap](walkthrough:id)` (a walkthrough drawn as a sequence diagram over the model components its steps run in), `![cap](model:viewId)` (drawn inline), `![cap](chart:hotspots|coupling|clusters|modules)`, `![cap](eval:name)`, `![cap](agentfile:path)`, `![cap](query:who-provides?thing=Outbox)` (one `atlas query` answer, checked by `atlas check`).
- Links: `[[slug]]`. History: `commit:<sha>`. Unchecked claims: `UNVERIFIED:`.
- Rules: `content/rules.md`, one `## <id>` section per rule with a statement, a `Reason:` with a citation, and a ```` ```rule ```` block (`forbid: A -> B`, `only: A -> B`, `independent: A, B`, `acyclic: scope`, plus `edges:`, `level:`, `tests:` and `except:` lines). `atlas brief rules` documents the selectors.

## Limits

- Declaration-level graphs and framework units exist for TypeScript/JavaScript (Effect only so far); Python and Go get file-level import graphs; other languages get facts from git and the file inventory, and the model falls back to folders.
- The model viewer and validation need the `likec4` npm package (no JVM). Clustering needs `uv`; without it, analyze skips clusters.
- The evals are briefs, not automation: they need agent runs and the user's approval.
