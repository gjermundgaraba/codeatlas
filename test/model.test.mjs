import assert from "node:assert/strict";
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
