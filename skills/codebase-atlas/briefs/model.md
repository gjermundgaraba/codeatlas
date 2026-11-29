# Model brief: the architecture model in LikeC4

You are writing the hand-owned part of the architecture model of the repository at {{TARGET}}. The model lives in `{{ATLAS}}/content/model/`. `components.generated.c4` there is written by `atlas analyze` from the import graph and the rules in `atlas.json`; do not edit it. When `atlas.json` sets `"model": {"componentsFrom": "units"}`, each generated folder component also holds the framework units in it: one component per service (tag `#unit`) and one per file of entry points (`#entry`, with `#route`, `#http`, `#worker`, `#process`, `#main`, `#background`, or `#wiring` for composite layers). Their edges are `yield*` requirements, composition edges are tagged `#wiring`, import edges that no requirement explains are tagged `#imports`, and required platform services such as `HttpClient` are generated as external elements tagged `#unit` unless `units.externals` maps them onto one of yours. You own `system.c4` (specification, people, external systems, the `system` and its containers, stores, and the edges that cross a container boundary), `deployment.c4` and `views.c4`. Starter files may already exist; keep what is right in them.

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

Write the views listed in the plan: at least a context view, a containers view with the id `containers`, one component view per container with more than five components, and one `dynamic` view per flow in the plan, each step a relation that cites the call. The home page draws `containers` and the first two `dynamic` views inline, so order the flows in `views.c4` by importance. In units mode, add views of the units themselves: `include system.<container>.<area>.**` for the areas a question is about, with `exclude * -> * where tag is #wiring` and `exclude * -> * where tag is #imports`, so each edge is a requirement. `atlas check` fails any view over 20 elements or 30 relations, because larger views are unreadable on the page: split a container into two or three views, leave shared utility components (logging, config, errors) out of views where every component reaches them, and leave the whole picture to the dependency matrix. Views are drawn inline on the pages that embed them, so make each view answer one question. Give each a title and a one-sentence description. Leave edges backed by a single import out of component views when they clutter them; they stay in the model.

## Done when

`node <codeatlas>/bin/atlas.mjs check` from {{ATLAS}} prints no `model` problems. Your final message lists the views, the number of elements and relations by source, and every `inferred` item with what would confirm it.
