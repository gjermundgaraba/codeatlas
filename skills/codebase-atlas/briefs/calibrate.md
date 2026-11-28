# Calibrate brief: decide what the atlas must answer

You are planning an atlas of the repository at {{TARGET}}. The atlas lives at {{ATLAS}}, and its reader is {{READER}}. Your plan decides what every later writer covers, so a module you leave out will be missing from the whole atlas; omissions were the largest weakness of every unplanned overview we measured.

Work read-only on the target. Write only `{{ATLAS}}/work/plan.md` and the `model` section of `{{ATLAS}}/atlas.json`.

## Read first

- `{{ATLAS}}/facts/SUMMARY.md`: modules, their sizes, entry points, hotspots, hidden coupling, clusters that cut across folders.
- `{{ATLAS}}/facts/repo-map.md`: the most central files and their symbols.
- The target's README, AGENTS.md or CLAUDE.md, CI workflow files and deploy files listed in `facts/inventory.json`. Open the entry points and skim the composition root.

## Write work/plan.md with these sections

1. **Reader and questions.** 8–12 questions the reader must be able to answer after using the atlas, such as "where does a webhook become a database row?" or "what must I run before handing off a change?". Take them from what the code makes hard: hidden coupling, hotspots, non-obvious entry points, rules in AGENTS.md.
2. **Containers and components.** The deployable units (from Dockerfiles, deploy configs, package manifests) and, inside each, 5–15 components that a person would name. Name each with a lowerCamel id, a title, a technology and one sentence. Base boundaries on folders first; use `facts/clusters.json` only to notice where co-change disagrees with folders, and say how you resolved each disagreement.
3. **Wiki page plan.** One slug per page (8–20 pages for a mid-size repository), each with the files or folders it covers and the pages it depends on. Order them in waves: a page comes after every page it depends on. Every module in SUMMARY.md must belong to a page; list any you exclude on purpose and why.
4. **Flows.** The 2–3 end-to-end flows worth a walkthrough: each crosses at least three components and is something the reader will debug or change. For each, give an id, the trigger, where it ends, and the entry file.
5. **Views.** The diagrams the guide needs, usually a context view, a containers view and one sequence view per flow.
6. **Out of scope.** Generated code, vendored code, leftovers.

## Update atlas.json

Write the containers and components as rules, then run `node <codeatlas>/bin/atlas.mjs analyze` from {{ATLAS}} and read the `files match no model.components rule` line it prints; adjust the rules until only files you accept as unplaced remain. The rule format:

```json
"model": {
  "containers": [{ "id": "server", "title": "Server", "technology": "Node", "paths": ["apps/server/"] }],
  "components": [{ "container": "server", "id": "intake", "title": "Durable intake", "technology": "SQLite", "description": "One sentence.", "paths": ["apps/server/src/inbox/", "apps/server/src/webhook-signature\\.ts$"] }]
}
```

`paths` entries are regular expressions matched against repo-relative paths; the first matching component wins, so put narrow rules before broad ones.

Your final message lists the page slugs in wave order, the flows, the number of unplaced files, and any question you could not tie to code.
