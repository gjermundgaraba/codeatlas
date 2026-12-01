# Declared vs actual

`atlas reflexion` compares the relations the architecture model declares with the dependencies in the code, at container and component level, and at unit level for each relation declared between units, and sorts every arrow into convergence, absence or divergence, and each divergence into drift, undocumented or unjudged by `atlas.json` `reflexion.drift` and `reflexion.undocumented`, with the `file:line` evidence behind it. The site's Declared vs actual page draws the same comparison.

## Sub-features

- `reflexion-text` prints both levels with each arrow's class and evidence.
- `reflexion-filter` narrows the output with `--level`, `--class` and `--evidence <n>`; every mode starts with each level's totals.
- `reflexion-json` prints the whole result, including relations it cannot check.
- `reflexion-bound` checks a relation into an element bound by `reflexion.bind` or `model.externals`, and lists one from it, or from a person, as not checkable, since the code only shows dependencies that start in it.
- `reflexion-unit` attributes each dependency to the unit that owns its declaration (`facts/unit-map.json`), so a relation declared on a unit is met only by that unit's own code; the unit level lists only those relations, and undeclared dependencies show one level up.
- `reflexion-converge` turns a divergence into a convergence once the model declares the relation, and the component arrows under it with it; a relation tagged `#fromParent` or `#toParent` is declared from its target's parent or to its source's parent.
- `reflexion-judged` makes a divergence drift or undocumented when an entry in `reflexion.drift` or `reflexion.undocumented` covers it or lifts to it; drift wins, and the text lists undocumented rows only with `--class undocumented`.
- `site-reflexion` shows the Declared vs actual page with a Drift section at the top when any row is drift, a diagram per level and a filterable table, drift rows first, whose rows open from their arrows; arrows into one element arrive at least 60° apart, so their heads never overlap.

## How to get to it (user POV)

- `atlas reflexion [--level container|component|unit] [--class …] [--evidence n] [--json]` from the atlas.
- `atlas check`, which fails a divergence that is not weak until it is declared or listed under `reflexion.drift` or `reflexion.undocumented` in `atlas.json`, and fails an absence until the model drops it or `reflexion.drift` lists it.
- `reflexion.html` on the built site, in the navigation's Architecture group, and its Home card.

## Driving it with the atlas CLI and agent-browser

Preconditions:

- The README's baseline atlas with `content/model/intended.c4` deleted, so the model declares no relation and the one real dependency, `system.api -> system.store`, is a divergence.

- **Text.** Run `$A reflexion`. The container level reads `0 drift, 1 divergence (0 weak), 0 absences, 0 undocumented, 0 convergences` with `divergence  system.api -> system.store  [not declared]  uses ×1` and evidence at `packages/api/src/server.ts:5` (the import on `:1` is carried by that reference); the component level shows `system.api.src -> system.store.src` the same way.
- **Filter.** Run `$A reflexion --level component --class divergence --evidence 1`. After the header, only the component level prints, with its one evidence line. The totals of every level print under the header, before the rows.
- **Converge.** Write `content/model/intent.c4` as below. `$A reflexion` lists no rows, and `$A reflexion --class convergence` reads `0 divergences (0 weak), 0 absences, 0 undocumented, 1 convergence` at both levels, with `[declared 'saves orders']` and `[allowed by system.api -> system.store]`, and `$A check` prints no `reflexion:` line. Delete the file. Tag the relation `#fromParent` instead: the same two arrows converge, each `[allowed by system.api -> system.store #fromParent]`, the relation as the file declares it. Delete it.

  ```c4
  model {
    system.api -> system.store 'saves orders' {
      metadata {
        evidence '⟦packages/api/src/server.ts#L5⟧'
      }
    }
  }
  ```

- **Bound source.** Set `"reflexion": {"bind": [{"element": "payments", "imports": ["^stripe$"]}]}` in `atlas.json`, and write `content/model/intent.c4` with `payments = external 'Payments'` and `payments -> system.api 'confirms payments'`, each citing `⟦packages/api/src/server.ts#L5⟧`. `$A reflexion` reports no absence, its header says `1 not checkable (1 start outside the code)`, and it lists `outside  payments -> system.api 'confirms payments': payments is outside the code, and the code only shows dependencies that start in it` under `not checkable:`. `$A build --force`: `reflexion.html` reads `Not checkable: 1 start outside the code.` under its tiles, linking to the section that lists it. Delete the file and the setting.
- **Runtime.** Declare `system.store -> system.api 'calls back over HTTP'` with `#runtime` and evidence `⟦packages/api/src/server.ts#L3⟧`. `$A reflexion` lists it under `not checkable:` as `runtime`, and no absence. Declare `system.api -> system.store 'saves orders over HTTP'` with `#runtime` too: it is a container convergence and not under `not checkable:`. Delete both.
- **Unit level.** Set `"componentsFrom": "units"` under `model` in `atlas.json`, then commit two Effect services to `$REPO` in `packages/store/src` and one in `packages/api/src` that yields one of them, and run `$A analyze` in a new disposable atlas (the recipe commits). `facts/unit-map.json` maps each service's declarations to `<container>.<area>.<unit>`. Declare `system.api.src.<user> -> system.store.src.<used>` and `system.api.src.<other> -> system.store.src.<used>` for a third api service that yields nothing; `$A reflexion --level unit` shows the first as a convergence and the second as an absence.
- **Judged.** Set `"reflexion": {"undocumented": [{"from": "system.api", "to": "system.store"}], "drift": [{"from": "system.api.src", "to": "system.store.src", "why": "the API should queue orders"}]}`. `$A reflexion` lists `drift  system.api.src -> system.store.src  [drift: the API should queue orders]`, and the container row is drift too. Remove the drift entry: `$A reflexion` lists no rows, `--class undocumented` lists both with `[no guidance states it]`. Put the drift entry back for **Page**, then remove the setting. Then, with the baseline's `intended.c4` back, declare `system.store -> system.api 'calls back'` citing `⟦README.md#L3⟧` in `content/model/absent.c4`: `$A check` lists `1 pending`, `reflexion absence (container): declared system.store -> system.api 'calls back' has no dependency in the code; fix the relation in content/model, or judge it in atlas.json reflexion.drift`, and an undocumented entry for that pair fails as matching no divergence. A drift entry for it passes, and the page draws its arrow dashed red. Delete the file and the setting.
- **JSON.** Run `$A reflexion --json`. It parses, `levels.container` has one row with `"class":"divergence"`, and `unchecked` is `[]`.
- **Page.** With the drift entry from **Judged**, `$A build --force` and open `reflexion.html`: a `Drift: the code breaks a stated design` section sits above the tiles' first level heading, one item `the API should queue orders` linking to both rows, and each table starts with its drift row. Without the setting, open `reflexion.html`. It has images named `Reflexion arrows between containers` and `… components`, each with a `path.rx-arrow.divergence`, and the row `#rx-container-0` reads `api → store`. Click a point on the container arrow; the row gets class `sel` and its details open. Fill the `Filter rows` searchbox with `zzz`; the row hides, and with `store` it shows again.

## Gotchas

- Reflexion reads `facts/model-map.json` and `facts/unit-map.json` from `analyze`; `check` runs it only when `content/model/` has `.c4` files.
- Weak edges count as present: a type-only divergence from one file pair needs no verdict.
- A curved arrow's bounding-box center is off its stroke, so a selector click misses it; click a point from `getPointAtLength` mapped through `getScreenCTM`.
