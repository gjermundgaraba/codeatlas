# Architecture rules

An author states architecture invariants in `content/rules.md`, each with a cited reason and a machine-checkable rule block. `atlas rules` evaluates them against the dependency facts, `atlas check` fails on any violation not listed as an exception, and the site's Invariants page shows each rule with its status and evidence.

## Sub-features

- `rules-try` evaluates one draft rule with `--try` before it is written down.
- `rules-run` evaluates `content/rules.md` and lists every violation with `file:line` evidence.
- `rules-exception` accepts a listed `except:` and flags one that no longer matches anything.
- `rules-parse` rejects a malformed file: a non-kebab id, a reason without a citation, a missing rule block.
- `rules-check` makes `atlas check` fail on a violated rule.
- `site-invariants` shows the Invariants page and its Home card.

## How to get to it (user POV)

- `atlas rules [--try "<rule>"] [--json]` from the atlas.
- `atlas check`, which evaluates the same rules.
- `invariants.html` on the built site, in the navigation's Architecture group, once `content/rules.md` exists.

## Driving it with the atlas CLI and agent-browser

Preconditions:

- The README's baseline atlas, without `content/rules.md`.

- **No file.** Run `$A rules; echo $?`. It exits 1 with `atlas: no …/content/rules.md; write one (see \`atlas brief rules\`) or pass --try "<rule>"`.
- **Draft that holds.** Run `$A rules --try "forbid: path:packages/store/** -> path:packages/api/**"`. It prints `try: HOLDS  (2 edges examined; 0 violations, 0 known exceptions)` and exits 0.
- **Draft that fails.** Run `$A rules --try "forbid: path:packages/api/** -> path:packages/store/**"; echo $?`. It prints `try: VIOLATED`, the violation `packages/api/src/server.ts -> packages/store/src/orders.ts  (2 edges)` with evidence `packages/api/src/server.ts:5  handleRequest uses saveOrder` and `packages/api/src/server.ts:1  server.ts imports packages/store/src/orders.ts`, and `1`.
- **Malformed file.** Write `content/rules.md` as `## Bad_Id`, a blank line, `A statement.`, a blank line and `Reason: no citation.`. `$A rules` exits 1 with `rules.md:1: Bad_Id: rule ids are kebab-case, such as web-not-server`, `rules.md:5: Bad_Id: the reason needs a ⟦path#La-Lb⟧ or commit:<sha> citation`, ``rules.md:1: Bad_Id: needs a ```rule block`` and `Bad_Id: INVALID`.
- **A rule with an exception.** Write `content/rules.md` as below. `$A rules` prints `api-not-store: HOLDS WITH EXCEPTIONS  (2 edges examined; 0 violations, 1 known exceptions)` and exits 0; `$A check` prints `rules: 1 (0 hold, 1 hold with 1 known exceptions, 0 violated); …` and `no problems`.

  ````markdown
  ## api-not-store

  The API never reaches into the store package.

  Reason: the API is meant to stay thin ⟦README.md#L3⟧.

  ```rule
  forbid: path:packages/api/** -> path:packages/store/**
  except: packages/api/src/server.ts -> packages/store/src/orders.ts: the one handler stores orders
  ```
  ````

- **Violation fails check.** Remove the `except:` line. `$A check; echo $?` prints `rule api-not-store violated: packages/api/src/server.ts -> packages/store/src/orders.ts at packages/api/src/server.ts:5 (handleRequest uses saveOrder), 2 edges; …` and `1`.
- **Stale exception.** Restore the file and add `except: packages/api/src/server.ts -> packages/store/src/db.ts: stale` under the first exception. `$A rules` prints `stale exception: packages/api/src/server.ts -> packages/store/src/db.ts (matches nothing; remove it)` and exits 1; `$A check` prints `rules.md:1: api-not-store: exception … matches no violation any more; remove it`.
- **Invariants page.** Restore the passing file, `$A build`, and open `invariants.html`. The stats read `1 rules`, `0 hold`, `1 hold with 1 known exceptions`, `0 violated`; the table row reads `api-not-store` with `holds with exceptions`; the rule's panel shows the statement, the reason with a `README.md:3` chip, and the exception's evidence. Home has an `Invariants` card reading `1 architecture rules: 1 hold, 0 violated`.

## Gotchas

- A selector that names nothing the facts know, or a rule that examines no edge, is an error rather than a pass.
- Test files are exempt unless the block says `tests: include`.
- `--try` separates options with `;`, such as `"acyclic: packages/**; level: module"`.
- The statement and the `Reason:` line need a blank line between them, or they join into one paragraph.
- The rule's reason is a claim, so `content/rules.md` adds one to the counts `check` and `build` print.
