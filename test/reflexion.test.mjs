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
