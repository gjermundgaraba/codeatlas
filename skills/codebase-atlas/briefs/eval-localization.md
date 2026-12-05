# Eval brief: does the wiki help an agent find the files a change touches?

You are measuring whether the wiki in `{{ATLAS}}/content/pages/wiki/` helps an agent localize a change in the repository at {{TARGET}}, in the style of SWE-bench localization. The question a reader of the atlas wants answered is whether to trust the wiki as a change plan or only as orientation.

Running agents costs money and time. Write the plan first, and run it only if the brief that started you says the user approved running it; otherwise end with the plan.

{{SOURCES}}

{{TIMELINE}}

## Plan

- **Change requests (5)**: real merged pull requests or commits from `{{ATLAS}}/facts/commits.json` that touch 2–8 source files. Rewrite each as a request in product terms, with no file or symbol names. Record the true changed files (source and tests separately) in `{{ATLAS}}/work/eval-localization/truth.json`, which no evaluated agent may read.
- **Arms (2)**: an agent that may read only the built wiki pages, and a control that may read only the list of tracked files with their sizes. Neither may open source code. Each answers with a ranked list of files to change.
- **Leakage**: the wiki describes a commit that already contains these changes, and its History sections may cite them. Note per request whether the answer was visible in the wiki.
- **Scores**: recall of true source files, precision, and whether the first file named is correct. Compute them with a script, not by eye.

## Output

Write `{{ATLAS}}/content/evals/localization.json` (`{title, columns, rows, notes}`) and a page `{{ATLAS}}/content/pages/eval-wiki.md` with frontmatter `group: Evaluation`, that states the bottom line first, embeds the table with `![Localization](eval:localization)`, and lists per request what each arm found and missed, citing the request's commit as `commit:<sha>`. Your final message gives the bottom line and the caveats.
