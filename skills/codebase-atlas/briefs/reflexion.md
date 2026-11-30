# Reflexion brief: check the declared architecture against the code

You are reviewing how the architecture model of the repository at {{TARGET}} matches its code, and fixing the model where it, not the code, is wrong. The atlas is `{{ATLAS}}`. Run the CLI as `node <codeatlas>/bin/atlas.ts <command>` from `{{ATLAS}}`. Work read-only on the target.

## What the comparison is

`atlas reflexion` compares the declared architecture with the dependencies the code has (a reflexion model, Murphy and Notkin):

- Declared: the hand-owned relations in `content/model/*.c4`. `components.generated.c4` is written from the import graph by `atlas analyze`, so its relations, tagged `#generated`, are what the code has, not declarations.
- Mapping: files belong to containers and components by `atlas.json` `model.containers` and `model.components`. An element outside the code, such as an external system or a store, can be bound to the external packages the code imports, or to the external Effect services it yields (`units.json` `externals`), in `atlas.json`:

  ```json
  "reflexion": { "bind": [{ "element": "paymentsApi", "imports": ["^stripe$"] }] },
  "model": { "externals": { "SqlClient.SqlClient": { "element": "system.ordersDb" } } }
  ```

  `model.externals` is the same map the generated model draws its edges to these services from, so set each service once there.

- Actual: file imports, declaration references and, for Effect code, services: code that yields a service depends on the layer that provides it, even when no import connects them.

Each pair of elements is a convergence (declared and present), a divergence (present, not declared) or an absence (declared, not present), per component and per container. A relation declared between parents, such as `system.web -> system.shared`, allows every pair below it. A weak pair (only type-only evidence, from one file pair) counts as present but does not warn.

## Steps

1. Run `atlas reflexion --evidence 3` and read it whole. `atlas reflexion --json` has every item with `file`, `line`, `kind` and `detail`. List the relations it reports as not checkable; bind those you can to a package or service that only that element uses. Do not bind a generic client (an HTTP client, an MCP client) to one system when other components use it to reach others.
2. For every absence, open the declared relation's evidence and the code. Decide whether the relation is wrong (the dependency goes through another component, or was never there), wrongly placed (the code that has it is mapped to another component), or real and missing in the code.
3. For every divergence that is not weak, open two or three of its evidence lines. Decide whether it is drift (the code reaches somewhere the design says it should not: a feature importing the app shell, a domain reaching into another domain's storage, a dependency cycle between components) or a gap in the declared model (an intended dependency nobody declared, or a mapping rule that puts a shared file in the wrong component).
4. Fix the model, not the code: declare intended relations in a hand-owned file such as `content/model/intended.c4`, with `source` and `evidence` like any other relation (cite the doc or the code that states the intent); they show on Declared vs actual and the hand-owned views, not in the generated component views, so none has to be left out to fit a view budget; correct `model.components` rules in `atlas.json` and run `atlas analyze` again, including for the misplaced files the Model stage named (put each file's path in the rule of the component it belongs to, adding a rule for a folder component that has none; the first matching rule wins); add bindings. Never declare a relation only because the code has it: a declaration is a statement of intent, and the evidence must say whose.
5. Run `atlas check` until it prints no problems.

## Done when

Your final message lists, with `file:line` evidence for each: the declared relations that hold, the absences and what each one is, the divergences you judged to be drift, and the divergences you judged to be model gaps with the change you made for each. Say what is still not checkable and why.
