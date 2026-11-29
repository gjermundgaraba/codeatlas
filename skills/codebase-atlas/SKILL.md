---
name: codebase-atlas
description: Builds a verified, browsable atlas of a target repository with the codeatlas CLI: deterministic facts, a LikeC4 architecture model, a grounded wiki, an architecture guide, interactive flow walkthroughs, drafted agent context files, verifier audits and evals, rendered as one static site. Use when asked to map, document, explain or onboard someone to a codebase's architecture, to make architecture diagrams or a codebase wiki, or to refresh an existing atlas after the code changed.
---

# Codebase atlas

An atlas is a directory, separate from the target repository, that holds `atlas.json`, `facts/` (written by the CLI), `content/` (written by agents, plain text) and `build/` (written by the CLI). Nothing is ever written into the target repository. Run the CLI as `node <codeatlas>/bin/atlas.mjs <command>` from inside the atlas directory; `<codeatlas>` is the directory that holds this skill's `bin/`.

The CLI does everything that can be computed; agents do only what needs judgment, and every judgment is grounded in a citation that `atlas check` verifies. Never hand-write a fact the CLI already computed (file lists, import edges, hotspots, co-change, owners); read it from `facts/` and cite the code.

## Commands

- `atlas init <target-checkout> [--out dir] [--name N]` creates the atlas directory and `atlas.json`.
- `atlas analyze` writes `facts/`: `SUMMARY.md` (read first), `repo-map.md` (PageRank-ranked files and symbols), `inventory.json`, `files.json`, `module-edges.json`, `hotspots.json`, `coupling.json` (file pairs that change together; `imports: false` marks hidden coupling), `cochange-pairs.json` (raw counts of files changed together, `shared` ≥ 2), `ownership.json`, `commits.json`, `clusters.json`, `head.txt`, `graph.json` (TypeScript: every top-level declaration and which declarations it references, as a value or only as a type) and, for Effect code, `units.json` (services, the layers that provide and require them, how layers compose, external platform services such as `SqlClient`, and entry points: main, routes, workers, background processes). Add project-specific entry calls in `atlas.json` as `"units": {"entryCalls": [{"call": "runWorker", "kind": "worker"}]}`. It also regenerates `content/model/components.generated.c4`: folder components from atlas.json `model.containers` and `model.components`, and with `"model": {"componentsFrom": "units"}`, the units inside them (a component per service with its providing layers, entry points, `yield*` requirement edges, and external systems from required platform services; see `atlas brief model`). Code with no framework adapter keeps folder components in either mode.
- `atlas check` is the gate. It extracts every claim, verifies each citation against the commit in `facts/head.txt`, validates the model, matches audit rows, evaluates the architecture rules in `content/rules.md`, and exits 1 on any problem. Fix every problem it prints.
- `atlas rules [--try "<rule>"]` evaluates the rules in `content/rules.md`, or one draft rule such as `--try "forbid: path:src/domain/** -> external:SqlClient"`, and prints every violation with `file:line` evidence. A violation fails `check` unless its rule lists it as `except: <from> -> <to>: <reason>`; the site's Invariants page shows each rule, pass or fail, with its evidence.
- `atlas build` runs check, then renders `build/site/`. Serve that directory with any static server.
- `atlas status` shows which parts exist. `atlas brief <stage>` prints the brief for one stage with this atlas's paths filled in.
- `atlas query <question>` answers structural questions from the facts, each with `file:line` evidence: `path <a> <b>`, `who-provides <service>`, `uses <thing>`, `blast <thing>`, `why <a> <b>`, `cycles`, `entries`, `map --focus "<task text>"`. A thing is a declaration name, a file path, a module or an external service. Add `--json` to parse the answer. Use it instead of reading import lists by hand, and before citing any "A calls B" or "X depends on Y" claim. `matrix [--level module|component|unit]` prints the modules (or model components, or Effect services) in layer order with their cycles and the upward dependencies that break the layering. A thing can also be named as a group: `module:<m>`, `file:<f>`, `component:<container.id>`, `unit:<service id>`.
- The site answers the same questions in the browser: `explore.html` (pick a thing, pick a question) and `matrix.html` (a layered dependency matrix; click a cell for the edges behind it). Pages can pin one answer with `![caption](query:who-provides?thing=Outbox)`; `atlas check` fails when a pinned answer stops resolving or comes back empty.
- `atlas reflexion [--level container|component] [--class divergence|absence|convergence] [--evidence N] [--json]` compares the declared architecture (hand-owned relations in `content/model/*.c4`) with the dependencies in the code (imports, declaration references, Effect services), mapped to containers and components by the `model` rules: each pair is a convergence, a divergence or an absence, with `file:line` evidence. `atlas check` runs it and reports divergences and absences as warnings; set `"reflexion": {"strict": true}` in `atlas.json` to make them problems, and bind elements outside the code (external systems, stores) to the packages or Effect services that reach them with `"reflexion": {"bind": [{"element": "paymentsApi", "imports": ["^stripe$"]}]}`. A pair whose only evidence is one type-only file import is weak: it satisfies a declaration but does not warn as a divergence (`"weak": "warn"` changes that).
- `atlas flow <entry> [--to <thing>] [--via a,b] [--then e2,e3]` writes a walkthrough skeleton to `work/flows/<id>.json` from `facts/calls.json` (TypeScript/JavaScript and Python): steps in run order with checked `path`, `lines` and `expect`, and `boundary` marks where tracing cannot follow (a queue table between workers, a library callback, runtime dispatch, a handoff). The walkthrough brief starts from it.
- `atlas diff [<base>..<head>] [--id ID] [--json]` describes a code change from the code at both commits, without needing `analyze` first: touched components and the dependencies the change adds or removes (with the import lines), declarations added, edited and removed, the blast radius up to entry points, new cycles, rules newly broken, new undeclared dependencies, files changed without their usual co-change partners, and atlas claims whose lines it edits. It writes `facts/changes/<id>.json` and one self-contained page, `build/changes/<id>.html`; `atlas build` adds the page to the site. When someone asks what a change or pull request does, run it and show the page before reading the diff yourself.
- `atlas refresh [rev] [--relink]` sorts every claim into unchanged, moved, stale or gone at `rev` (default: the target's HEAD). `--relink` rewrites citations that only moved.

## Citations, the one format everything shares

- Code: `⟦path/from/repo/root#L10-L24⟧` (or `#L10` for one line), placed right after the sentence, bullet or table cell it supports. Several citations in a row support the same claim.
- History: `commit:<sha>`, at least 7 hex characters.
- Links between pages: `[[slug]]`, where the slug is the path under `content/pages/` without `.md`, such as `[[wiki/billing]]`.
- `UNVERIFIED:` at the start of a sentence marks a claim the writer could not check. It is counted and shown, so use it instead of guessing.
- Facts from `facts/` (graph, co-change, hotspots) are written as plain text such as "(facts: coupling)", never as ⟦⟧ citations, because they are not repository files.

## Pipeline

The atlas is for people, and people read pictures faster than prose: every stage produces diagrams first and text only to caption them. Run the stages in this order. Each stage's brief (`atlas brief <stage>`) is complete enough to hand to a subagent as its whole prompt; run independent work in parallel subagents where the stage says so, and run `atlas check` after each stage before starting the next.

1. **Setup**: `atlas init`, then `atlas analyze`. Read `facts/SUMMARY.md` and `facts/repo-map.md` yourself before briefing anyone.
2. **Calibrate** (`brief calibrate`, you or one subagent): writes `work/plan.md` with the reader, the questions the atlas must answer, the 2–3 flows to walk through, and the container/component rules. Copy the rules into `atlas.json` under `model`, then run `atlas analyze` again so the generated components follow them. Skip the wiki page plan unless the wiki stage below was asked for.
3. **Architecture**, three subagents in parallel: **Model** (`brief model`): hand-owned `content/model/system.c4`, `deployment.c4` and `views.c4` on top of the generated components, including one LikeC4 `dynamic` view per planned flow; every element and relation needs `metadata { source '…' evidence '…' }`. **Rules** (`brief rules`): 8–15 architecture invariants in `content/rules.md`, kept only if the graph confirms them or their violations are recorded as known exceptions. Then **Reflexion** (`brief reflexion`, after the model): declares the intended relations the docs state and sorts each divergence and absence into drift or a model gap.
4. **Flows and guide**, in parallel: **Walkthroughs** (`brief walkthrough`, one subagent per flow): `content/walkthroughs/<id>.json`, each started from `atlas flow` output where call facts exist. **Guide** (`brief guide`, one subagent): `content/pages/guide.md`, short enough to read in ten minutes and built around at least 3 diagrams: checked `content/views/<name>.json` flow and sequence diagrams (every edge cites its line) or inline LikeC4 views. `atlas check` enforces the diagram minimum and fails a `model:` embed that names no view.
5. **Verify** (`brief verifier`, one subagent, never a writer): a sample of about 50 claims from the guide, the walkthroughs and the diagram edges, audited into `content/audits/<name>.jsonl`. Fix each claim audited wrong, then mark the row `"fixed": true`; a fixed row whose claim text changed no longer needs to match a claim.
6. **Build and show**: `atlas build`, serve `build/site/`, and look at the home page (the containers and flow views drawn inline), the guide with a citation popover, and one walkthrough in a browser.

Only when asked:

- **Wiki** (`brief mapper`, one subagent per page or small group, in waves following the dependency order the plan gives): `content/pages/wiki/`. A grounded wiki is good orientation but takes most of a full run's time and is read, not seen; the experiments below found it did not help an agent find the files a change touches.
- **Agent files** (`brief agent-files`) and the evals (`brief eval-agent-files`, `brief eval-localization`).
- **Code changes**: `atlas diff <base>..<head> --id <id>` needs no stage at all; run it whenever someone asks what a change or pull request does. To narrate it for a reviewer, give one subagent `brief change` with the id: it writes `content/changes/<id>.json` (the intent, 1–5 chapters in reading order, and callouts), `atlas check` verifies every citation at the change's head commit, and the next `atlas diff` or `atlas build` puts the text on the page.
- **Refresh** when the target moves: `atlas refresh --relink`, then send each stale claim's page back to its writer with the stale list, and re-audit what changed.

For a first look in under half an hour, run `brief quick` instead of stages 2–5, and say in the result that it is unverified.

## What the experiments behind this pipeline showed

These are the failure patterns the briefs are written against; keep them in mind when you review a subagent's output.

- Diagrams fail more often than prose. In a one-shot overview, 4 of 30 diagram edges were misleading against 1 of 31 prose claims, usually an edge drawn to the service that seems responsible instead of the code that makes the call. Model edges therefore come from the import graph or cite the call site.
- Omissions are the bigger risk than errors. Check the page plan against every module in `facts/SUMMARY.md`.
- Writers copy doc comments as if they were code, and a stale comment becomes a wrong claim. Briefs say to cite the code, not the comment.
- A table row that lists several symbols tends to cite only some of them. Each backticked symbol in a row needs its own citation or a range that covers it.
- An independent verifier finds wrong claims that pass the writer's own check: 8 of 91 claims in a first-draft guide, and 2 of 60 sampled claims in a wiki written with citations from the start. Always audit before showing the result as verified.
- A grounded wiki made an agent name the right file first more often, but it did not find more of the files a real change touched. Present the wiki as orientation, not as a change plan.
- A minimal, hand-checked AGENTS.md mainly saved effort on "run the repo's checks" tasks. Keep agent files short and limited to facts an agent cannot discover from the code.
- Line-pinned claims go stale fast in an active repository (18% after one day in one case), so the refresh step that separates moved from changed lines matters more than the first write.
