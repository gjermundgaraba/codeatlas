import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { makeFixture } from "./fixture.mjs";

let f, r, out;
before(() => {
  f = makeFixture();
  const config = JSON.parse(f.read("atlas.json"));
  f.write("atlas.json", JSON.stringify({ ...config, model: { containers: [{ id: "store", title: "Store", paths: ["packages/store/"] }, { id: "api", title: "API", paths: ["packages/api/"] }], components: [{ container: "api", id: "src", title: "API", paths: ["^packages/api/"] }] } }));
  assert.equal(f.atlas("analyze").code, 0);
  f.write("content/pages/orders.md", "# Orders\n\nsaveOrder pushes the order. ⟦packages/store/src/orders.ts#L3-L4⟧\n\nIt returns the id. ⟦packages/store/src/orders.ts#L5⟧\n\nhealth says ok. ⟦packages/api/src/health.ts#L1-L3⟧\n");
  const c = f.atlas("check", "--no-model");
  assert.equal(c.code, 0, c.out);
  f.writeRepo("packages/store/src/audit/log.ts", "export function record(event: string) {\n  console.log(event);\n}\n");
  f.writeRepo("packages/billing/package.json", JSON.stringify({ name: "@shop/billing" }));
  f.writeRepo("packages/billing/src/invoice.ts", 'import { saveOrder } from "../../store/src/orders.js";\n\nexport const invoice = saveOrder;\n');
  f.writeRepo("packages/store/src/orders.ts", 'import { db } from "./db.js";\nimport { record } from "./audit/log.js";\n\nexport function saveOrder(order: { id: string }) {\n  db.push(order);\n  record("saved " + order.id);\n  return order.id;\n}\n\nexport function idOf(order: { id: string }) {\n  return order.id;\n}\n');
  fs.rmSync(path.join(f.repo, "packages/api/src/health.ts"));
  f.git("add", "-A");
  f.git("commit", "-qm", "Audit every saved order");
  out = f.atlas("diff", "HEAD~1..HEAD", "--id", "audit", "--json");
  assert.equal(out.code, 0, out.out);
  r = JSON.parse(out.out);
});
after(() => f?.cleanup());

test("names the new dependency between components, with the import line behind it", () => {
  assert.deepEqual(r.edgesAdded.map((e) => [e.from, e.to, e.file, e.line]), [["store.src", "store.audit", "packages/store/src/orders.ts", 2]]);
  assert.deepEqual(r.edgesRemoved, []);
  assert.equal(r.components.find((c) => c.id === "store.audit").change, "added");
  assert.ok(r.review.find((g) => g.component === "(no component)").files.includes("packages/billing/src/invoice.ts"), "a new package outside the configured containers has no component");
  assert.ok(r.neighbors.includes("api.src") === false, "api.src changed (health.ts deleted), so it is touched, not a neighbor");
});

test("sorts declarations into added, edited and removed", () => {
  const by = Object.fromEntries(r.decls.map((d) => [d.name, d.change]));
  assert.deepEqual(by, { record: "added", invoice: "added", idOf: "added", saveOrder: "edited", health: "removed" });
});

test("claims citing a deleted file are stale, and refresh relinks only a block it finds once", () => {
  assert.ok(r.risks.staleClaims.some((c) => c.id === "orders#3"), JSON.stringify(r.risks.staleClaims));
  const rf = f.atlas("refresh", "--relink");
  assert.equal(rf.code, 0, rf.out);
  const page = f.read("content/pages/orders.md");
  assert.match(page, /orders\.ts#L4-L5⟧/);
  assert.match(page, /orders\.ts#L5⟧/, "return order.id appears twice at HEAD, so it is not moved");
  fs.rmSync(path.join(f.dir, "content/pages/orders.md"));
});

test("orders review from the component others depend on", () => {
  const order = r.review.map((g) => g.component);
  assert.ok(order.indexOf("store.audit") < order.indexOf("store.src"), order.join(", "));
  assert.equal(r.blast.entries.find((e) => e.file === "packages/api/src/server.ts")?.kind, "file");
});

test("writes one self-contained page, and the site adds it", () => {
  const page = f.read("build/changes/audit.html");
  assert.match(page, /<figure class="diagram">/);
  assert.match(page, /This change adds 1 dependency between components/);
  assert.doesNotMatch(page, /<link rel="stylesheet"|<script src=/, "assets are inlined");
  assert.equal(f.atlas("analyze").code, 0);
  const b = f.atlas("build", "--no-model");
  assert.equal(b.code, 0, b.out);
  assert.match(f.read("build/site/changes/audit.html"), /Audit every saved order/);
  assert.match(f.read("build/site/index.html"), /href="changes\/audit\.html"/);
});

test("a narration's citations resolve at the change's head, and a chapter naming a file outside the change fails check without breaking the page", () => {
  f.write("content/changes/audit.json", JSON.stringify({
    intent: "Saved orders are audited.",
    chapters: [{ title: "Audit", files: ["packages/store/src/audit/log.ts", "nope.ts"], text: "record prints the event. ⟦packages/store/src/audit/log.ts#L40⟧" }],
  }));
  const bad = f.atlas("check", "--no-model");
  assert.match(bad.out, /change\/audit chapter 1 at \w+: packages\/store\/src\/audit\/log\.ts#L40-L40 range outside/);
  assert.match(bad.out, /change\/audit: chapter file nope\.ts is not in the change/);
  const d = f.atlas("diff", "HEAD~1..HEAD", "--id", "audit");
  assert.equal(d.code, 0, d.out);
});

test("reviews a change whose component imports one the change leaves alone", () => {
  fs.writeFileSync(path.join(f.repo, "packages/api/src/server.ts"), 'import { saveOrder } from "../../store/src/orders.js";\n\nexport function handleRequest(body: string) {\n  return saveOrder(JSON.parse(body));\n}\n');
  fs.writeFileSync(path.join(f.repo, "packages/api/package.json"), JSON.stringify({ name: "@shop/api", type: "module", dependencies: { "@shop/store": "^1" } }));
  f.git("commit", "-qam", "Inline the parsed order");
  const d = f.atlas("diff", "HEAD~1..HEAD", "--id", "api", "--json");
  assert.equal(d.code, 0, d.out);
  assert.deepEqual(JSON.parse(d.out).review.map((g) => g.component), ["api.src"], "a file that is not code belongs to the component whose rule matches it");
});
