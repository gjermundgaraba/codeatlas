# Architecture rules

An author states architecture invariants in `content/rules.md`, each with a cited reason and a machine-checkable rule block. `atlas rules` evaluates them against the dependency facts, `atlas check` fails on any violation not listed as an exception, and the site's Invariants page shows each rule with its status and evidence.

## Sub-features

- `rules-try` evaluates one draft rule with `--try` before it is written down. Its line counts the edges examined and, when it skips any, the edges from test files it skipped.
- `rules-run` evaluates `content/rules.md` and lists every violation with `file:line` evidence.
- `rules-exception` accepts a listed `except:`, counts it once however many file pairs it excuses, and flags one that no longer matches anything at its own line.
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

- **No file.** Run `$A rules; echo $?`. It exits 1, naming the missing `content/rules.md` and `--try`.
- **Draft that holds.** Run `$A rules --try "forbid: path:packages/store/** -> path:packages/api/**"`. It prints `try: HOLDS  (2 edges examined; 0 violations, 0 known exceptions)` and exits 0.
- **Draft that fails.** Run `$A rules --try "forbid: path:packages/api/** -> path:packages/store/**"; echo $?`. It prints `try: VIOLATED` and the violation `server.ts -> orders.ts` with evidence at `packages/api/src/server.ts:5` (the reference) and `:1` (the import), and exits `1`.
- **Draft positions and one-line exceptions.** Run `$A rules --try "forbid: path:packages/api/** -> path:packages/store/**; except: bogus:api -> *: typo"`. The error reads `--try option 2: "bogus:api" is not a selector`. With `except: packages/api/src/server.ts, packages/api/src/health.ts -> *: ok` instead, it prints `HOLDS WITH EXCEPTIONS  (… 1 known exception)` and `exception at --try option 2: … — ok` with the excused pair indented under it.
- **`only` that examines nothing.** Run `$A rules --try "only: path:packages/api/src/server.ts -> path:packages/api/**"`. It is `INVALID` with `--try: examines no edge …; only: A -> B skips edges that start inside B or in the file of the B they reach, so to limit what B's own files do, write forbid: B, !A -> <target>`.
- **A service selector on the wrong edges.** Run `$A rules --try "forbid: path:packages/** -> external:SqlClient; edges: wires"`. It is `INVALID` with `external:SqlClient matches nothing …` on the baseline fixture, which has no Effect code; on an Effect repository whose layers wire in a library layer, it reads `… is only on needs edges, which the rule's edges: leaves out; edges of those kinds reach external:<Library>.layer, …`, naming the layers a `wires` rule can select.
- **Malformed file.** Write `content/rules.md` as `## Bad_Id`, a blank line, `A statement.`, a blank line and `Reason: no citation.`. `$A rules` exits 1 with `rules.md:1: Bad_Id: rule ids are kebab-case, such as web-not-server`, `rules.md:5: Bad_Id: the reason needs a ⟦path#La-Lb⟧ or commit:<sha> citation`, ``rules.md:1: Bad_Id: needs a ```rule block`` and `Bad_Id: INVALID`.
- **A rule with an exception.** Write `content/rules.md` as below. `$A rules` prints `api-not-store: HOLDS WITH EXCEPTIONS  (2 edges examined; 0 violations, 1 known exception)` and exits 0; `$A check` prints `rules: 1 (1 holds with 1 known exception); …` and `no problems`.

  ````markdown
  ## api-not-store

  The API never reaches into the store package.

  Reason: the API is meant to stay thin ⟦README.md#L3⟧.

  ```rule
  forbid: path:packages/api/** -> path:packages/store/**
  except: packages/api/src/server.ts -> packages/store/src/orders.ts: the one handler stores orders
  ```
  ````

- **Violation fails check.** Remove the `except:` line. `$A check; echo $?` reports `rule api-not-store violated` with the edge and its line, and `1`.
- **Stale exception.** Restore the file and add `except: packages/api/src/server.ts -> packages/store/src/db.ts: stale` under the first exception (line 10). `$A rules` lists it as `stale exception at rules.md:10` and exits 1; `$A check` reports `rules.md:10: api-not-store: exception … matches no violation any more` and exits 1.
- **Invariants page.** Restore the passing file, `$A build`, and open `invariants.html`. The stats read `1 rule` and `1 holds with 1 known exception`; the table row reads `api-not-store` with `holds with exceptions`; the rule's panel shows the statement, the reason with a `README.md:3` chip, and one known exception, `packages/api/src/server.ts → packages/store/src/orders.ts, allowed because: the one handler stores orders`, with its evidence. Home has an `Invariants` card reading `1 architecture rule: 1 holds with 1 known exception`, the sentence `atlas rules` ends with.

## Gotchas

- A selector that names nothing the facts know, or a rule that examines no edge, is an error rather than a pass.
- Test files are exempt unless the block says `tests: include`.
- `--try` separates options with `;`, such as `"acyclic: packages/**; level: module"`; its errors name the option by number from 1.
- An `except:` side writes `kind:value` with no space after the colon: the reason starts at the first `: ` after `->`.
- The statement and the `Reason:` line need a blank line between them, or they join into one paragraph.
- The rule's reason is a claim, so `content/rules.md` adds one to the counts `check` and `build` print.
