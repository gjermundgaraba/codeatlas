# Reflexion brief: check the declared architecture against the code

You are comparing the architecture model of the repository at {{TARGET}} with its code, and declaring the intended dependencies between its components where the model, not the code, is incomplete. The atlas is `{{ATLAS}}`. Run the CLI as `node <codeatlas>/bin/atlas.ts <command>` from `{{ATLAS}}`. Work read-only on the target. You own `content/model/intended.c4` and the `reflexion` section of `atlas.json`. The Model writer edits `system.c4`, `deployment.c4` and `views.c4` alongside you, and nobody reruns `atlas analyze` while you work. When `atlas reflexion` fails on a file you did not write, the Model writer is mid-edit: wait a minute and run it again.

## What the comparison is

`atlas reflexion` compares the declared architecture with the dependencies the code has (a reflexion model, Murphy and Notkin):

- Declared: the hand-owned relations in `content/model/*.c4`. `components.generated.c4` is written from the import graph by `atlas analyze`, so its relations, tagged `#generated`, are what the code has, not declarations.
- Mapping: files belong to containers and components by `atlas.json` `model.containers` and `model.components`. An element outside the code, such as an external system or a store, can be bound to the external packages the code imports, or to the external Effect services it yields (`units.json` `externals`), in `atlas.json`:

  ```json
  "reflexion": { "bind": [{ "element": "paymentsApi", "imports": ["^stripe$"] }] },
  "model": { "externals": { "SqlClient.SqlClient": { "element": "system.ordersDb" } } }
  ```

  The Calibrate stage sets `model.externals`; you add `reflexion.bind`.

- Actual: file imports, declaration references and, for Effect code, services: code that yields a service depends on the layer that provides it, even when no import connects them.

Each pair of elements is a convergence (declared and present), a divergence (present, not declared) or an absence (declared, not present), per component and per container. A relation declared between parents, such as `system.web -> system.shared`, allows every pair below it. A weak pair (only type-only evidence, from one file pair) counts as present but does not warn.

1. Run `atlas reflexion --evidence 3` and read it whole; it lists the divergences and absences, and `--class convergence` lists the declared relations that hold. `atlas reflexion --json` has every item with `file`, `line`, `kind` and `detail`. List the relations it reports as not checkable; bind those you can to a package or service that only that element uses, with `reflexion.bind` in `atlas.json`, which `atlas check` reads directly. Do not bind a generic client (an HTTP client, an MCP client) to one system when other components use it to reach others. Binding checks only the relations into an element: the code shows dependencies into a bound system, never out of it, so a relation from one (a webhook into the server) stays not checkable. Tag a relation that runs outside imports, such as a call over HTTP or a queue between containers, with `#runtime`; reflexion lists it as not checkable instead of an absence.
2. For every absence, open the declared relation's evidence and the code. Decide whether the relation is wrong (the dependency goes through another component, or was never there), wrongly placed (the code that has it is mapped to another component), or real and missing in the code. A wrong relation in the Model writer's files is theirs to fix: name it in your final message.
3. For every divergence that is not weak, open two or three of its evidence lines. Decide whether it is drift (the code reaches somewhere the design says it should not: a feature importing the app shell, a domain reaching into another domain's storage, a dependency cycle between components) or a gap in the declared model (an intended dependency nobody declared, or a mapping rule that puts a shared file in the wrong component).
4. Fix the model, not the code: declare intended relations in `content/model/intended.c4`, with `evidence` citations like any other relation (cite the doc or the code lines that state the intent); they show on Declared vs actual and the hand-owned views, not in the generated component views, so none has to be left out to fit a view budget; and name each misplaced file and the component it belongs to in your final message; the orchestrator moves it once every writer is done. Never declare a relation only because the code has it: a declaration is a statement of intent, and the evidence must say whose. Declare intent at the level its source states it: a relation between two folder components or two containers allows every pair below them, so a layering such as "features use the platform adapters" is one declaration, not one per pair of units, and a divergence it allows needs no relation of its own. LikeC4 rejects a relation from an element to its own child, and an apostrophe inside a single-quoted string is written `\'`.

## Done when

`node <codeatlas>/bin/atlas.ts check` from {{ATLAS}} prints no problem in your files. Your final message lists, with `file:line` evidence for each: the declared relations that hold, the absences and what each one is, the divergences you judged to be drift, the divergences you judged to be model gaps with the relation you declared for each, what is still not checkable and why, and the misplaced files.
