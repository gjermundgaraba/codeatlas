# Change pages

`atlas diff <base>..<head>` describes what a code change does with no agent and no prior analyze: a diagram of the declarations and files it adds, edits and removes inside their components, with the references it adds or removes and their unchanged callers, the dependencies between components it adds or removes, its blast radius, and its risks. It writes one self-contained page, and `atlas build` adds that page to the site.

## Sub-features

- `diff-text` prints the title and headline, the touched components, new and removed dependencies, the blast radius and the risks.
- `diff-json` prints the change as JSON; every run writes `facts/changes/<id>.json`.
- `diff-page` writes `build/changes/<id>.html` as one self-contained file.
- `diff-chapters` plays a narration's chapters over the diagram, lighting the boxes each one names.
- `diff-stale` counts the atlas claims whose cited lines the change edits, and names them in the JSON and on the page.
- `diff-bad-range` fails with an `atlas:` error, not a stack trace, for a range git cannot resolve.
- `site-change` adds the page to the site's Changes group and to Home's Recent changes.

## How to get to it (user POV)

- `atlas diff [<range>] [--id …] [--title …] [--json]`, where the range is `<base>..<head>`, `<base>...<head>` or a bare `<rev>`, default `HEAD~1..HEAD`; the id defaults to `<base7>-<head7>`.
- `changes/<id>.html` on the built site, and `build/changes/<id>.html` opened directly.

## Driving it with the atlas CLI and agent-browser

Preconditions:

- A new baseline atlas, plus a second commit in `$REPO`: add `packages/store/src/audit/log.ts` exporting `function record(event: string)`, put `import { record } from "./audit/log.js";` on line 2 of `packages/store/src/orders.ts` and call `record("saved " + order.id);` after `db.push(order);`, then `git -C "$REPO" add -A && git -C "$REPO" commit -qm "Audit every saved order"`. Do not rerun `analyze`.

- **Text.** Run `$A diff HEAD~1..HEAD --id audit --title "Audit saved orders (#1)"`. It starts with that title and the headline ``This change adds `log.ts`; edits 1 declaration``, then reports component `store.audit` added and `store.src` edited, the new dependency `store.src -> store.audit` at `packages/store/src/orders.ts:2`, the blast radius, the risk `dependency the model does not declare: packages/store/src/orders.ts#saveOrder -> packages/store/src/audit/log.ts`, named by the diagram arrow it marks, and the page `build/changes/audit.html`.
- **Risks on the diagram.** `diff` places each risk where the diagram places the code behind it: an added `diagram.edges` entry lists its `risks` (`undeclared`, `cycle`, or `rule` with its id), and a missing co-change partner is a `partner` node whose `with` names the drawn node of each changed file it usually changes with. `risks` keeps only what it could not place. On the page a risky arrow reads `new, <risks>`, red for a rule or cycle and amber when only undeclared; a partner is a dotted amber box joined by a dotted `<n>% together` line. Each carries `data-mark` and stays undimmed while chapters play, and the Risks list repeats only what is not drawn. To see rule and cycle marks, write a `forbid:` rule in `content/rules.md` that the change breaks, or commit an import from `store` back into `api`.
- **JSON.** Run `$A diff HEAD~1..HEAD --id audit --json`. `edgesAdded` is `store.src → store.audit` at `packages/store/src/orders.ts` line 2, `decls` marks `record` `added` and `saveOrder` `edited`, `diagram.edges` has `packages/store/src/orders.ts#saveOrder → packages/store/src/audit/log.ts` `added` and the unchanged caller `packages/api/src/server.ts#handleRequest → …#saveOrder`, and `risks.staleClaims` is `[]`. `facts/changes/audit.json` exists.
- **Stale claims.** Append `saveOrder stores the order. ⟦packages/store/src/orders.ts#L3-L6⟧` to the page and run `$A check`, then `$A diff HEAD~1..HEAD --id audit`. It counts 1 claim whose lines the change edits, and the JSON's `risks.staleClaims` holds `orders#2`.
- **Bad range.** Run `$A diff nope..HEAD; echo $?`. It prints an `atlas: Command failed: git …` error and exits `1`, with no stack trace.
- **Standalone page.** Open `file://$ATLAS/build/changes/audit.html`. The heading reads `Audit every saved order`, a `figure.diagram` draws `saveOrder` in `store.src` → the new file `log.ts` in `audit`, and the page loads no stylesheet or script by URL. Each file under "Review in this order" is a `button.file`; selecting it opens a popover with its `pre.hunk`.
- **Narrated chapters.** Write `content/changes/audit.json` with two chapters, the first naming `"nodes": ["store.audit"]`, then `$A check --no-model` and `$A diff HEAD~1..HEAD --id audit`. On the page a player reads `Chapter 1 of 2`, only the first `section.chapter` shows, and inside `#change-diagram` the `log.ts` box carries `lit` while `saveOrder` is dimmed. Next shows chapter 2 and moves the light. Without a narration the computed review groups play the same way, each lighting the drawn boxes of its files.
- **Site page.** `$A build`, then open `changes/audit.html` on the site. The navigation's Changes group links it as `Audit every saved order`, and Home's `Recent changes` card reads the headline.

## Gotchas

- `diff` analyzes both commits in temporary clones, so it needs no `analyze`; running `analyze` after the commit moves `facts/head.txt` and turns `risks.staleClaims` into `null`.
- Without `model.containers` in `atlas.json`, every package gets its own components, so a new package is an added component. Only with declared containers does a file outside them land under `(no component)`.
