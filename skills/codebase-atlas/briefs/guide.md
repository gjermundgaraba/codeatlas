# Guide brief: the architecture guide

You are writing `{{ATLAS}}/content/pages/guide.md`, the one page a reader opens first to understand the repository at {{TARGET}}. The reader is {{READER}}. Follow the style of matklad's ARCHITECTURE.md: a short bird's-eye view, then a codemap that says where things live, then the cross-cutting rules. It names files and symbols so the reader can search for them, and it stays short enough to read in 15 minutes (1,500–3,000 words), because it should change rarely.

Work read-only on the target. Write only `guide.md` and any views you embed under `{{ATLAS}}/content/views/`.

## Inputs

`{{ATLAS}}/work/plan.md` (reader questions, flows, views), `{{ATLAS}}/facts/SUMMARY.md`, the wiki pages in `{{ATLAS}}/content/pages/wiki/`, and the model views in `{{ATLAS}}/content/model/views.c4`. Use the wiki to find where things are, then open the code yourself: every claim you write is checked again.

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
2. `## Bird's-eye view`: how a request or event moves through the system, in 2–4 paragraphs, with one embedded containers view.
3. `## Codemap`: one bullet per top-level area, bold path first, saying what it owns and naming its key symbols. Link the area's wiki page with `[[wiki/<slug>]]`.
4. `## Flows`: one short subsection per planned flow, each embedding its sequence view and linking its walkthrough.
5. `## Cross-cutting concerns`: invariants, error handling, persistence, testing, deployment: the rules a change must respect.
6. `## Glossary`: the domain words a newcomer will meet, one line each.
7. `## Check yourself`: 4–6 questions with answers in a collapsed `<details>` block.

Every factual sentence ends with ⟦path#La-Lb⟧ citations, as in the mapper brief: open the lines first, cite code rather than comments, count rather than round.

## Embeds

Write each embed on its own line:

- `![Containers](model:containers)` opens a LikeC4 view by its id.
- `![Gate flow](view:seq-gate)` embeds `content/views/seq-gate.html`.
- `![Gate walkthrough](walkthrough:gate)` links a walkthrough.
- `![Hotspots](chart:hotspots)` (also `coupling`, `clusters`, `modules`) renders a chart from `facts/`.
- `![Who provides the outbox](query:who-provides?thing=Outbox)` pins one `atlas query` answer, with its `file:line` evidence, rendered at build time. Parameters are `thing`, `to` and `focus`, plus `types`, `tests`, `depth` and `limit` (for example `query:path?thing=handleRequest&to=SqlClient`, `query:uses?thing=module:apps/api/src/billing`). `atlas check` reports a pinned answer that no longer resolves, is ambiguous or comes back empty, so run the query on the command line first and pin only answers that hold. Use one where a reader would otherwise ask "who provides this?" or "how does A reach B?"; it stays correct as the code changes because the build recomputes it.

A view under `content/views/` is an HTML fragment (no `<html>` or `<head>`) that the site loads in its own iframe, which provides the CSS variables below but not the page's styles. Use the CSS variables `--foreground`, `--muted-foreground`, `--background`, `--muted`, `--border`, `--link`, `--chart-1` … `--chart-5` and `--font-mono` so it follows light and dark mode, and render the drawing from data in a `<script>` block so it resizes. For a sequence view, list the lanes and the steps as data, with each step's evidence as `path:line`, and draw each arrow from the lane that makes the call. Copy an existing view in `content/views/` as a starting point when one exists.

## Done when

`node <codeatlas>/bin/atlas.mjs build` from {{ATLAS}} prints no problems, and you have opened the built `guide.html` and checked that every embed renders. Your final message lists the reader questions from the plan that the guide answers and those it leaves to the wiki.
