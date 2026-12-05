# Calibrate brief: decide what the atlas must answer

You are planning an atlas of the repository at {{TARGET}}. The atlas lives at {{ATLAS}}, and its reader is {{READER}}. Your plan decides what every later writer covers, so a module you leave out will be missing from the whole atlas; omissions were the largest weakness of every unplanned overview we measured.

Work read-only on the target. Write only `{{ATLAS}}/work/plan.md`, the `model` section of `{{ATLAS}}/atlas.json`, and the store and external elements `model.externals` names in `{{ATLAS}}/content/model/system.c4`.

{{SOURCES}}

{{TIMELINE}}

## Read first

- `{{ATLAS}}/facts/SUMMARY.md`: modules, their sizes, entry points, hotspots, hidden coupling, clusters that cut across folders.
- `{{ATLAS}}/facts/repo-map.md`: the most central files and their symbols.
- The target's README, AGENTS.md or CLAUDE.md, CI workflow files and deploy files listed in `facts/inventory.json`. Open the entry points and skim the composition root.

## Write work/plan.md with these sections

1. **Reader and questions.** 8–12 questions the reader must be able to answer after using the atlas, such as "where does a webhook become a database row?" or "what must I run before handing off a change?". Take them from what the code makes hard: hidden coupling, hotspots, non-obvious entry points, rules in AGENTS.md.
2. **Containers and components.** The deployable units (from Dockerfiles, deploy configs, package manifests) and, inside each, 5–15 components that a person would name. Name each with a lowerCamel id, a title, a technology and one sentence about what the component is for, not which files or tasks it holds, so the sentence stays true when a file moves to another component later (deployment belongs in the model's deployment view). Base boundaries on folders first; use `facts/clusters.json` only to notice where co-change disagrees with folders, and say how you resolved each disagreement.
3. **Wiki page plan**, only when a wiki was asked for. One slug per page (8–20 pages for a mid-size repository), each with the files or folders it covers and the pages it depends on. Order them in waves: a page comes after every page it depends on. Every module in SUMMARY.md must belong to a page; list any you exclude on purpose and why.
4. **Flows.** 2 end-to-end flows to walk through; the home page draws both, and one writer walks both through while the other stages run, so a third would hold up the whole run. Each crosses at least three components and is something the reader will debug or change. The first is the most important flow. The second is the most important flow that runs mostly through components the first does not touch: two flows that share their middle (the same intake, worker and delivery entered from two sides) show the reader one path twice and leave another part of the system undrawn. For each, give an id, the trigger, where it ends, the components it crosses, and its entry exactly as `atlas query entries` prints it.
5. **Views.** The model views the guide needs, usually a context view and a containers view; each flow is drawn from its walkthrough.
6. **Out of scope.** Generated code, vendored code, leftovers.

## Update atlas.json

Write the containers and components as rules, then run `node <codeatlas>/bin/atlas.ts analyze` from {{ATLAS}} and read the unplaced-files line it prints; adjust the rules until only files you accept as unplaced remain. Then run `node <codeatlas>/bin/atlas.ts query matrix --level component` and look at each cycle and upward dependency: when one file alone makes it, because the file sits in the wrong component (a composition file that wires every layer, or a shared helper such as settings or a worker loop kept next to the entry point), put its path in the rule of the component it belongs to (adding a rule for a folder component that has none) and run `analyze` again. These rules are final once you hand off: the later stages read `facts/` while they work, so nothing reruns `analyze` until they finish. The rule format:

```json
"model": {
  "containers": [{ "id": "server", "title": "Server", "technology": "Node", "description": "One sentence.", "paths": ["apps/server/"] }],
  "components": [{ "container": "server", "id": "intake", "title": "Durable intake", "technology": "SQLite", "description": "One sentence.", "paths": ["apps/server/src/inbox/", "apps/server/src/webhook-signature.ts"] }]
}
```

`paths` entries in both are globs matched against every tracked repo-relative path, not only source: an entry without `*` holds that file or folder (`apps/server/`), `*` stays within one folder (`*` alone is the files at the root, `apps/server/*` the files directly in it) and `**` crosses folders (`**/Dockerfile`). The first matching component wins, so put narrow rules before broad ones.

If `facts/units.json` exists (a framework adapter, such as Effect, found services, layers and entry points), also decide whether components should come from those units. Add `"componentsFrom": "units"` to `model` when the code declares its parts as services: each service then becomes a component with the layers that provide it and the helpers only they use, nested inside the folder component it lives in, and its edges come from what each provider requires instead of from imports. Keep the folder rules either way; they become the grouping level, and code without units keeps its import edges. Map each external platform service the units require (`units.json` `externals`) onto a hand-owned element (`element`, a `system.<id>` such as a database, which you add to `content/model/system.c4` with `metadata { evidence '⟦<the file that yields the service>#La-Lb⟧' }` so the model validates; the Model stage refines it), name the external element it generates (`title`), or drop services that are not one system (`false`): context services, and a generic transport such as `HttpClient` that reaches several systems, which the Model stage then declares one by one. Write them with `externals` in `model`:

```json
"model": { "componentsFrom": "units", "externals": { "SqlClient.SqlClient": { "element": "system.appDb" }, "Metrics.Registry": false } }
```

Say in the plan which mode you chose and why.

Your final message lists the flows, the wiki page slugs in wave order when you planned a wiki, the number of unplaced files, and any question you could not tie to code.
