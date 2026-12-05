# Eval brief: do the drafted agent files help?

You are measuring whether the agent files drafted in `{{ATLAS}}/content/agent-files/` change how a coding agent performs on the repository at {{TARGET}}. The result is a small table, not proof, so keep the design honest and say what it cannot show.

Running agents costs money and time. Write the plan first, and run it only if the brief that started you says the user approved running it; otherwise end with the plan.

{{SOURCES}}

{{TIMELINE}}

## Plan

- **Tasks (3–5)**, each reproducible from history, with a rubric written before any run: re-implement a small past commit at its parent, locate where a behavior lives (read-only), follow a repository convention, and run the checks the repository expects. Take them from `{{ATLAS}}/facts/commits.json`. For each, write the prompt, the base commit and the rubric (correct, partial, wrong) in `{{ATLAS}}/work/eval-agent-files/plan.md`.
- **Conditions (3)**: no context file, a typical generated file (what `/init` in a common agent would write), and the drafted files.
- **Isolation**: each run gets its own fresh clone at the base commit with the condition's files applied and the others removed. Agents inherit context files from the directory they start in, so start each run outside any checkout that has its own `AGENTS.md`, and record any leak you cannot prevent.
- **Measures**: rubric verdict, tool calls, wall-clock seconds from `date +%s` at the first and last command.

## Output

Write `{{ATLAS}}/content/evals/agent-files.json` as `{"title": "...", "columns": ["Condition", "Correct", "Tool calls", "Seconds"], "rows": [[...]], "notes": "..."}`, with the sample size in the title and every caveat in `notes`. Embed it in `content/pages/agents.md` with `![Eval](eval:agent-files)`. Your final message gives the table and the caveats.
