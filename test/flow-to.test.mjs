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

const setConfig = (fn) => {
  const p = path.join(f.dir, "atlas.json");
  const c = JSON.parse(fs.readFileSync(p, "utf8"));
  c.model ??= {};
  fn(c);
  fs.writeFileSync(p, JSON.stringify(c, null, 1));
};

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
