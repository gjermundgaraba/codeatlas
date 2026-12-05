# Rules brief: architecture invariants the dependency graph checks

You are writing the architecture rules for the repository at {{TARGET}}: 8–15 invariants such as "nothing in the domain code touches the database" or "the browser app never imports server code", each with its reason and a machine-checkable form that `atlas check` evaluates against the dependency facts on every run. Write them to `{{ATLAS}}/content/rules.md`. Never write into the target. The reader of the result is {{READER}}; the rules tell them which boundaries hold and which the code already crosses.

{{SOURCES}}

{{TIMELINE}}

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
except: src/billing/report.ts -> package:pg: the nightly report reads a view directly; ticket BILL-12 moves it
```
````

The statement and the `Reason:` are claims, held to Citations below: the reason cites the sentence that states the rule, or the code that shows the design, and the statement says what the rule block checks, its exceptions included.

A rule block has one rule line and optional options:

- `forbid: <A> -> <B>`: nothing matching A depends on anything matching B.
- `only: <A> -> <B>`: only A (and B itself) may depend on B. Use it for "only the adapters touch the SDK". It examines only edges into B from outside B and from the files that hold the B they reach, so it cannot say what B's own files do: "only the composition root wires layers in `src/`" is `forbid: path:src/**, !component:server.composition -> unit:*, external:*; edges: wires`.
- `independent: <A>, <B>, …`: none of them depends on another, for sibling features.
- `acyclic: <scope>` with `level: file | module | component | package`: no dependency cycle inside the scope at that granularity (default: file).
- `edges: …`: which facts count. `all` (default for every rule but acyclic), `runtime` (everything except type-only imports and type references; default for acyclic), `imports`, `refs`, `units`, `types`, or single kinds: `import`, `import-type`, `package`, `package-type`, `ref`, `ref-type`, `needs` (code that `yield*`s an Effect service or external), `wires` (a layer that composes another, or a library layer such as `FetchHttpClient.layer` passed to `Layer.provide`), `provides` (a layer that provides a service). Use `runtime` when the reason is about what runs or ships (a bundle, a process), and `all` when it is about who may know about whom.
- `tests: include`: also check edges from test files, which are exempt by default. `files.json` marks each test file with `test`: by its name or folder, or because it imports a test runner such as `vitest`. Units are found in production code only, so test files have no `needs`, `wires` or `provides` edges to include.
- `except: <from> -> <to>: <reason>`: a known violation. Each side is a selector list like the rule's own sides (below), matched against the violating edge's two ends; `*` matches any end, as in `except: src/scripts/seed.ts -> *: the seed script runs outside the app`. One `except:` line is one known exception however many file pairs it excuses. For acyclic rules, each side is instead one glob over the keys at the rule's `level`, naming one edge of the cycle (`module-a -> module-b`), and the exception removes it.

A side (A, B, scope) is a comma list of selectors; `!` before one excludes it, and a bare `*` is anything:

- `path:<glob>`: files; `**` and `*` work, and a bare directory matches everything under it. A value with no prefix is a path, so `apps` is `path:apps`.
- `module:<name>`: a module from `facts/modules.json`.
- `component:<container.component>` or `component:<container>`: a component of the architecture model (`atlas.json` `model`).
- `unit:<name>`: a declaration or Effect unit by name, such as a service `Payments`, its layer `Payments.layer`, or any top-level function, but not a name inside one, such as a local function or a named generator, so select the unit that holds it; `unit:<path>#<name>` names it in one file or folder, and the name takes `*`, as in `unit:src/**#*Live`. A layer wiring an unexported layer of its own file stays inside that file, so it is no `wires` edge.
- `external:<name>`: an external Effect service such as `SqlClient` or `HttpClient` from `facts/units.json`, which a layer that `yield*`s it `needs`, or a library layer such as `PgClient.layer`, which the layer passing it to `Layer.provide` `wires`; so `edges: wires` asks who provides an external through a library layer.
- `package:<glob>`: a third-party import specifier, such as `pg`, `node:fs` or `@aws-sdk/*`. A bare name also matches its subpaths (`effect` matches `effect/Schema`), and `*` crosses `/`, so `package:*` is every package and `@aws-sdk/*` covers their subpaths too. `package:<glob>#<name>` selects named imports, such as `package:effect/sql#SqlSchema` or `package:effect/http#HttpClient*`, and the members used through them: `import { Schema } from "effect"` then `Schema.Struct` is `package:effect#Schema.Struct`, which `package:effect#Schema` also covers, and `import * as Fetch from "@effect/platform/FetchHttpClient"` then `Fetch.layer` is `package:@effect/platform/FetchHttpClient#layer`. A package selector matches imports only, never the Effect services a package provides; select those with `external:`. In TypeScript a package import starts at each declaration that uses it, so `unit:X -> package:pg` works and its evidence cites the line that uses it.

Not every repository has every fact: without TypeScript there is no declaration graph (`unit:` finds nothing) and without Effect there are no units (`external:` finds nothing), but paths, modules, components and packages work for every language with an import graph. A selector must name something the facts know, any file or a package, unit or service on an edge of the rule's `edges:` kinds, so a typo is an error, and its error cannot tell a misspelt name from one the code lacks: look the name up with `atlas query uses <name>` or in the imports in `facts/`; a file need not be imported, so "production never imports `testing.ts`" is a `forbid` that holds when only tests import it, while a package nobody imports cannot be named. A rule that examines no edge once its `!` exclusions, `tests:` and `edges:` apply is an error too, so a rule cannot pass by checking nothing; fix its selectors until it examines the code it is about.

{{CITATIONS}}

## How to work

1. Draft each candidate and test it before writing it down: `node <codeatlas>/bin/atlas.ts rules --try "forbid: path:src/billing/** -> package:pg"` (separate options with `;`, such as `"acyclic: src/**; level: module"`) prints whether it holds, how many edges it examined, and every violation with `file:line` evidence. Use `atlas query why <a> <b>` and `atlas query path <a> <b>` to understand a violation. Select everything the guidance's sentence covers, not only what is easy to name: "layers are composed only in `main.ts`" covers library layers such as `PgClient.layer` as much as the repository's own, and `unit:*` never examines a library layer, so its target is `unit:*, external:*` with `edges: wires`. Narrow a rule only where the guidance itself does, such as to the repository's own layers, and then say so in the statement and cite it.
2. For each violation, read the cited line. A dependency the repository's guidance states, such as a sentence in `AGENTS.md` that has one part hand work to another, is intended even where a more general principle, such as no cycles between modules, forbids it; drift is a dependency that breaks a rule the guidance states, unless the guidance names it as an exception to that rule: an exception excuses only the rule it names, so one about where a part lives does not excuse how it depends on others. Then decide:
   - It is intended, as above, or the guidance names it as an exception to the rule, or, for a rule you inferred from the code, the code plainly intends it: record it as `except:` with the reason, citing the guidance in the rule's prose when it names the exception.
   - It is a narrow rule written too wide: narrow the selectors or the edge kinds, and say what the rule covers. A composition root of several files, such as `main.ts` and the files it imports to wire layers, is one `!component:` selector naming the model component that holds them (or a `!path:` for each), named in the rule's reason, rather than an `except:` line per file.
   - It contradicts the stated rule and the guidance states no intent for it: still record it as `except:`, with a reason that starts with `drift:` and says what the guidance requires, so the Invariants page shows it as an open violation the team should fix. Do not drop a rule because the code breaks it once; that is the most useful finding.
   - It is too many to list (more than about five): the rule does not hold; drop it, and mention it in your final message.
3. Write the rules to `{{ATLAS}}/content/rules.md`, then run `node <codeatlas>/bin/atlas.ts rules` (every rule must hold, alone or with its exceptions, and no exception may be stale) and `node <codeatlas>/bin/atlas.ts check` (the citations must verify). The site's Invariants page shows each rule with its status and evidence after `atlas build`.

Your final message lists each rule's id, its status (holds, or holds with N exceptions), and for each exception the `file:line` and why it is allowed or drift; then the candidates you dropped and why.
