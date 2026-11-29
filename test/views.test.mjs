// Diagrams on the page: checked diagram specs (content/views/*.json) and inline model views.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Script } from "node:vm";
import { after, before, test } from "node:test";
import { makeFixture } from "./fixture.mjs";

let f;
before(() => {
  f = makeFixture();
  const a = f.atlas("analyze");
  assert.equal(a.code, 0, a.out);
});
after(() => f?.cleanup());

const diagram = (edges, extra = {}) => JSON.stringify({
  title: "An order reaches the store in one call",
  nodes: [{ id: "api", label: "handleRequest", evidence: "packages/api/src/server.ts#L3-L6" }, { id: "store", label: "saveOrder" }],
  edges,
  ...extra,
});

test("a diagram edge is checked like a citation", () => {
  f.write("content/views/order.json", diagram([{ from: "api", to: "store", label: "calls", evidence: "packages/api/src/server.ts#L5" }]));
  const ok = f.atlas("check", "--no-model");
  assert.equal(ok.code, 0, ok.out);
  const claims = f.read("build/claims.jsonl").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((c) => c.page === "view/order");
  assert.deepEqual(claims.map((c) => c.claim).sort(), ["handleRequest", "handleRequest calls saveOrder"]);

  f.write("content/views/order.json", diagram([{ from: "api", to: "store", label: "calls", evidence: "packages/api/src/server.ts#L50" }]));
  assert.match(f.atlas("check", "--no-model").out, /view\/order edge 1 api -> store: packages\/api\/src\/server\.ts#L50-L50 range outside 1-7/);
});

test("a diagram edge without evidence, or to a missing node, fails check", () => {
  f.write("content/views/order.json", diagram([{ from: "api", to: "store", label: "calls" }, { from: "api", to: "db", label: "writes", evidence: "packages/store/src/db.ts#L1" }]));
  const r = f.atlas("check", "--no-model");
  assert.equal(r.code, 1);
  assert.match(r.out, /edge 1 api -> store: evidence must be path#La-Lb/);
  assert.match(r.out, /edge 2 api -> db: db is not a node/);
  fs.rmSync(path.join(f.dir, "content/views/order.json"));
});

test("a view: embed must name an existing view", () => {
  f.write("content/pages/orders.md", "# Orders\n\nThe API hands each order to the store. ⟦packages/api/src/server.ts#L3-L6⟧\n\n![Flow](view:nope)\n");
  assert.match(f.atlas("check", "--no-model").out, /orders:5: view:nope has no content\/views\/nope\.json or \.html/);
});

test("pages draw diagrams and model views inline instead of linking them", () => {
  f.write("content/views/order.json", diagram([{ from: "api", to: "store", label: "calls", evidence: "packages/api/src/server.ts#L5" }]));
  f.write("content/pages/orders.md", "# Orders\n\nThe API hands each order to the store. ⟦packages/api/src/server.ts#L3-L6⟧\n\n![Flow](view:order)\n\n![Containers](model:containers)\n");
  const b = f.atlas("build");
  assert.equal(b.code, 0, b.out);
  const html = f.read("build/site/orders.html");
  assert.match(html, /<figure class="diagram">/);
  assert.match(html, /<script src="assets\/site\.js"><\/script>/);
  const script = f.read("build/site/assets/site.js");
  assert.ok(script.trim(), "the client bundle is not empty");
  assert.doesNotThrow(() => new Script(script), "the client bundle parses as a classic script");
  assert.match(html, /<likec4-view view-id="containers"/);
  assert.match(html, /assets\/likec4-views\.js/);
  assert.doesNotMatch(html, /class="card"/);
  assert.ok(fs.existsSync(path.join(f.dir, "build/site/assets/likec4-views.js")));
});

test("a model view with more than 2 relations per element fails check", () => {
  const meta = "    metadata {\n      source 'docs'\n      evidence 'README.md'\n    }";
  const people = [0, 1, 2, 3].map((i) => `  p${i} = person 'Person ${i}' {\n${meta}\n  }`);
  const pairs = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3], [1, 0], [2, 0], [3, 0]];
  const rels = pairs.map(([a, b]) => `  p${a} -> p${b} 'talks to' {\n${meta}\n  }`);
  f.write("content/model/crowd.c4", `model {\n${[...people, ...rels].join("\n")}\n}\nviews {\n  view crowd {\n    include p0, p1, p2, p3\n  }\n}\n`);
  assert.match(f.atlas("check").out, /model view crowd: 4 nodes and 9 edges/);
  fs.rmSync(path.join(f.dir, "content/model/crowd.c4"));
});

test("the guide needs at least three diagrams, and a model: embed must name a view", () => {
  f.write("content/views/guide-order.json", diagram([{ from: "api", to: "store", label: "calls", evidence: "packages/api/src/server.ts#L5" }]));
  const guide = "content/pages/guide.md";
  const intro = "# Guide\n\nThe API hands each order to the store and returns its id. ⟦packages/api/src/server.ts#L3-L6⟧\n\n![Order flow](view:guide-order)\n";
  f.write(guide, `${intro}\n![System context](model:context)\n\n![Containers](model:containers)\n`);
  const ok = f.atlas("check");
  assert.equal(ok.code, 0, ok.out);

  f.write(guide, `${intro}\n![Lost](model:nosuch)\n`);
  const r = f.atlas("check");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /guide: 2 diagrams; embed at least 3/);
  assert.match(r.out, /guide: model:nosuch is not a view in content\/model/);
  fs.rmSync(path.join(f.dir, guide));
});
