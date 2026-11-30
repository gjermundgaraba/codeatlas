# Model brief: the architecture model in LikeC4

You are writing the hand-owned part of the architecture model of the repository at {{TARGET}}. The model lives in `{{ATLAS}}/content/model/`. `components.generated.c4` there is written by `atlas analyze` from the import graph and the rules in `atlas.json`; do not edit it. When `atlas.json` sets `"model": {"componentsFrom": "units"}`, each generated folder component also holds the framework units in it: one component per service (tag `#unit`) and one per file of entry points (`#entry`, with `#route`, `#handler`, `#http`, `#worker`, `#process`, `#main`, `#background`, or `#wiring` for composite layers). Their edges are `yield*` requirements, composition edges are tagged `#wiring`, import edges that no requirement explains are tagged `#imports`, and required platform services such as `SqlClient` are generated as external elements tagged `#unit` unless `model.externals` in `atlas.json` maps them onto one of yours. When Calibrate dropped a generic transport such as `HttpClient` because it reaches several systems, open the request each unit that yields it makes (`atlas query uses HttpClient`), declare the system it reaches (GitHub, a payments API) in `system.c4`, and draw the edge from that unit to it. The containers come from `model.containers` in `atlas.json` and are generated too: the Calibrate stage wrote them, and to put a hand-owned element inside one, write `extend system.<container> { … }`. You own `system.c4` (specification, people, external systems, the `system`, stores and containers that hold no code, such as a database, and the edges that cross a container boundary), `deployment.c4` and `views.c4`. `atlas analyze` writes a starter `system.c4`; keep what is right in it. Write `views.c4` yourself.

Do not change the `model` section of `atlas.json` or rerun `atlas analyze`: the other writers read `facts/` while you work. The Reflexion writer declares the intended relations between components in `content/model/intended.c4` alongside you; leave that file to it. When one file sits in the wrong component, so that it alone makes an edge or a cycle between two components that the design does not have, name the file and where it belongs in your final message.

Work read-only on the target. Read `{{ATLAS}}/work/plan.md`, `{{ATLAS}}/facts/SUMMARY.md` and `{{ATLAS}}/facts/module-edges.json` first.

## Evidence on every item

Every element, relation and deployment node cites the lines that back it (code, config or docs, such as the README lines that name its users), with the same ⟦path#La-Lb⟧ citations pages use, paths relative to the target's root:

```
metadata {
  evidence 'proxies /api to the server ⟦deploy/nginx.conf#L46-L48⟧'
}
```

- Prose around the citations is optional; the site links each element and arrow in the views to the lines it cites.
- An element cites what it is: its main code, its config, or the lines that name an external system (its client, its base URL). A relation cites the line that makes the call, the import, the query or the config entry, and those lines must reach the target: the files `facts/model-map.json` assigns to it or the lines it cites.
- What you cannot cite stays out of the model.
- Write an apostrophe inside a single-quoted string as `\'`, and a deployment view as `deployment view <id> { … }`, not `view`.

## Draw edges where the call is

The most common error in generated diagrams is an edge to the service that seems responsible instead of the code that makes the call: a worker drawn calling the conversation service when it only writes a queue that another worker reads. For every edge between containers or external systems, open the call site and draw the edge from the element that holds it. When a queue or table sits between two parts, model the store and draw both edges through it.

## Views

`atlas analyze` generates the component views into `components.generated.c4`, at most 5 components each; don't redefine their ids. They draw only the relations `atlas analyze` generates (tagged `#generated`), so a relation you declare shows on your own views and on Declared vs actual, never in them, and they title each edge between two folders with what it carries. Where several differently titled relations nested in two drawn elements meet and no single relation joins the two, LikeC4 labels the edge `[...]`, which tells a reader nothing; `atlas check` fails every such edge and quotes the titles it merges, so give the edge one title in the view that says what they carry, as in `include system.server -> system.contracts with { title 'shared IDs and API schemas' }`, rather than declaring a relation only to label a picture. The Reflexion writer declares relations into your stores alongside you, so in the deployment view give every edge from a node to a store one title now, before they merge into it. Replace the starter's `description 'TODO: …'` on `system`; `atlas check` lists every `TODO:` it finds. Write at least a context view and a containers view with the id `containers`; the home page draws `containers` inline. Do not draw the planned flows: each walkthrough is drawn as a sequence diagram over the components its steps run in, from code the walkthrough writer checks, so a `dynamic` view would trace the same flow a second time. A view wider than the page scrolls sideways rather than shrinking, so choose its elements by its question, never to fit a width, and keep edge titles to a few words: they set most of its width. In units mode, add views of the units themselves: `include system.<container>.<area>.**` for the areas a question is about, with `exclude * -> * where tag is #wiring` and `exclude * -> * where tag is #imports`, so each edge is a requirement. `atlas check` fails a view over 12 elements or with more relations than twice its elements, not counting the parent boxes LikeC4 draws around included elements, because denser views cross their own edges and are unreadable on the page: split a container into two or three views, exclude `#weak` relations, leave hubs and shared utility components (logging, config, errors) out of views where every component reaches them, and leave the whole picture to the dependency matrix. Views are drawn inline on the pages that embed them, so make each view answer one question. Give each a title and a one-sentence description. Leave edges backed by a single import out of component views when they clutter them; they stay in the model.

## Done when

`node <codeatlas>/bin/atlas.ts check` from {{ATLAS}} prints no `model` problems: every item cites tracked lines in range, and no hand relation's cited lines call only code outside its target. Your final message lists the views, the number of elements and relations, and the misplaced files.
