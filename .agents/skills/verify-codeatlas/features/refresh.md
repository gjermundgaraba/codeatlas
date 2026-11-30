# Drift after new commits

`atlas refresh [<rev>]` compares the commit the atlas was checked at with a newer one and sorts every claim with a line citation into unchanged, only moved, stale or citing a deleted file. With `--relink` it moves citations whose lines only moved. The site shows the stale counts on each page, on Home and on All claims.

## Sub-features

- `refresh-report` prints the counts and each stale claim with its evidence, and writes `build/refresh.json`.
- `refresh-relink` rewrites, in `content/pages/` and `content/rules.md`, citations whose block moved to one unique new place, and leaves ambiguous ones alone.
- `site-stale` shows `N stale at <rev>` on content pages and Home, and a `stale` marker on All claims, after a refresh.

## How to get to it (user POV)

- `atlas refresh [<rev>] [--relink]` from the atlas, default `HEAD` of the target.
- The built site after `atlas build`.

## Driving it with the atlas CLI and agent-browser

Preconditions:

- A new baseline atlas, with the line `saveOrder stores the order and returns its id. ⟦packages/store/src/orders.ts#L3-L6⟧` appended to `content/pages/orders.md` as claim `orders#2`, and `$A check` passing.

- **Nothing changed.** Run `$A refresh`. It prints `refresh <8 hex> -> <same>: 0 files changed; 5 claims unchanged, 0 only moved, 0 stale, 0 cite deleted files`.
- **Stale.** In `$REPO`, insert `import "./db.js";` as line 1 of `packages/store/src/orders.ts`, change `return order.id;` to `return order.id + "";`, and commit. `$A refresh` prints `1 files changed; 4 claims unchanged, 0 only moved, 1 stale, 0 cite deleted files` and `stale orders#2: … [packages/store/src/orders.ts#L3-L6]`; `build/refresh.json` lists `orders#2`.
- **Site.** Now `$A build`. `orders.html` and Home read `1 stale at <8 hex>`, and `claims.html` marks the `orders#2` row `stale`.
- **Only moved.** Run `git -C "$REPO" reset -q --hard HEAD~1`, insert only the import line, commit, and run `$A refresh --relink`. It prints `1 only moved (1 citations relinked)`, and the page now cites `orders.ts#L4-L7`. `$A analyze && $A check` prints `no problems`.

## Gotchas

- `refresh` reads `build/claims.jsonl`, so run `check` before it on a fresh atlas.
- `check` reads the target at the analyzed commit, where a relinked range may still fit but cite other lines; `analyze` before judging relinked citations.
- `--relink` writes into `content/pages/` and `content/rules.md`, and only the citation; citations in views, walkthroughs and the model are never relinked.
- Each `refresh` overwrites `build/refresh.json` and the site shows whatever it holds, so build right after the refresh you want to see.
- Use a new fixture for each recipe that commits to `$REPO`; the baseline assumes one commit.
