# The content gate

`atlas check` is the one judge of an atlas's content: it verifies every citation, diagram, walkthrough snippet, model evidence, rule and audit row against the analyzed commit, writes `build/claims.jsonl`, and exits 1 on any problem.

## Sub-features

- `check-pass` prints `no problems` and exits 0 on valid content.
- `check-citation` rejects a citation whose range is outside the cited file.
- `check-embed` rejects an embed that names no view, chart, eval, agent file, model view or walkthrough.
- `check-shape` rejects a walkthrough, diagram, change or eval file with a wrong type or an unknown key, naming the file and the field's path.
- `check-diagram` checks diagram edges like citations, including that an edge's line calls the node it points at.
- `check-audit` rejects a claim audited `wrong` until its row is marked fixed, and an unfixed row that matches no claim; other verdicts are only counted.
- `check-unverified` counts `UNVERIFIED:` markers.
- `check-warnings` folds reflexion warnings into one count line, and lists them instead with `--warnings`.
- `check-no-model` skips the LikeC4 model and its checks with `--no-model`.

## How to get to it (user POV)

- `atlas check [--warnings] [--no-model]` from the atlas.
- `atlas build`, which runs the same check first.

## Driving it with the atlas CLI and agent-browser

Preconditions:

- The README's baseline atlas; its `check` printed `no problems`.

- **Pass.** Run `$A check; echo $?`. The first line is `check @ <8 hex>: 4 claims across 2 pages/walkthroughs; model 6 items`: `orders#1`, the diagram's node `api` and edge 1, and the starter model's `system` element, from the page and the diagram. Then `reflexion: 1 divergence (container), 1 divergence (component); …`, `no problems` and `0`. `build/claims.jsonl` holds the row `"id":"orders#1"`.
- **Reflexion warnings.** Run `$A check --warnings`. It prints `warning: reflexion divergence (container): system.api -> system.store is not declared; 2 dependencies, e.g. packages/api/src/server.ts:5 handleRequest uses saveOrder` and the component one, and no `reflexion:` count line.
- **Bad citation.** Append `It returns the id. ⟦packages/api/src/server.ts#L50⟧` to `content/pages/orders.md` and run `$A check; echo $?`. It prints `orders:10: packages/api/src/server.ts#L50-L50 range outside 1-7` and `1`. Remove the line.
- **Bad embed.** Append `![Chart](chart:hotspotz)` to the page and run `$A check`. It prints `orders:10: chart:hotspotz is not a chart; use hotspots, coupling, clusters, modules`. Remove the line.
- **Unknown key.** In `content/views/order.json`, rename the edge's `label` key to `lable` and run `$A check --no-model`. It prints `view/order: Expected no excess property (edges.0.lable)`. Restore the file.
- **Diagram edge.** In `content/views/order.json`, change node `store`'s label to `db` and run `$A check --no-model`. It prints `view/order edge 1 api -> store: packages/api/src/server.ts#L5-L5 calls saveOrder, not db; …`. Restore the label.
- **Audit wrong, then fixed.** Read the `orders#1` row's `id`, `key` and `claim` from `build/claims.jsonl` and write `content/audits/v1.jsonl` with one row `{"id","key","text","verdict":"wrong","note":"it is an array"}`. `$A check` prints `orders#1: audited wrong and not marked fixed: it is an array` and exits 1. Add `"fixed":true`; `$A check` prints `audits: 1 wrong` and `no problems`. Delete the file.
- **UNVERIFIED.** Append `UNVERIFIED: orders are never deleted.` to the page. `$A check` prints `UNVERIFIED markers: 1` and still `no problems`. Remove the line.

## Gotchas

- `check` reads the target at the commit in `facts/head.txt`, the one `analyze` last saw, not the target's current `HEAD`.
- `check` signals problems through its exit code; read it, not only the last line.
- `--no-model` also skips model evidence, `model:` embeds and reflexion, so run without it for a change to those.
- Claim ids are `<slug>#<n>` in the order `citationGroups` finds them; audit rows match by `key`, then text, then id.
- Leftover views, walkthroughs or pages from an earlier recipe change the claim and source counts.
