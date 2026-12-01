# The built site

`atlas build` runs `check`, then writes `build/site/`: a static site whose Home, content pages, architecture model, Structure and history page and All claims page let a reader see the codebase without reading it, every claim opening the code behind it.

## Sub-features

- `build-gate` refuses to build when `check` finds problems, unless `--force`.
- `build-summary` prints the site path and its page, walkthrough, view and claim counts and whether the model viewer built.
- `site-home` shows Home with the system's model view fitted whole to the column, its caption linking the viewer where it reads at full size, cards for every section and the trust line.
- `site-page` renders a content page with its claim and audit counts, citation chips, inline diagrams, model views and `query:` answers. Diagrams and model views span the page column, wider than the text. A model view too wide for the column keeps its text readable and scrolls sideways, opening scrolled to where the column shows the most elements whole with the arrows between them, and among those, where the fewest boxes and edge labels are cut at its edges.
- `site-popover` opens the cited lines in a popover from a citation chip or a diagram's box or edge label.
- `site-model` shows the Architecture model page with inline LikeC4 views and the viewer under `model/`.
- `site-facts` shows Structure and history: the charts and `facts/SUMMARY.md`.
- `site-claims` lists All claims and verdicts, filterable, counting a claim with evidence as grounded and one without, such as a walkthrough title or `omits`, as uncited.
- `site-chrome` keeps the side navigation, the theme switch and the narrow-screen menu on every page.

## How to get to it (user POV)

- `atlas build [--force] [--no-model] [--warnings]`, then serve `build/site` as `../SKILL.md` Launch says.
- In the browser: `index.html`, a page per `content/pages/<slug>.md` at `<slug>.html`, and `architecture.html`, `facts.html` and `claims.html`, all linked from the side navigation (`nav[aria-label="Atlas"]`).

## Driving it with the atlas CLI and agent-browser

Preconditions:

- The README's baseline atlas, built with `$A build`, and the site served at `http://127.0.0.1:<port>/`.
- Doctor passes and `curl -sf http://127.0.0.1:<port>/index.html` succeeds.

- **Build.** Run `$A build; echo $?`. It ends `site: …/build/site (1 pages, 0 walkthroughs, 1 views, viewer ok, 4 claims)` and `0`. `build/site/orders.html` and `build/site/model/index.html` exist.
- **Gate.** Change the citation in `content/pages/orders.md` to `⟦packages/api/src/server.ts#L50⟧` and run `$A build; echo $?`. It prints the problem, refuses to build unless `--force`, and exits `1`. `$A build --force` builds. Restore the page and rebuild.
- **Home.** Open `index.html`. The heading reads `shop atlas`, `The system` shows the whole `containers` model view with no sideways scroll, its `Open in the viewer` link opens `model/index.html#/view/containers/`, and the cards are `Architecture model`, `Structure and history`, `Declared vs actual`, `Explore`, `Dependency matrix` and `Claims and verdicts`. The caption reads `4 claims checked against commit <8 hex>.`, and with audit rows it adds the `audits:` count `check` prints.
- **Content page.** Open `Orders` from the navigation. Its meta reads `1 claims` (the page's own; the diagram's claims belong to `view/order`). At a 1280 px viewport the `likec4-view` figure is wider than the text paragraph. At a 900 px viewport a model view wider than the column scrolls sideways, starts scrolled to where the column shows the most elements whole with the arrows between them, and its edge labels render at 11 px or larger. It has a link `server.ts:3-6`, a `figure.diagram` whose SVG has buttons `handleRequest` and `calls`, a `likec4-view` with `view-id="containers"`, and the `Who calls saveOrder` answer listing `handleRequest`.
- **Popover.** Click `server.ts:3-6`. A dialog named `Cited lines` shows `packages/api/src/server.ts:3-6` with `return saveOrder(order);`. Press Escape; it closes. Click the diagram's `calls` button; the dialog shows `packages/api/src/server.ts:5`.
- **Architecture model.** Open `architecture.html`. It has an `h2` per model view, here `containers`, and `Open in the viewer` links `model/index.html#/view/containers/`, which loads the LikeC4 viewer titled `containers`. At a 900 px viewport the viewer opens a view too wide for the window at the embeds' readable scale, its `.react-flow__viewport` transform ending `scale(0.785714)`, framed below the toolbar where the window shows the most elements whole with the arrows between them and, among those, cuts the fewest boxes and edge labels, also after navigating to it from another view; a view that fits opens fitted.
- **Structure and history.** Open `facts.html`. Its first headings are `Change hotspots`, `Files that change together`, `Import clusters vs modules`, `Module sizes`, `Ask the graph` and `Summary`, followed by the sections of `facts/SUMMARY.md`.
- **All claims.** Open `claims.html`. The table lists `orders#1`, `view/order#node api`, `view/order#edge 1 api -> store` and `model/element/system`, under `4 grounded claims` and `0 uncited claims`. Fill the `Filter claims` searchbox with `saveOrder`; only `view/order#edge 1 api -> store` stays visible.
- **Theme and menu.** Click the theme button `dark`; it gets `aria-pressed="true"` and `<html>` gets class `dark`. At `agent-browser set viewport 390 844 2`, the `Menu` button (`.menu-toggle`) opens the navigation (`aria-expanded="true"`).

## Gotchas

- Open the site over HTTP, not `file://`: Explore and the matrix fetch `data/explore.json` and show `Could not load the facts` otherwise. `query:` answers are rendered at build time and need no server.
- `--no-model`, or no `.c4` file, renders `model:` embeds as card links and leaves out the Architecture model and Declared vs actual pages, even after an earlier build with the model.
- `atlas build --force` leaves out a walkthrough, diagram, change or eval file that fails to decode; the summary's counts drop by it.
- `atlas build` deletes `build/site` first, so evidence saved inside it is lost.
- A page named `index.md` or `overview.md` becomes Home's intro and replaces the `shop atlas` heading.
