# Structural questions

`atlas query` answers structural questions about the target from `facts/`, for people and with `--json` for agents. The site asks the same questions with the same code on its Explore and Dependency matrix pages and in `query:` embeds on content pages.

## Sub-features

- `query-uses` lists the direct users of a declaration, file or module.
- `query-blast` lists what can break if a thing changes, grouped by module.
- `query-path` and `query-why` show how one thing reaches another and every direct edge between them; `--to` is the same as the second argument. An entry point's label, with or without its kind, names it when no declaration, file or module does; after that a component's name (`api.src`, or its last part), then any name `atlas flow` takes, such as `Service.member`, answered at the declaration that holds it. A path that isn't there names the `atlas flow` command that traces runtime hops.
- `query-entries`, `query-cycles` and `query-map` list entry points, import cycles and the files that matter for some words.
- `query-who-provides` lists the layers that provide an Effect service, and refuses anything else.
- `query-matrix` prints the dependency matrix by module, component or, with Effect units, service.
- `query-json` prints the same answers as JSON, equal to what the site computes.
- `site-explore` asks every question in the browser, with suggestions and citation chips.
- `site-matrix` draws the matrix, with a level switch and a sheet of the edges behind a cell.
- `site-query-embed` pins one answer in a content page with an `Open in Explore` link.

## How to get to it (user POV)

- `atlas query <question> [args…] [--thing …] [--to …] [--focus …] [--types] [--tests] [--depth n] [--limit n] [--level module|component|unit] [--json]`.
- `explore.html` and `matrix.html` on the built site, from the navigation's Architecture group or the Home cards.
- `![caption](query:<question>?thing=…&to=…)` in a content page.

## Driving it with the atlas CLI and agent-browser

Preconditions:

- The README's baseline atlas, built and served as `site.md` says.

- **Uses.** Run `$A query uses saveOrder`. It prints `1 direct users of saveOrder:` and `handleRequest  packages/api/src/server.ts:3  uses  (packages/api/src/server.ts:5)`.
- **Blast.** Run `$A query blast packages/store/src/db.ts`. It prints `… can affect 2 declarations in 2 files …`, then `packages/store/src: 1  (direct: saveOrder)` and `packages/api/src: 1`.
- **Path both ways.** Run `$A query path handleRequest saveOrder --json` and `$A query path handleRequest --to saveOrder --json`. Both exit 0 and `diff` finds no difference. `$A query path saveOrder handleRequest` exits 0 with `No path from saveOrder to handleRequest …`, ending in `` trace it with `atlas flow saveOrder --to handleRequest`. ``
- **Why.** Run `$A query why handleRequest saveOrder`. It prints `handleRequest → saveOrder: 1 declaration-level edges` and `handleRequest uses saveOrder  (packages/api/src/server.ts:5)`. `$A query why handleRequest db` has no direct edge, so it prints `no direct edge; the shortest path is 2 steps:` and the chain through `saveOrder` to `db`.
- **Entries, cycles, map.** `$A query entries` prints `No entry points found; …`; `$A query cycles` prints `0 module cycles, 0 file cycles …`; `$A query map orders` ranks `packages/store/src/orders.ts` first; `$A query map` with no words exits 1 with `atlas: name a word …`.
- **Who provides.** `$A query who-provides saveOrder` exits 1, saying `saveOrder` is not an Effect service or external.
- **Matrix.** Run `$A query matrix`. It prints `1 packages/store/src`, `2 packages/api/src` and `0 upward dependencies …`. `$A query matrix --level component --json` has row keys `store.src` and `api.src`, the values of `facts/model-map.json`. `--level unit` exits 1 and names the available levels, `module, component`.
- **Explore.** Open `explore.html`. Fill the `About` combobox (`#qx-thing`) with `saveOrder` and click the option `saveOrder function packages/store/src/orders.ts:3`. The URL becomes `?q=uses&thing=packages%2Fstore%2Fsrc%2Forders.ts%23saveOrder`, `#qx-answer h2` reads `Who uses saveOrder?`, the answer lists `handleRequest` with chips `server.ts:3` and `server.ts:5`, and the CLI line reads `atlas query uses packages/store/src/orders.ts#saveOrder`. The `Who provides saveOrder?` radio is disabled. Reload; the answer stays.
- **Matrix page.** Open `matrix.html`. The rows are labeled `store` and `api`. Click `td[data-i="1"][data-j="0"]`; an `aside.dsm-sheet` titled `packages/api/src → packages/store/src` lists `handleRequest uses saveOrder` with its chip, and `Close` removes it. Click the `Components` radio in the `Level` radiogroup; the URL becomes `?level=component`.
- **Embed.** On `orders.html`, the `Who calls saveOrder` figure lists `handleRequest` and reads `atlas query uses saveOrder`. `Open in Explore` opens `explore.html?q=uses&thing=saveOrder` with the same answer.

## Gotchas

- The fixture has no Effect, so `who-provides` can only be driven to its refusal; its answer needs a repository with Effect services.
- Explore keeps its state in the query string, not the hash. Picking a suggestion puts the declaration's full id in the URL and the CLI line; arriving by link keeps the bare name.
- The browser answers come from `data/explore.json` built at `atlas build`, so rebuild after `analyze` before comparing them with the CLI.
