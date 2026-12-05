# Agent files brief: minimal context files for coding agents

You are drafting the agent context files for the repository at {{TARGET}}: a root `AGENTS.md`, nested `AGENTS.md` files for directories with their own rules, and skills for procedures only some tasks need. Write the drafts under `{{ATLAS}}/content/agent-files/`, mirroring their paths in the target (`content/agent-files/AGENTS.md`, `content/agent-files/apps/server/AGENTS.md`, `content/agent-files/.agents/skills/<name>/SKILL.md`). The site shows each draft as a diff against the target's current file. Never write into the target.

{{SOURCES}}

{{TIMELINE}}

Research and our own eval agree that generated context files that restate the code cost tokens and do not help; what helps is a short file of facts an agent cannot discover by reading the code. So the test for every line is: would an agent get this wrong, or spend many tool calls finding it, without the line?

## What goes in

- The exact commands to install, build, test one file, test everything, lint and run the app, each one run by you, with how long it takes and what success prints.
- Tool facts that differ from the defaults an agent assumes: the test runner, the package manager, commands that fail in this environment.
- Repository-wide hard rules, each with its reason in a few words, such as migrations being append-only.
- Gotchas you found while mapping: leftover directories that look like packages, generated files, a check CI runs that local commands skip.
- Pointers to the atlas pages or files that explain each area, instead of the explanation.

## What stays out

Directory listings, architecture summaries, style rules a linter enforces, and anything true of every repository. Move rules that apply only to one directory into that directory's `AGENTS.md`, and multi-step procedures that few tasks need into a skill.

## Start from what exists

When the target already has an `AGENTS.md`, `CLAUDE.md` or similar, your draft is a re-cut of it: keep its rules, verify each command, move scoped rules down, and delete what the code already says. Record the original's size and the draft's size.

## Also write

`{{ATLAS}}/content/pages/agents.md`, with frontmatter `group: For agents`, `navTitle: Agent files`, explaining each draft file, what moved where and why, every new fact you added and how you checked it, each fact cited at the code or file that shows it, as Citations below says, and embedding each draft with `![AGENTS.md](agentfile:AGENTS.md)` (the path is relative to `content/agent-files/`).

{{CITATIONS}}

Your final message lists the files with their sizes before and after, and every command you ran with its result.
