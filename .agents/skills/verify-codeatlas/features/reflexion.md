# Declared vs actual

`atlas reflexion` compares the relations the architecture model declares with the dependencies in the code, at container and component level, and sorts every arrow into convergence, divergence or absence with the `file:line` evidence behind it. The site's Declared vs actual page draws the same comparison.

## Sub-features

- `reflexion-text` prints both levels with each arrow's class and evidence.
- `reflexion-filter` narrows the output with `--level`, `--class` and `--evidence <n>`.
- `reflexion-json` prints the whole result, including relations it cannot check.
- `reflexion-bound` checks a relation into an element bound by `reflexion.bind` or `model.externals`, and lists one from it as not checkable, since code never depends out of a bound element.
- `reflexion-converge` turns a divergence into a convergence once the model declares the relation, and the component arrows under it with it.
- `site-reflexion` shows the Declared vs actual page with a diagram per level and a filterable table whose rows open from their arrows.

## How to get to it (user POV)

- `atlas reflexion [--level container|component] [--class …] [--evidence n] [--json]` from the atlas.
- `atlas check`, which counts divergences and absences as warnings, or problems under `reflexion.strict` in `atlas.json`.
- `reflexion.html` on the built site, in the navigation's Architecture group, and its Home card.

## Driving it with the atlas CLI and agent-browser

Preconditions:

- The README's baseline atlas. Its model declares no relation, so the one real dependency, `system.api -> system.store`, is a divergence.

- **Text.** Run `$A reflexion`. The container level reads `0 convergences, 1 divergences, 0 absences (0 weak)` with `divergence  system.api -> system.store  [not declared]  imports ×1, uses ×1` and evidence at `packages/api/src/server.ts:5` and `:1`; the component level shows `system.api.src -> system.store.src` the same way.
- **Filter.** Run `$A reflexion --level component --class divergence --evidence 1`. After the header, only the component level prints, with one evidence line and `… 1 more`.
- **Converge.** Write `content/model/intent.c4` as below. `$A reflexion` reads `1 convergences, 0 divergences` at both levels, with `[declared 'saves orders']` and `[allowed by system.api -> system.store]`, and `$A check` prints no `reflexion:` line. Delete the file.

  ```c4
  model {
    system.api -> system.store 'saves orders' {
      metadata {
        evidence '⟦packages/api/src/server.ts#L5⟧'
      }
    }
  }
  ```

- **Bound source.** Set `"reflexion": {"bind": [{"element": "payments", "imports": ["^stripe$"]}]}` in `atlas.json`, and write `content/model/intent.c4` with `payments = external 'Payments'` and `payments -> system.api 'confirms payments'`, each citing `⟦packages/api/src/server.ts#L5⟧`. `$A reflexion` reports no absence and lists `payments -> system.api 'confirms payments': payments is bound, and the code shows dependencies into a bound element, never out of it` under `not checkable:`. Delete the file and the setting.
- **JSON.** Run `$A reflexion --json`. It parses, `levels.container` has one row with `"class":"divergence"`, and `unchecked` is `[]`.
- **Page.** `$A build`, then open `reflexion.html`. It has images named `Reflexion arrows between containers` and `… components`, each with a `path.rx-arrow.divergence`, and the row `#rx-container-0` reads `api → store`. Click a point on the container arrow; the row gets class `sel` and its details open. Fill the `Filter rows` searchbox with `zzz`; the row hides, and with `store` it shows again.

## Gotchas

- Reflexion reads `facts/model-map.json` from `analyze`; `check` runs it only when `content/model/` has `.c4` files.
- Weak edges count as present: a type-only divergence from one file pair does not warn while `reflexion.weak` is `allow`, the default.
- A curved arrow's bounding-box center is off its stroke, so a selector click misses it; click a point from `getPointAtLength` mapped through `getScreenCTM`.
