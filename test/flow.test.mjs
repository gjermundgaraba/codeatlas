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
