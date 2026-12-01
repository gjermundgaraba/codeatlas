# codeatlas verification map

The maintained source for verifying what an atlas author meets: the `atlas` CLI and the static site `atlas build` writes. Read this index, then drive the feature file for the surface a change touches. `../SKILL.md` owns Launch, Doctor, the disposable atlas, how to drive the site and where evidence goes; this map assumes them.

## Baseline

Every recipe starts from a disposable atlas made as `../SKILL.md` says, with `$ATLAS` and `$A` set and `analyze` run, plus `REPO="$(dirname "$ATLAS")/shop"` and the content below, unless its preconditions say otherwise. From `$ATLAS`:

```sh
cat > content/model/views.c4 <<'EOF'
views {
  view containers {
    include system, system.*
  }
}
EOF
cat > content/views/order.json <<'EOF'
{"title":"An order reaches the store in one call","nodes":[{"id":"api","label":"handleRequest","evidence":"packages/api/src/server.ts#L3-L6"},{"id":"store","label":"saveOrder"}],"edges":[{"from":"api","to":"store","label":"calls","evidence":"packages/api/src/server.ts#L5"}]}
EOF
cat > content/pages/orders.md <<'EOF'
# Orders

The API hands each order to the store. ⟦packages/api/src/server.ts#L3-L6⟧

![Flow](view:order)

![Containers](model:containers)

![Who calls saveOrder](query:uses?thing=saveOrder)
EOF
$A check
```

`check` prints `no problems`. The fixture's target `$REPO` is a git repository with one commit; its files are `packages/api/src/{server,health}.ts` and `packages/store/src/{orders,db}.ts`.

## Driving conventions

- Run every CLI command from `$ATLAS` as `$A <command>` and record its exit code: `check`, `rules` and `build` signal problems through it, not only through their last line.
- Prefer the handles the feature files name (ARIA roles and labels, `data-mount` hosts, link text) over CSS position.
- Undo what a recipe adds to `content/` before the next one; leftover files change the claim counts. A recipe that commits to `$REPO` gets a new disposable atlas, since the baseline assumes one commit.
- A content change is proven by a second view of it: `check` output and the built page, not one of them.
- Report an entry point you could not drive with the command you ran and what was missing; never report it verified through another entry point.

## Feature entry contract

Each feature file starts with an H1 and one paragraph on what the author gets, then exactly four H2s in this order: `Sub-features` (short IDs, one line each), `How to get to it (user POV)` (every entry point), `Driving it with the atlas CLI and agent-browser` (starts with `Preconditions:`, then labeled bullets pairing an action with its exact command and observable result), and `Gotchas`.

## Features

- [Set up an atlas](./setup.md): `init`, `analyze`, `status`, `model` and `brief`.
- [The content gate](./check.md): `check`, its problems, audits and warnings.
- [The built site](./site.md): `build`, Home, content pages with citation popovers and diagrams, the architecture model, Structure and history, and All claims.
- [Structural questions](./query.md): `query`, the Explore and Dependency matrix pages, and `query:` embeds.
- [Architecture rules](./rules.md): `rules` and the Invariants page.
- [Declared vs actual](./reflexion.md): `reflexion` and its page.
- [Flow walkthroughs](./flow.md): `flow` and the walkthrough player.
- [Change pages](./diff.md): `diff` and the change page.
- [Drift after new commits](./refresh.md): `refresh` and its stale counts on the site.
