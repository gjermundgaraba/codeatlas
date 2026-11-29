# Change brief: narrate one code change for a reviewer

You are explaining one code change in the repository at {{TARGET}} to {{READER}}, who has to review it. `atlas diff` already drew the change: which components it touches, the dependencies it adds or removes, who can break, and the risks. Your job is the part only reading can do: what the change is for, the order to read it in, and what to look at hardest. The reader looks at the diagram first, so keep the text short.

Work read-only on the target. Write only `{{ATLAS}}/content/changes/<id>.json`, where `<id>` is the change id given at the end of this brief.

## Inputs

`{{ATLAS}}/facts/changes/<id>.json` (written by `node <codeatlas>/bin/atlas.mjs diff <base>..<head> --id <id>` from {{ATLAS}}; run it if the file is missing): `base`, `head`, `files` with their hunks, `decls` added, edited and removed, `components`, `edgesAdded`, `edgesRemoved`, `blast` and `risks`. Read the hunks with `git -C {{TARGET}} diff <base> <head> -- <file>`, and open the code around them at `head` with `git -C {{TARGET}} show <head>:<file> | nl -ba | sed -n '<a>,<b>p'`.

## The file

```json
{
  "intent": "Two sentences at most: what the change makes the system do that it did not before, and why, from the code and the commit messages.",
  "chapters": [
    {"title": "The audit log", "files": ["packages/audit/src/log.ts"], "text": "One to three sentences: what this group of files does for the change. ⟦packages/audit/src/log.ts#L1-L3⟧"}
  ],
  "callouts": [
    {"text": "One sentence on something a reviewer must check, such as a new dependency, a missing co-change partner, an error path or a behavior that silently changes. ⟦packages/store/src/orders.ts#L6⟧"}
  ]
}
```

- `chapters`: 1–5, in the order a reviewer should read them: what the rest builds on first (schemas, types, ports), then the code that uses it, then entry points, then tests. Together they list every changed code file exactly once; leave out lockfiles and generated files.
- `callouts`: 0–5. Start from `risks` and `edgesAdded` in the facts and keep only those you confirmed in the code; add what the facts cannot see. Say nothing when nothing needs saying.
- Every sentence in `text` ends with ⟦path#La-Lb⟧ citations of the lines **at `head`** that show it, or, for something the change removes, `commit:<base>`. Open the lines before you cite them; cite code, not comments.

## Done when

`node <codeatlas>/bin/atlas.mjs check --no-model` from {{ATLAS}} prints no problem for `change/<id>` (it checks that every citation resolves at `head` and every chapter file is in the change; the rest of this brief is yours to keep), and `node <codeatlas>/bin/atlas.mjs diff <base>..<head> --id <id>` rebuilds the page with your text; open `build/changes/<id>.html` and check that the intent, chapters and callouts read well next to the diagram. Your final message gives the intent and anything you could not confirm.
