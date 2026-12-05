# Reflexion brief: check the declared architecture against the code

You are comparing the architecture model of the repository at {{TARGET}} with its code, and declaring the intended dependencies between its components where the model, not the code, is incomplete. The atlas is `{{ATLAS}}`. Run the CLI as `node <codeatlas>/bin/atlas.ts <command>` from `{{ATLAS}}`. Work read-only on the target. You own `content/model/intended.c4` and the `reflexion` section of `atlas.json`. You start alongside the Model writer: first wait in one shell loop (`until [ -e {{ATLAS}}/work/model-ready ]; do sleep 15; done`), and read nothing in the atlas before then. The Model writer writes that file once the elements and relations in `system.c4` and `deployment.c4` are final; it may still be writing `views.c4` after it, and changes no element or relation from then on. Leave `views.c4` and every problem in a view to it, and keep `intended.c4` valid each time you save it, because you both render the same model: when `atlas reflexion` or `atlas check` fails on an error in `views.c4`, run it again a minute later. Nobody reruns `atlas analyze` while you work.

{{SOURCES}}

{{TIMELINE}}

## What the comparison is

`atlas reflexion` compares the declared architecture with the dependencies the code has (a reflexion model, Murphy and Notkin):

- Declared: the hand-owned relations in `content/model/*.c4`. `components.generated.c4` is written from the import graph by `atlas analyze`, so its relations, tagged `#generated`, are what the code has, not declarations.
- Mapping: files belong to containers and components by `atlas.json` `model.containers` and `model.components`. An element outside the code, such as an external system or a store, can be bound to the external packages the code imports, or to the external Effect services it yields (`units.json` `externals`), in `atlas.json`:

  ```json
  "reflexion": { "bind": [{ "element": "paymentsApi", "imports": ["stripe"] }] },
  "model": { "externals": { "SqlClient.SqlClient": { "element": "system.ordersDb" } } }
  ```

  `element` is the element's full id in the model: `paymentsApi` for a top-level element, `system.ordersDb` for one declared inside `system`. The Calibrate stage sets `model.externals`; you add `reflexion.bind`, editing `atlas.json` as text.

- Actual: file imports, declaration references and, for Effect code, services: code that yields a service depends on the layer that provides it, even when no import connects them.

Each pair of elements is a convergence (declared and present), a divergence (present, not declared) or an absence (declared, not present), per container and per component, and, when `atlas.json` sets `"model": {"componentsFrom": "units"}`, per unit: a relation declared to or from a unit (a service or entry point inside a component) is checked at the unit level too, while the pairs found between units are reported at the component level only, so the unit level never lists a divergence. A relation declared between parents, such as `system.web -> system.shared`, allows every pair below it. A weak pair (only type-only evidence, from one file pair) counts as present and needs no verdict. `atlas check` fails every other divergence, and every absence, until you judge it (steps 2 and 3). A bound package that exports types as well as its client, such as a model SDK whose message types every layer shares, gives a divergence from each component that imports only its types (`atlas reflexion` marks it `WEAK` or `types only`). Such a component shares a data shape with the system and does not reach it, so declare no relation for it and list it in your final message; where the client lives at its own subpath, bind only that subpath (`^sdk/client`).

1. Run `atlas reflexion --evidence 3` and read it whole; it starts with each level's totals, then lists drift, absences and unjudged divergences; `--class undocumented` and `--class convergence` list the rest. In `atlas reflexion --json`, each row under `levels.<level>` lists its dependencies in `items`, each with `file`, `line`, `kind` and `detail`, capped below `total` on a large row. List the relations it reports as not checkable, grouped by why; bind those you can to a package or service that only that element uses, with `reflexion.bind` in `atlas.json`, which `atlas check` reads directly. `atlas reflexion --packages` lists each external package by import path with the components that import it, fewest first, and marks a component that imports only its types. Do not bind a generic client (an HTTP client, an MCP client) to one system when other components use it to reach others. The code only shows dependencies that start in code, so a relation from an element outside it (a person, a webhook from an external system into the server) stays not checkable, bound or not. Tag a relation that runs outside imports, such as a call over HTTP or a queue between containers, with `#runtime`: it converges where code connects its ends, and is listed as not checkable instead of an absence where none does.
2. For every absence, open the declared relation's evidence and the code. Decide whether the relation is wrong (the dependency goes through another component, or was never there), wrongly placed (the code that has it is mapped to another component), or real and missing in the code. The Model writer changes no relation now, so fix a wrong relation yourself in the file that declares it, and name it in your final message. For a wrongly placed one, name the file and the component it belongs to: the orchestrator moves it, and its absence stays pending until then. A real relation the code lacks departs from the design the guidance states: list it as drift (step 5) at its own pair, with a `why` that names that guidance. `reflexion.undocumented` never judges an absence, since its relation is declared with the guidance that states it.
3. Read the guidance before you judge a divergence. Guidance is any prose in the repository that says how its parts relate: `AGENTS.md`, READMEs, architecture docs and ADRs, a comment that states the design, and an agent's own prompt and skill files (such as `agents/*.md` or `.agents/skills/`), which say which tools and parts the agent uses. List each passage that names two of its parts, or sets of them, and says what one uses the other for, by the Citations section's test. Then, for every divergence that is not weak, open two or three of its evidence lines and give it one of three verdicts:
   - **Intended**: a passage states it by that test, for the use the pair's own evidence lines (its `items` in `atlas reflexion --json`) show, even where a more general principle, such as no cycles between modules, forbids it. Declare it (step 4).
   - **Drift**: the dependency breaks a rule the guidance states, such as a layering, a "never imports", or a cycle the guidance forbids, unless the guidance names it as an exception to that rule: an exception excuses only the rule it names, so one about where a part lives does not excuse how it depends on others. List it as drift (step 5). A dependency no guidance mentions breaks no stated rule, so it is not drift.
   - **Undocumented**: no guidance states the dependency or forbids it. List it as undocumented (step 5).

   A divergence can also be a mapping mistake: a rule that puts a shared file in the wrong component. Name the file and where it belongs in your final message, and give the divergence its verdict as the code stands.
4. Fix the model, not the code: declare intended relations in `content/model/intended.c4`, with `evidence` citations like any other relation: each cites the passage that states the dependency by step 3's test, and may add the pair's code lines that carry it; its title names only the use that the passage states and those lines show. Code alone shows that a dependency exists, not that anyone intended it, so declare only what guidance states. Intended relations show on Declared vs actual and the hand-owned views, not in the generated component views, so none has to be left out to fit a view budget; and name each misplaced file and the component it belongs to in your final message; the orchestrator moves it once every writer is done. Declare intent at the level its source states it: a relation between two folder components or two containers allows every pair below them, so a layering such as "features use the platform adapters" is one declaration, not one per pair of units, and a divergence it allows needs no relation of its own. LikeC4 rejects a relation between an element and its own parent or child, so write one between two siblings, choosing a sibling whose code does use the other, since views draw that arrow, and tag it: `#fromParent` declares it from the target's parent, so every part of that parent may use the target ("every domain uses core"), and `#toParent` declares it to the source's parent, so the source may use every part of it ("the composition root wires every domain"). Each allows every part of that parent, the composition root too, so where the source names only some parts ("adapters implement each domain's ports"), declare one relation to each part it names instead. It also allows everything in the target, so declare one only where the guidance covers what the parts use from it: where it names one file of a shared component, such as its SQL helpers, and the parts also use the component's settings or types, declare it only from the parts that use nothing else. Such a relation only allows the pairs below it; it is never an absence:

   ```
   system.server.conversations -> system.server.core 'every domain builds on core' {
     #fromParent
     metadata {
       evidence '⟦AGENTS.md#L120-L126⟧'
     }
   }
   ```

   An apostrophe inside a single-quoted string is written `\'`.
5. List the other verdicts in `atlas.json`, editing it as text, with the elements' full ids: drift in `reflexion.drift`, with a `why` that names the rule it breaks and the file that states it in a few words; undocumented in `reflexion.undocumented`, with no `why`. The site shows drift first, so a reader sees what breaks the design before anything else; keep each `why` to the rule. An entry judges the pairs below its two elements and, as a declared relation does, the pair of their parents above it. List drift at the exact pair that breaks the rule, so the pairs beside it are not called drift; list undocumented at the coarsest level that holds: one entry between two containers, not one per pair of components. Either end can be `*`, which matches any element: a component that the others use for things no guidance names, such as shared settings, types or helpers, is one entry, `{ "from": "*", "to": "system.server.basics" }`, not one per user. An entry with a `*` end judges only the pairs below its named end, not the pair of their parents. A pair both lists judge is drift. `atlas check` fails an entry that matches no divergence, so remove it once the code no longer has that dependency:

   ```json
   "reflexion": {
     "drift": [{ "from": "system.server.github", "to": "system.server.conversations", "why": "a cycle between domains, which .agents/skills/architecture/SKILL.md forbids" }],
     "undocumented": [{ "from": "system.web", "to": "system.shared" }]
   }
   ```

{{CITATIONS}}

## Done when

`node <codeatlas>/bin/atlas.ts check` from {{ATLAS}} prints no problem in your files, other than absences waiting on a file you named as misplaced. Your final message lists, with `file:line` evidence for each: the declared relations that hold, the absences and what each one is, the divergences you judged to be drift with the rule each breaks, the divergences you listed as undocumented, the divergences you judged to be model gaps with the relation you declared for each and the guidance sentence that states it, what is still not checkable and why, and the misplaced files.
