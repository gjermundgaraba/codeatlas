# The built site

`atlas build` runs `check`, then writes `build/site/`: a static site whose Home, content pages, architecture model, Structure and history page and All claims page let a reader see the codebase without reading it, every claim opening the code behind it.

## Sub-features

- `build-gate` refuses to build when `check` finds problems, unless `--force`.
- `build-summary` prints the site path and its page, walkthrough, view and claim counts and whether the model viewer built.
- `site-home` shows Home with the system's model view drawn inline, its caption linking the viewer, cards for every section and the trust line.
- `site-page` renders a content page with its claim and audit counts, citation chips, inline diagrams, model views and `query:` answers. Diagrams and model views span the page column, wider than the text. The site draws each diagram, walkthrough and model view at build time as inline SVG at the page's text size, in one `figure.diagram`, and shrinks it to fit the column, down to 85%; past that it scrolls sideways from its left edge, under a `Wider than the page` row whose `‹` and `›` buttons scroll it and are disabled at each end.
- `site-popover` opens the cited lines in a popover from a citation chip or a diagram's box or edge label, never over the side navigation.
- `site-model` shows the Architecture model page with every model view drawn inline and the LikeC4 viewer under `model/`, which opens each view whole and follows the site's theme.
- `site-facts` shows Structure and history: the charts and `facts/SUMMARY.md`.
- `site-claims` lists All claims and verdicts, filterable, counting claims with evidence as cited and the rest, such as an `omits` sentence, as uncited.
- `site-chrome` keeps the side navigation, the theme switch and the narrow-screen menu on every page.

## How to get to it (user POV)

- `atlas build [--force] [--no-model] [--warnings]`, then serve `build/site` as `../SKILL.md` Launch says.
- In the browser: `index.html`, a page per `content/pages/<slug>.md` at `<slug>.html`, and `architecture.html`, `facts.html` and `claims.html`, all linked from the side navigation (`nav[aria-label="Atlas"]`).

## Driving it with the atlas CLI and agent-browser

Preconditions:

- The README's baseline atlas, built with `$A build`, and the site served at `http://127.0.0.1:<port>/`.
- Doctor passes and `curl -sf http://127.0.0.1:<port>/index.html` succeeds.

- **Build.** Run `$A build; echo $?`. It ends `site: …/build/site (1 pages, 0 walkthroughs, 1 views, viewer ok, 5 claims)` and `0`. `build/site/orders.html` and `build/site/model/index.html` exist.
- **Gate.** Change the citation in `content/pages/orders.md` to `⟦packages/api/src/server.ts#L50⟧` and run `$A build; echo $?`. It prints the problem, refuses to build unless `--force`, and exits `1`. `$A build --force` builds. Restore the page and rebuild.
- **Home.** Open `index.html`. The heading reads `shop atlas`, `The system` draws the `containers` model view as an inline `svg.dg`, its `Open in the viewer` link opens `model/index.html#/view/containers/`, and the cards are `Architecture model`, `Structure and history`, `Declared vs actual`, `Explore`, `Dependency matrix` and `Claims and verdicts`. The caption reads `5 claims checked against commit <8 hex>.`, and with audit rows it adds the `audits:` count `check` prints.
- **Content page.** Open `Orders` from the navigation. Its meta reads `1 claims` (the page's own; the diagram's claims belong to `view/order`). At a 1280 px viewport the model view's `figure.diagram` is wider than the text paragraph. At a 900 px viewport its `svg.dg` is at least 85% of its `viewBox` width; when that is wider than the column, `.dg-scroll` scrolls sideways from `scrollLeft` 0 and the figure shows `Wider than the page` with buttons `Scroll the diagram left` (disabled) and `Scroll the diagram right`; clicking the right one scrolls it, and each button is disabled once its end is reached. It has a link `server.ts:3-6`, a `figure.diagram` whose SVG has buttons `handleRequest` and `calls`, a `figure.diagram` whose SVG shows the containers' titles, and the `Who calls saveOrder` answer listing `handleRequest`.
- **Popover.** Click `server.ts:3-6`. A dialog named `Cited lines` shows `packages/api/src/server.ts:3-6` with `return saveOrder(order);`. At a 1000 px viewport the dialog's left edge is right of `nav.side`; in a 1280×240 viewport the dialog stays inside the viewport and its code scrolls. Press Escape; it closes. Click the diagram's `calls` button; the dialog shows `packages/api/src/server.ts:5`.
- **Architecture model.** Open `architecture.html`. It has an `h2` per model view, here `containers`, and `Open in the viewer` links `model/index.html#/view/containers/`, which loads the LikeC4 viewer titled `containers`. At 1280 and 900 px viewports the viewer opens every view fitted whole, with no box under its toolbar or zoom buttons, and at 900 px its `Share`, `Export` and `Toggle color scheme` buttons show and work. In every inline model view, each group's title sits inside its box with no edge drawn across it, and reads in light and dark themes.
- **Structure and history.** Open `facts.html`. Its first headings are `Change hotspots`, `Files that change together`, `Import clusters vs modules`, `Module sizes`, `Ask the graph` and `Summary`, followed by the sections of `facts/SUMMARY.md`.
- **All claims.** Open `claims.html`. The table lists `orders#1`, `view/order#node api`, `view/order#edge 1 api -> store`, `view/order#title` and `model/element/system`, under `5 cited claims` and `0 uncited claims`. Fill the `Filter claims` searchbox with `saveOrder`; only `view/order#edge 1 api -> store` stays visible.
- **Theme and menu.** Click the theme button `dark`; it gets `aria-pressed="true"` and `<html>` gets `data-theme="dark"`; `model/index.html` then opens with `data-mantine-color-scheme="dark"`, and after choosing `light`, with `light`. Below 992 px the navigation folds away; at `agent-browser set viewport 390 844 2`, the `Menu` button (`.menu-toggle`) opens the navigation (`aria-expanded="true"`).

## Gotchas

- Open the site over HTTP, not `file://`: Explore and the matrix fetch `data/explore.json` and show `Could not load the facts` otherwise. `query:` answers are rendered at build time and need no server.
- `--no-model`, or no `.c4` file, renders `model:` embeds as card links and leaves out the Architecture model and Declared vs actual pages, even after an earlier build with the model.
- `atlas build --force` leaves out a walkthrough, diagram, change or eval file that fails to decode; the summary's counts drop by it.
- `atlas build` deletes `build/site` first, so evidence saved inside it is lost.
- A page named `index.md` or `overview.md` becomes Home's intro and replaces the `shop atlas` heading.
