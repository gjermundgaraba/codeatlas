import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { makeFixture } from "./fixture.mjs";

let f;
before(() => {
  f = makeFixture();
  const a = f.atlas("analyze");
  assert.equal(a.code, 0, a.out);
});
after(() => f?.cleanup());

test("a claim audited wrong passes check only once rewritten or re-audited, and a re-audit counts", () => {
  f.write("content/pages/overview.md", "# Overview\n\nThe API stores each order in a database table. ⟦packages/api/src/server.ts#L3-L6⟧\n");
  const first = f.atlas("check");
  assert.equal(first.code, 0, first.out);
  const firstClaims = fs.readFileSync(path.join(f.dir, "build/claims.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const claim = firstClaims.find((c) => c.page === "overview"), modelClaim = firstClaims.find((c) => c.kind === "model");
  const row = { id: claim.id, key: claim.key, text: claim.claim, verdict: "wrong", note: "it is an in-memory array", by: "v1" };
  f.write("content/audits/v1.jsonl", [row, { ...row, by: undefined }].map((r) => JSON.stringify(r)).join("\n") + "\n");
  const malformed = f.atlas("check");
  assert.equal(malformed.code, 1, malformed.out);
  assert.match(malformed.out, /v1\.jsonl:2: Missing key \(by\)/);
  f.write("content/audits/v1.jsonl", JSON.stringify(row) + "\n");
  assert.match(f.atlas("check").out, /audited wrong: it is an in-memory array; rewrite or delete the claim, which retires this row, or, if its text stays, have the verifier re-audit it/);
  f.write("content/audits/v1.jsonl", [row, { ...row, verdict: "confirmed", note: "" }].map((r) => JSON.stringify(r)).join("\n") + "\n");
  assert.match(f.atlas("check").out, /audits: 1 audited \(1 confirmed\)/, "the latest row for a key replaces earlier ones");

  f.write("content/pages/overview.md", "# Overview\n\nThe API passes each order to `saveOrder`. ⟦packages/api/src/server.ts#L3-L6⟧ `saveOrder` keeps it in an in-memory array. ⟦packages/store/src/orders.ts#L3-L6⟧\n");
  const split = f.atlas("check");
  assert.equal(split.code, 0, `a claim audited wrong and then split in two, like one deleted, needs no row: ${split.out}`);
  assert.doesNotMatch(split.out, /audits:/, "a row for text no claim has now doesn't count");
  const rewritten = f.read("build/claims.jsonl").split("\n").filter(Boolean).map((l) => JSON.parse(l)).find((c) => c.page === "overview");
  const reaudit = { id: rewritten.id, key: rewritten.key, text: rewritten.claim, verdict: "confirmed", note: "", by: "v1" };
  fs.appendFileSync(path.join(f.dir, "content/audits/v1.jsonl"), JSON.stringify(reaudit) + "\n");
  f.write("content/audits/v2.jsonl", JSON.stringify({ id: modelClaim.id, key: modelClaim.key, text: modelClaim.claim, verdict: "confirmed", note: "", by: "v2" }) + "\n");
  const built = f.atlas("build", "--no-model");
  assert.equal(built.code, 0, `--no-model skips the model's audit rows with the model: ${built.out}`);
  assert.match(built.out, /audits: 1 audited \(1 confirmed\)/, "a re-audit is a row for the claim's current text");
  assert.match(f.read("build/site/overview.html"), /<span>1 audited \(1 confirmed\)<\/span>/, "the page counts the audits check counts");
  assert.ok(f.read("build/claims.jsonl").includes(`"id":${JSON.stringify(modelClaim.id)}`), "a --no-model check keeps the model claims the last full check wrote");
  assert.ok(!f.read("build/site/claims.html").includes(modelClaim.id), "a --no-model site shows only the claims its own check extracted");
  fs.rmSync(path.join(f.dir, "content/pages/overview.md"));
  for (const file of ["v1.jsonl", "v2.jsonl"]) fs.rmSync(path.join(f.dir, "content/audits", file));
});

test("a claim split mid-sentence is checked against every citation in its sentence", (t) => {
  t.after(() => fs.rmSync(path.join(f.dir, "content/pages/overview.md")));
  f.write("content/pages/overview.md", "# Overview\n\nThe API parses each body as JSON ⟦packages/api/src/server.ts#L4⟧, and the store keeps it ⟦packages/store/src/orders.ts#L4⟧. Health says ok ⟦packages/api/src/health.ts#L2⟧.\n");
  const r = f.atlas("check", "--no-model");
  assert.equal(r.code, 0, r.out);
  const claims = f.read("build/claims.jsonl").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((c) => c.page === "overview");
  assert.deepEqual(claims.map((c) => [c.id, c.evidence.map((e) => e.path)]), [
    ["overview#1", ["packages/api/src/server.ts", "packages/store/src/orders.ts"]],
    ["overview#2", ["packages/api/src/server.ts", "packages/store/src/orders.ts"]],
    ["overview#3", ["packages/api/src/health.ts"]],
  ]);
});

test("check judges a walkthrough's size by main steps, its shape by field path, and fails a self-arrow, more than 8 lanes, an expect found elsewhere in its file and a range starting on a closing brace", () => {
  const cite = { path: "packages/api/src/server.ts", lines: [[3, 6]], expect: ["saveOrder(order)"] };
  const node = (id, c = {}) => ({ id, label: id, text: "Handles the request.", code: [{ ...cite, ...c }] });
  const step = (id, c) => ({ ...node(id, c), from: "Client", to: "API" });
  const wt = (steps) => JSON.stringify({ label: "Order", title: "t", steps });
  f.write("content/walkthroughs/order.json", wt([1, 2, 3, 4, 5].map((i) => ({ ...step(`s${i}`), branches: [node(`s${i}a`), node(`s${i}b`)] }))));
  const ok = f.atlas("check");
  assert.equal(ok.code, 0, ok.out);
  f.write("content/walkthroughs/order.json", wt(Array.from({ length: 13 }, (_, i) => step(`s${i}`))));
  assert.match(f.atlas("check").out, /walkthrough\/order: 13 main steps/);
  const { expect, ...misspelt } = cite;
  f.write("content/walkthroughs/order.json", wt([step("s0"), { ...step("s1"), code: [{ ...cite, lines: "3-6" }] }, { ...step("s2"), code: [{ ...misspelt, expects: expect }] }]));
  const bad = f.atlas("check").out;
  assert.match(bad, /walkthrough\/order: Expected array.*\(steps\.1\.code\.0\.lines\)/);
  assert.match(bad, /walkthrough\/order: .*\(steps\.2\.code\.0\.expects\)/);
  const loose = [{ ...step("s0"), to: "Client" }, step("s1", { expect: ["order"] }), step("s3", { lines: [[6, 6]] }), step("s4"), step("s5")];
  f.write("content/walkthroughs/order.json", wt(loose.map((s, i) => (i ? { ...s, from: `From ${i}`, to: `To ${i}` } : s))));
  const weak = f.atlas("check").out;
  assert.match(weak, /walkthrough\/order\/s0: its arrow starts and ends at Client/);
  assert.match(weak, /walkthrough\/order: 9 lanes \(Client, From 1, To 1/);
  assert.match(weak, /walkthrough\/order\/s1: expect "order" occurs more than once in packages\/api\/src\/server\.ts/);
  assert.match(weak, /walkthrough\/order\/s3: packages\/api\/src\/server\.ts#L6-L6 starts on `}`, which says nothing/);
  fs.rmSync(path.join(f.dir, "content/walkthroughs/order.json"));
});

test("query map with no words is bad input and exits 1", () => {
  const empty = f.atlas("query", "map");
  assert.equal(empty.code, 1, empty.out);
  assert.match(empty.out, /^atlas: name a word/);
});

test("a failing git command prints an atlas error, not a stack trace, and exits 1", () => {
  const bad = f.atlas("diff", "nope..HEAD");
  assert.equal(bad.code, 1, bad.out);
  assert.match(bad.out, /^atlas: Command failed: git /);
  assert.doesNotMatch(bad.out, /\n\s+at /);
});

test("output piped to a reader that stops early ends quietly", () => {
  const bin = path.resolve(import.meta.dirname, "../bin/atlas.ts");
  const r = spawnSync("bash", ["-c", `set -o pipefail; "${process.execPath}" "${bin}" reflexion --json | true`], { cwd: f.dir, encoding: "utf8" });
  assert.equal(r.stderr, "");
  assert.equal(r.status, 0);
});

test("atlas flow starts from a file:line inside a declaration, as the walkthrough brief promises, and check guides the writer through its skeleton", () => {
  const r = f.atlas("flow", "packages/api/src/server.ts:5", "--json");
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(JSON.parse(r.out).steps.map((s) => s.code.map((c) => c.path)), [["packages/api/src/server.ts"], ["packages/store/src/orders.ts"]]);
  assert.deepEqual(JSON.parse(r.out).steps.map((s) => [s.from, s.to]), [[undefined, "api.src"], ["api.src", "store.src"]], "lanes are the model's components");
  f.write("content/walkthroughs/server.json", r.out);
  const c = f.atlas("check", "--no-model").out;
  assert.match(c, /walkthrough\/server\/\S+: write its label and text/);
  assert.match(c, /walkthrough\/server: delete the flow fields/);
  assert.doesNotMatch(c, /walkthrough\/server: .*\(steps\./);
  fs.rmSync(path.join(f.dir, "content/walkthroughs/server.json"));
});

test("audit badges stay aligned across fenced code on pages and the Invariants page", () => {
  f.write("content/pages/fenced.md", `# Fenced

The API imports the store. ⟦packages/api/src/server.ts#L1⟧

\`\`\`text
Example citation: ⟦not-a-file.ts#L99⟧
\`\`\`

The store keeps the orders. ⟦packages/store/src/orders.ts#L1⟧
`);
  f.write("content/rules.md", `The API imports the store. ⟦packages/api/src/server.ts#L1⟧

\`\`\`text
Example citation: ⟦not-a-file.ts#L99⟧
\`\`\`

## store-not-api

The store does not import the API.

Reason: the store imports its own database. ⟦packages/store/src/orders.ts#L1⟧

\`\`\`rule
forbid: path:packages/store -> path:packages/api
\`\`\`
`);
  assert.equal(f.atlas("check").code, 0);
  const claims = new Map(f.read("build/claims.jsonl").split("\n").filter(Boolean).map((l) => JSON.parse(l)).map((c) => [c.id, c]));
  const confirmed = (id, note) => ({ id, key: claims.get(id).key, text: claims.get(id).claim, verdict: "confirmed", note, by: "v1" });
  f.write("content/audits/invariants.jsonl", [confirmed("invariants#2", "Store boundary audit"), confirmed("fenced#2", "Page fence audit")].map((r) => JSON.stringify(r)).join("\n") + "\n");
  const b = f.atlas("build", "--no-model");
  assert.equal(b.code, 0, b.out);
  assert.match(f.read("build/site/invariants.html"), /<p>Reason:[^\n]*<span class="badge confirmed"[^>]*Store boundary audit/);
  assert.match(f.read("build/site/fenced.html"), /The store keeps the orders\.[^\n]*<span class="badge confirmed"[^>]*Page fence audit/);
});

test("rule sides: package globs select imports, not Effect services, a rule must examine an edge but its forbidden side need not be reached, and exception sides are selectors", () => {
  f.writeRepo("packages/api/src/schema.ts", `import { Schema } from "effect/Schema";\nexport const Id = Schema.String;\n`);
  f.writeRepo("packages/api/src/ids.ts", `import { Struct } from "effect/Schema";\nexport const Ids = Struct;\n`);
  f.writeRepo("packages/api/src/status.ts", `import { Effect, Schedule } from "effect";\nimport { HttpClient } from "@effect/platform/HttpClient";\nexport const status = Effect.gen(function* () {\n  const http = yield* HttpClient;\n  return yield* Effect.retry(http.get("https://status"), Schedule.once);\n});\n`);
  f.writeRepo("packages/store/src/testing.ts", `export const fakeOrder = { id: "t" };\n`);
  f.writeRepo("packages/store/src/test-orders.ts", `import { fakeOrder } from "./testing.js";\nexport const orders = [fakeOrder];\n`);
  f.writeRepo("packages/api/src/server.test.ts", `import { saveOrder } from "../../store/src/orders.js";\nimport { orders } from "../../store/src/test-orders.js";\nsaveOrder(orders[0]);\n`);
  f.git("add", ".");
  f.writeRepo("packages/api/src/wired.ts", `import { Context, Layer } from "effect";\nimport * as FetchHttpClient from "@effect/platform/FetchHttpClient";\nexport const toolkit = { layer: Layer.empty };\nconst local = { layer: Layer.empty };\nexport class Tools extends Context.Service<Tools, { readonly n: number }>()("Tools") {}\nexport const ToolsLive = Layer.succeed(Tools, { n: 1 }).pipe(\n  Layer.provide(toolkit.layer), Layer.provide(local.layer), Layer.provide(FetchHttpClient.layer)\n);\n`);
  f.writeRepo("packages/store/src/order-fixtures.ts", `import { it } from "vitest";\nexport const orderTest = it;\n`);
  f.git("add", ".");
  f.git("commit", "-qm", "schema, an http client and a test");
  assert.equal(f.atlas("analyze").code, 0);
  const packages = f.atlas("rules", "--try", "forbid: path:packages/api/** -> package:e*");
  assert.match(packages.out, /violation: packages\/api\/src\/schema\.ts -> package:effect\/Schema/);
  const platform = f.atlas("rules", "--try", "forbid: path:packages/api/** -> package:@effect/platform*");
  assert.match(platform.out, /violation: packages\/api\/src\/status\.ts -> package:@effect\/platform\/HttpClient/, platform.out);
  assert.doesNotMatch(platform.out, /-> external:/, platform.out);
  const testSupport = f.atlas("rules", "--try", "forbid: path:packages/** -> path:packages/store/src/testing.ts, path:packages/store/src/test-orders.ts");
  assert.match(testSupport.out, /try: HOLDS  \(\d+ edges examined, \d+ from test files skipped/, testSupport.out);
  assert.equal(f.atlas("query", "why", "api.src", "store.src").out, f.atlas("query", "why", "component:api.src", "component:store.src").out);
  assert.equal(f.atlas("query", "why", "system.api.src", "system.store.src").out, f.atlas("query", "why", "component:api.src", "component:store.src").out, "a model element id names its component");
  assert.match(f.atlas("rules", "--try", "forbid: path:packages/api/src/status.ts -> package:effect").out, /violation: packages\/api\/src\/status\.ts -> package:effect  \(3 edges\)$/m, "a package-level rule names the package");
  assert.match(f.atlas("rules", "--try", "forbid: path:packages/api/** -> package:effect#Effect").out, /status imports package effect#Effect\.retry$/m, "a member named through a named import is that import's member, and the import selects it");
  const named = f.atlas("rules", "--try", "forbid: path:packages/api/** -> package:effect/Schema#Str*");
  assert.match(named.out, /violation: packages\/api\/src\/ids\.ts -> package:effect\/Schema#Struct$/m, named.out);
  assert.doesNotMatch(named.out, /schema\.ts/, named.out);
  assert.match(f.atlas("rules", "--try", "forbid: path:packages/api/** -> package:@effect/platform/FetchHttpClient#layer").out, /violation: packages\/api\/src\/wired\.ts -> package:@effect\/platform\/FetchHttpClient#layer$/m, "a member named through a namespace import is that package member");
  const wired = f.atlas("rules", "--try", "forbid: path:packages/api/src/wired.ts -> unit:*; edges: wires").out;
  assert.match(wired, /wired\.ts:6  ToolsLive wires in toolkit\.layer/, "a layer passed to Layer.provide is wired in, whatever made it");
  assert.doesNotMatch(wired, /local\.layer/, "a file's own unexported layers stay inside it");
  assert.match(f.atlas("rules", "--try", "forbid: path:packages/api/src/wired.ts -> external:FetchHttpClient; edges: wires").out, /violation: packages\/api\/src\/wired\.ts -> external:FetchHttpClient\.layer$/m, "a library layer is an external the layer wires in");
  assert.match(f.atlas("rules", "--try", "forbid: path:packages/store/src/order-fixtures.ts -> *").out, /examines no edge[^\n]*1 start in test files/, "a file that imports a test runner is test code");
  const testsOnly = f.atlas("rules", "--try", "forbid: path:**/*.test.ts -> path:packages/store/**");
  assert.match(testsOnly.out, /error: [^\n]*examines no edge once its ! exclusions, tests: and edges: apply/);
  assert.match(f.atlas("rules", "--try", "forbid: path:packages/api/** -> external:HttpClient; edges: wires").out, /INVALID[\s\S]*external:HttpClient is only on needs edges, which the rule's edges: leaves out; edges of those kinds reach [^\n]*external:FetchHttpClient\.layer/, "a service selector on wiring edges names the library layers they reach");
  assert.match(f.atlas("rules", "--try", "only: path:packages/api/src/status.ts -> unit:Tools").out, /examines no edge/, "only: skips the edges from the file of the B they reach");
  assert.match(f.atlas("rules", "--try", "forbid: path:packages/api/** -> package:effect/Schema#Strukt").out, /matches nothing: files import effect\/Schema, but never its Strukt; they import [^\n]*Struct/);
  assert.equal(f.atlas("rules", "--try", "acyclic: packages").out, f.atlas("rules", "--try", "acyclic: path:packages").out, "a bare directory is a path");
  assert.match(f.atlas("rules", "--try", "forbid: path:packages/api/** -> path:packages/store/**; except: component:api -> component:store: the API owns orders").out, /HOLDS WITH EXCEPTIONS/);
  assert.match(f.atlas("rules", "--try", "forbid: path:packages/api/** -> path:packages/store/**; except: bogus:api -> component:store: typo").out, /INVALID[\s\S]*--try option 2: "bogus:api" is not a selector/);
  const oneLine = f.atlas("rules", "--try", "forbid: path:packages/api/** -> package:effect/Schema; except: packages/api/src/schema.ts, packages/api/src/ids.ts -> *: schemas -> shared");
  assert.match(oneLine.out, /, 1 known exception\)/, oneLine.out);
  assert.match(oneLine.out, /schemas -> shared[\s\S]*ids\.ts -> package:effect\/Schema/, oneLine.out);
  assert.match(oneLine.out, /schemas -> shared[\s\S]*schema\.ts -> package:effect\/Schema/, oneLine.out);
  f.write("content/rules.md", "## api-not-store\n\nThe API never reaches into the store.\n\nReason: the API stays thin ⟦README.md#L3⟧.\n\n```rule\nforbid: path:packages/api/** -> path:packages/store/**\nexcept: packages/api/src/server.ts -> packages/store/**: the handler stores orders\nexcept: packages/api/src/health.ts -> packages/store/**: stale\n```\n");
  assert.match(f.atlas("check").out, /rules\.md:10: api-not-store: exception packages\/api\/src\/health\.ts -> packages\/store\/\*\* matches no violation/);
  fs.rmSync(path.join(f.dir, "content/rules.md"));
});

test("git signals keep a subject containing @@ in one commit and count a test under __tests__ toward its source", () => {
  f.writeRepo("packages/store/src/db.ts", `export const db: { id: string }[] = [];\nexport const size = () => db.length;\n`);
  f.writeRepo("packages/store/src/__tests__/db.ts", `import { size } from "../db.js";\nsize();\n`);
  f.git("add", ".");
  f.git("commit", "-qm", "Count orders @@ in the store");
  assert.equal(f.atlas("analyze").code, 0);
  const commits = JSON.parse(f.read("facts/commits.json"));
  assert.equal(commits.length, Number(f.git("rev-list", "--count", "HEAD")));
  assert.equal(commits[0].subject, "Count orders @@ in the store");
  assert.equal(JSON.parse(f.read("facts/hotspots.json")).find((h) => h.entity === "packages/store/src/db.ts").with_test, 1);
});

test("SUMMARY.md names the module cycles atlas query cycles finds, a type-only import closes none, and every import edge carries its line", () => {
  f.writeRepo("packages/loop/package.json", `{ "name": "@shop/loop", "type": "module" }\n`);
  f.writeRepo("packages/loop/pyproject.toml", `[project]\nname = "loop"\n`);
  f.writeRepo("packages/loop/src/loop/__init__.py", "");
  f.writeRepo("packages/loop/src/loop/util.py", "def one():\n    return 1\n");
  f.writeRepo("packages/loop/src/loop/run.py", "\nfrom .util import one\n\none()\n");
  f.writeRepo("packages/loop/src/a/a.ts", `import { b } from "../b/b.js";\nexport const a = () => b();\n`);
  f.writeRepo("packages/loop/src/b/b.ts", `import { a } from "../a/a.js";\nexport const b = () => a;\n`);
  f.writeRepo("packages/loop/src/c/c.ts", `import { d } from "../d/d.js";\nexport type C = { n: number };\nexport const c = () => d;\n`);
  f.writeRepo("packages/loop/src/d/d.ts", `import type { C } from "../c/c.js";\nexport const d = (x: C) => x.n;\n`);
  f.git("add", ".");
  f.git("commit", "-qm", "loops");
  assert.equal(f.atlas("analyze").code, 0);
  const q = f.atlas("query", "cycles", "--json");
  assert.equal(q.code, 0, q.out);
  assert.deepEqual(JSON.parse(q.out).moduleCycles, [["packages/loop/src/a", "packages/loop/src/b"]]);
  const edges = JSON.parse(f.read("facts/edges.json"));
  assert.equal(edges.find((e) => e.from === "packages/loop/src/loop/run.py")?.line, 2);
  assert.deepEqual(edges.filter((e) => !Number.isInteger(e.line)), []);
  assert.match(f.read("facts/SUMMARY.md"), /Module cycles \(runtime imports\): `packages\/loop\/src\/a` ⇄ `packages\/loop\/src\/b`\./);
});

test("subagents stamp themselves under their brief's name, and status pairs each end with the latest open start", () => {
  assert.match(f.atlas("brief", "model").out, /stamp start model`/);
  const t0 = Math.floor(Date.now() / 1000) - 7200;
  f.write("work/timeline.tsv", [[0, "start", "writers"], [5, "start", "model"], [10, "start", "guide"], [65, "end", "model"], [200, "start", "model"], [300, "start", "guide"], [310, "end", "guide"], [400, "end", "writers"]].map(([t, e, n]) => `${t0 + t}\t${e}\t${n}\n`).join(""));
  assert.equal(f.atlas("stamp", "start", "verifier").code, 0);
  const out = f.atlas("status").out;
  assert.match(out, /^timeline \(work\/timeline\.tsv\): 2h( \d+s)? /m, out);
  assert.match(out, /^  writers\s+6m 40s$/m, out);
  assert.match(out, /^  model\s+1m \(running\)$/m, out);
  assert.match(out, /^  guide\s+10s \(running\)$/m, out);
  assert.match(out, /^  verifier\s+\(running\)$/m, out);
});

test("an atlas created through a symlinked folder finds its target from the real folder and through the link", () => {
  fs.mkdirSync(path.join(f.root, "real/deeper"), { recursive: true });
  fs.symlinkSync(path.join(f.root, "real/deeper"), path.join(f.root, "link"));
  const linked = path.join(f.root, "link/atlas");
  const init = f.atlas("init", f.repo, "--out", linked);
  assert.equal(init.code, 0, init.out);
  const inside = spawnSync(process.execPath, [path.resolve(import.meta.dirname, "../bin/atlas.ts"), "status"], { cwd: linked, encoding: "utf8" });
  assert.equal(inside.status, 0, inside.stdout + inside.stderr);
  const through = f.atlas("status", "--atlas", linked);
  assert.equal(through.code, 0, through.out);
});
