# Reflexion brief: check the declared architecture against the code

You are comparing the architecture model of the repository at {{TARGET}} with its code, and declaring the intended dependencies between its components where the model, not the code, is incomplete. The atlas is `{{ATLAS}}`. Run the CLI as `node <codeatlas>/bin/atlas.ts <command>` from `{{ATLAS}}`. Work read-only on the target. You own `content/model/intended.c4` and the `reflexion` section of `atlas.json`. The Model writer has finished `system.c4`, `deployment.c4` and `views.c4`. Nobody reruns `atlas analyze` while you work.

## What the comparison is

`atlas reflexion` compares the declared architecture with the dependencies the code has (a reflexion model, Murphy and Notkin):

- Declared: the hand-owned relations in `content/model/*.c4`. `components.generated.c4` is written from the import graph by `atlas analyze`, so its relations, tagged `#generated`, are what the code has, not declarations.
- Mapping: files belong to containers and components by `atlas.json` `model.containers` and `model.components`. An element outside the code, such as an external system or a store, can be bound to the external packages the code imports, or to the external Effect services it yields (`units.json` `externals`), in `atlas.json`:

  ```json
  "reflexion": { "bind": [{ "element": "paymentsApi", "imports": ["^stripe$"] }] },
  "model": { "externals": { "SqlClient.SqlClient": { "element": "system.ordersDb" } } }
  ```

  `element` is the element's full id in the model: `paymentsApi` for a top-level element, `system.ordersDb` for one declared inside `system`. The Calibrate stage sets `model.externals`; you add `reflexion.bind`, editing `atlas.json` as text.

- Actual: file imports, declaration references and, for Effect code, services: code that yields a service depends on the layer that provides it, even when no import connects them.

Each pair of elements is a convergence (declared and present), a divergence (present, not declared) or an absence (declared, not present), per container and per component, and, when `atlas.json` sets `"model": {"componentsFrom": "units"}`, per unit: a relation declared to or from a unit (a service or entry point inside a component) is checked at the unit level too, while the pairs found between units are reported at the component level only, so the unit level never lists a divergence. A relation declared between parents, such as `system.web -> system.shared`, allows every pair below it. A weak pair (only type-only evidence, from one file pair) counts as present but does not warn. `atlas check` fails every other divergence until you declare it or list it as drift (step 5). A bound package that exports types as well as its client, such as a model SDK whose message types every layer shares, gives a divergence from each component that imports only its types (`atlas reflexion` marks it `WEAK` or `types only`). Such a component shares a data shape with the system and does not reach it, so declare no relation for it and list it in your final message; where the client lives at its own subpath, bind only that subpath (`^sdk/client`).

1. Run `atlas reflexion --evidence 3` and read it whole; it starts with each level's totals, then lists the divergences and absences, and `--class convergence` lists the declared relations that hold. In `atlas reflexion --json`, each row under `levels.<level>` lists its dependencies in `items`, each with `file`, `line`, `kind` and `detail`, capped below `total` on a large row. List the relations it reports as not checkable, grouped by why; bind those you can to a package or service that only that element uses, with `reflexion.bind` in `atlas.json`, which `atlas check` reads directly. `atlas reflexion --packages` lists each external package by import path with the components that import it, fewest first, and marks a component that imports only its types. Do not bind a generic client (an HTTP client, an MCP client) to one system when other components use it to reach others. The code only shows dependencies that start in code, so a relation from an element outside it (a person, a webhook from an external system into the server) stays not checkable, bound or not. Tag a relation that runs outside imports, such as a call over HTTP or a queue between containers, with `#runtime`: it converges where code connects its ends, and is listed as not checkable instead of an absence where none does.
2. For every absence, open the declared relation's evidence and the code. Decide whether the relation is wrong (the dependency goes through another component, or was never there), wrongly placed (the code that has it is mapped to another component), or real and missing in the code. A wrong or wrongly placed relation in the Model writer's files is theirs to fix: name it, and where it belongs, in your final message.
3. For every divergence that is not weak, open two or three of its evidence lines. Decide whether it is drift (the code reaches somewhere the design says it should not: a feature importing the app shell, a domain reaching into another domain's storage, a dependency cycle between components the guidance does not describe) or a gap in the declared model (an intended dependency nobody declared, or a mapping rule that puts a shared file in the wrong component). A dependency the repository's guidance states, such as a sentence in `AGENTS.md` that has one part hand work to another, is intended even where a more general principle, such as no cycles between modules, forbids it; drift is a dependency the guidance does not state, or one it forbids by name.
4. Fix the model, not the code: declare intended relations in `content/model/intended.c4`, with `evidence` citations like any other relation: each cites the sentence in the repository's guidance (`AGENTS.md`, a README, an architecture doc, a comment that states the design) that states the dependency, and may add the code lines that carry it. Code alone shows that a dependency exists, not that anyone intended it, so a divergence no guidance states stays undeclared; list it as drift as step 5 says. Intended relations show on Declared vs actual and the hand-owned views, not in the generated component views, so none has to be left out to fit a view budget; and name each misplaced file and the component it belongs to in your final message; the orchestrator moves it once every writer is done. Declare intent at the level its source states it: a relation between two folder components or two containers allows every pair below them, so a layering such as "features use the platform adapters" is one declaration, not one per pair of units, and a divergence it allows needs no relation of its own. LikeC4 rejects a relation between an element and its own parent or child, so write one between two siblings, choosing a sibling whose code does use the other, since views draw that arrow, and tag it: `#fromParent` declares it from the target's parent, so every part of that parent may use the target ("every domain uses core"), and `#toParent` declares it to the source's parent, so the source may use every part of it ("the composition root wires every domain"). Each allows every part of that parent, the composition root too, so where the source names only some parts ("adapters implement each domain's ports"), declare one relation to each part it names instead. Such a relation only allows the pairs below it; it is never an absence:

   ```
   system.server.conversations -> system.server.core 'every domain builds on core' {
     #fromParent
     metadata {
       evidence '⟦AGENTS.md#L120-L126⟧'
     }
   }
   ```

   An apostrophe inside a single-quoted string is written `\'`.
5. List each divergence you judged drift in `atlas.json`, editing it as text, with the elements' full ids and one sentence on why it is drift that names the guidance it breaks. An entry also covers the pairs below its two elements, as a declared relation does, so list drift between two components in different containers at the containers' level. `atlas check` fails an entry that matches no divergence, so remove it once the code no longer has that dependency:

   ```json
   "reflexion": { "drift": [{ "from": "system.server.github", "to": "system.server.conversations", "why": "closes a cycle with conversations -> github, which .agents/skills/architecture/SKILL.md forbids" }] }
   ```

## Done when

`node <codeatlas>/bin/atlas.ts check` from {{ATLAS}} prints no problem in your files. Your final message lists, with `file:line` evidence for each: the declared relations that hold, the absences and what each one is, the divergences you judged to be drift, the divergences you judged to be model gaps with the relation you declared for each and the guidance sentence that states it, what is still not checkable and why, and the misplaced files.
