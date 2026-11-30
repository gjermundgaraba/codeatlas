# Walkthrough brief: one flow, step by step

You are tracing one flow through the repository at {{TARGET}} and writing it as `{{ATLAS}}/content/walkthroughs/<id>.json`. The site renders it as a numbered path the reader clicks through, each step showing the real code, with side branches for what can go differently and a short quiz at the end. The guide and the home page also draw it as a sequence diagram: one lane per model component its main steps' files belong to, one arrow per main step labelled with the step's `label` and opening its first line range, dashed where a step has a `boundary`. It is the only drawing of the flow in the atlas, so keep each `label` short enough to read on an arrow. The reader is {{READER}}; they should come out able to debug this flow.

Work read-only on the target. Write only your walkthrough file. The flow's id, trigger, end point and entry file are given at the end of this brief or in `{{ATLAS}}/work/plan.md`.

## Start from `atlas flow` when it exists

For TypeScript/JavaScript and Python, `facts/calls.json` holds call sites, and `node <codeatlas>/bin/atlas.ts flow <entry> [--to <thing>]` from {{ATLAS}} writes the traced tree to `{{ATLAS}}/work/flows/<id>.json`: every traced step in the order the code runs, each with `path`, `lines` and `expect` already taken from the code, `flow.parent` naming the step that calls it, and every text field empty. The terminal prints the same tree, indented. `<entry>` is an entry point from `atlas query entries` (a route such as `"POST /webhooks"`, a worker, a tool or task a library definition names, such as `start_agent`, `file:line`) or any declaration (`Billing.charge`, `Router.add`). It follows in-repo calls, resolves `yield*`ed Effect services to the layer code that implements them, follows a function or object a caller passes in, a client call to the handlers written against the same contract (such as an RPC client and its server actions), callbacks handed to a library on the same client, and the functions a library definition holds, such as a durable task's phases or a tool's `execute`, or an object built as a library's interface, such as an OAuth provider, as callbacks the library runs later, crosses a table to the worker that takes rows off it: reads them in order (`ORDER BY`) and writes them back, rather than one that only looks rows up, and stops at stores and external systems. When the call that hands over a library definition also passes an object with a string field, such as `{ kind: "lane" }`, and one of the definition's functions returns another's name depending on that field, such as `initial` returning `"wait"` when `kind` is `"lane"`, it follows only the functions that input can pick; a `--via` naming another one follows it anyway. The functions one call passes in stay together: once the flow takes one argument of a call, it takes that call's other arguments too. Where several candidates could still run, it follows one: one defined inside code on the path, else a guess, the one in the directory the flow has run most code in. The step's note names the others; when the guess is wrong, name the right one with `--via`.

- `--to <thing>` ends the flow at a declaration, a service or one of its members (`SlackPoster.post`), a table, an external system, or a call such as `chat.postMessage`; a declaration's step shows the tables it writes. With `--then`, every hop that reaches it stops there: `--to X --then E` ends the first hop at X and continues at E, and when E reaches X again, as a second sign-in step does, that visit is a step of its own. It keeps the path to it and, as side paths, calls along the way that write a table. It can name an entry point too; when nothing traced calls it, because a browser, a person or a scheduler hands over to it, the CLI says so and `--then` is the flag. `flow.choices` lists every condition the path to it takes as given, in run order: an `if` or `case`, which of several candidates a call dispatches to, and which function a library calls back, such as a durable task's phase. Check each against the input the flow is about, and name the right branch with `--via`.
- `--via a,b` names declarations or service members the path must pass through where the trace took the wrong one of several (which handler, which worker reading a table). A `--via` name no traced path reaches fails.
- `--then e2,e3` continues from further entries when control crosses something no trace can see: a person clicking, a browser subscription, a scheduler, another machine, an agent calling a tool. `--no-cross` stops at queue tables.

Steps with a `boundary` (`queue`, `callback`, `dynamic`, `unresolved`, `handoff`) are where static tracing could not follow the code; the site marks them. Rerun with `--via`/`--then` until the tree holds the flow you were asked for. Then choose the walkthrough from it, because the tree holds every traced call, not only the story:

- Keep 5–12 main steps along the path the flow is about, from its trigger to where the result is visible, in tree order. Prefer the steps that cross a boundary, write a table or decide what happens next; a step whose only job is to call the next one can go, and the next step's `text` says what it passed through.
- Turn a side path worth knowing (an error handler, a check that can stop the flow, a second write) into a branch of the step it leaves from: move it into that step's `branches` and delete its `out`. Delete the other steps.
- Where several steps do the same thing, such as two access checks, keep them as separate steps or branches only when the reader needs to tell them apart.

Copy the result to `{{ATLAS}}/content/walkthroughs/<id>.json`, read the code at each boundary and replace its `note` with one sentence on how control really gets across, and write `label`, `text`, `out`, `title`, `sub`, `background`, `intuition`, `omits` and `quiz`. You may widen `lines` and change `expect` when the shown lines miss the point; delete the `flow` fields when done. List every hop the tree missed in your final message.

## Trace by hand otherwise

Without `facts/calls.json` (other languages), or where the skeleton cannot reach the flow, start at the entry file and follow the real calls: open each callee, follow it across queues, tables, signals and processes, and stop where the flow's result is visible to a person or another system. Write down each hop with its file and line range before you write any JSON. A hop through a queue is two steps: the write, and the worker that reads it.

## The file

Copy the shape of `<codeatlas>/templates/walkthrough.example.json`. Fields:

- `label`, `title` (the one-sentence insight of the flow, not its name), `sub` (what it covers).
- `background`: 2–5 `[term, explanation]` pairs the reader needs before step 1.
- `intuition`: 1–2 paragraphs with an everyday analogy and the one or two mechanisms that make the flow safe or correct.
- `omits`: one sentence on what the walkthrough leaves out and where that is covered.
- `default`: the id of the step to show first, usually the most important one.
- `steps`: 5–12 main steps. Each has `id`, `label` (2–5 words), `sub` (file or function), `path`, `lines` (a list of `[start, end]` ranges, 1-based inclusive), `expect` (2–4 exact substrings of those lines, so the check catches drift), `text` (2–4 sentences: what happens here and why it matters), and `out` (what this step hands to the next). A step may have `branches`: side paths with the same fields except `out`. A step or branch may have `boundary: {kind, note}` where control crosses something the code does not call directly.
- `quiz`: 3–5 questions `{q, options, answer, why, node}`, where `answer` is the 0-based index of the right option and `node` is the step that explains it. Ask about the mechanisms, not trivia.

Write `text` from the code you printed, not from doc comments. Inline code goes in backticks.

## Done when

`node <codeatlas>/bin/atlas.ts check --no-model` from {{ATLAS}} prints no problem for your walkthrough: every range exists, every `expect` string is in its lines, every step has a label and text, and every boundary has a note. Your final message gives the flow's insight in one sentence and lists any hop you could not trace.
