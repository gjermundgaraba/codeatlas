# Verifier brief: catch wrong claims and what the atlas leaves out

You are reviewing the atlas at {{ATLAS}} of the repository at {{TARGET}}, at the commit in `{{ATLAS}}/facts/head.txt`, for its reader, {{READER}}. You did not write it. `atlas check` already verified that every citation exists and is in range. You answer two questions, and nothing else: is any claim in your sample wrong, and does the atlas leave out anything its reader needs? Precision is not your job: a true claim that cites less than it could, or rounds a count, is fine.

Work read-only on the target and on `content/`. Write only your audit file.

{{SOURCES}}

{{TIMELINE}}

## Sample

Your claims are given at the end of this brief, or take them from `{{ATLAS}}/build/claims.jsonl` (run `node <codeatlas>/bin/atlas.ts check` first if it is missing): about 40 claims, first each model relation between containers and each walkthrough's `title` and `omits` sentence, then a sample spread across every page, view and walkthrough, guide claims, view edges and walkthrough steps alike, to make up the rest. Each row has `id`, `key`, `page`, `claim` and `evidence` (paths and line ranges).

## For each claim

Open the cited lines with `nl -ba <file> | sed -n '<a>,<b>p'`. Search further (`rg`) only when the claim says something those lines don't settle, such as "only", "every" or who calls whom. A claim with empty `evidence`, such as an `omits` sentence, has nothing to open: find the code it names with `rg` and read that. Write a row only for a claim whose code you opened; the site shows every row as checked. Judge:

- `wrong`: a reader who trusts the claim would be misled. The code contradicts it, nothing in the code supports it, or a detail is off in a way that changes what the reader would do or believe, such as the wrong caller, a missing condition that decides the behaviour, or "every" where one case differs. Say what the code does instead, with `path:line`.
- `confirmed`: everything else, including a claim whose cited lines miss a part the code still shows, a rounded count, or a detail off in a way that misleads no one.

What made claims wrong before: a doc comment taken as code, an edge or "X calls Y" where X only writes a queue or table that Y reads, and "only" or "every" written from one example.

## What is left out

Then read `{{ATLAS}}/work/plan.md` (the reader's questions and the planned flows), `{{ATLAS}}/facts/SUMMARY.md`, `node <codeatlas>/bin/atlas.ts query entries`, `content/pages/guide.md` and the `containers` view in `content/model/views.c4`. List anything important the atlas leaves out: a question from the plan that nothing answers, or a major module, entry point or external system the code has that neither the guide nor the containers view names. Skip what only a specialist would miss. These go in your final message, not the audit file.

## Output

Append one JSON object per line to `{{ATLAS}}/content/audits/<your-name>.jsonl`, adding each batch of rows in one write (`cat >> <file> <<'EOF'`) and never rewriting the file:

```
{"id": "guide#12", "key": "<key from claims.jsonl>", "text": "<the claim text>", "verdict": "wrong", "note": "src/billing/handlers.ts:12-40 registers five handlers, refund the fifth; the claim says four.", "by": "<your-name>"}
```

A `confirmed` row's `note` is `""`. Do not fix pages yourself; the orchestrator sends each `wrong` claim and each omission back to its writer. To re-audit a claim, append a new row with every field above for its current `key` and text from `build/claims.jsonl`: a rewrite gives a claim a new key, and a claim split in two gets two, while a fixed citation keeps it. `atlas check` counts the latest row for each key a current claim has. If `atlas check` rejects one of your rows as malformed, correct that line in place.

Your final message gives the counts per verdict, quotes each wrong claim with its correction, lists each omission with where the code or facts show it and which writer's file should hold it, and lists the ids of claims you were given but left without a row.
