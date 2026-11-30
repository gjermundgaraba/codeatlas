# Rules brief: architecture invariants the dependency graph checks

You are writing the architecture rules for the repository at {{TARGET}}: 8–15 invariants such as "nothing in the domain code touches the database" or "the browser app never imports server code", each with its reason and a machine-checkable form that `atlas check` evaluates against the dependency facts on every run. Write them to `{{ATLAS}}/content/rules.md`. Then you check the architecture model's declared dependencies against the code the same way ("Declared vs actual" below). Never write into the target. The reader of the result is {{READER}}; the rules tell them which boundaries hold and which the code already crosses.

You propose; the graph decides. Keep only rules that hold today, or whose violations you record as known exceptions with a reason. A rule you cannot state with a reason from the repository is not an invariant; leave it out.

## Where rules come from

Read these first, in this order, and keep notes of every rule-like sentence with its file and lines:

1. The repository's own guidance: `AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md`, `ARCHITECTURE.md`, ADRs (`docs/adr/`, `docs/decisions/`), and package READMEs. `{{ATLAS}}/facts/inventory.json` lists them under `ruleFiles` and `docs`. Sentences such as "X lives in Y", "only Z talks to the database", "keep the runtime in one file so tests can import the rest" are rules.
2. Existing enforcement: dependency-cruiser, import-linter, tach, Nx or ESLint/oxlint boundary configs, `CODEOWNERS`, lint plugins in the repository. A rule an existing linter already enforces is still worth stating here if the graph can check it, but say which linter owns it.
3. The structure itself: `{{ATLAS}}/facts/SUMMARY.md`, `facts/module-edges.json` and `atlas query cycles`. A boundary the code respects everywhere, such as a shared package that imports nothing from the apps, is a candidate even when no document states it; its reason then cites the code that shows the design (the package manifest, the barrel file, the one place that crosses on purpose), and you say in the statement that the rule is inferred from the code.

Aim for a mix: package and app boundaries, layering inside the main app (domain code vs adapters vs the composition root), external systems (database, HTTP clients, SDKs) confined to their adapters, test-only and dev-only code kept out of production, and acyclic scopes.

## The file format

`content/rules.md` is Markdown. An optional intro goes before the first rule. Each rule is one `## <id>` section with a kebab-case id, then a one-sentence statement, then a `Reason:` paragraph with at least one citation, then one fenced block whose language is `rule`:

````markdown
## domain-no-sql

Domain code in `src/billing/` never talks to the database directly; it goes through the store ports.

Reason: the contributing guide puts every SQL adapter under `src/adapters/` ⟦CONTRIBUTING.md#L31-L34⟧.

```rule
forbid: path:src/billing/** -> external:SqlClient, package:pg
except: src/billing/report.ts -> pg: the nightly report reads a view directly; ticket BILL-12 moves it
```
````

Citations are `⟦path#La-Lb⟧` against the target, exactly as on every other atlas page, and `atlas check` verifies them. Cite the sentence that states the rule, or the code that shows the design, not a comment that restates it.

A rule block has one rule line and optional options:

- `forbid: <A> -> <B>`: nothing matching A depends on anything matching B.
- `only: <A> -> <B>`: only A (and B itself) may depend on B. Use it for "only the adapters touch the SDK".
- `independent: <A>, <B>, …`: none of them depends on another, for sibling features.
- `acyclic: <scope>` with `level: file | module | component | package`: no dependency cycle inside the scope at that granularity (default: file).
- `edges: …`: which facts count. `all` (default for every rule but acyclic), `runtime` (everything except type-only imports and type references; default for acyclic), `imports`, `refs`, `units`, `types`, or single kinds: `import`, `import-type`, `package`, `package-type`, `ref`, `ref-type`, `yields`, `composes`, `provides`. Use `runtime` when the reason is about what runs or ships (a bundle, a process), and `all` when it is about who may know about whom.
- `tests: include`: also check edges from test files, which are exempt by default.
- `except: <from> -> <to>: <reason>`: a known violation. Each side is a glob over the violation's file path, or a declaration, unit, external service or package name. For acyclic rules, an exception names one edge of the cycle (`module-a -> module-b`) and removes it.

A side (A, B, scope) is a comma list of selectors; `!` before one excludes it:

- `path:<glob>`: files; `**` and `*` work, and a bare directory matches everything under it. A value with `/` or `*` and no prefix is a path.
- `module:<name>`: a module from `facts/modules.json`.
- `component:<container.component>` or `component:<container>`: a component of the architecture model (`atlas.json` `model`).
- `unit:<name>`: a declaration or Effect unit by name, such as a service `Payments`, its layer `Payments.layer`, or any top-level function.
- `external:<name>`: an external Effect service such as `SqlClient` or `HttpClient` from `facts/units.json`. A layer that `yield*`s it depends on it.
- `package:<glob>`: a third-party import specifier, such as `pg`, `node:fs` or `@aws-sdk/*`. A bare name also matches its subpaths (`effect` matches `effect/Schema`), and `*` crosses `/`, so `package:*` is every package and `@aws-sdk/*` covers their subpaths too. `package:<glob>#<name>` selects one named import, such as `package:effect/sql#SqlSchema`.

Not every repository has every fact: without TypeScript there is no declaration graph (`unit:` finds nothing) and without Effect there are no units (`external:` finds nothing), but paths, modules, components and packages work for every language with an import graph. A selector that matches nothing is an error, and so is a side that matches no edge the rule examines once its `!` exclusions, `tests:` and `edges:` apply, so a rule cannot pass by checking nothing.

## How to work

1. Draft each candidate and test it before writing it down: `node <codeatlas>/bin/atlas.ts rules --try "forbid: path:src/billing/** -> package:pg"` (separate options with `;`, such as `"acyclic: src/**; level: module"`) prints whether it holds, how many edges it examined, and every violation with `file:line` evidence. Use `atlas query why <a> <b>` and `atlas query path <a> <b>` to understand a violation.
2. A rule that examined 0 edges proves nothing, unless the rule is that A has no dependencies of that kind at all; otherwise tighten its selectors until it examines the code it is about.
3. For each violation, read the cited line. Then decide:
   - It is a real, accepted crossing that the guidance names or the code plainly intends (a composition root that wires everything, a documented exception): record it as `except:` with the reason, citing the guidance in the rule's prose when it names the exception.
   - It is a narrow rule written too wide: narrow the selectors or the edge kinds, and say what the rule covers.
   - It contradicts the stated rule and nothing excuses it: still record it as `except:`, with a reason that starts with `drift:` and says what the guidance requires, so the Invariants page shows it as an open violation the team should fix. Do not drop a rule because the code breaks it once; that is the most useful finding.
   - It is too many to list (more than about five): the rule does not hold; drop it, and mention it in your final message.
4. Write the rules to `{{ATLAS}}/content/rules.md`, then run `node <codeatlas>/bin/atlas.ts rules` (every rule must hold, alone or with its exceptions, and no exception may be stale) and `node <codeatlas>/bin/atlas.ts check` (the citations must verify). The site's Invariants page shows each rule with its status and evidence after `atlas build`.

## Declared vs actual

Once `content/rules.md` holds, do the same for the architecture model: compare the dependencies it declares between components with the code, and declare the intended ones. The Model writer edits `system.c4`, `deployment.c4` and `views.c4` alongside you; you own `content/model/intended.c4` and `reflexion` in `atlas.json`. When `atlas reflexion` fails on a file you did not write, the Model writer is mid-edit: wait a minute and run it again.

`atlas reflexion` compares the declared architecture with the dependencies the code has (a reflexion model, Murphy and Notkin):

- Declared: the hand-owned relations in `content/model/*.c4`. `components.generated.c4` is written from the import graph by `atlas analyze`, so its relations, tagged `#generated`, are what the code has, not declarations.
- Mapping: files belong to containers and components by `atlas.json` `model.containers` and `model.components`. An element outside the code, such as an external system or a store, can be bound to the external packages the code imports, or to the external Effect services it yields (`units.json` `externals`), in `atlas.json`:

  ```json
  "reflexion": { "bind": [{ "element": "paymentsApi", "imports": ["^stripe$"] }] },
  "model": { "externals": { "SqlClient.SqlClient": { "element": "system.ordersDb" } } }
  ```

  The Calibrate stage sets `model.externals`; you add `reflexion.bind`.

- Actual: file imports, declaration references and, for Effect code, services: code that yields a service depends on the layer that provides it, even when no import connects them.

Each pair of elements is a convergence (declared and present), a divergence (present, not declared) or an absence (declared, not present), per component and per container. A relation declared between parents, such as `system.web -> system.shared`, allows every pair below it. A weak pair (only type-only evidence, from one file pair) counts as present but does not warn.

1. Run `atlas reflexion --evidence 3` and read it whole. `atlas reflexion --json` has every item with `file`, `line`, `kind` and `detail`. List the relations it reports as not checkable; bind those you can to a package or service that only that element uses, with `reflexion.bind` in `atlas.json`, which `atlas check` reads directly. Do not bind a generic client (an HTTP client, an MCP client) to one system when other components use it to reach others.
2. For every absence, open the declared relation's evidence and the code. Decide whether the relation is wrong (the dependency goes through another component, or was never there), wrongly placed (the code that has it is mapped to another component), or real and missing in the code. A wrong relation in the Model writer's files is theirs to fix: name it in your final message.
3. For every divergence that is not weak, open two or three of its evidence lines. Decide whether it is drift (the code reaches somewhere the design says it should not: a feature importing the app shell, a domain reaching into another domain's storage, a dependency cycle between components) or a gap in the declared model (an intended dependency nobody declared, or a mapping rule that puts a shared file in the wrong component).
4. Fix the model, not the code: declare intended relations in `content/model/intended.c4`, with `source` and `evidence` like any other relation (cite the doc or the code that states the intent); they show on Declared vs actual and the hand-owned views, not in the generated component views, so none has to be left out to fit a view budget; and sort a misplaced file as drift, naming where it belongs. Never declare a relation only because the code has it: a declaration is a statement of intent, and the evidence must say whose. Declare intent at the level its source states it: a relation between two folder components or two containers allows every pair below them, so a layering such as "features use the platform adapters" is one declaration, not one per pair of units, and a divergence it allows needs no relation of its own.

Your final message lists each rule's id, its status (holds, or holds with N exceptions), and for each exception the `file:line` and why it is allowed or drift; then the candidates you dropped and why. Then, with `file:line` evidence for each: the declared relations that hold, the absences and what each one is, the divergences you judged to be drift, the divergences you judged to be model gaps with the relation you declared for each, what is still not checkable and why, and the misplaced files.
