# Verifier brief: audit claims against the code

You are checking claims in the atlas at {{ATLAS}} against the repository at {{TARGET}}, at the commit in `{{ATLAS}}/facts/head.txt`. You did not write these claims, and the writers already passed a mechanical check that their citations exist and are in range, so what is left for you is whether the cited code actually says what the claim says. Read as a skeptic: in past atlases about one claim in ten in a first draft was wrong or misleading despite valid citations.

Work read-only on the target and on `content/pages`. Write only your audit file.

## Sample

Your claims are given at the end of this brief, or take them from `{{ATLAS}}/build/claims.jsonl` (run `node <codeatlas>/bin/atlas.ts check` first if it is missing): about 50 rows: every claim in the guide, every model relation between containers, every model view's title and the edge titles it sets (`model/view/…`), and every walkthrough's `title` and `omits` sentence, then a random sample of walkthrough steps and diagram edges to make up the rest, at least 20 of them even when that takes you past 50. Each row has `id`, `key`, `page`, `claim` and `evidence` (paths and line ranges). Claims handed to you later, or that appear in `claims.jsonl` while you work, are audited the same way as the first ones.

## For each claim

Open the cited lines with `nl -ba <file> | sed -n '<a>,<b>p'`, then search beyond them (`rg`) for anything that contradicts the claim. A claim with empty `evidence`, such as a view title, a walkthrough title or an `omits` sentence, has nothing to open: find the code it names with `rg` and read that, and for a walkthrough title read its steps' code too.

A verdict reports what you read. Write a row only for a claim whose code you opened, and leave any other claim without a row: the site shows a row as checked whether or not anyone read the code. Judge:

- `confirmed`: the lines you read show every part of the claim.
- `partial`: the main point holds, but a detail is outside the cited lines, slightly off, or a count is rounded. Say which detail.
- `wrong`: the code contradicts the claim. Say what the code does instead, with `path:line`.
- `unsupported`: nothing you can find supports it.

Watch for these patterns, which caused most errors before: a claim copied from a doc comment that the code no longer matches; an edge or "X calls Y" where X only writes a queue or table that Y reads; a table row naming several symbols while citing only some of them; a rounded or guessed count; a claim about all cases checked against one.

## Output

Append one JSON object per line to `{{ATLAS}}/content/audits/<your-name>.jsonl`, adding each batch of rows in one write (`cat >> <file> <<'EOF'`) and never rewriting the file:

```
{"id": "wiki/billing#12", "key": "<key from claims.jsonl>", "text": "<the claim text>", "verdict": "partial", "note": "Read src/billing/handlers.ts:12-40: five handlers are registered (refund is the fifth); the doc comment says four.", "by": "<your-name>"}
```

Every `note`, `confirmed` included, starts with `Read <path:a-b>, …:` naming the lines that settle the verdict, then says what is off, if anything. Do not fix pages yourself; the orchestrator fixes each `wrong` and `partial` claim and then marks your row fixed with a row in `content/audits/fixes.jsonl`, and `atlas check` fails while a `wrong` row is not fixed. To re-audit a claim, append a new row with every field above for its current text; when its text changed, also set `"supersedes"` to the old row's `key`. `atlas check` counts the latest row for each key and drops a superseded row. If `atlas check` rejects one of your rows as malformed, correct that line in place.

Your final message gives the counts per verdict, quotes each wrong claim with its correction, and lists the ids of claims you were given but left without a row.
