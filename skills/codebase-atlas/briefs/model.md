# Model brief: the architecture model in LikeC4

You are writing the hand-owned part of the architecture model of the repository at {{TARGET}}. The model lives in `{{ATLAS}}/content/model/`. `components.generated.c4` there is written by `atlas analyze` from the import graph and the rules in `atlas.json`; do not edit it. When `atlas.json` sets `"model": {"componentsFrom": "units"}`, each generated folder component also holds the framework units in it: one component per service (tag `#unit`) and one per file of entry points (`#entry`, with `#route`, `#handler`, `#http`, `#worker`, `#process`, `#main`, `#background`, or `#wiring` for composite layers). Their edges are `yield*` requirements, composition edges are tagged `#wiring`, import edges that no requirement explains are tagged `#imports`, and required platform services such as `HttpClient` are generated as external elements tagged `#unit` unless `model.externals` in `atlas.json` maps them onto one of yours. The containers come from `model.containers` in `atlas.json` and are generated too: to change a container's title, technology or description, edit it there and run `node <codeatlas>/bin/atlas.ts analyze` again, and to put a hand-owned element inside one, write `extend system.<container> { … }`. You own `system.c4` (specification, people, external systems, the `system`, stores and containers that hold no code, such as a database, and the edges that cross a container boundary), `deployment.c4` and `views.c4`. `atlas analyze` writes a starter `system.c4`; keep what is right in it. Write `views.c4` yourself.

When one file sits in the wrong component, so that it alone makes an edge or a cycle between two components that the design does not have (a helper the conversations code uses, placed with the child agents), move it in `atlas.json`: add its path to the `paths` of the `model.components` rule of the component it belongs to (when that component comes from its folder and has no rule, add one with the component's id, container and title), move that rule above the one that catches the file now if it comes later (the first matching rule wins), and run `atlas analyze` again. Never add a second rule with the same id, and never edit `components.generated.c4`. List each file you moved in your final message.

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

`atlas analyze` generates the component views into `components.generated.c4`, sized to the budget below; don't redefine their ids. They draw only the relations `atlas analyze` generates (tagged `#generated`), so a relation you declare shows on your own views and on Declared vs actual, never in them, and they title each edge between two folders with what it carries. Where several differently titled relations nested in two drawn elements meet and no single relation joins the two, LikeC4 labels the edge `[...]`, which tells a reader nothing; `atlas check` fails every such edge and quotes the titles it merges, so give the edge one title in the view that says what they carry, as in `include system.server -> system.contracts with { title 'shared IDs and API schemas' }`, rather than declaring a relation only to label a picture. Write the views listed in the plan: at least a context view, a containers view with the id `containers`, and one `dynamic` view per flow in the plan, each step a relation that cites the call, with `autoLayout TopBottom` (LikeC4 lays dynamic views out left to right, which turns a flow into a wide strip on the page). Pages draw every view shrunk to fit the column, so a view stays readable only while no row holds more than about four elements: when a step fans out to more targets, or a flow needs more, split it into two views. A step back up to where the flow started, such as the reply posted to the system that sent the request, is drawn as a long edge across the whole view, so end the flow at the element that sends it and name where it goes in that step's title. A hop that only passes the request along, such as a proxy, goes into the title of the step through it, not into the view. The home page draws `containers` and the first two `dynamic` views inline, so order the flows in `views.c4` by importance. In units mode, add views of the units themselves: `include system.<container>.<area>.**` for the areas a question is about, with `exclude * -> * where tag is #wiring` and `exclude * -> * where tag is #imports`, so each edge is a requirement. `atlas check` fails a view over 12 elements or with more relations than twice its elements (a `dynamic` view: 20 elements and 30 steps), because denser views cross their own edges and are unreadable on the page: split a container into two or three views, exclude `#weak` relations, leave hubs and shared utility components (logging, config, errors) out of views where every component reaches them, and leave the whole picture to the dependency matrix. Views are drawn inline on the pages that embed them, so make each view answer one question. Give each a title and a one-sentence description. Leave edges backed by a single import out of component views when they clutter them; they stay in the model.

## Done when

`node <codeatlas>/bin/atlas.ts check` from {{ATLAS}} prints no `model` problems. Your final message lists the views, the number of elements and relations by source, and every `inferred` item with what would confirm it.
