import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { ask, buildIndex, unpackFacts } from "../lib/query-core.ts";
import { makeFixture } from "./fixture.mjs";

let f;
before(() => {
  f = makeFixture();
  const a = f.atlas("analyze");
  assert.equal(a.code, 0, a.out);
});
after(() => f?.cleanup());

const setConfig = (fn) => {
  const p = path.join(f.dir, "atlas.json");
  const c = JSON.parse(fs.readFileSync(p, "utf8"));
  c.model ??= {};
  fn(c);
  fs.writeFileSync(p, JSON.stringify(c, null, 1));
};

test("a fresh atlas with its one dependency declared builds before any other agent stage, and analyze preserves hand edits", () => {
  const b = f.atlas("build");
  assert.equal(b.code, 0, b.out);
  assert.match(b.out, /no problems/);
  assert.match(b.out, /TODO.*system\.c4:\d+/);
  const model = "content/model/system.c4";
  const starter = f.read(model);
  assert.match(starter, /system = softwareSystem[\s\S]*?evidence '⟦README\.md#L1-L4⟧'/);
  const ix = buildIndex(unpackFacts(JSON.parse(f.read("build/site/data/explore.json"))));
  const answer = ask(ix, "path", { thing: "handleRequest", to: "saveOrder" });
  const cli = f.atlas("query", "path", "handleRequest", "saveOrder", "--json");
  assert.equal(cli.code, 0, cli.out);
  assert.deepEqual(answer.json, JSON.parse(cli.out));
  assert.match(f.atlas("query", "why", "handleRequest", "db").out, /no direct edge; the shortest path is 2 steps:\n\s+handleRequest .*\n\s+uses → saveOrder .*\n\s+uses → db /);
  const owners = Object.values(JSON.parse(f.read("facts/model-map.json")));
  const m = f.atlas("query", "matrix", "--level", "component", "--json");
  assert.equal(m.code, 0, m.out);
  assert.deepEqual(JSON.parse(m.out).rows.map((r) => r.key).sort(), [...new Set(owners)].sort());
  assert.ok(fs.existsSync(path.join(f.dir, "build/site/architecture.html")));
  const noModel = f.atlas("build", "--no-model");
  assert.equal(noModel.code, 0, noModel.out);
  for (const page of ["architecture.html", "reflexion.html"]) assert.ok(!fs.existsSync(path.join(f.dir, "build/site", page)), `${page} left from the model build`);

  const edited = starter.replace(/^    description '.*'$/m, "    description 'Accepts and stores orders'");
  assert.notEqual(edited, starter);
  f.write(model, edited);
  const a = f.atlas("analyze");
  assert.equal(a.code, 0, a.out);
  assert.equal(f.read(model), edited);
  f.write(model, starter);
});

test("a divergence that is not weak fails check until it is declared or judged drift or undocumented, an absence until it is judged drift, and an entry that matches nothing fails", () => {
  const intended = f.read("content/model/intended.c4");
  fs.rmSync(path.join(f.dir, "content/model/intended.c4"));
  const c = f.atlas("check");
  assert.equal(c.code, 1, c.out);
  assert.match(c.out, /reflexion divergence \(container\): system\.api -> system\.store is not declared.*reflexion\.drift.*reflexion\.undocumented/);
  setConfig((x) => { x.reflexion = { undocumented: [{ from: "system.api", to: "system.store" }] }; });
  assert.match(f.atlas("check").out, /^reflexion: container: 1 undocumented; component: 1 undocumented/m);
  setConfig((x) => { x.reflexion = { undocumented: [{ from: "*", to: "system.store.src" }] }; });
  const shared = f.atlas("check");
  assert.match(shared.out, /^reflexion: container: 1 divergence; component: 1 undocumented;/m, "a * end judges the pairs below its named end");
  assert.match(shared.out, /reflexion divergence \(container\): system\.api -> system\.store is not declared/, "and not the pair of their parents");
  const why = "the API should reach the store through a queue";
  setConfig((x) => { x.reflexion = { undocumented: [{ from: "system.api", to: "system.store" }], drift: [{ from: "system.api.src", to: "system.store.src", why }, { from: "system.store", to: "system.api", why: "gone" }, { from: "system", to: "system", why: "everything" }] }; });
  const listed = f.atlas("check");
  assert.match(listed.out, /^reflexion: container: 1 drift; component: 1 drift/m, "drift under an undocumented entry stays drift, and marks its container pair");
  assert.deepEqual(listed.out.match(/reflexion\.(drift|undocumented): .*/g), ["reflexion.drift: system.store -> system.api matches no divergence or absence; remove it, or name the elements by their full ids", "reflexion.drift: system -> system joins an element to itself or its own parent or child; name the two elements the dependency joins"]);
  assert.doesNotMatch(listed.out, /reflexion divergence/);
  setConfig((x) => { x.reflexion.drift = [{ from: "system.api.src", to: "system.store.src", why }]; });
  assert.match(f.atlas("reflexion").out, /^  drift +system\.api\.src -> system\.store\.src  \[drift: the API should reach the store through a queue\]/m);
  f.write("content/model/absent.c4", "model {\n  system.store -> system.api 'calls back' {\n    metadata {\n      evidence '⟦README.md#L3⟧'\n    }\n  }\n}\n");
  setConfig((x) => { x.reflexion.undocumented.push({ from: "system.store", to: "system.api" }); });
  const absent = f.atlas("check");
  assert.equal(absent.code, 1, absent.out);
  assert.match(absent.out, /reflexion absence \(container\): declared system\.store -> system\.api 'calls back' has no dependency in the code; .*reflexion\.drift/);
  assert.match(absent.out, /reflexion\.undocumented: system\.store -> system\.api matches no divergence;/, "a declared relation is never undocumented");
  setConfig((x) => { x.reflexion.undocumented.pop(); x.reflexion.drift.push({ from: "system.store", to: "system.api", why: "the store should call back" }); });
  const judged = f.atlas("check");
  assert.equal(judged.code, 0, judged.out);
  fs.rmSync(path.join(f.dir, "content/model/absent.c4"));
  setConfig((x) => { delete x.reflexion; });
  f.write("content/model/intended.c4", intended);
});

test("analyze writes the facts and the generated model, then fails with the model errors while content/model does not validate", () => {
  const broken = "content/model/broken.c4";
  f.write(broken, "model {\n  system.api -> system.nowhere\n}\n");
  fs.rmSync(path.join(f.dir, "facts/unit-map.json"));
  const a = f.atlas("analyze");
  fs.rmSync(path.join(f.dir, broken));
  assert.notEqual(a.code, 0, a.out);
  assert.match(a.out, /content\/model does not validate:\nbroken\.c4:2: /);
  assert.ok(fs.existsSync(path.join(f.dir, "facts/unit-map.json")));
});

test("container titles reach the model from atlas.json, the first matching component rule wins, and a rule's paths are globs", () => {
  const original = f.read("atlas.json");
  setConfig((c) => {
    c.model.containers = [{ id: "store", title: "Backend", paths: ["packages/store/"] }, { id: "api", title: "packages/api", paths: ["packages/api/"] }];
    c.model.components = [
      { container: "store", id: "orders", title: "Orders", paths: ["packages/store/src/orders.ts"] },
      { container: "store", id: "storage", title: "Storage", paths: ["packages/store/src/"] },
      { container: "store", id: "rootFiles", title: "Root files", paths: ["*"] },
    ];
    c.reflexion = { drift: [{ from: "system.store.orders", to: "system.store.storage", why: "orders reaches into the storage's array" }] };
  });
  const a = f.atlas("analyze");
  assert.equal(a.code, 0, a.out);
  const owners = JSON.parse(f.read("facts/model-map.json"));
  assert.equal(owners["packages/store/src/orders.ts"], "store.orders");
  assert.equal(owners["packages/store/src/db.ts"], "store.storage");
  assert.equal(owners["package.json"], "store.rootFiles");
  assert.equal(owners["packages/store/package.json"], undefined);
  assert.match(f.read("content/model/components.generated.c4"), /extend system \{[\s\S]*?store = container 'Backend'/);
  const c = f.atlas("check");
  assert.equal(c.code, 0, c.out);
  f.write("atlas.json", original);
  assert.equal(f.atlas("analyze").code, 0);
});

test("a folder named like a LikeC4 keyword analyzes to a model LikeC4 parses", () => {
  f.writeRepo("packages/store/src/predicate/valid.ts", "export const valid = (s: string) => s.length > 0;\n");
  f.git("add", ".");
  f.git("commit", "-qm", "keyword folder");
  const a = f.atlas("analyze");
  assert.equal(a.code, 0, a.out);
});

test("code that imports a folder holding only test code analyzes to a model LikeC4 parses", () => {
  f.writeRepo("packages/store/src/testkit/harness.ts", `import { expect } from "vitest";\n\nexport const expectOrder = (id: string) => expect(id).toBeTruthy();\n`);
  f.writeRepo("packages/api/src/health.ts", `import { expectOrder } from "../../store/src/testkit/harness.js";\n\nexport function health() {\n  expectOrder("x");\n  return "ok";\n}\n`);
  f.git("add", ".");
  f.git("commit", "-qm", "testkit folder");
  const a = f.atlas("analyze");
  assert.equal(a.code, 0, a.out);
  f.git("revert", "--no-edit", "HEAD");
  assert.equal(f.atlas("analyze").code, 0);
});

test("a misplaced key in atlas.json fails with its path", () => {
  const original = f.read("atlas.json");
  setConfig((c) => { c.model.units = { externals: {} }; });
  const c = f.atlas("check");
  assert.notEqual(c.code, 0);
  assert.match(c.out, /atlas\.json: .*\(model\.units\)/);
  f.write("atlas.json", original);
});

test("a fact file of the wrong shape fails with its path, its field and the rerun", () => {
  const original = f.read("facts/files.json");
  const files = JSON.parse(original);
  const [first] = Object.keys(files);
  files[first].loc = "many";
  f.write("facts/files.json", JSON.stringify(files));
  const q = f.atlas("query", "entries");
  f.write("facts/files.json", original);
  assert.notEqual(q.code, 0);
  assert.ok(q.out.includes("facts/files.json: ") && q.out.includes("rerun `atlas analyze`"), q.out);
});

test("a declared relation from an element nested in a component is checked as that component, and one from a bound external is not checkable", () => {
  const original = f.read("atlas.json");
  setConfig((c) => { c.reflexion = { bind: [{ element: "payments", imports: ["stripe"] }] }; });
  f.write("content/model/intent.c4", `model {
  payments = external 'Payments' {
    metadata {
      evidence '⟦packages/api/src/server.ts#L5⟧'
    }
  }
  payments -> system.api 'confirms payments' {
    metadata {
      evidence '⟦packages/api/src/server.ts#L3⟧'
    }
  }
  extend system.api.src {
    handler = component 'Request handler' {
      metadata {
        evidence '⟦packages/api/src/server.ts#L3-L6⟧'
      }
    }
  }
  extend system.api {
    cache = store 'Order cache' {
      metadata {
        evidence '⟦packages/api/src/server.ts#L3-L6⟧'
      }
    }
  }
  system.api.src.handler -> system.store 'saves orders' {
    metadata {
      evidence '⟦packages/api/src/server.ts#L5⟧'
    }
  }
  system.api -> system.store 'saves orders over HTTP' {
    #runtime
    metadata {
      evidence '⟦packages/api/src/server.ts#L5⟧'
    }
  }
  system.store -> system.api 'calls back over HTTP' {
    #runtime
    metadata {
      evidence '⟦packages/api/src/server.ts#L3⟧'
    }
  }
  system.api.src.handler -> system.api.cache 'caches orders' {
    metadata {
      evidence '⟦packages/api/src/server.ts#L5⟧'
    }
  }
}
`);
  const r = JSON.parse(f.atlas("reflexion", "--json").out);
  assert.deepEqual(r.unchecked.map((u) => `${u.why}: ${u.from} -> ${u.to}`).sort(), ["outside: payments -> system.api", "runtime: system.store -> system.api", "unbound: system.api.src.handler -> system.api.cache"], "a store nested in a container is not the container, code never depends out of an element outside it, and a #runtime relation is not checkable only where no code connects its ends");
  assert.ok(!r.levels.container.some((x) => x.class === "absence"), "a #runtime relation with no code behind it is no absence");
  const row = r.levels.container.find((x) => x.from === "system.api" && x.to === "system.store");
  assert.equal(row.class, "convergence");
  assert.deepEqual(row.byKind, { ref: 1 });
  assert.ok(row.declared.some((d) => d.title === "saves orders over HTTP"), "a #runtime relation the code connects converges");
  assert.doesNotMatch(f.atlas("reflexion").out, /^\s+convergence /m, "the text lists convergences only when asked");
  fs.rmSync(path.join(f.dir, "content/model/intent.c4"));
  f.write("atlas.json", original);
});

test("a relation tagged #fromParent or #toParent is declared between an element and its parent", () => {
  const intended = f.read("content/model/intended.c4");
  fs.rmSync(path.join(f.dir, "content/model/intended.c4"));
  f.write("content/model/intent.c4", `model {
  system.api -> system.store 'everything uses the store' {
    #fromParent
    metadata {
      evidence '⟦README.md#L3⟧'
    }
  }
  system.api -> system.store 'the api uses everything' {
    #toParent
    metadata {
      evidence '⟦README.md#L3⟧'
    }
  }
}
`);
  const r = JSON.parse(f.atlas("reflexion", "--json").out);
  for (const level of ["container", "component"]) assert.deepEqual(r.levels[level].filter((x) => x.class !== "convergence"), [], `${level}: the api's dependency on the store is allowed`);
  const allowedBy = (level) => r.levels[level].find((x) => x.from.endsWith("api") || x.from.endsWith("api.src"))?.via.map((d) => `${d.from} -> ${d.to}`).sort();
  for (const level of ["container", "component"]) assert.deepEqual(allowedBy(level), ["system -> system.store", "system.api -> system"]);
  assert.match(f.atlas("reflexion", "--class", "convergence").out, /allowed by system\.api -> system\.store #(from|to)Parent/, "a row names the relation as intent.c4 declares it");
  assert.deepEqual([r.declared, r.allowing], [0, 2], "a relation that can never be an absence is not counted as checked");
  fs.rmSync(path.join(f.dir, "content/model/intent.c4"));
  f.write("content/model/intended.c4", intended);
});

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

test("query path takes --to like the query: embeds do", () => {
  const positional = f.atlas("query", "path", "handleRequest", "saveOrder", "--json");
  const flag = f.atlas("query", "path", "handleRequest", "--to", "saveOrder", "--json");
  assert.equal(flag.code, 0, flag.out);
  assert.deepEqual(JSON.parse(flag.out), JSON.parse(positional.out));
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

test("a repository without Effect gets its package bins and entryCalls as entries, atlas flow starts from them through a bin that loads its built code lazily, and members named like Object.prototype keys analyze", () => {
  f.writeRepo("packages/cli/package.json", JSON.stringify({ name: "@shop/cli", type: "module", bin: { shop: "./bin/shop.js" } }));
  f.writeRepo("packages/cli/bin/shop.js", `import("../dist/run.js").then(({ run }) => run(process.argv[2]));\n`);
  f.writeRepo("packages/cli/src/run.ts", `import { saveOrder } from "../../store/src/orders.js";

interface Named { constructor: () => string; toString: () => string }
export const named: Named = { constructor: () => "shop", toString: () => "named" };
const schedule = (job: () => string) => job();

export function run(id: string) {
  return saveOrder({ id });
}

export function serve() {
  schedule(() => run("tick"));
}
`);
  f.git("add", ".");
  f.git("commit", "-qm", "Add a cli package");
  setConfig((c) => { c.units = { entryCalls: [{ call: "schedule", kind: "worker" }] }; });
  const a = f.atlas("analyze");
  assert.equal(a.code, 0, a.out);
  assert.ok(!fs.existsSync(path.join(f.dir, "facts/units.json")), "the fixture has no Effect");

  const entries = f.atlas("query", "entries");
  assert.match(entries.out, /main\s+shop \(bin\)\s+packages\/cli\/bin\/shop\.js:1/);
  assert.match(entries.out, /worker\s+schedule\s+packages\/cli\/src\/run\.ts:12/);
  for (const start of ["shop (bin)", "schedule"]) {
    const r = f.atlas("flow", start, "--json");
    assert.equal(r.code, 0, r.out);
    assert.ok(JSON.parse(r.out).steps.some((s) => s.flow.scope === "packages/cli/src/run.ts#run"), r.out);
  }
  setConfig((c) => { delete c.units; });
});

test("atlas flow traces each --then hop even when an earlier hop reached it, without repeating a step", () => {
  const server = "packages/api/src/server.ts";
  fs.appendFileSync(path.join(f.repo, server), `
function auditOrder() { return "logged"; }
export function batchOrder(body: string) { return [auditOrder(), handleRequest(body)]; }
`);
  f.git("commit", "-am", "Add batch entry point");
  const a = f.atlas("analyze");
  assert.equal(a.code, 0, a.out);

  const r = f.atlas("flow", "batchOrder", "--then", "handleRequest", "--json");
  assert.equal(r.code, 0, r.out);
  const scopes = JSON.parse(r.out).steps.map((s) => s.flow.scope);
  assert.ok(scopes.includes(`${server}#handleRequest`), scopes.join("\n"));
  assert.ok(scopes.includes("packages/store/src/orders.ts#saveOrder"), scopes.join("\n"));
  assert.equal(new Set(scopes).size, scopes.length, scopes.join("\n"));
  const both = f.atlas("flow", "batchOrder", "--then", "handleRequest", "--to", "saveOrder", "--json");
  assert.equal(both.code, 0, both.out);
  assert.equal(JSON.parse(both.out).steps.filter((s) => s.flow.scope.endsWith("#saveOrder")).length, 2, both.out);
  const first = f.atlas("flow", "batchOrder", "--to", "auditOrder", "--then", "handleRequest", "--json");
  assert.equal(first.code, 0, first.out);
  assert.ok(JSON.parse(first.out).steps.some((s) => s.flow.scope.endsWith("#auditOrder")), first.out);
  assert.match(f.atlas("flow", "handleRequest", "--to", "auditOrder", "--then", "batchOrder").out, /The hop from handleRequest ends at the last write/);
  const each = f.atlas("flow", "batchOrder", "--to", "auditOrder,saveOrder", "--then", "handleRequest");
  assert.doesNotMatch(each.out, /The hop from/, each.out);
  const ends = JSON.parse(f.atlas("flow", "batchOrder", "--to", "auditOrder,saveOrder", "--then", "handleRequest", "--json").out).steps.map((s) => s.flow.scope.split("#")[1]);
  assert.ok(ends.includes("auditOrder") && ends.at(-1) === "saveOrder", ends.join(" "));
  const past = f.atlas("flow", "batchOrder", "--to", "auditOrder", "--via", "saveOrder", "--max", "1", "--json");
  assert.equal(past.code, 0, past.out);
  assert.ok(JSON.parse(past.out).steps.some((s) => s.flow.scope.endsWith("#auditOrder")), past.out);
});

test("atlas flow --to tries each queue reader on its own, whichever order the readers come in", () => {
  const file = "packages/api/src/server.ts";
  const scope = (name) => ({ id: `${file}#${name}`, file, name, start: 1, end: 6, fn: true });
  const call = (from, to) => ({ scope: `${file}#${from}`, file, line: 2, end: 2, text: `${to}()`, via: "call", to: `${file}#${to}` });
  const sql = (from, op) => ({ scope: `${file}#${from}`, file, line: 3, end: 3, text: "db.query()", via: "sql", system: "postgres", from: "jobs", writes: op === "select" ? [] : ["jobs"], reads: op === "insert" ? [] : ["jobs"], keyword: op.toUpperCase(), ordered: op === "select" });
  const entry = (name) => ({ kind: "worker", label: name, file, line: 1, end: 6, unit: `${file}#${name}` });
  const readers = { deep: [sql("deepWorker", "select"), sql("deepWorker", "update"), call("deepWorker", "middle"), call("middle", "shared")], near: [sql("nearWorker", "select"), sql("nearWorker", "update"), call("nearWorker", "shared")] };
  const facts = (order) => JSON.stringify({
    scopes: Object.fromEntries(["enqueue", "deepWorker", "nearWorker", "middle", "shared", "target"].map((n) => [`${file}#${n}`, scope(n)])),
    sites: [sql("enqueue", "insert"), ...order.flatMap((r) => readers[r]), call("shared", "target")],
    impls: {}, ifaceImpls: {}, binds: {},
    entries: [{ ...entry("enqueue"), kind: "http" }, ...order.map((r) => entry(`${r}Worker`))],
  });
  const analyzed = f.read("facts/calls.json");
  for (const order of [["deep", "near"], ["near", "deep"]]) {
    f.write("facts/calls.json", facts(order));
    const r = f.atlas("flow", "enqueue", "--to", "target", "--depth", "2", "--json");
    assert.equal(r.code, 0, `${order}: ${r.out}`);
  }
  const none = f.atlas("flow", "enqueue", "--to", "target", "--depth", "1", "--json");
  assert.equal(none.code, 1, none.out);
  assert.match(none.out, /no traced path from enqueue reaches target/);
  f.write("facts/calls.json", analyzed);
});

test("atlas flow follows the handler nearest the flow that a worker factory is given, in run order and main path first, and every queue after it, even one written only on some inputs, but no table its reader only looks up, with tables named by schema and the check an early return depends on and a call handed the path as branches, without steering flags", () => {
  f.writeRepo("packages/jobs/src/jobs.ts", `import { Effect, Layer } from "effect";
import { sql } from "some-db";
import { createWorker } from "some-queue";

export function submitJob(body: string) {
  return body === "" ? Effect.void : insertJob(body);
}

export const pollTable = (handle: (row: string) => Effect.Effect<void>, laneOf: (row: string) => string) =>
  Layer.effectDiscard(Effect.gen(function* () {
    const waiting = sql\`SELECT body FROM "app"."jobs" WHERE done = 0\`;
    const rows = yield* sql\`\${waiting} ORDER BY id\`;
    for (const row of rows) {
      yield* Effect.log(laneOf(row));
      yield* Effect.andThen(counted(row, handle(row)), sql\`UPDATE jobs SET done = 1 WHERE body = \${row}\`);
    }
  }));

function think(row: string) {
  return sql\`UPDATE app.accounts SET last_job = \${row} WHERE id = 1\`;
}

export function reply(body: string) {
  return sql\`INSERT INTO results (body) VALUES (\${body})\`;
}

function handleJob(row: string) {
  return Effect.gen(function* () {
    if (!valid(row)) return yield* reply("empty");
    yield* reply(yield* think(row));
  });
}

export const jobWorker = pollTable(handleJob, (row) => row);

function notify(body: string) {
  return Effect.log(body);
}

export function startWorker(connection: string) {
  return createWorker("jobs", { process: (job: string) => notify(job) }, connection);
}

function drainResults() {
  return Effect.gen(function* () {
    const rows = yield* sql\`SELECT body FROM results ORDER BY id\`;
    for (const row of rows) yield* Effect.andThen(notify(row), sql\`DELETE FROM results WHERE body = \${row}\`);
  });
}

export function resultWorker() {
  return Effect.gen(function* () {
    yield* drainResults();
    yield* Effect.forkDaemon(drainResults());
  });
}

export const accountWorker = Layer.effectDiscard(Effect.gen(function* () {
  const account = yield* sql\`SELECT last_job FROM app.accounts WHERE id = 1 ORDER BY id\`;
  yield* notify(String(account));
}));

const valid = (row: string) => row !== "";
const insertJob = (body: string) => sql\`INSERT INTO app.jobs (body) VALUES (\${body})\`;
const counted = (row: string, run: Effect.Effect<void>) => Effect.andThen(sql\`UPDATE app.jobs SET tries = tries + 1 WHERE body = \${row}\`, run);
`);
  f.writeRepo("packages/archive/src/idle.ts", `import { Effect } from "effect";
import { pollTable, reply } from "../../jobs/src/jobs.js";

function ignoreJob(row: string) {
  return reply(row);
}

const idleLane = (row: string) => reply(row.slice(1));

export const idleWorker = pollTable(ignoreJob, idleLane);
`);
  f.git("add", ".");
  f.git("commit", "-qm", "jobs");
  assert.equal(f.atlas("analyze").code, 0);
  const entries = f.atlas("query", "entries").out;
  assert.match(entries, /process +jobWorker \(pollTable\) +packages\/jobs\/src\/jobs\.ts:34/, entries);
  assert.match(entries, /process +idleWorker \(pollTable\) +packages\/archive\/src\/idle\.ts:10/, entries);
  const r = f.atlas("flow", "submitJob", "--json");
  assert.equal(r.code, 0, r.out);
  const scopes = JSON.parse(r.out).steps.map((s) => s.flow.scope.split("#")[1]);
  assert.deepEqual(scopes.slice(0, 6), ["submitJob", "insertJob", "pollTable", "handleJob", "reply", "drainResults"], scopes.join("\n"));
  assert.equal(JSON.parse(r.out).steps.find((s) => s.flow.scope.endsWith("#reply")).flow.when, undefined, r.out);
  assert.deepEqual(JSON.parse(r.out).steps.find((s) => s.flow.scope.endsWith("#handleJob")).branches?.map((b) => b.flow.scope.split("#")[1]), ["valid"], r.out);
  assert.deepEqual(JSON.parse(r.out).steps.find((s) => s.flow.scope.endsWith("#pollTable")).branches?.map((b) => b.flow.scope.split("#")[1]), ["counted"], r.out);
  assert.ok(!scopes.includes("accountWorker") && !scopes.includes("idleLane"), scopes.join("\n"));
  const toTable = (q) => JSON.parse(f.atlas("flow", "submitJob", "--to", q, "--json").out).steps.map((s) => s.flow.scope.split("#")[1]);
  assert.deepEqual(toTable('"app".Jobs'), ["submitJob", "insertJob"]);
  const via = f.atlas("flow", "submitJob", "--via", "notify", "--json");
  assert.deepEqual(JSON.parse(via.out).steps.map((s) => s.flow.scope.split("#")[1]).slice(0, 7), [...scopes.slice(0, 5), "drainResults", "notify"], via.out);
  const shared = f.atlas("flow", "submitJob", "--via", "reply", "--json");
  const sharedScopes = JSON.parse(shared.out).steps.map((s) => s.flow.scope.split("#")[1]);
  assert.deepEqual(sharedScopes.slice(0, 3), scopes.slice(0, 3), shared.out);
  assert.ok(!sharedScopes.includes("ignoreJob"), shared.out);
  const off = f.atlas("flow", "submitJob", "--via", "accountWorker", "--json");
  assert.equal(off.code, 1, off.out);
  assert.match(off.out, /--via "accountWorker": no traced path from submitJob reaches it/);
  const callback = f.atlas("flow", "startWorker", "--json");
  assert.deepEqual(JSON.parse(callback.out).steps.map((s) => s.flow.scope.split("#")[1]), ["startWorker", "notify"]);
});

test("library-served handlers, middleware, wrappers and definitions: entries and the order atlas flow runs them in", () => {
  f.writeRepo("packages/chat/src/chat.ts", `import { Context, Data, Effect, Layer } from "effect";
import * as Action from "some-actions";
import { WebClient } from "some-chat";
import { modifyFields } from "some-store";
import { makeLogger, withLogger } from "some-log";
import { defineTask, defineTool } from "some-tasks";
import { sql } from "some-db";
import type { Driver } from "some-driver";
import * as Auth from "some-auth";
import type { Harness } from "some-durable";

export class Chat extends Context.Service<Chat, {
  readonly call: <A>(run: (web: WebClient) => Promise<A>) => Effect.Effect<A>;
}>()("Chat") {}

export const ChatApi = Action.group(["send"]);
export const Ping = Action.make("ping");

export const chatActions = Action.implement(ChatApi, Effect.gen(function* () {
  const chat = yield* Chat;
  return { send: (text: string) => chat.call((web) => web.chat.postMessage({ text })) };
}));

export const ping = Action.implement(Ping, () => Effect.succeed("pong"));

export const Key = Auth.make("Key");
export const KeyedApi = Action.group(["open"], { authentication: Key });
export const keyed = Action.implement(KeyedApi, Effect.gen(function* () {
  return { open: (text: string) => note(text) };
}));
export const KeyLive = Layer.unwrap(Effect.gen(function* () {
  return Auth.layer(Key, (key: string) => sql\`SELECT id FROM keys WHERE key = \${key}\`);
}));

export const Counter = Auth.make("Counter");
export const Both = Auth.combine({ a: Counter });
export const pick = Auth.wrap(Auth.useStore(Counter, (n: number) => n));

const openTalk = async (harness: Harness) => harness.conversation();
export const talk = (harness: Harness) => Effect.gen(function* () {
  const conversation = yield* Effect.promise(() => openTalk(harness));
  yield* Effect.promise(() => conversation.admit("hi"));
});

export class Notes extends Context.Service<Notes, {
  readonly add: (text: string) => Effect.Effect<void>;
}>()("Notes") {
  static readonly layer = Layer.effect(Notes, Effect.gen(function* () {
    const chat = yield* Chat;
    return Notes.of({ add: (text: string) => chat.call((web) => web.chat.postMessage({ text })) });
  }));
}
export const note = Effect.fn("note")(function* (text: string) {
  yield* (yield* Notes).add(text);
});

const Command = Data.taggedEnum();
export const route = (command: unknown) => Command.match(command, { Send: () => "send" });

const select = (model: { id: string }) => model;
export const next = (model: { id: string }) => modifyFields(select(model), { id: () => "next" });

export const Reminder = defineTask({ phases: {
  remind: (text: string) => note(text),
  archive: (tasks: { create: (task: unknown) => void }, text: string) => Effect.gen(function* () {
    yield* save(text);
    tasks.create(Reminder);
  }),
  again: (text: string) => save(text),
} });
const save = (text: string) => sql\`INSERT INTO reminders (text) VALUES (\${text})\`;

const makeBox = Effect.gen(function* () {
  return { box: { put: (text: string) => sql\`INSERT INTO boxes (text) VALUES (\${text})\` } };
});
export const useBox = Effect.gen(function* () {
  const { box } = yield* makeBox;
  yield* box.put("x");
});
export const remindLater = (tasks: { create: (task: unknown) => void }) => tasks.create(Reminder);
export const Nudge = defineTask({
  initial: (input: { kind: string }) => {
    switch (input.kind) {
      case "soon":
      case "now": return { phase: "send" };
      default: return { phase: "wait" };
    }
  },
  phases: { wait: (text: string) => { save(text); return sendLater; }, send: (text: string) => note(text) },
});
const sendLater = { checkpoint: { phase: "send" } };
export const nudgeNow = (tasks: { create: (task: unknown, input: unknown) => void }) => tasks.create(Nudge, { kind: "soon" });
export const nudgeLater = (tasks: { create: (task: unknown, input: unknown) => void }) => tasks.create(Nudge, { kind: "later" });
export const remindTool = defineTool({ name: "remind_me", execute: (tasks: { create: (task: unknown) => void }) => remindLater(tasks), render: () => "reminding" });

export const driver = (): Driver => ({ connect: () => note("x") });

const logger = makeLogger();
export function main() {
  return withLogger(logger, () => "started");
}
`);
  f.git("add", ".");
  f.git("commit", "-qm", "chat");
  const a = f.atlas("analyze");
  assert.equal(a.code, 0, a.out);
  const entries = JSON.parse(f.atlas("query", "entries", "--json").out).filter((e) => e.kind === "handler").map((e) => e.label);
  assert.deepEqual(entries.sort(), ["ChatApi.send", "Key", "KeyedApi.open", "Ping", "remind_me"]);
  const opened = JSON.parse(f.atlas("flow", "KeyedApi.open", "--json").out).steps.flatMap((s) => [s, ...(s.branches ?? [])]).map((s) => s.flow.scope.split("#")[1]);
  assert.ok(opened.includes("KeyLive.layer(Key)"), opened.join("\n"));
  const talked = JSON.parse(f.atlas("flow", "talk", "--json").out).steps.flatMap((s) => s.flow.calls);
  assert.ok(talked.some((c) => c.endsWith(" conversation.admit")), talked.join("\n"));
  const tool = JSON.parse(f.atlas("flow", "remind_me", "--to", "Notes.add", "--json").out);
  assert.deepEqual(tool.steps.map((s) => s.flow.scope.split("#")[1]).slice(0, 3), ["remindTool.execute", "Reminder.phases.remind", "Notes.layer.add"], JSON.stringify(tool.steps));
  assert.equal(tool.steps[0].from, "some-tasks", "a tool the library calls back starts from the library");
  assert.ok(tool.flow.choices.some((c) => c.startsWith("Reminder.phases.remind,")), JSON.stringify(tool.flow.choices));
  const nudge = JSON.parse(f.atlas("flow", "nudgeNow", "--to", "Notes.add", "--json").out);
  const nudged = nudge.steps.flatMap((s) => [s, ...(s.branches ?? [])]).map((s) => s.flow.scope.split("#")[1]);
  assert.ok(nudged.includes("Nudge.phases.send") && !nudged.includes("Nudge.phases.wait"), nudged.join("\n"));
  assert.ok(!nudge.flow.choices.some((c) => c.startsWith("Nudge.phases.")), JSON.stringify(nudge.flow.choices));
  const laterSteps = JSON.parse(f.atlas("flow", "nudgeLater", "--to", "Notes.add", "--json").out).steps.flatMap((s) => [s, ...(s.branches ?? [])]);
  const later2 = laterSteps.map((s) => s.flow.scope.split("#")[1]);
  assert.deepEqual(later2.filter((s) => s.startsWith("Nudge.")), ["Nudge.phases.wait", "Nudge.phases.send"], later2.join("\n"));
  const sendLater = fs.readFileSync(path.join(f.repo, "packages/chat/src/chat.ts"), "utf8").split("\n").findIndex((l) => l.startsWith("const sendLater")) + 1;
  assert.ok(laterSteps.find((s) => s.flow.scope.endsWith("#Nudge.phases.wait")).code[0].lines.some(([a, b]) => a <= sendLater && sendLater <= b), JSON.stringify(laterSteps));
  const crossed = JSON.parse(f.atlas("flow", "nudgeLater", "--via", "remindTool.execute", "--json").out).steps.map((s) => s.flow.scope.split("#")[1]);
  assert.deepEqual(crossed.filter((s) => ["Nudge.phases.wait", "remindTool.execute", "Nudge.phases.send"].includes(s)), ["Nudge.phases.wait", "remindTool.execute", "Nudge.phases.send"], crossed.join("\n"));
  const r = f.atlas("flow", "ChatApi.send", "--to", "chat.postMessage", "--json");
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(JSON.parse(r.out).steps.map((s) => s.flow.scope.split("#")[1]), ["chatActions.send"]);
  const inline = f.atlas("flow", "note", "--to", "chat.postMessage", "--json");
  assert.equal(inline.code, 0, inline.out);
  assert.deepEqual(JSON.parse(inline.out).steps.map((s) => s.flow.scope.split("#")[1]), ["note", "Notes.layer.add"]);
  const later = f.atlas("flow", "remindLater", "--json");
  assert.equal(later.code, 0, later.out);
  const steps = JSON.parse(later.out).steps;
  assert.deepEqual(steps.map((s) => [s.flow.scope.split("#")[1], s.boundary?.kind]).slice(0, 3), [["remindLater", undefined], ["Reminder.phases.remind", "callback"], ["Notes.layer.add", "unresolved"]], later.out);
  const toNotes = JSON.parse(f.atlas("flow", "remindLater", "--to", "Notes.add", "--json").out).steps;
  const handing = toNotes.find((s) => s.flow.scope.endsWith("#remindLater"));
  const archive = handing.branches?.find((b) => b.flow.scope.endsWith("#Reminder.phases.archive"));
  assert.ok(archive, JSON.stringify(toNotes, null, 1));
  assert.ok(handing.branches.some((b) => b.flow.scope.endsWith("#Reminder.phases.again")), JSON.stringify(toNotes, null, 1));
  assert.ok(archive.flow.calls.some((c) => c.endsWith(" Reminder")), archive.flow.calls.join("\n"));
  const box = JSON.parse(f.atlas("flow", "useBox", "--json").out).steps.map((s) => s.flow.scope.split("#")[1]);
  assert.deepEqual(box, ["useBox", "makeBox.box.put"]);
  const typed = JSON.parse(f.atlas("flow", "driver", "--json").out).steps.map((s) => [s.flow.scope.split("#")[1], s.boundary?.kind]);
  assert.deepEqual(typed.slice(0, 2), [["driver.connect", "callback"], ["Notes.layer.add", "unresolved"]], JSON.stringify(typed));
  const member = f.atlas("flow", "note", "--to", "Notes.add", "--json");
  assert.equal(member.code, 0, member.out);
  assert.deepEqual(JSON.parse(member.out).steps.map((s) => s.flow.scope.split("#")[1]), ["note", "Notes.layer.add"]);
  const queried = f.atlas("query", "path", "note", "Notes.add");
  assert.match(queried.out, /from note to Notes \(which holds Notes\.add\)/, queried.out);

  f.writeRepo("packages/chat/src/shelf.ts", `import { Context, Effect, Layer } from "effect";
import { defineTool } from "some-tasks";
import { sql } from "some-db";

interface ShelfOptions { readonly label: (text: string) => Effect.Effect<string> }
export interface ShelfShape { readonly stock: (text: string) => Effect.Effect<void> }
export const Shelf = Context.Service<ShelfShape>("Shelf");

const makeShelf = (options: ShelfOptions) => Effect.gen(function* () {
  const shelf: ShelfShape = {
    stock: (text) => Effect.gen(function* () {
      const label = yield* options.label(text);
      yield* sql\`INSERT INTO shelf (label) VALUES (\${label})\`;
    }),
  };
  return shelf;
});
export const shelfLayer = (makeLabel: Effect.Effect<ShelfOptions["label"]>) =>
  Layer.effect(Shelf, Effect.gen(function* () { return yield* makeShelf({ label: yield* makeLabel }); }));

export const makeLabeler = Effect.gen(function* () {
  return (text: string) => sql\`SELECT label FROM labels WHERE text = \${text}\`;
});

const toolFor = (name: string, run: (text: string) => Effect.Effect<void>) => defineTool({ name, execute: (text: string) => run(text) });
export const echoTool = toolFor("echo", (text) => Effect.log(text));
export const shelveTool = (shelf: Pick<ShelfShape, "stock">) => toolFor("shelve", (text) => shelf.stock(text));
`);
  f.writeRepo("packages/chat/src/main.ts", `import { makeLabeler, shelfLayer } from "./shelf.js";\nexport const ShelfLive = shelfLayer(makeLabeler);\n`);
  f.git("add", ".");
  f.git("commit", "-qm", "shelf");
  assert.equal(f.atlas("analyze").code, 0);
  const shelved = f.atlas("flow", "remind_me", "--to", "labels", "--json");
  assert.equal(shelved.code, 0, shelved.out);
  const shelfSteps = JSON.parse(shelved.out).steps.flatMap((s) => [s, ...(s.branches ?? [])]);
  assert.deepEqual(shelfSteps.map((s) => s.flow.scope.split("#")[1]).filter((s) => !s.startsWith("remind") && !s.startsWith("Reminder")), ["shelveTool.toolFor(run)", "makeShelf.shelf.stock", "makeLabeler"], shelved.out);
  const toolStep = shelfSteps.find((s) => s.flow.scope.endsWith("#shelveTool.toolFor(run)"));
  assert.deepEqual([toolStep.from, toolStep.to, toolStep.boundary?.kind], ["some-tasks", "root.packages", "callback"], "a tool the library calls back, folded into the function it only passes on to, draws from the library to that function's component");
});

test("atlas flow follows a service whose layer gets its implementation from a factory", () => {
  const store = (name, layer) => `import { Context, Effect, Layer } from "effect";
import { sql } from "some-db";
export class ${name} extends Context.Service<${name}, { readonly put: (text: string) => Effect.Effect<void> }>()("${name}") {
  static readonly layer = ${layer};
}
const make${name} = Effect.fnUntraced(function* (options: { table: string }) {
  return { put: (text: string) => sql\`INSERT INTO shelves (text) VALUES (\${text})\` };
});
export const use${name} = Effect.gen(function* () {
  yield* (yield* ${name}).put("x");
});
`;
  f.writeRepo("packages/store/src/direct.ts", store("Direct", `Layer.effect(Direct, makeDirect({ table: "shelves" }))`));
  f.writeRepo("packages/store/src/returned.ts", store("Returned", `Layer.effect(Returned, Effect.gen(function* () {
    const made = yield* makeReturned({ table: "shelves" });
    return made;
  }))`));
  f.git("add", ".");
  f.git("commit", "-qm", "factories");
  assert.equal(f.atlas("analyze").code, 0);
  for (const name of ["Direct", "Returned"]) {
    const steps = JSON.parse(f.atlas("flow", `use${name}`, "--json").out).steps.map((s) => s.flow.scope.split("#")[1]);
    assert.deepEqual(steps, [`use${name}`, `make${name}.put`]);
  }
});

test("the component views analyze writes open readable and stay within the view budget, for a densely coupled container and a deep chain", () => {
  const mods = [0, 1, 2, 3, 4, 5, 6, 7];
  for (const i of mods) for (const file of ["a", "b"]) {
    const imports = mods.filter((j) => j !== i).map((j) => `import { ${file}${j} } from "../m${j}/${file}.js";`).join("\n");
    fs.mkdirSync(path.join(f.repo, `packages/hub/src/m${i}`), { recursive: true });
    fs.writeFileSync(path.join(f.repo, `packages/hub/src/m${i}/${file}.ts`), `${imports}\nexport const ${file}${i} = [${mods.filter((j) => j !== i).map((j) => `${file}${j}`).join(", ")}];\n`);
  }
  const links = [0, 1, 2, 3, 4];
  for (const i of links) for (const file of ["a", "b"]) {
    fs.mkdirSync(path.join(f.repo, `packages/chain/src/c${i}`), { recursive: true });
    const next = i < 4 ? `import { ${file}${i + 1} } from "../c${i + 1}/${file}.js";\n` : "";
    fs.writeFileSync(path.join(f.repo, `packages/chain/src/c${i}/${file}.ts`), `${next}export const ${file}${i} = [${i < 4 ? `${file}${i + 1}` : ""}];\n`);
  }
  f.git("add", ".");
  f.git("commit", "-qm", "hub and chain");
  setConfig((c) => {
    c.model.containers = ["store", "api", "hub", "chain"].map((id) => ({ id, title: `packages/${id}`, paths: [`packages/${id}/`] }));
    c.model.components = [
      ...mods.map((i) => ({ container: "hub", id: `m${i}`, title: `m${i}`, paths: [`packages/hub/src/m${i}/`] })),
      ...links.map((i) => ({ container: "chain", id: `c${i}`, title: `c${i}`, paths: [`packages/chain/src/c${i}/`] })),
    ];
    c.reflexion = { undocumented: [
      ...mods.flatMap((i) => mods.filter((j) => j !== i).map((j) => ({ from: `system.hub.m${i}`, to: `system.hub.m${j}` }))),
      ...links.slice(0, -1).map((i) => ({ from: `system.chain.c${i}`, to: `system.chain.c${i + 1}` })),
    ] };
  });
  const a = f.atlas("analyze");
  assert.equal(a.code, 0, a.out);
  const views = [...f.atlas("model").out.matchAll(/^(\w+Components\d*):.*\n  laid out \d+×\d+: the viewer opens it whole at zoom ([\d.]+)/gm)];
  assert.ok(views.some(([, id]) => id.startsWith("chainComponents")), "the chain is drawn");
  for (const [, id, zoom] of views) assert.ok(+zoom >= 0.75, `${id} opens at zoom ${zoom}`);
  const c = f.atlas("check");
  assert.equal(c.code, 0, c.out);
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

test("workspace package exports resolve to tracked sources, with or without linked node_modules: conditions, built dist targets and subpath patterns", () => {
  f.writeRepo("packages/store/package.json", JSON.stringify({ name: "@shop/store", type: "module", main: "./lib/stale.js", exports: { ".": { import: { types: "./dist/orders.d.ts", default: "./dist/orders.js" } }, "./saving": { require: "./dist/orders.cjs", import: "./dist/orders.js" }, "./tables/*": "./src/*.ts" } }));
  f.writeRepo("packages/gone/package.json", JSON.stringify({ name: "@shop/gone", type: "module", exports: { import: "./src/missing.ts" } }));
  f.writeRepo("packages/api/src/checkout.ts", 'import { saveOrder } from "@shop/store";\nimport { saveOrder as save } from "@shop/store/saving";\nimport { db } from "@shop/store/tables/db";\nimport "@shop/gone";\nexport const checkout = [saveOrder, save, db];\n');
  f.writeRepo("packages/web/src/page.ts", 'import { saveOrder } from "@shop/store";\nexport const page = saveOrder;\n');
  f.writeRepo(".gitignore", "node_modules\ndist\n");
  f.writeRepo("packages/store/dist/orders.d.ts", "export declare function saveOrder(order: { id: string }): string;\n");
  fs.mkdirSync(path.join(f.repo, "packages/api/node_modules/@shop"), { recursive: true });
  fs.symlinkSync("../../../store", path.join(f.repo, "packages/api/node_modules/@shop/store"));
  f.git("add", ".");
  f.git("commit", "-qm", "conditional exports");
  const a = f.atlas("analyze");
  assert.equal(a.code, 0, a.out);
  const files = JSON.parse(f.read("facts/files.json"));
  const imports = (file) => files[file].imports.map((i) => [i.spec, i.file ?? "unresolved"]);
  assert.deepEqual(imports("packages/api/src/checkout.ts"), [["@shop/store", "packages/store/src/orders.ts"], ["@shop/store/saving", "packages/store/src/orders.ts"], ["@shop/store/tables/db", "packages/store/src/db.ts"], ["@shop/gone", "unresolved"]]);
  assert.deepEqual(imports("packages/web/src/page.ts"), [["@shop/store", "packages/store/src/orders.ts"]]);
});

test("generated views title each folder edge, and check fails a [...] edge in any other view until it is titled", () => {
  const service = (name) => `import { Context, Layer } from "effect";
export class ${name} extends Context.Service<${name}, { readonly run: () => number }>()("${name}") {
  static readonly layer = Layer.succeed(${name}, { run: () => 0 });
}
`;
  const user = (name, dir) => `import { Context, Effect, Layer } from "effect";
import { Orders } from "${dir}orders-service.js";
import { Stock } from "${dir}stock-service.js";
export class ${name} extends Context.Service<${name}, { readonly run: () => number }>()("${name}") {
  static readonly layer = Layer.effect(${name}, Effect.gen(function* () {
    const orders = yield* Orders;
    const stock = yield* Stock;
    return { run: () => orders.run() + stock.run() };
  }));
}
`;
  f.writeRepo("packages/store/src/orders-service.ts", service("Orders"));
  f.writeRepo("packages/store/src/stock-service.ts", service("Stock"));
  f.writeRepo("packages/store/src/jobs/restock.ts", user("Restock", "../"));
  f.writeRepo("packages/api/src/checkout-flow.ts", user("Checkout", "../../store/src/"));
  f.git("add", ".");
  f.git("commit", "-qm", "services");
  const original = f.read("atlas.json"), intended = f.read("content/model/intended.c4");
  fs.rmSync(path.join(f.dir, "content/model/intended.c4"));
  setConfig((c) => { c.model.componentsFrom = "units"; c.reflexion = { ...c.reflexion, undocumented: [...(c.reflexion?.undocumented ?? []), { from: "system.store.jobs", to: "system.store.src" }] }; });
  assert.equal(f.atlas("analyze").code, 0);
  f.write("content/model/views.c4", "views {\n  view containers {\n    include system, system.*\n  }\n  view apiStore {\n    include system.api, system.store\n  }\n}\n");
  f.write("content/model/units.c4", "model {\n  system.api.src.checkout -> system.store.src.orders 'reads orders' {\n    metadata {\n      evidence '⟦packages/api/src/checkout-flow.ts#L6⟧'\n    }\n  }\n  system.api.src.checkout -> system.store.src.stock 'reserves stock' {\n    metadata {\n      evidence '⟦packages/api/src/checkout-flow.ts#L7⟧'\n    }\n  }\n}\n");
  const r = f.atlas("check");
  assert.match(r.out, /model views views\.c4:\d+ containers, views\.c4:\d+ apiStore: edge system\.api -> system\.store merges \d+ relations \('reads orders' and 'reserves stock'\)/);
  f.write("content/model/declared.c4", "model {\n  system.api -> system.store 'orders and stock' {\n    metadata {\n      evidence '⟦packages/api/src/checkout-flow.ts#L6-L7⟧'\n    }\n  }\n}\n");
  const declared = f.atlas("check");
  assert.equal(declared.code, 0, declared.out);
  fs.rmSync(path.join(f.dir, "content/model/declared.c4"));
  f.write("content/model/units.c4", f.read("content/model/units.c4").replace(/ '[^']*' \{/g, " {"));
  assert.match(f.atlas("check").out, /model views views\.c4:\d+ containers, views\.c4:\d+ apiStore: edge system\.api -> system\.store merges \d+ relations and has no one title/);
  fs.rmSync(path.join(f.dir, "content/model/units.c4"));
  f.write("content/model/intended.c4", intended);
  assert.doesNotMatch(r.out, /views\.c4:\d+ storeComponents/);
  f.write("content/model/views.c4", "views {\n  view containers {\n    include system, system.*\n    include system.api -> system.store with { title 'orders and stock' }\n  }\n}\n");
  const ok = f.atlas("check");
  assert.equal(ok.code, 0, ok.out);
  const viewClaims = f.read("build/claims.jsonl").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((c) => c.id.startsWith("model/view/"));
  assert.deepEqual(viewClaims.map((c) => [c.id, c.claim]), [["model/view/containers/system.api -> system.store", "system.api -> system.store: orders and stock"]], "the edge titles a hand-owned view sets are claims; generated views are not");
  assert.ok(viewClaims[0].evidence.length && viewClaims[0].evidence.every((e) => e.ok), "an edge title cites the relations it draws");
  fs.rmSync(path.join(f.dir, "content/model/views.c4"));
  f.write("atlas.json", original);
  assert.equal(f.atlas("analyze").code, 0);
});

test("a service a function re-provides inline stays a component with its layer, a unit lives where its provider is but holds only its own component's declarations, a package import counts for the declarations that use it, and a relation's evidence counts the services each range names", () => {
  f.writeRepo("packages/store/src/clock.ts", `import { Context, Layer } from "effect";
export class Clock extends Context.Service<Clock, { readonly now: () => number }>()("Clock") {
  static readonly layer = Layer.succeed(Clock, { now: () => 0 });
}
`);
  f.writeRepo("packages/api/src/jobs.ts", `import { Effect } from "effect";
import { Clock } from "../../store/src/clock.js";
const stamp = () => 1;
export const runJobs = Effect.gen(function* () {
  const clock = yield* Clock;
  const n = stamp();
  return yield* Effect.succeed(clock.now() + n).pipe(Effect.provideService(Clock, clock));
});
`);
  f.writeRepo("packages/store/src/ledger.ts", `import { Context } from "effect";
export class Ledger extends Context.Service<Ledger, { readonly at: () => number }>()("Ledger") {}
`);
  f.writeRepo("packages/store/src/audit.ts", `import { Ledger } from "./ledger.js";
export type Audited = { ledger: Ledger };
`);
  f.writeRepo("packages/api/src/ledger-live.ts", `import { Effect, Layer } from "effect";
import { Clock } from "../../store/src/clock.js";
import { Ledger } from "../../store/src/ledger.js";
export const LedgerLive = Layer.effect(Ledger, Effect.gen(function* () {
  const clock = yield* Clock;
  return { at: () => clock.now() };
}));
`);
  f.writeRepo("packages/api/src/greeter.ts", `import { Context, Layer } from "effect";
import { wave } from "greetings";
export type Greeting = string;
export class Greeter extends Context.Service<Greeter, { readonly hi: () => string }>()("Greeter") {
  static readonly layer = Layer.succeed(Greeter, { hi: () => wave() });
}
`);
  f.git("add", ".");
  f.git("commit", "-qm", "clock");
  const original = f.read("atlas.json");
  setConfig((c) => { c.model.componentsFrom = "units"; c.reflexion = { bind: [{ element: "greetings", imports: ["greetings"] }] }; });
  const a = f.atlas("analyze");
  assert.equal(a.code, 0, a.out);
  const generated = f.read("content/model/components.generated.c4");
  assert.match(generated, /component 'Clock' \{[\s\S]*?description 'Provided by Clock\.layer\. 1 file/);
  assert.match(generated, /system\.api\.src\.ledger -> system\.store\.src\.clock \{/, "an edge into a unit leaves out the services its title already names");
  f.write("content/model/clock.c4", `model {
  system.api.src -> system.store.src 'reads the clock' {
    metadata {
      evidence '⟦packages/api/src/jobs.ts#L5⟧ ⟦packages/api/src/jobs.ts#L6⟧'
    }
  }
}
`);
  assert.doesNotMatch(f.atlas("check").out, /reads the clock|system\.api\.src -> system\.store\.src:/);
  f.write("content/model/clock.c4", `model {
  system.api.src.ledger -> system.store.src.clock 'stamps entries' {
    metadata {
      evidence '⟦packages/api/src/ledger-live.ts#L5⟧'
    }
  }
  system.api.src.greeter -> system.store.src.clock 'greets on time' {
    metadata {
      evidence '⟦packages/api/src/greeter.ts#L5⟧'
    }
  }
  greetings = external 'Greetings'
  system.api.src.greeter -> greetings 'waves' {
    metadata {
      evidence '⟦packages/api/src/greeter.ts#L2⟧'
    }
  }
}
`);
  assert.doesNotMatch(f.atlas("reflexion", "--level", "container").out, /system\.store -> system\.api/, "code that names a service declared beside it does not depend on the provider's container");
  const rx = f.atlas("reflexion", "--level", "unit"), held = f.atlas("reflexion", "--level", "unit", "--class", "convergence");
  assert.match(held.out, /convergence system\.api\.src\.greeter -> greetings  \[declared 'waves'\]/);
  assert.deepEqual(JSON.parse(f.atlas("reflexion", "--packages", "--json").out).find((p) => p.name === "greetings"), { name: "greetings", boundTo: ["greetings"], components: [{ id: "system.api.src", typesOnly: false }] }, "a unit's package import is listed under its component");
  assert.match(held.out, /convergence system\.api\.src\.ledger -> system\.store\.src\.clock  \[declared 'stamps entries'\]/);
  assert.match(rx.out, /absence     system\.api\.src\.greeter -> system\.store\.src\.clock  \[declared 'greets on time'\]/, "a unit's declaration is not met by its folder siblings' code");
  fs.rmSync(path.join(f.dir, "content/model/clock.c4"));
  f.write("atlas.json", original);
  assert.equal(f.atlas("analyze").code, 0);
});

test("atlas flow lists the inner call of a nested call first, in TypeScript and Python", () => {
  f.writeRepo("packages/api/src/nested.ts", `function clean(b: string) {
  return b.trim();
}

function store(b: string) {
  return b;
}

export function submitNested(body: string) {
  return store(
    [body].map((b) => clean(b)).join());
}
`);
  f.writeRepo("packages/py/nested.py", `def scrub(b):
    return b


def keep(b):
    return b


def submit_nested(body):
    return keep(sorted([body], key=lambda b: scrub(b)))
`);
  f.git("add", ".");
  f.git("commit", "-qm", "nested");
  assert.equal(f.atlas("analyze").code, 0);
  for (const [entry, want] of [["submitNested", ["submitNested", "clean", "store"]], ["submit_nested", ["submit_nested", "scrub", "keep"]]]) {
    const r = f.atlas("flow", entry, "--json");
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(JSON.parse(r.out).steps.map((s) => s.flow.scope.split("#")[1]), want, r.out);
  }
});

test("a bare imported platform service is an external in units and in calls, and atlas flow draws every request one client sends to one API lane and prints the route each sends, wherever the request was built", () => {
  f.writeRepo("packages/api/src/fetcher.ts", `import { Effect } from "effect";
import { HttpClient } from "@effect/platform/HttpClient";
import * as HttpClientRequest from "@effect/platform/HttpClientRequest";

export const fetchStatus = Effect.gen(function* () {
  const http = yield* HttpClient;
  const send = (id: string) => {
    const request = HttpClientRequest.post(\`/status/\${id}\`).pipe(HttpClientRequest.acceptJson);
    return http.execute(request);
  };
  const relay = (outgoing: HttpClientRequest.HttpClientRequest) => http.execute(HttpClientRequest.setHeaders(outgoing, {}));
  yield* send("a");
  yield* relay(Math.random() > 0.5 ? HttpClientRequest.get("/jobs") : HttpClientRequest.put("/jobs"));
  return yield* http.get("https://status");
});
`);
  f.git("add", ".");
  f.git("commit", "-qm", "fetcher");
  assert.equal(f.atlas("analyze").code, 0);
  const http = JSON.parse(f.read("facts/units.json")).externals.find((e) => e.name === "HttpClient");
  assert.deepEqual(http?.requiredBy, ["packages/api/src/fetcher.ts#fetchStatus"]);
  const r = f.atlas("flow", "fetchStatus", "--json");
  assert.equal(r.code, 0, r.out);
  const [root, send, relay] = JSON.parse(r.out).steps;
  assert.ok(root.flow.stops.some((s) => s.startsWith("external: HttpClient GET https://status `http.get`")), r.out);
  assert.ok(send?.flow.stops.some((s) => s.startsWith("external: HttpClient POST /status/*")), r.out);
  assert.deepEqual([send?.from, send?.to, relay?.to], ["api.src", "HTTP API in fetcher.ts", "HTTP API in fetcher.ts"], r.out);
});

test("atlas flow reaches a request through a client passed in by its type and a lookup a cache holds", () => {
  f.writeRepo("packages/api/src/tokens.ts", `import { Effect } from "effect";
import * as HttpClient from "@effect/platform/HttpClient";
import * as Cache from "effect/Cache";

const asApi = (client: HttpClient.HttpClient) => client;
const fetchToken = (id: string) => Effect.gen(function* () {
  const api = asApi(yield* HttpClient.HttpClient);
  return yield* api.post(\`/tokens/\${id}\`);
});
export const tokenFor = Effect.gen(function* () {
  const tokens = yield* Cache.make((id: string) => fetchToken(id));
  const lookup = (id: string) => Cache.get(tokens, id);
  return lookup;
});
`);
  f.git("add", ".");
  f.git("commit", "-qm", "tokens");
  assert.equal(f.atlas("analyze").code, 0);
  const r = f.atlas("flow", "tokenFor.lookup", "--to", "POST /tokens/*", "--json");
  assert.equal(r.code, 0, r.out);
  assert.equal(JSON.parse(r.out).steps.at(-1).to, "HTTP API in tokens.ts", r.out);
});

test("a definition named with --via that the model calls first runs before the definition that ends the flow", () => {
  f.writeRepo("packages/api/src/tools.ts", `import { Effect } from "effect";
import { HttpClient } from "@effect/platform/HttpClient";
import { defineTool } from "some-tasks";
import { sql } from "some-db";

export const pickBox = defineTool({ name: "pick_box", execute: (id: string) => sql\`INSERT INTO picks (id) VALUES (\${id})\` });
export const openBox = defineTool({ name: "open_box", execute: (id: string) => Effect.gen(function* () {
  const http = yield* HttpClient;
  yield* http.post("/open");
}) });
`);
  f.git("add", ".");
  f.git("commit", "-qm", "tools");
  assert.equal(f.atlas("analyze").code, 0);
  const r = f.atlas("flow", "pick_box", "--to", "POST /open", "--via", "pickBox.execute", "--json");
  assert.equal(r.code, 0, r.out);
  const order = JSON.parse(r.out).steps.flatMap((s) => [s, ...(s.branches ?? [])]).map((s) => s.flow.scope.split("#")[1]);
  assert.ok(order.indexOf("pickBox.execute") >= 0 && order.indexOf("pickBox.execute") < order.indexOf("openBox.execute"), order.join("\\n"));
});

test("atlas flow follows an interface member an object names by reference, takes the interface member or a route a stop prints as --to, points a step at the next step it calls rather than a lookup before it, puts a step before what it calls and the boundary on the step past it, and names no route without a fixed path", () => {
  f.writeRepo("packages/api/src/boxes.ts", `import { Effect } from "effect";
import { HttpClient } from "@effect/platform/HttpClient";

export interface Setups { readonly of: (id: string) => Effect.Effect<string> }

export const makeSetups = Effect.gen(function* () {
  const of = (id: string) => Effect.succeed(id);
  return { of } satisfies Setups;
});

export const makeBoxes = (options: { setups: Setups }) => Effect.gen(function* () {
  const http = yield* HttpClient;
  const make = (id: string) => Effect.gen(function* () {
    yield* http.get("/status");
    const setup = yield* options.setups.of(id);
    yield* http.post("/boxes");
    return setup;
  });
  const ensure = (id: string) => make(id);
  const relay = (host: string, path: string) => http.get(\`\${host}/\${path}\`);
  return { ensure, relay };
});

export const boxes = makeSetups.pipe(Effect.flatMap((setups) => makeBoxes({ setups })));
`);
  f.writeRepo("packages/store/src/sync.ts", `export function syncOrder(id: string) { return fetch(\`https://x.test/sync/\${id}\`, { method: "PUT" }); }
`);
  f.writeRepo("packages/api/src/order-run.ts", `import { syncOrder } from "../../store/src/sync.js";
export async function runOrder(id: string) {
  await syncOrder(id);
  return fetch("https://x.test/orders", { method: "POST" });
}
`);
  f.writeRepo("packages/api/src/notify.ts", `import { WebClient } from "@slack/web-api";
import { syncOrder } from "../../store/src/sync.js";
export async function notifyOrder(web: WebClient, id: string) {
  await web.chat.getPermalink({ channel: id });
  await syncOrder(id);
}
export const notifyLater = (web: WebClient, id: string) => notifyOrder(web, id);
`);
  f.writeRepo("packages/api/src/order-entry.ts", `import { runOrder } from "./order-run.js";
export function placeOrder(id: string) { return runOrder(id); }
`);
  f.writeRepo("packages/api/src/order-relay.ts", `import { hand } from "../../relay/src/hand.js";
export async function relayOrder(id: string) {
  await fetch("https://x.test/held", { method: "POST" });
  return hand(id);
}
`);
  f.writeRepo("packages/store/src/finish.ts", `export function finishOrder(id: string) { return fetch(\`https://x.test/done/\${id}\`, { method: "POST" }); }
`);
  f.writeRepo("packages/relay/src/hand.ts", `import { finishOrder } from "../../store/src/finish.js";
export const hand = (id: string) => finishOrder(id);
`);
  f.git("add", ".");
  f.git("commit", "-qm", "boxes");
  assert.equal(f.atlas("analyze").code, 0);
  const setup = f.atlas("flow", "makeBoxes.make", "--to", "Setups.of", "--json");
  assert.deepEqual(JSON.parse(setup.out).steps.map((s) => [s.flow.scope.split("#")[1], s.boundary?.kind]), [["makeBoxes.make", undefined], ["makeSetups.of", "dynamic"]], setup.out);
  const relayed = JSON.parse(f.atlas("flow", "makeBoxes.relay", "--json").out).steps[0];
  assert.ok(!relayed.to.includes("*/*"), JSON.stringify(relayed));
  assert.deepEqual(JSON.parse(f.read("facts/calls.json")).sites.find((s) => s.scope.endsWith("#makeBoxes.relay") && s.via === "external")?.api, { file: "packages/api/src/boxes.ts" });
  const notified = JSON.parse(f.atlas("flow", "notifyLater", "--json").out).steps.find((s) => s.flow.scope.endsWith("#notifyOrder"));
  assert.equal(notified.to, "store.src", JSON.stringify(notified));
  const route = f.atlas("flow", "makeBoxes.make", "--to", "POST /boxes", "--json");
  assert.equal(route.code, 0, route.out);
  const make = JSON.parse(f.atlas("flow", "makeBoxes.ensure", "--json").out).steps.find((s) => s.flow.scope.endsWith("#makeBoxes.make"));
  assert.equal(make.to, "HTTP API in boxes.ts", JSON.stringify(make));
  const order = JSON.parse(f.atlas("flow", "placeOrder", "--json").out).steps.map((s) => [s.flow.scope.split("#")[1], s.from, s.to]);
  assert.deepEqual(order, [["placeOrder", undefined, "api.src"], ["runOrder", "api.src", "store.src"], ["syncOrder", "store.src", "x.test"]], JSON.stringify(order));
  const relay = JSON.parse(f.atlas("flow", "relayOrder", "--json").out).steps.map((s) => [s.flow.scope.split("#")[1], s.from, s.to]);
  assert.deepEqual(relay, [["relayOrder", undefined, "api.src"], ["finishOrder", "api.src", "store.src"]], JSON.stringify(relay));
});

test("atlas flow --to crosses a queue from the last write into it, with the boundary on that step, and keeps the outside call made before the target", () => {
  f.writeRepo("packages/outbox/src/outbox.ts", `import { Effect, Layer } from "effect";
import { HttpClient } from "@effect/platform/HttpClient";
import { sql } from "some-db";

const enqueue = (text: string) => sql\`INSERT INTO outbox (text) VALUES (\${text})\`;

export function showStatus() {
  return enqueue("working");
}

export function sendReply(text: string) {
  return enqueue(text);
}

export function handleMessage(text: string) {
  return Effect.gen(function* () {
    yield* showStatus();
    yield* sendReply(text);
  });
}

function post(text: string) {
  return Effect.gen(function* () {
    const http = yield* HttpClient;
    yield* http.post(text);
  });
}

function markSent(text: string) {
  return sql\`UPDATE outbox SET sent = 1 WHERE text = \${text}\`;
}

export const outboxWorker = Layer.effectDiscard(Effect.gen(function* () {
  const rows = yield* sql\`SELECT text FROM outbox WHERE sent = 0 ORDER BY id\`;
  for (const row of rows) {
    yield* post(String(row));
    yield* markSent(String(row));
  }
}));
`);
  f.git("add", ".");
  f.git("commit", "-qm", "outbox");
  assert.equal(f.atlas("analyze").code, 0);
  const r = f.atlas("flow", "handleMessage", "--to", "markSent", "--json");
  assert.equal(r.code, 0, r.out);
  const steps = JSON.parse(r.out).steps;
  assert.deepEqual(steps.map((s) => [s.flow.scope.split("#")[1], s.boundary?.kind, (s.branches ?? []).map((b) => b.flow.scope.split("#")[1])]), [["handleMessage", undefined, []], ["enqueue", undefined, []], ["sendReply", "queue", []], ["outboxWorker", "queue", []], ["post", undefined, []], ["markSent", undefined, []]], r.out);
  const plain = f.atlas("flow", "handleMessage", "--json");
  const plainSteps = JSON.parse(plain.out).steps;
  assert.deepEqual([plainSteps.at(-1).flow.scope.split("#")[1], plainSteps.flatMap((s) => (s.branches ?? []).map((b) => b.flow.scope.split("#")[1]))], ["post", ["markSent"]], plain.out);
});

test("atlas flow --to shows what the target step does, ends at the write when it names a table the flow writes, and leaves no step without an arrow where the trace knows one", () => {
  f.writeRepo("packages/machines/src/machines.ts", `import { Effect } from "effect";
import { HttpClient } from "@effect/platform/HttpClient";
import { sql } from "some-db";

function record(id: string) {
  return sql\`UPDATE machines SET ready = 1 WHERE id = \${id}\`;
}

export function setup(id: string) {
  return record(id);
}

export const machines = (id: string) => Effect.gen(function* () {
  const http = yield* HttpClient;
  const claim = (id: string) => sql\`
    INSERT INTO claims (id) VALUES (\${id})
  \`;
  const make = (id: string) => Effect.gen(function* () {
    yield* setup(id);
    yield* http.post("/machines");
  });
  yield* claim(id);
  yield* make(id);
});
`);
  f.git("add", ".");
  f.git("commit", "-qm", "machines");
  assert.equal(f.atlas("analyze").code, 0);
  const r = f.atlas("flow", "machines", "--to", "setup", "--json");
  assert.equal(r.code, 0, r.out);
  const steps = JSON.parse(r.out).steps;
  assert.deepEqual(steps.map((s) => [s.flow.scope.split("#")[1], s.to]), [["machines", "machines"], ["machines.claim", "claims"], ["machines.make", "HTTP API in machines.ts"], ["setup", "setup"]], r.out);
  assert.ok(steps[1].code[0].expect[0].startsWith("INSERT INTO claims"), r.out);
  assert.deepEqual(steps[3].flow.stops.map((s) => s.split(" (")[0]), ["store: writes machines"], r.out);
  f.writeRepo("packages/api/src/sandboxes.ts", `import { Effect } from "effect";
import { HttpClient } from "@effect/platform/HttpClient";

export const make = (id: string) => Effect.gen(function* () {
  const http = yield* HttpClient;
  yield* http.post("/sandboxes");
  yield* http.post(\`/sandboxes/\${id}/host\`);
});

export const ensure = (id: string) => Effect.gen(function* () {
  const http = yield* HttpClient;
  const existing = yield* http.get("/sandboxes");
  if (existing === undefined) {
    return yield* make(id);
  }
  yield* http.post(\`/sandboxes/\${id}/resume\`);
});
`);
  f.writeRepo("packages/api/src/start.ts", `import { sql } from "some-db";
import { ensure } from "./sandboxes.js";

export function start(id: string) {
  sql\`INSERT INTO machines (id) VALUES (\${id})\`;
  return ensure(id);
}
`);
  f.git("add", ".");
  f.git("commit", "-qm", "sandboxes");
  assert.equal(f.atlas("analyze").code, 0);
  const started = f.atlas("flow", "start", "--to", "POST /sandboxes", "--json");
  assert.deepEqual(JSON.parse(started.out).steps.map((s) => [s.flow.scope.split("#")[1], s.from, s.to, s.code[0].lines]), [["start", undefined, "api.src", [[4, 7]]], ["ensure", "api.src", "HTTP API in sandboxes.ts", [[4, 8], [10, 17]]]], started.out);
  const handed = f.atlas("flow", "start", "--to", "POST /sandboxes", "--then", "handleRequest", "--json");
  assert.equal(JSON.parse(handed.out).steps.find((s) => s.flow.scope.endsWith("#handleRequest"))?.from, "HTTP API in sandboxes.ts", handed.out);
  f.writeRepo("packages/store/src/peek.ts", `import { sql } from "some-db";
export const peek = (id: string) => sql\`SELECT id FROM crates WHERE id = \${id}\`;
`);
  f.writeRepo("packages/api/src/crates.ts", `import { sql } from "some-db";
import { peek } from "../../store/src/peek.js";

const save = (id: string) => sql\`INSERT INTO crates (id) VALUES (\${id})\`;

export function crate(id: string) {
  peek(id);
  return save(id);
}

export function look(id: string) {
  return peek(id);
}
`);
  f.git("add", ".");
  f.git("commit", "-qm", "crates");
  assert.equal(f.atlas("analyze").code, 0);
  const crated = f.atlas("flow", "crate", "--to", "crates", "--json");
  assert.deepEqual(JSON.parse(crated.out).steps.map((s) => s.flow.scope.split("#")[1]), ["crate", "save"], "--to a table ends where the flow writes it, not at a lookup before");
  assert.deepEqual(JSON.parse(f.atlas("flow", "look", "--to", "crates", "--json").out).steps.map((s) => s.flow.scope.split("#")[1]), ["look", "peek"], "and at a lookup when the flow only reads it");
});

test("atlas flow --to keeps on the path a second route that calls a helper on the way to the target again, when the target does no I/O", () => {
  f.writeRepo("packages/api/src/pure.ts", `import { sql } from "some-db";
export function total(x: number) { return x + 1; }
export function price(x: number) { return total(x); }
function audit(x: number) { return sql\`INSERT INTO audit (x) VALUES (\${x})\`; }
export function checkout(x: number) { audit(x); return price(x); }
export function order(x: number) { price(x); return checkout(x); }
`);
  f.git("add", ".");
  f.git("commit", "-qm", "pure");
  assert.equal(f.atlas("analyze").code, 0);
  const r = f.atlas("flow", "order", "--to", "total", "--json");
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(JSON.parse(r.out).steps.map((s) => s.flow.scope.split("#")[1]), ["order", "total", "checkout"], r.out);
});

test("atlas flow resolves a service member whose value is an Effect, not a function, and names the early return the path passes before the target", () => {
  f.writeRepo("packages/accounts/src/accounts.ts", `import { Context, Effect, Layer } from "effect";
import { sql } from "some-db";

export const lookupPlan = (id: string) => sql\`SELECT plan FROM plans WHERE id = \${id}\`;

export class Account extends Context.Service<Account, {
  readonly owner: Effect.Effect<void>;
  readonly plan: Effect.Effect<unknown>;
}>()("Account") {
  static readonly layer = Layer.effect(Account, Effect.gen(function* () {
    const plan = lookupPlan("pro");
    return Account.of({ owner: Effect.void, plan });
  }));
}

export const renew = (id: string | undefined) => Effect.gen(function* () {
  const account = yield* Account;
  yield* account.owner;
  if (id === undefined) {
    return "no account yet: call open_account first";
  }
  return yield* account.plan;
});
`);
  f.git("add", ".");
  f.git("commit", "-qm", "accounts");
  assert.equal(f.atlas("analyze").code, 0);
  const r = f.atlas("flow", "renew", "--to", "lookupPlan", "--json");
  assert.equal(r.code, 0, r.out);
  const wt = JSON.parse(r.out);
  const all = wt.steps.flatMap((s) => [s, ...(s.branches ?? [])]);
  assert.deepEqual(all.flatMap((s) => s.flow.stops).filter((s) => s.startsWith("unresolved")), [], r.out);
  assert.deepEqual(wt.steps.map((s) => s.flow.scope.split("#")[1]), ["renew", "lookupPlan"], r.out);
  assert.ok(wt.flow.choices.includes("renew, when not id === undefined, which returns early (line 19) of packages/accounts/src/accounts.ts"), JSON.stringify(wt.flow.choices));
  assert.ok(wt.steps[0].code[0].lines.some(([a, b]) => a <= 20 && 20 <= b), JSON.stringify(wt.steps[0].code));
});

test("atlas flow traces a Python route's body and crosses the queue table it writes to the console script that reads it, but not to a program whose route reads it", () => {
  f.writeRepo("packages/jobs-py/pyproject.toml", `[project]\nname = "jobq"\n\n[project.scripts]\njobq-worker = "jobq.worker:main"\n`);
  f.writeRepo("packages/jobs-py/src/jobq/__init__.py", "");
  f.writeRepo("packages/jobs-py/src/jobq/db.py", `import sqlite3


def conn():
    return sqlite3.connect("jobs.db")
`);
  f.writeRepo("packages/jobs-py/src/jobq/api.py", `from flask import Flask

from .db import conn

app = Flask(__name__)


@app.post("/jobs")
def submit_job():
    conn().execute("INSERT INTO jobs (body) VALUES (?)", ("x",))
    return "ok"
`);
  f.writeRepo("packages/jobs-py/src/jobq/worker.py", `from .db import conn


def run_job(row):
    return row


def main():
    for row in conn().execute("SELECT body FROM jobs ORDER BY id"):
        run_job(row)
        conn().execute("DELETE FROM jobs WHERE body = ?", (row,))
`);
  f.writeRepo("packages/api/src/notes.ts", `import { Effect, Layer } from "effect";
import { HttpRouter } from "@effect/platform";
import { sql } from "some-db";

export function addNote(body: string) {
  return sql\`INSERT INTO notes (body) VALUES (\${body})\`;
}

const listNotes = () => sql\`SELECT body FROM notes ORDER BY id\`;

const Api = HttpRouter.get("/notes", Effect.gen(function* () { yield* listNotes(); yield* addNote("x"); }));
export const Main = Layer.effectDiscard(Effect.gen(function* () { yield* Api; }));
`);
  f.git("add", ".");
  f.git("commit", "-qm", "python jobs");
  assert.equal(f.atlas("analyze").code, 0);
  const r = f.atlas("flow", "POST /jobs", "--json");
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(JSON.parse(r.out).steps.map((s) => [s.flow.scope.split("#")[1], s.boundary?.kind]), [["submit_job", "queue"], ["conn", undefined], ["main", "queue"], ["run_job", undefined]], r.out);
  const notes = f.atlas("flow", "addNote", "--json");
  assert.deepEqual(JSON.parse(notes.out).steps.map((s) => s.boundary?.kind), [undefined], notes.out);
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

test("subagents stamp themselves under their brief's name, and status adds up each name's runs from the timeline", () => {
  assert.match(f.atlas("brief", "model").out, /bin\/atlas\.ts --atlas \S+ stamp start model` as your first command/);
  const t0 = Math.floor(Date.now() / 1000) - 7200;
  f.write("work/timeline.tsv", [[0, "start", "writers"], [5, "start", "model"], [5, "start", "mapper"], [10, "start", "mapper"], [65, "end", "model"], [70, "end", "mapper"], [105, "end", "mapper"], [200, "start", "model"], [300, "end", "writers"]].map(([t, e, n]) => `${t0 + t}\t${e}\t${n}\n`).join(""));
  assert.equal(f.atlas("stamp", "start", "guide").code, 0);
  const out = f.atlas("status").out;
  assert.match(out, /^timeline \(work\/timeline\.tsv\): 2h 00m /m, out);
  assert.match(out, /^  \+0s\s+5m 00s  writers$/m, out);
  assert.match(out, /^  \+5s\s+1m 00s  model \(running\)$/m, out);
  assert.match(out, /^  \+5s\s+2m 40s  mapper \(the sum of 2 runs\)$/m, out);
  assert.match(out, /^  \+2h 00m\s+guide \(running\)$/m, out);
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
