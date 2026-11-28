# Walkthrough brief: one flow, step by step

You are tracing one flow through the repository at {{TARGET}} and writing it as `{{ATLAS}}/content/walkthroughs/<id>.json`. The site renders it as a numbered path the reader clicks through, each step showing the real code, with side branches for what can go differently and a short quiz at the end. The reader is {{READER}}; they should come out able to debug this flow.

Work read-only on the target. Write only your walkthrough file. The flow's id, trigger, end point and entry file are given at the end of this brief or in `{{ATLAS}}/work/plan.md`.

## Trace first

Start at the entry file and follow the real calls: open each callee, follow it across queues, tables, signals and processes, and stop where the flow's result is visible to a person or another system. Write down each hop with its file and line range before you write any JSON. A hop through a queue is two steps: the write, and the worker that reads it.

## The file

Copy the shape of `<codeatlas>/templates/walkthrough.example.json`. Fields:

- `label`, `title` (the one-sentence insight of the flow, not its name), `sub` (what it covers).
- `background`: 2–5 `[term, explanation]` pairs the reader needs before step 1.
- `intuition`: 1–2 paragraphs with an everyday analogy and the one or two mechanisms that make the flow safe or correct.
- `omits`: one sentence on what the walkthrough leaves out and where that is covered.
- `default`: the id of the step to show first, usually the most important one.
- `steps`: 5–12 main steps. Each has `id`, `label` (2–5 words), `sub` (file or function), `path`, `lines` (a list of `[start, end]` ranges, 1-based inclusive), `expect` (2–4 exact substrings of those lines, so the check catches drift), `text` (2–4 sentences: what happens here and why it matters), and `out` (what this step hands to the next). A step may have `branches`: side paths with the same fields except `out`.
- `quiz`: 3–5 questions `{q, options, answer, why, node}`, where `answer` is the 0-based index of the right option and `node` is the step that explains it. Ask about the mechanisms, not trivia.

Write `text` from the code you printed, not from doc comments. Inline code goes in backticks.

## Done when

`node <codeatlas>/bin/atlas.mjs check --no-model` from {{ATLAS}} prints no problem for your walkthrough: every range exists and every `expect` string is in its lines. Your final message gives the flow's insight in one sentence and lists any hop you could not trace.
