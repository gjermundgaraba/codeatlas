// Diagrams on the page: checked diagram specs (content/views/*.json) and inline model views.
import assert from "node:assert/strict";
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
  assert.match(html, /<likec4-view view-id="containers"/);
  assert.match(html, /assets\/diagram\.js/);
  assert.match(html, /assets\/likec4-views\.js/);
  assert.doesNotMatch(html, /class="card"/);
  assert.ok(fs.existsSync(path.join(f.dir, "build/site/assets/likec4-views.js")));
});

test("a model view over the size budget fails check", () => {
  const extra = Array.from({ length: 21 }, (_, i) => `  ext${i} = person 'Person ${i}' {\n    metadata {\n      source 'docs'\n      evidence 'README.md'\n    }\n  }`).join("\n");
  f.write("content/model/crowd.c4", `model {\n${extra}\n}\nviews {\n  view crowd {\n    include *\n  }\n}\n`);
  assert.match(f.atlas("check").out, /model view crowd: 2[0-9] elements and 0 relations; keep a view to 20 elements/);
  fs.rmSync(path.join(f.dir, "content/model/crowd.c4"));
});

test("the guide allows 2500 prose words and needs at least three diagrams", () => {
  f.write("content/views/guide-order.json", diagram([{ from: "api", to: "store", label: "calls", evidence: "packages/api/src/server.ts#L5" }]));
  const guide = "content/pages/guide.md";
  const atLimit = [
    "# Guide",
    '<span title="editor note">The API hands each order to the store and returns its id.</span> ⟦packages/api/src/server.ts#L3-L6⟧',
    "order ".repeat(2487).trim(),
    "```ts\nreturn saveOrder(order);\n```",
    "<details>\n<summary>Answer</summary>\nThe store keeps orders in memory.\n</details>",
    "![Order flow](view:guide-order)",
  ].join("\n\n");
  f.write(guide, `${atLimit}\n\n![System context](model:context)\n\n![Containers](model:containers)\n`);
  const ok = f.atlas("check", "--no-model");
  assert.equal(ok.code, 0, ok.out);

  f.write(guide, `${atLimit}\n\nMore.\n`);
  const r = f.atlas("check", "--no-model");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /guide: 2501 words to read; keep it to 2500/);
  assert.match(r.out, /guide: 1 diagrams; embed at least 3/);
  fs.rmSync(path.join(f.dir, guide));
});
