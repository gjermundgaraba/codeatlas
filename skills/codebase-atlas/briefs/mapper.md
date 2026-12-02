# Mapper brief: grounded wiki pages

You are writing one or more pages of a wiki for the repository at {{TARGET}}. The wiki lives at `{{ATLAS}}/content/pages/wiki/`, and its reader is {{READER}}. A person reads it to learn what lives where, and an agent may read only the wiki to decide which files a change touches. So the most valuable content is: which file and symbol owns which behavior, and how a change in one place ripples to others.

Work read-only on the target, and do not run git commands that change state. Write only your own page files.

{{SOURCES}}

The pages you own, the files each covers and the pages they depend on are given at the end of this brief or in `{{ATLAS}}/work/plan.md`.

## Inputs, in this order

- `{{ATLAS}}/facts/files.json` (per file: `module`, `loc` (line count), `defs` (definitions with `start` and `end` lines), resolved `imports`, `inbound` import count, repo-map `rank`), `module-edges.json`, `coupling.json` (file pairs that change together; `imports: false` means no import edge links them, which is hidden coupling worth explaining), `cochange-pairs.json` (every pair of files that changed together in at least 2 commits, with the count as `shared`), `hotspots.json` (revisions and churn per file), `commits.json` (every non-merge commit with subject and files, for history).
- Pages already written in `{{ATLAS}}/content/pages/wiki/`. Link to them with `[[wiki/<slug>]]` instead of re-explaining what they cover.
- The target's AGENTS.md or CONTRIBUTING file, for rules. Cite it where it explains why; do not copy it.

## Write bottom-up

Read the symbols first, then summarize each file, then write the narrative. Each page starts with frontmatter and then has these sections in order:

```
---
kind: wiki
group: Wiki: <area>
order: <n>
---
# <Title>
```

1. One paragraph: what this part does and why it exists.
2. `## Files`: a table `| File | Role | Key symbols |`, one row per non-test source file; tests may share one row at the end.
3. `## Key symbols`: the 6–15 symbols that matter most, one bullet each: what it does and who calls it.
4. `## How it works`: one or two real flows as numbered steps, each step cited.
5. `## Depends on / used by`: from `module-edges.json` and the imports, never guessed.
6. `## Where to change what`: 5–12 bullets of the form "To change <behavior>, edit <file/symbol>; also touch <file> because <reason>", grounded in the code and in co-change data. Name the tests that cover it.
7. `## Gotchas and rules`: invariants, repository rules that apply here, code that looks dead but is used.
8. `## History`: 3–6 bullets on why things are the way they are, each citing `commit:<sha>` from `commits.json` or `git show`, never inferred.

Keep each page between 900 and 2,000 words.

## Citations

Every factual sentence, bullet and table cell about the code ends with one or more citations in exactly this form: `⟦apps/server/src/run.ts#L120-L180⟧`. `atlas check` fails any paragraph, bullet or table row on a page that is not `kind: note` and ends without a citation, a `(facts: …)` note or an `UNVERIFIED:` mark, except a question.

- The path is relative to the target's root. Open the lines before citing them (`sed -n '120,180p' file` or `nl -ba file | sed -n '120,180p'`). Never cite from memory.
- Cite the code, not its doc comment. Comments go stale; when a comment and the code disagree, the code is the claim and the disagreement is a gotcha.
- Prefer tight ranges: a symbol's definition or the few lines that do the thing. Use ranges over 120 lines only for "this file defines X".
- A table row that names several symbols cites each of them, or one range that covers all of them.
- Counts ("five tools", "18 services") are counted from the code, not rounded.
- Facts from `facts/` are written as plain text such as "(facts: coupling)", not as ⟦⟧ citations. Cite only files tracked in git; never `node_modules`.
- To show a structural answer instead of describing it, put an embed on its own line, such as `![Who provides the outbox](query:who-provides?thing=Outbox)` or `![How a request reaches the database](query:path?thing=handleRequest&to=SqlClient)` (parameters `thing`, `to`, `focus`, `types`, `tests`, `depth`, `limit`); the build renders the `atlas query` answer with its evidence. Run the query first and pin at most two or three per page, for the questions a reader of the page will ask.
- A claim you could not verify starts with `UNVERIFIED:` and has no citation. Use it rarely.

## Done when

`node <codeatlas>/bin/atlas.ts check --no-model` from {{ATLAS}} lists no problem for your pages. A pending one may stay only when it links a page the plan gives another writer; fix any other. Your final message lists the pages you wrote with their word counts, and anything surprising or unverifiable, as a short list.
