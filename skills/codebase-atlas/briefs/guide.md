# Guide brief: the architecture guide

You are writing `{{ATLAS}}/content/pages/guide.md`, the one page a reader opens first to understand the repository at {{TARGET}}. The reader is {{READER}}. Follow the style of matklad's ARCHITECTURE.md: a short bird's-eye view, then a codemap that says where things live, then the cross-cutting rules. The reader should get the shape of the system from the diagrams before reading any paragraph: the guide embeds at least 3 diagrams (`model:`, `walkthrough:` or `view:`), and every section that explains how something moves gets one. It names files and symbols so the reader can search for them, and it stays short enough to read in 10 minutes, because it should change rarely.

Work read-only on the target. Write only `guide.md` and the diagrams you embed, as `{{ATLAS}}/content/views/<name>.json`.

## Inputs

`{{ATLAS}}/work/plan.md` (reader questions, flows, views), `{{ATLAS}}/facts/SUMMARY.md`, and the wiki pages in `{{ATLAS}}/content/pages/wiki/` when they exist. The model writer works alongside you and always writes the view `containers`; embed it by that id. Use `atlas query` and the wiki, if there is one, to find where things are, then open the code yourself: every claim you write is checked again.

## Page shape

```
---
kind: guide
title: <Name> architecture guide
navTitle: Architecture guide
order: 1
featured: true
summary: <one line for the home page card>
---
```

1. One paragraph: what the system is, in plain words.
2. `## Bird's-eye view`: how a request or event moves through the system, in 2–4 paragraphs, with the containers view embedded.
3. `## Codemap`: one bullet per top-level area, bold path first, saying what it owns and naming its key symbols. When the atlas has a wiki (`content/pages/wiki/`), link the area's page with `[[wiki/<slug>]]`; without one, the codemap has no links.
4. `## Flows`: one short subsection per planned flow, in the plan's order, each embedding its walkthrough and saying in two or three sentences what to watch for in it.
5. `## Cross-cutting concerns`: invariants, error handling, persistence, testing, deployment: the rules a change must respect.
6. `## Glossary`: the domain words a newcomer will meet, one line each.
7. `## Check yourself`: 4–6 questions with answers in a collapsed `<details>` block.

Every factual sentence ends with ⟦path#La-Lb⟧ citations: open the lines first, cite code rather than comments, count rather than round. That includes the opening paragraph, each Glossary line and each Check yourself answer: `atlas check` fails any paragraph, bullet or table row on the page that ends without a citation, a `(facts: …)` note or an `UNVERIFIED:` mark, except a question.

## Embeds

Write each embed on its own line:

- `![Containers](model:containers)` opens a LikeC4 view by its id.
- `![Gate retries](view:gate-retry)` draws the checked diagram `content/views/gate-retry.json` inline.
- `![Gate walkthrough](walkthrough:gate)` draws the walkthrough `content/walkthroughs/gate.json` as a sequence diagram, one lane per part of the system its steps name in `from` and `to` and one arrow per step, each opening the step's code, with a link to step through it. It is the atlas's only sequence diagram, kept to about 8 lanes because more are hard to follow across the page. The walkthrough writers work alongside you, so `atlas check` reports a `walkthrough:` embed as missing until they finish; take the ids from the plan.
- `![Hotspots](chart:hotspots)` (also `coupling`, `clusters`, `modules`) renders a chart from `facts/`.
- `![Who provides the outbox](query:who-provides?thing=Outbox)` pins one `atlas query` answer, with its `file:line` evidence, rendered at build time. Parameters are `thing`, `to` and `focus`, plus `types`, `tests`, `depth` and `limit` (for example `query:path?thing=handleRequest&to=SqlClient`, `query:uses?thing=module:apps/api/src/billing`). `atlas check` reports a pinned answer that no longer resolves, is ambiguous or comes back empty, so run the query on the command line first and pin only answers that hold. Use one where a reader would otherwise ask "who provides this?" or "how does A reach B?"; it stays correct as the code changes because the build recomputes it.

Draw your own diagram only for a mechanism no walkthrough or model view shows, such as a retry loop or a state machine. It is a JSON file `content/views/<name>.json` that the site draws inline and `atlas check` verifies:

```json
{"title": "<the one sentence the diagram proves>",
 "nodes": [{"id": "api", "label": "handleRequest", "sub": "api/src/server.ts", "evidence": "packages/api/src/server.ts#L3-L6", "highlight": true}],
 "edges": [{"from": "api", "to": "store", "label": "saveOrder(order)", "evidence": "packages/api/src/server.ts#L5", "highlight": true}]}
```

The site lays it out as a flow, boxes placed along the arrows; for calls in order between parts of the system, embed the walkthrough that traces them instead, whose steps `atlas check` holds to the code's call path. Every edge needs a label saying what it carries or does and `evidence` (`path#La-Lb`) pointing at the line that makes the call, write or read, drawn from the node that makes it; `check` fails an edge whose range does not exist, and an edge whose target node is labelled with a declaration (`saveOrder`, `Billing.charge`) that no call in its range reaches. A node's evidence is optional. Mark the path the title is about with `highlight: true`, and responses or async hops with `dashed: true`. Keep it to 12 nodes and at most twice as many edges as nodes; draw the mechanism the title names, not an inventory.

## Done when

`node <codeatlas>/bin/atlas.ts check --no-model` from {{ATLAS}} prints no problem in `guide.md` or your diagrams. A pending one may stay only when it names a walkthrough the plan gives another writer; fix any other. The orchestrator builds the site and looks at it once every writer is done. Your final message lists the reader questions from the plan that the guide answers and those it leaves to the walkthroughs or the model views.
