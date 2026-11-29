// `atlas diff`: a change described from the code at both commits, with no analysis or agent run first.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { makeFixture } from "./fixture.mjs";

let f, r, out;
before(() => {
  f = makeFixture();
  // The change: the store starts calling a new audit package, saveOrder is edited, countOrders is added,
  // and the server's health check is deleted.
  const w = (p, t) => { fs.mkdirSync(path.dirname(path.join(f.repo, p)), { recursive: true }); fs.writeFileSync(path.join(f.repo, p), t); };
  w("packages/audit/package.json", JSON.stringify({ name: "@shop/audit" }));
  w("packages/audit/src/log.ts", "export function record(event: string) {\n  console.log(event);\n}\n");
  w("packages/store/src/orders.ts", 'import { db } from "./db.js";\nimport { record } from "../../audit/src/log.js";\n\nexport function saveOrder(order: { id: string }) {\n  db.push(order);\n  record("saved " + order.id);\n  return order.id;\n}\n\nexport function countOrders() {\n  return db.length;\n}\n');
  fs.rmSync(path.join(f.repo, "packages/api/src/health.ts"));
  f.git("add", "-A");
  f.git("commit", "-qm", "Audit every saved order");
  out = f.atlas("diff", "HEAD~1..HEAD", "--id", "audit", "--json");
  assert.equal(out.code, 0, out.out);
  r = JSON.parse(out.out);
});
after(() => f?.cleanup());

test("names the new dependency between components, with the import line behind it", () => {
  assert.deepEqual(r.edgesAdded.map((e) => [e.from, e.to, e.file, e.line]), [["store.src", "audit.src", "packages/store/src/orders.ts", 2]]);
  assert.deepEqual(r.edgesRemoved, []);
  assert.equal(r.components.find((c) => c.id === "audit.src").change, "added");
  assert.ok(r.neighbors.includes("api.src") === false, "api.src changed (health.ts deleted), so it is touched, not a neighbor");
});

test("sorts declarations into added, edited and removed", () => {
  const by = Object.fromEntries(r.decls.map((d) => [d.name, d.change]));
  assert.deepEqual(by, { record: "added", countOrders: "added", saveOrder: "edited", health: "removed" });
});

test("orders review from the component others depend on", () => {
  const order = r.review.map((g) => g.component);
  assert.ok(order.indexOf("audit.src") < order.indexOf("store.src"), order.join(", "));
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

test("a narration must cover every changed code file and cite lines that exist at the change's head", () => {
  f.write("content/changes/audit.json", JSON.stringify({
    intent: "Saved orders are audited.",
    chapters: [{ title: "Store", files: ["packages/store/src/orders.ts"], text: "saveOrder records each save. ⟦packages/store/src/orders.ts#L6⟧" },
      { title: "Audit", files: ["packages/audit/src/log.ts", "packages/api/src/health.ts"], text: "record prints the event. ⟦packages/audit/src/log.ts#L40⟧" }],
  }));
  const bad = f.atlas("check", "--no-model");
  assert.match(bad.out, /change\/audit chapter 2: packages\/audit\/src\/log\.ts#L40-L40 range outside 1-\d+ at/);
  f.write("content/changes/audit.json", JSON.stringify({
    intent: "Saved orders are audited.",
    chapters: [{ title: "Store", files: ["packages/store/src/orders.ts"], text: "saveOrder records each save. ⟦packages/store/src/orders.ts#L6⟧" }],
  }));
  assert.match(f.atlas("check", "--no-model").out, /change\/audit: changed file packages\/audit\/src\/log\.ts is in no chapter/);
});
