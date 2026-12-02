# Change brief: narrate one code change for a reviewer

You are explaining one code change in the repository at {{TARGET}} to {{READER}}, who has to review it. `atlas diff` already drew the change: the declarations and files it adds, edits and removes inside their components, the references it adds or removes, who can break, and the risks. Your job is the part only reading can do: what the change is for, the order to read it in, and what to look at hardest. The reader looks at the diagram first, so keep the text short.

Work read-only on the target. Write only `{{ATLAS}}/content/changes/<id>.json`, where `<id>` is the change id given at the end of this brief.

{{SOURCES}}

## Inputs

`{{ATLAS}}/facts/changes/<id>.json` (written by `node <codeatlas>/bin/atlas.ts diff <base>..<head> --id <id>` from {{ATLAS}}; run it if the file is missing): `base`, `head`, `title`, `headline`, `files` with their hunks, `decls` added, edited and removed, `components`, `diagram` (the nodes and edges the page draws), `edgesAdded`, `edgesRemoved`, `blast` and `risks`. Read the hunks with `git -C {{TARGET}} diff <base> <head> -- <file>`, and open the code around them at `head` with `git -C {{TARGET}} show <head>:<file> | nl -ba | sed -n '<a>,<b>p'`.

## The file

```json
{
  "intent": "Two sentences at most: what the change makes the system do that it did not before, and why, from the code and the commit messages.",
  "chapters": [
    {"title": "The audit log", "files": ["packages/audit/src/log.ts"], "nodes": ["packages/audit/src/log.ts#record", "packages/orders/src/save.ts#saveOrder"], "text": "One to three sentences: what this group of files does for the change. ⟦packages/audit/src/log.ts#L1-L3⟧"}
  ],
  "callouts": [
    {"text": "One sentence on something a reviewer must check, such as a new dependency, a missing co-change partner, an error path or a behavior that silently changes. ⟦packages/store/src/orders.ts#L6⟧"}
  ]
}
```

- `chapters`: 1–5, in the order a reviewer should read them: what the rest builds on first (schemas, types, ports), then the code that uses it, then entry points, then tests. Together they list every changed code file exactly once; leave out lockfiles and generated files.
- `nodes`: the ids of the diagram boxes the chapter is about, copied from `diagram.nodes` in the facts: `path#name` for a declaration, the path for a file box, the component id for a component box, which lights every box inside it. The page plays the chapters over the diagram and lights these boxes and the arrows between them, so name what the reader should look at, including an unchanged caller when the chapter is about who calls the new code. Tests and files the diagram does not draw are not in `diagram.nodes`, so a chapter about only those names none. Ids can change when `atlas diff` reruns, because how far components roll up depends on what else changed: after re-diffing, check the ids again.
- `callouts`: 0–5. Start from `risks` and `edgesAdded` in the facts and keep only those you confirmed in the code; add what the facts cannot see. Say nothing when nothing needs saying.
- The intent, chapter texts and callouts together stay within 300 words, citations not counted; `check` fails a narration over that, and one that names a node `diagram.nodes` does not hold.
- Every sentence in `text` ends with citations of the lines **at `head`** that show it, or, for something the change removes, `commit:<base>`, as Citations below says.

{{CITATIONS}}

## Done when

`node <codeatlas>/bin/atlas.ts check --no-model` from {{ATLAS}} prints no problem for `change/<id>`, and `node <codeatlas>/bin/atlas.ts diff <base>..<head> --id <id>` rebuilds the page with your text; open `build/changes/<id>.html` and step through the chapters: each one should light the boxes it talks about, and the text should read well next to the diagram. Your final message gives the intent and anything you could not confirm.
