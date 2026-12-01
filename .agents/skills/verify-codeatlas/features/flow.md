# Flow walkthroughs

`atlas flow <entry>` traces the call graph from an entry point and writes a walkthrough skeleton with checked code ranges; an agent writes the text and copies it to `content/walkthroughs/`. The site turns each walkthrough into a step-by-step player and draws it as a sequence diagram wherever it is embedded and on Home.

## Sub-features

- `flow-trace` prints the traced steps and writes `work/flows/<id>.json`.
- `flow-start` starts from a declaration name, an entry label, or a `file:line` inside a declaration.
- `flow-steer` steers the trace with `--to`, `--via` and `--then`, and fails with a reason when no traced path reaches the target, naming close names when a name matches nothing. `--to a,b` ends each hop at the first of them it reaches; a hop that reaches none ends at the last write it always makes, not counting writes to a table it reads in order, and when a `--then` follows it the output names the tables and routes it writes, with or without `--to`. A hop a `--then` follows crosses tables and libraries only toward `--to` or a `--via`. With `--to`, every hop is on the path. Every route the same run takes to a hop's end, the target, a `--via`, a table it crosses or its last write, stays in the skeleton, the path whole; `--max` caps only the steps beside it; a call that always writes, calls out or runs code bound at runtime (an interface's only implementation) before the path goes on is a step, not a branch. Without `--to`, or when a hop a later hop follows reaches none, the output names the other definitions handed to a library the flow reached that it did not follow, by the names `--via` takes, and says that naming `--to` crosses to the one that leads there. Without `--to`, a call taken only under an `if`, a guard or an error handler off the path is a branch, with what it calls inside it, and so is a call that runs after the hop's end, and a call the path's next call is passed into as an argument; beside the path, a call that writes nothing and crosses nothing fills the `--max` budget only after those that do. Its `choices`, present on every skeleton, name each condition the path takes as given, and each library definition it crossed to of several the library could run.
- `flow-lanes` gives each main step a `from` and `to`, named by the model component that holds the code, a table, a library or an outside call; a step that stays in its caller's function is folded into the next step's `flow.via`, or made a branch; a step inside its caller's component points at the first of its writes out of it (lookups such as `GET` or `chat.getPermalink` do not count) and the steps it calls in another part, the one past the fewest early returns, or at its own component when it has neither; a step comes before the steps it calls, and a boundary sits on the step control crosses into; a hop that only hands functions to a library, such as a `defineTask` call or a task's `initial` phase, is folded into the step it leads to, and so is a step whose only act is the call to the next one (a wrapper, a queue reader's or library callback's start, or a named entry that only registers the function that runs), which hands that step its boundary; a step the previous step's arrow points at starts from that arrow's part, and any other step called in code starts from the part of the step above it, not from a folded call between them; an HTTP call is named by the method and path of the request it sends (`POST /sandboxes`), and a request whose path has no fixed part names no route.
- `flow-json` prints the skeleton as JSON with `--json`, with step ids taken from the function each step runs, prefixed by its file when another function in the repository shares the name, so they are the same in every run, and `--tree` prints every traced hop, a second call to a helper as its own hop marked `(again)`; neither writes `work/flows/`. A queue crossing starts at the last hop in run order that writes the table, a repeat call to the writer included.
- `walkthrough-check` makes `atlas check` require 3 to 12 main steps, a `from` and `to` on each, a `label`, `text` and matching `expect` on every box, and no `flow` fields left from the skeleton.
- `site-walkthrough` plays the walkthrough step by step at `walkthroughs/<id>.html`, with code, Prev and Next, branches and a quiz.
- `site-walkthrough-embed` draws a `walkthrough:` embed as a sequence diagram linking to the player.

## How to get to it (user POV)

- `atlas flow <entry> [--to a,b] [--via a,b] [--then e2,e3] [--max n] [--depth n] [--no-cross] [--id …] [--tree] [--json] [--out …]`.
- `walkthroughs/<id>.html` from the navigation's Flows group or a Home card, and `![caption](walkthrough:<id>)` in a page.

## Driving it with the atlas CLI and agent-browser

Preconditions:

- The README's baseline atlas.

- **Trace by name.** Run `$A flow handleRequest`. It prints `Flow from packages/api/src/server.ts#handleRequest`, steps `handle-request  packages/api/src/server.ts:3-6  start` and `save-order  packages/store/src/orders.ts:3-6  called at packages/api/src/server.ts:5`, then `skeleton: work/flows/handlerequest.json (2 steps, 0 branches, 0 boundaries on steps and branches); …`. With `--tree` it prints `saveOrder  packages/store/src/orders.ts:3` under `handleRequest  packages/api/src/server.ts:3`, and no `skeleton:` line.
- **Trace by line.** Run `$A flow packages/api/src/server.ts:5 --json`. Its `steps[].path` are `packages/api/src/server.ts` then `packages/store/src/orders.ts`, every `label` is empty, only the second step has a `from`, the second step's arrow is `api.src` → `store.src`, not a loop, and the walkthrough and each step carry a `flow` field.
- **Unreachable target.** Run `$A flow handleRequest --to health; echo $?`. It prints `atlas: no traced path from handleRequest reaches health; …` and `1`.
- **The raw skeleton fails check.** Copy `work/flows/handlerequest.json` to `content/walkthroughs/` and append `![Order flow](walkthrough:handlerequest)` to `content/pages/orders.md`. `$A check` prints `walkthrough/handlerequest: delete the flow fields \`atlas flow\` left once every step is written`, `walkthrough/handlerequest: 2 main steps (3-12; branches do not count)`, `walkthrough/handlerequest/handle-request: name its from and to, …`, and `write its label and text (a skeleton from \`atlas flow\` leaves them empty)` for both steps.
- **Publish.** In the copy, delete the `flow` field of the walkthrough and of each step, give the walkthrough a `label` and `title`, give each step a `label` and `text`, set the first step's `from` to `Client`, and add a third step `{"id":"persist","label":"Push to db","from":"saveOrder","to":"db","path":"packages/store/src/orders.ts","lines":[[4,4]],"expect":["db.push(order)"],"text":"Appends the order to the in-memory array."}`. `$A check` prints `no problems`, and `$A build` reports `1 walkthroughs`.
- **Player.** Open `walkthroughs/handlerequest.html`. Its `h1` is the walkthrough's `label`, and it shows `Step 1 of 3`; the `Next step` button moves to `Step 2 of 3` and opens a region named after the step's label with `packages/store/src/orders.ts:3-6` and its code. The footer says each of the 3 boxes is checked against its lines by `atlas check`.
- **Embed.** On `orders.html`, the `Order flow` figure is a sequence diagram whose caption links `Step through the code` to `walkthroughs/handlerequest.html`.

## Gotchas

- The skeleton lands in `work/flows/`, which the site never reads; nothing renders until it is copied into `content/walkthroughs/` and filled in.
- The fixture's longest flow has 2 steps, so publishing it needs a hand-written third step.
- A guide page needs at least three diagrams; a walkthrough embed counts as one.
