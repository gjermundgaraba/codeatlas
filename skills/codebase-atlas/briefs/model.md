# Model brief: the architecture model in LikeC4

You are writing the hand-owned part of the architecture model of the repository at {{TARGET}}. The model lives in `{{ATLAS}}/content/model/`. `components.generated.c4` there is written by `atlas analyze` from the import graph and the rules in `atlas.json`; do not edit it. When `atlas.json` sets `"model": {"componentsFrom": "units"}`, each generated folder component also holds the framework units in it: one component per service (tag `#unit`) and one per file of entry points (`#entry`, with `#route`, `#handler`, `#http`, `#worker`, `#process`, `#main`, `#background`, or `#wiring` for composite layers). Their edges are `yield*` requirements, composition edges are tagged `#wiring`, import edges that no requirement explains are tagged `#imports`, and required platform services such as `HttpClient` are generated as external elements tagged `#unit` unless `model.externals` in `atlas.json` maps them onto one of yours. The containers come from `model.containers` in `atlas.json` and are generated too: the Calibrate stage wrote them, and to put a hand-owned element inside one, write `extend system.<container> { … }`. You own `system.c4` (specification, people, external systems, the `system`, stores and containers that hold no code, such as a database, and the edges that cross a container boundary), `deployment.c4` and `views.c4`. `atlas analyze` writes a starter `system.c4`; keep what is right in it. Write `views.c4` yourself.

You also check the declared model against the code and declare the intended relations ("Declared vs actual" below). Do not change the `model` section of `atlas.json` or rerun `atlas analyze`: the Rules, Walkthrough and Guide writers read `facts/` while you work. When one file sits in the wrong component, so that it alone makes an edge or a cycle between two components that the design does not have, sort it as drift and name the file and where it belongs in your final message.

Work read-only on the target. Read `{{ATLAS}}/work/plan.md`, `{{ATLAS}}/facts/SUMMARY.md` and `{{ATLAS}}/facts/module-edges.json` first.

## Evidence on every item

Every element, relation and deployment node carries:

```
metadata {
  source 'config'
  evidence 'deploy/nginx.conf:46-48 proxies /api to the server'
}
```

- `source` is one of `config` (Dockerfile, deploy file, CI, proxy config), `static` (an import, a call site, a grep result), `runtime` (a test or a run you performed), `docs` (README, AGENTS.md) or `inferred`.
- `evidence` names repo-relative paths, with `:line` or `:a-b` where a line proves it. `atlas check` verifies that every path exists and every line is inside its file.
- An edge you cannot point at is `source 'inferred'`, carries the tag `#inferred` (or uses the `inferred` relationship kind if the specification defines it), and its evidence says what would confirm it.

## Draw edges where the call is

The most common error in generated diagrams is an edge to the service that seems responsible instead of the code that makes the call: a worker drawn calling the conversation service when it only writes a queue that another worker reads. For every edge between containers or external systems, open the call site and draw the edge from the element that holds it. When a queue or table sits between two parts, model the store and draw both edges through it.

## Views

`atlas analyze` generates the component views into `components.generated.c4`, each small enough to read at page width; don't redefine their ids. They draw only the relations `atlas analyze` generates (tagged `#generated`), so a relation you declare shows on your own views and on Declared vs actual, never in them, and they title each edge between two folders with what it carries. Where several differently titled relations nested in two drawn elements meet and no single relation joins the two, LikeC4 labels the edge `[...]`, which tells a reader nothing; `atlas check` fails every such edge and quotes the titles it merges, so give the edge one title in the view that says what they carry, as in `include system.server -> system.contracts with { title 'shared IDs and API schemas' }`, rather than declaring a relation only to label a picture. Write at least a context view and a containers view with the id `containers`; the home page draws `containers` inline. Do not draw the planned flows: each walkthrough is drawn as a sequence diagram over the components its steps run in, from code the walkthrough writer checks, so a `dynamic` view would trace the same flow a second time. Pages draw every view shrunk to fit the column, so a view stays readable only while no row holds more than about four elements. In units mode, add views of the units themselves: `include system.<container>.<area>.**` for the areas a question is about, with `exclude * -> * where tag is #wiring` and `exclude * -> * where tag is #imports`, so each edge is a requirement. `atlas check` fails a view over 12 elements or with more relations than twice its elements, because denser views cross their own edges and are unreadable on the page: split a container into two or three views, exclude `#weak` relations, leave hubs and shared utility components (logging, config, errors) out of views where every component reaches them, and leave the whole picture to the dependency matrix. Views are drawn inline on the pages that embed them, so make each view answer one question. Give each a title and a one-sentence description. Leave edges backed by a single import out of component views when they clutter them; they stay in the model.

## Declared vs actual

Once your views pass, check the model against the code and fix the model where it, not the code, is wrong.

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

1. Run `atlas reflexion --evidence 3` and read it whole. `atlas reflexion --json` has every item with `file`, `line`, `kind` and `detail`. List the relations it reports as not checkable; bind those you can to a package or service that only that element uses, with `reflexion.bind` in `atlas.json`, which `atlas check` reads directly. Do not bind a generic client (an HTTP client, an MCP client) to one system when other components use it to reach others.
2. For every absence, open the declared relation's evidence and the code. Decide whether the relation is wrong (the dependency goes through another component, or was never there), wrongly placed (the code that has it is mapped to another component), or real and missing in the code.
3. For every divergence that is not weak, open two or three of its evidence lines. Decide whether it is drift (the code reaches somewhere the design says it should not: a feature importing the app shell, a domain reaching into another domain's storage, a dependency cycle between components) or a gap in the declared model (an intended dependency nobody declared, or a mapping rule that puts a shared file in the wrong component).
4. Fix the model, not the code: declare intended relations in a hand-owned file such as `content/model/intended.c4`, with `source` and `evidence` like any other relation (cite the doc or the code that states the intent); they show on Declared vs actual and the hand-owned views, not in the generated component views, so none has to be left out to fit a view budget; and sort a misplaced file as drift. Never declare a relation only because the code has it: a declaration is a statement of intent, and the evidence must say whose. Declare intent at the level its source states it: a relation between two folder components or two containers allows every pair below them, so a layering such as "features use the platform adapters" is one declaration, not one per pair of units, and a divergence it allows needs no relation of its own.

## Done when

`node <codeatlas>/bin/atlas.ts check` from {{ATLAS}} prints no `model` problems. Your final message lists the views, the number of elements and relations by source, and every `inferred` item with what would confirm it; then, with `file:line` evidence for each, the declared relations that hold, the absences and what each one is, the divergences you judged to be drift, the divergences you judged to be model gaps with the change you made for each, what is still not checkable and why, and the misplaced files.
