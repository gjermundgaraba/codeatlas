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
  f.write("content/model/views.c4", "views {\n  view context {\n    include system\n  }\n  view containers {\n    include system, system.*\n  }\n}\n");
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
  assert.deepEqual(claims.map((c) => c.claim).sort(), ["An order reaches the store in one call", "handleRequest", "handleRequest calls saveOrder"], "the title is a claim the verifier audits, like each node and edge");

  f.write("content/views/order.json", diagram([{ from: "api", to: "store", label: "calls", evidence: "packages/api/src/server.ts#L50" }]));
  assert.match(f.atlas("check", "--no-model").out, /view\/order edge 1 api -> store: packages\/api\/src\/server\.ts#L50-L50 range outside 1-6/);
});

test("a diagram edge must call the declaration it points at", () => {
  const edge = (to) => JSON.stringify({ title: "The API stores each order", nodes: [{ id: "api", label: "handleRequest" }, { id: "to", label: to }], edges: [{ from: "api", to: "to", label: "stores", evidence: "packages/api/src/server.ts#L5" }] });
  f.write("content/views/order.json", edge("db"));
  assert.match(f.atlas("check", "--no-model").out, /view\/order edge 1 api -> to: packages\/api\/src\/server\.ts#L5-L5 calls or names saveOrder, not db/);
  f.write("content/views/order.json", edge("saveOrder"));
  const ok = f.atlas("check", "--no-model");
  assert.equal(ok.code, 0, ok.out);
  f.write("content/views/order.json", edge("saveOrder").replace("api/src/server.ts#L5", "store/src/orders.ts#L3-L6"));
  const own = f.atlas("check", "--no-model");
  assert.equal(own.code, 0, own.out);
  f.writeRepo("packages/api/src/audit.ts", 'import { saveOrder } from "../../store/src/orders.js";\nimport { db } from "../../store/src/db.js";\n\nexport const size = () => db.length;\nexport const keep = (o: { id: string }) => saveOrder(o);\n');
  f.writeRepo("packages/api/src/clock.ts", 'import { Context, Effect, Layer } from "effect";\n\nexport class Clock extends Context.Service<Clock, { readonly now: () => number }>()("Clock") {}\nexport const ClockLive = Layer.succeed(Clock, Clock.of({ now: () => Date.now() }));\nexport const stamp = Effect.gen(function* () {\n  const clock = yield* Clock;\n  return clock.now();\n});\n');
  f.writeRepo("packages/api/src/replay.ts", 'import * as orders from "../../store/src/orders.js";\nimport { size } from "./audit.js";\n\nexport const replay = [size, orders.saveOrder];\n');
  f.git("add", ".");
  f.git("commit", "-qm", "audit");
  assert.equal(f.atlas("analyze").code, 0);
  f.write("content/views/order.json", edge("saveOrder").replace("server.ts#L5", "audit.ts#L1-L4"));
  const imported = f.atlas("check", "--no-model");
  assert.equal(imported.code, 0, imported.out);
  f.write("content/views/order.json", edge("saveOrder").replace("server.ts#L5", "replay.ts#L4"));
  const namespaced = f.atlas("check", "--no-model");
  assert.equal(namespaced.code, 0, namespaced.out);
  f.write("content/views/order.json", edge("Clock").replace("server.ts#L5", "clock.ts#L7"));
  const service = f.atlas("check", "--no-model");
  assert.equal(service.code, 0, service.out);
  fs.rmSync(path.join(f.dir, "content/views/order.json"));
});

test("a diagram edge without evidence, or to a missing node, fails check", () => {
  f.write("content/views/order.json", diagram([{ from: "api", to: "store", label: "calls" }, { from: "api", to: "db", label: "writes", evidence: "packages/store/src/db.ts" }]));
  const r = f.atlas("check", "--no-model");
  assert.equal(r.code, 1);
  assert.match(r.out, /view\/order: Missing key \(edges\.0\.evidence\)/);
  assert.match(r.out, /view\/order: evidence must be path#La-Lb \(edges\.1\.evidence\)/);
  f.write("content/views/order.json", diagram([{ from: "api", to: "db", label: "writes", evidence: "packages/store/src/db.ts#L1" }]));
  assert.match(f.atlas("check", "--no-model").out, /edge 1 api -> db: db is not a node/);
  fs.rmSync(path.join(f.dir, "content/views/order.json"));
});

test("a prose line on a cited page must end with a citation, a facts note or UNVERIFIED:, unless it asks a question", () => {
  f.write("content/pages/orders.md", "# Orders\n\nIt has 91 revisions and no tests.\n\nEach order is saved once (facts: hotspots).\n\nThe store saves each order\nand returns its ID. ⟦packages/store/src/orders.ts#L3-L6⟧ This can never fail.\n\nThe store hands off like this:\n\n![Hotspots](chart:hotspots)\n\nA colon before prose still needs one:\n\nIt ends here.\n\n<details><summary>Answers</summary>\n\n1. What does the API do?\n\n</details>\n\n- The store hands off like this:\n\n![Hotspots](chart:hotspots)\n");
  const out = f.atlas("check", "--no-model").out;
  assert.match(out, /orders:3: ends without a citation: "It has 91 revisions and no tests\."/);
  assert.match(out, /orders:8: ends without a citation: "This can never fail\."/);
  assert.match(out, /orders:14: ends without a citation: "A colon before prose still needs one:"/);
  assert.match(out, /orders:16: ends without a citation: "It ends here\."/);
  assert.doesNotMatch(out, /orders:(5|7|10|12|20|24):/);
});

test("an embed must name an existing view, chart, eval or agent file, and --no-model names the model: embeds it skips", () => {
  f.write("content/pages/orders.md", "# Orders\n\nThe API hands each order to the store. ⟦packages/api/src/server.ts#L3-L6⟧\n\n![Flow](view:nope)\n![Chart](chart:hotspotz)\n![Eval](eval:nope)\n![Draft](agentfile:NOPE.md)\n![Containers](model:containers)\n");
  const out = f.atlas("check", "--no-model").out;
  assert.match(out, /not checked \(--no-model\).*orders:9 model:containers/);
  assert.match(out, /orders:5: view:nope has no content\/views\/nope\.json or \.html/);
  assert.match(out, /orders:6: chart:hotspotz is not a chart/);
  assert.match(out, /orders:7: eval:nope has no content\/evals\/nope\.json/);
  assert.match(out, /orders:8: agentfile:NOPE\.md has no content\/agent-files\/NOPE\.md/);
  assert.match(out, /orders: 1 claim.*1 problem.*3 pending/, "a writer sees its own file's problems apart from content another writer has not written yet");
});

test("pages draw diagrams and model views inline instead of linking them", () => {
  f.write("content/views/order.json", diagram([{ from: "api", to: "store", label: "calls", evidence: "packages/api/src/server.ts#L5" }]));
  f.write("content/pages/orders.md", "# Orders\n\nThe API hands each order to the store. ⟦packages/api/src/server.ts#L3-L6⟧\n\n![Flow](view:order)\n\n![Containers](model:containers)\n");
  const b = f.atlas("build");
  assert.equal(b.code, 0, b.out);
  const html = f.read("build/site/orders.html");
  assert.match(html, /<figure class="diagram">/);
  assert.match(html, /<script src="assets\/site\.js"><\/script>/);
  assert.match(html, /<figure class="diagram">.*<svg class="dg".*>packages\/api<\/tspan>.*<\/svg>.*<\/figure>/s);
});

test("a model view with more relations than twice its elements, or that the viewer opens below the readable zoom, fails check", () => {
  const meta = "    metadata {\n      evidence '⟦README.md#L1⟧'\n    }";
  const people = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => `  p${i} = person 'Person ${i}' {\n${meta}\n  }`);
  const pairs = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3], [1, 0], [2, 0], [3, 0], [4, 5], [4, 6], [4, 7], [4, 8], [4, 9]];
  const rels = pairs.map(([a, b]) => `  p${a} -> p${b} 'talks to' {\n${meta}\n  }`);
  const views = "  view crowd {\n    include p0, p1, p2, p3\n  }\n  view wide {\n    include p4, p5, p6, p7, p8, p9\n  }";
  f.write("content/model/crowd.c4", `model {\n${[...people, ...rels].join("\n")}\n}\nviews {\n${views}\n}\n`);
  const out = f.atlas("check").out;
  assert.match(out, /model view crowd: 4 nodes and 9 edges/);
  assert.match(out, /model view wide: the viewer opens it at zoom 0\.\d\d, below the 0\.75 at which its text reads/);
  fs.rmSync(path.join(f.dir, "content/model/crowd.c4"));
});

test("atlas model lists what a view draws, a node it draws with no edge, and an edge its include names that LikeC4 leaves out", () => {
  f.write("content/model/nest.c4", "model {\n  box = external 'Box' {\n    inner = external 'Inner'\n  }\n  lonely = person 'Lonely'\n  lonely -> box 'uses'\n}\nviews {\n  view nest {\n    include box, box.inner, lonely, system\n    include box -> box.inner\n    exclude lonely -> box\n  }\n}\n");
  const r = f.atlas("model", "nest");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^nest: nest \(element view\): 3 nodes, 0 edges, inside 1 box$/m, r.out);
  const [, width, height] = r.out.match(/^  laid out (\d+)×(\d+): the viewer opens it whole at zoom [01]\.\d\d in a 1280×800 window$/m) ?? assert.fail(r.out);
  assert.equal(f.atlas("build", "--force").code, 0);
  const bundle = fs.readdirSync(path.join(f.dir, "build/site/model/assets")).filter((n) => n.startsWith("model-")).map((n) => f.read(`build/site/model/assets/${n}`)).join("");
  assert.match(bundle, new RegExp(`id:\`nest\`,autoLayout:\\{[^}]*\\},hash:\`[^\`]*\`,bounds:\\{x:0,y:0,width:${width},height:${height}\\}`), "the viewer opens the layout atlas model reports");
  assert.match(r.out, /drawn with no edge: box\.inner, lonely, system$/m, "an excluded relation leaves its ends standing");
  assert.match(r.out, /left out: box -> box\.inner: LikeC4 draws no edge between an element and one nested in it$/m);
  fs.rmSync(path.join(f.dir, "content/model/nest.c4"));
});

test("a scoped model view that resolves a top-level element's name to a nested element fails check", () => {
  const model = (view) => `model {\n  store = external 'App store' {\n    metadata {\n      evidence '⟦README.md#L1⟧'\n    }\n  }\n}\nviews {\n${view}\n}\n`;
  f.write("content/model/scoped.c4", model("  view shop of system {\n    include store\n  }"));
  assert.match(f.atlas("check").out, /model view shop: system\.store shares its name with the top-level store, and a view of system resolves a bare `store` to system\.store/);
  f.write("content/model/scoped.c4", model("  view shop {\n    include system.store, store\n  }"));
  const ok = f.atlas("check").out;
  assert.doesNotMatch(ok, /shares its name/);
  assert.match(ok, /model view shop: 2 nodes and 0 edges/, "each model view's size is shown against its budget");
  fs.rmSync(path.join(f.dir, "content/model/scoped.c4"));
});

test("model evidence, deployment relations included, that cites no lines, or lines that do not reach its target, fails check", () => {
  const item = (head, evidence, tag = "") => `  ${head} {${tag && `\n    #${tag}`}\n    metadata {\n      evidence '${evidence}'\n    }\n  }`;
  f.write("content/model/made-up.c4", `model {
  extend system.store.src {
${item("orders = component 'Order array'", "⟦packages/store/src/db.ts#L1⟧")}
  }
${item("payments = external 'Payments'", "the payments service, see packages/pay/src/client.ts")}
${item("ledger = external 'Ledger'", "⟦packages/store/src/db.ts#L1⟧")}
${item("system.api.src -> ledger 'records orders'", "⟦packages/api/src/server.ts#L5⟧")}
${item("system.api.src -> system.store.src.orders 'keeps orders'", "⟦packages/api/src/server.ts#L5⟧")}
${item("system.api.src -> system.store.src 'saves orders'", "⟦packages/api/src/server.ts#L5⟧")}
${item("system.store.src -> system.api.src 'reports saved orders'", "⟦packages/api/src/server.ts#L5⟧", "runtime")}
${item("system.api.src -> system.store.src.orders 'queues orders'", "⟦packages/api/src/server.ts#L5⟧", "runtime")}
${item("ledger -> system.store.src.orders 'reads orders over HTTP'", "⟦packages/api/src/server.ts#L5⟧", "runtime")}
}
deployment {
  environment prod {
    node box
    node sandbox
  }
${item("prod.box -> prod.sandbox 'starts'", "the box starts it")}
}
views {
  deployment view prod {
    include prod.**
  }
}
`);
  const out = f.atlas("check").out;
  assert.match(out, /model element payments: cites no lines/);
  assert.match(out, /made-up\.c4:24: model relation system\.api\.src -> system\.store\.src\.orders: its evidence calls or names saveOrder, not code in system\.store\.src\.orders/);
  assert.doesNotMatch(out, /system\.api\.src -> system\.store\.src:/);
  assert.doesNotMatch(out, /system\.api\.src -> ledger:/, "an external's citation is where the code reaches it, not its own code");
  assert.doesNotMatch(out, /system\.store\.src -> system\.api\.src:/, "a #runtime relation where no code connects its ends cites what makes the call");
  assert.doesNotMatch(out, /ledger -> system\.store\.src\.orders:/, "a #runtime relation from outside the code cites what makes the call");
  assert.match(out, /made-up\.c4:58: model deployment prod\.box -> prod\.sandbox: cites no lines/, "a deployment view draws a deployment relation, whose evidence is checked like any relation's");
  assert.match(out, /made-up\.c4:40: model relation system\.api\.src -> system\.store\.src\.orders: its evidence calls or names saveOrder/, "#runtime does not excuse evidence where code connects the ends");
  fs.rmSync(path.join(f.dir, "content/model/made-up.c4"));
});

test("the guide needs at least three diagrams, a walkthrough is drawn as one with an arrow from each step's from to its to, and an embed must name what exists", () => {
  const step = (id, from, to, ...code) => ({ id, label: `step ${id}`, from, to, text: "Handles the order.", code: code.map(([p, a, b, expect]) => ({ path: p, lines: [[a, b]], expect: [expect] })) });
  const order = (to) => JSON.stringify({ label: "Order", title: "An order is parsed, then stored", omits: "Left out: refunds, covered nowhere yet.", steps: [step("parse", "Client", "API", ["packages/api/src/server.ts", 3, 6, "saveOrder(order)"]), step("keep", "API", "orders table", ["packages/store/src/db.ts", 1, 1, "export const db"], ["packages/api/src/server.ts", 5, 5, "return saveOrder"]), step("reply", "API", to, ["packages/api/src/server.ts", 5, 5, "return saveOrder"])] });
  f.write("content/walkthroughs/order.json", order("Client"));
  const guide = "content/pages/guide.md";
  const intro = "# Guide\n\nThe API hands each order to the store and returns its id. ⟦packages/api/src/server.ts#L3-L6⟧\n\n![Order flow](walkthrough:order)\n";
  f.write(guide, `${intro}\n![System context](model:context)\n\n![Containers](model:containers)\n`);
  const ok = f.atlas("build");
  assert.equal(ok.code, 0, ok.out);
  const page = f.read("build/site/guide.html");
  const svg = page.match(/<figure class="diagram">.*?<\/svg>/s)[0];
  const ev = JSON.parse(page.match(/<script type="application\/json" id="ev">(.*?)<\/script>/s)[1]);
  assert.deepEqual([...svg.matchAll(/class="dg-name"[^>]*><tspan[^>]*>([^<]*)</g)].map((m) => m[1]), ["Client", "API", "orders table"]);
  const messages = [...svg.matchAll(/<g class="cite dg-cite"[^>]*aria-label="([^"]*)" data-k="([^"]*)"/g)];
  assert.deepEqual(messages.map((m) => m[1]), ["1. step parse", "2. step keep", "3. step reply"]);
  assert.deepEqual(messages.map((m) => ev[m[2]]?.path), ["packages/api/src/server.ts", "packages/store/src/db.ts", "packages/api/src/server.ts"], "each message opens the code its step cites");
  const title = f.read("build/claims.jsonl").split("\n").filter(Boolean).map((l) => JSON.parse(l)).find((c) => c.id === "walkthrough/order#title");
  assert.deepEqual(title?.evidence.map((e) => `${e.path}#L${e.start}-L${e.end}`), ["packages/api/src/server.ts#L3-L6", "packages/store/src/db.ts#L1-L1", "packages/api/src/server.ts#L5-L5", "packages/api/src/server.ts#L5-L5"], "a walkthrough's title is a claim citing its steps, each step every file it cites");
  const keep = JSON.parse(f.read("build/site/walkthroughs/order.html").match(/<script type="application\/json" id="wt-data">(.*?)<\/script>/s)[1]).steps[1];
  assert.deepEqual(keep.code.map((c) => [c.ref, c.rows]), [["packages/store/src/db.ts:1", [[1, "export const db: { id: string }[] = [];"]]], ["packages/api/src/server.ts:5", [[5, "return saveOrder(order);"]]]], "a step citing two files shows each file's lines under its text");
  assert.match(f.read("build/site/claims.html").replace(/<[^>]+>/g, " "), /\b1\s+uncited claims/, "the claims page counts the omits sentence, the one claim without evidence, apart from the cited ones");

  f.write(guide, `${intro.replace("![Order flow](walkthrough:order)", "")}\n![Lost](model:nosuch)\n\n![Gone](walkthrough:nosuch)\n`);
  f.write("content/walkthroughs/order.json", order(""));
  const r = f.atlas("check");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /guide: 2 diagrams; embed at least 3/);
  assert.match(r.out, /guide:7: model:nosuch is not a view in content\/model/);
  assert.match(r.out, /walkthrough:nosuch has no content\/walkthroughs\/nosuch\.json/);
  assert.match(r.out, /walkthrough\/order\/reply: name its from and to/);
  fs.rmSync(path.join(f.dir, guide));
  fs.rmSync(path.join(f.dir, "content/walkthroughs/order.json"));
});
