# The content gate

`atlas check` is the one judge of an atlas's content: it verifies every citation, diagram, walkthrough snippet, model evidence, rule and audit row against the analyzed commit, writes `build/claims.jsonl`, and exits 1 on any problem.

## Sub-features

- `check-pass` prints a line per file with its claims, problems and pending count, each diagram's and model view's size against its budget, then `no problems`, and exits 0 on valid content.
- `check-sentence` gives each claim the citations of every claim in its sentence, so a claim split mid-sentence keeps its evidence; ids stay as they were.
- `check-pending` lists a reference to content not written yet (an embed's file, a model view, a `[[link]]`) as pending, apart from the other problems, under a heading that says they wait on content not written yet or judgements, and still exits 1.
- `check-citation` rejects a citation whose range is outside the cited file.
- `check-uncited` rejects a paragraph, bullet or table row on a page that is not `kind: note` when it ends without a citation, `(facts: …)` or `UNVERIFIED:`, unless it asks a question; a wrapped paragraph or bullet is judged on its end, a line or bullet ending in `:` right before an embed introduces it, and HTML blocks are skipped.
- `check-embed` rejects an embed that names no view, chart, eval, agent file, model view or walkthrough.
- `check-shape` rejects a walkthrough, diagram, change or eval file with a wrong type or an unknown key, naming the file and the field's path.
- `check-diagram` checks diagram edges like citations, including that an edge's line calls the node it points at, and makes the diagram's title a claim, `view/<id>#title`, cited by every line the diagram cites.
- `check-model` checks model evidence, each problem led by the `.c4` file and line it comes from: every item, deployment relations included, cites tracked lines, a hand relation's cited lines must reach code in its target (every range counts, by its calls and the declarations it names), only an element inside the cited file's component owns that code, so an external or store is never judged as a target, a view stays within 12 drawn elements, not counting parent boxes, and a `view … of` names no nested element that shares its name with a top-level element, because LikeC4 resolves the bare name inside the scope.
- `check-audit` rejects an audit row that lacks a field or has an extra one, naming the file, the line and the field: rows in `content/audits/fixes.jsonl` are fix rows `{"key", "fixed": true}`, and rows in every other audit file are verdict rows with `id`, `key`, `text`, `verdict`, `note`, `by` and an optional `supersedes`. It rejects a claim audited `wrong` until a fix row names its `key`, and an unfixed row that matches no claim, or a fix row that matches no audit row. It counts every row that matches a current claim, so a fixed row whose claim changed or was deleted no longer counts, and the site shows the same counts.
- `check-unverified` counts `UNVERIFIED:` markers.
- `check-todo` lists every `TODO:` in page prose and in model titles and descriptions, by place, without failing.
- `check-reflexion` fails a reflexion divergence that is not weak until the model declares it or `atlas.json` judges it under `reflexion.drift` or `reflexion.undocumented`, fails an absence until `reflexion.drift` lists it, fails an entry that matches nothing it can judge, and counts each class on one `reflexion:` line.
- `check-no-model` skips the LikeC4 model and its checks with `--no-model` and says what it skipped, naming each `model:` embed; it accepts model audit rows without matching them, and says the full check matches them.

## How to get to it (user POV)

- `atlas check [--no-model]` from the atlas.
- `atlas build`, which runs the same check first.

## Driving it with the atlas CLI and agent-browser

Preconditions:

- The README's baseline atlas; its `check` printed `no problems`.

- **Pass.** Run `$A check; echo $?`. It prints `6 claims`, then `orders: 1 claim; no problems`, `view/order: 3 claims; 2 nodes and 1 edge, at most 12 nodes and 2 edges per node, 4 for 2 nodes; no problems` and `model: 2 claims; no problems` (`orders#1`, the diagram's node `api`, edge 1 and title, the starter model's `system` element and the fixture's `content/model/intended.c4` relation `system.api -> system.store`), and a size line for each model view, `TODO markers: 1 (system.c4:26: model element system)` for the starter description, no `reflexion:` line, and ends `no problems` and `0`. With a `content/rules.md` holding one cited line, `check --no-model` prints `rules.md: 1 claim; no problems`. `build/claims.jsonl` holds `orders#1`.
- **Reflexion.** Delete `content/model/intended.c4` and run `$A check; echo $?`. It prints `reflexion: container: 1 divergence; component: 1 divergence`, then a `reflexion divergence` problem each for `system.api -> system.store` and `system.api.src -> system.store.src` that says to declare it or list it in `reflexion.drift` or `reflexion.undocumented`, and `1`. Set `"reflexion": {"undocumented": [{"from": "system.api", "to": "system.store"}]}` in `atlas.json`: the count line reads `container: 1 undocumented; component: 1 undocumented` and `no problems`. Add `"drift": [{"from": "system.api.src", "to": "system.store.src", "why": "the API should queue orders"}, {"from": "system.store", "to": "system.api", "why": "stale"}]`: the count line reads `1 drift` at both levels, the one problem is `atlas.json reflexion.drift: system.store -> system.api matches no divergence`. Drop that entry: `no problems`, and `$A reflexion` tags both rows `[drift: the API should queue orders]`. Restore the file and remove the setting.
- **Bad citation.** Append `It returns the id. ⟦packages/api/src/server.ts#L50⟧` to `content/pages/orders.md` and run `$A check; echo $?`. The problem names `orders:10`, the citation and `range outside`, and the exit code is `1`. Remove the line.
- **Uncited line.** Append `It has 91 revisions and no tests.` and `Each order is saved once (facts: hotspots).` as two paragraphs and run `$A check --no-model; echo $?`. The problem names `orders:11`, says `ends without a citation: "It has 91 revisions and no tests."`, says nothing about the facts line, and the exit code is `1`. Remove the lines.
- **No model.** Run `$A check --no-model`. It prints `model: not checked (--no-model): model evidence, reflexion and 1 model: embeds (orders:7 model:containers); model audit rows pass unmatched until the full \`atlas check\` matches them to model claims`. An audit row for `model/element/system` in `content/audits/v1.jsonl` adds no problem; delete the file.
- **Bad embed.** Append `![Chart](chart:hotspotz)` to the page and run `$A check`. The problem names `orders:10` and says `chart:hotspotz is not a chart`. Remove the line.
- **Pending.** Append `- The flow:`, a blank line and `![Flow](walkthrough:later)` to the page and run `$A check --no-model; echo $?`. The bullet passes, `orders: 1 claim; no problems; 1 pending`, the `1 pending` heading lists `walkthrough:later has no content/walkthroughs/later.json`, and the exit code is `1`. Remove the lines.
- **Unknown key.** In `content/views/order.json`, rename the edge's `label` key to `lable` and run `$A check --no-model`. The problem names `view/order` and the field `(edges.0.lable)`. Restore the file.
- **Kind.** Add `"kind":"sequence"` to `content/views/order.json` and run `$A check --no-model`. The problem names `view/order` and says `drop kind: every view is drawn as a flow; write a sequence as a walkthrough in content/walkthroughs/ and embed it with walkthrough:<id> (kind)`. Restore the file.
- **Diagram edge.** In `content/views/order.json`, change node `store`'s label to `db` and run `$A check --no-model`. The problem names `view/order edge 1 api -> store` and says the line calls or names `saveOrder`, not `db`. Pointed back at `saveOrder`, the edge also passes when it cites `saveOrder`'s own lines, `packages/store/src/orders.ts#L3-L6`, which name `db`. Restore the label and the citation.
- **Model evidence.** Write `content/model/made-up.c4` with `extend system.store.src { orders = component 'Order array' }` citing `⟦packages/store/src/db.ts#L1⟧`, a `ledger = external 'Ledger'` citing the same line, and relations `system.api.src -> system.store.src.orders` and `system.api.src -> ledger`, each citing `⟦packages/api/src/server.ts#L5⟧`. `$A check` says `made-up.c4:<line>: model relation system.api.src -> system.store.src.orders: its evidence calls or names saveOrder, not code in system.store.src.orders` and says nothing about `ledger`. Citing `⟦packages/api/src/server.ts#L1⟧`, the line that imports `saveOrder`, gets the same problem, since an import names what it imports. Delete the file.
- **Scoped name.** Write `content/model/scoped.c4` with a top-level `store = external 'App store'` citing `⟦README.md#L1⟧` and `view shop of system { include store }`. `$A check` says `model view shop: system.store shares its name with the top-level store, and a view of system resolves a bare \`store\` to system.store`. As `view shop { include system.store, store }` it says nothing about `shop`. Delete the file.
- **Audit wrong, then fixed.** Read the `orders#1` row's `id`, `key` and `claim` from `build/claims.jsonl` and write `content/audits/v1.jsonl` with one row `{"id","key","text","verdict":"wrong","note":"it is an array","by":"v1"}`. Adding `"fixed":true` to that row makes `$A check` fail with `v1.jsonl:1: Expected no excess property (fixed)`; take it out again. `$A check` exits 1 with `orders#1: audited wrong: it is an array; fix the claim, then append {"key": "<the key>", "fixed": true} to content/audits/fixes.jsonl`. Append `{"key":"<the key>","fixed":true}` to `content/audits/fixes.jsonl`; `$A check` counts `audits: 1 audited (1 wrong; 1 fixed)` and prints `no problems`. Delete both files.
- **UNVERIFIED.** Append `UNVERIFIED: orders are never deleted.` to the page. `$A check` prints `UNVERIFIED markers: 1` and still `no problems`. Remove the line.

## Gotchas

- `check` reads the target at the commit in `facts/head.txt`, the one `analyze` last saw, not the target's current `HEAD`.
- `--no-model` also skips model evidence, `model:` embeds and reflexion, so run without it for a change to those.
- `check` loads the model through LikeC4's JS API; a `.c4` that does not validate fails with one `file.c4:line: message` problem per error.
- An audit row matches its claim by `key` only, and the latest row for a key replaces earlier ones.
