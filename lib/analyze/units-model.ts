// Units mode for the generated model (atlas.json `"model": {"componentsFrom": "units"}`): components are the
// units a framework adapter found (facts/units.json), not folders. model.ts calls this after it has placed
// every file in a folder component ("area"); the result nests inside those areas, so every id the hand-owned
// system.c4 / views.c4 name still exists and their views show area-level edges derived from the unit edges.
//
//   service component   one per service, with the layer(s) or inline provider that provide it and the
//                       declarations that only serve it (every non-test referrer is already in the component).
//                       Services one provider provides together are one component: they are built, replaced
//                       and tested as one unit, and apart they would be components with no edges of their own.
//   entry element       per file, the declarations that start work: main / Layer.launch, routes, HTTP handlers
//                       (code that yields the inbound request), workers, background processes, and the
//                       composite layers that wire everything (#main, #route, #http, #worker, #process).
//   edges               who yields which service, attributed to the component holding the yielding code: a
//                       provider's requirements become edges service -> service. Composite layers add #wiring
//                       edges to what they compose.
//   external systems    what the code requires from outside the repository (SqlClient, HttpClient, …), as
//                       top-level elements, or mapped onto hand-owned elements with atlas.json
//                       `"units": {"externals": {"SqlClient.SqlClient": {"element": "system.appDb"}}}`
//                       (`false` drops one, `{"title": "…"}` renames it).
//
// Unit edges replace the import edges they explain: an import edge between two areas stays, tagged #imports, only
// when no unit edge connects them in that direction (helper-level coupling, wire types, code with no adapter).
import fs from "node:fs";
import path from "node:path";
import { listFiles, readJSON, type Atlas } from "../util.ts";
import type { Files, Graph, Layer, Service, Units } from "../facts.ts";
import type { Comp } from "./model.ts";

interface EntryUnit { unit: string; kind?: string; label: string; file: string; line: number | undefined; wiring?: boolean }
interface UnitComp {
  key: string; kind: "service" | "entry"; area: string; services: Service[]; providers: Set<string>; decls: Set<string>; tags: Set<string>; entries: EntryUnit[];
  file?: string; id?: string; ref?: string; title?: string;
}
interface Relation { from: string; to: string; names: Set<string>; ev: string[]; count: number; tags: string[]; wiring?: boolean }

// Request-scoped and runtime services are context, not systems; yielding the inbound request marks an HTTP handler.
const CONTEXT_RE = /^(HttpServerRequest|HttpServerResponse|HttpRouter|HttpApp|Scope|Tracer|Clock|Random|Logger|ConfigProvider|FiberRef|References)(\.|$)/;
const INBOUND_RE = /^HttpServerRequest(\.HttpServerRequest)?$/;
const KNOWN: [RegExp, string][] = [
  [/^SqlClient\b|^(Pg|Mysql|Sqlite|Mssql|Libsql|D1)Client\b/, "SQL database"],
  [/^HttpClient\b/, "Outbound HTTP"],
  [/^KeyValueStore\b/, "Key-value store"],
  [/^FileSystem\b/, "File system"],
  [/^(Redis|RedisClient)\b/, "Redis"],
  [/^(Socket|SocketServer)\b/, "Network sockets"],
  [/^CommandExecutor\b/, "Child processes"],
];
const ENTRY_KINDS = ["main", "route", "http", "worker", "process", "background"];

// The kinds and tags units mode uses, minus those the hand-owned files already declare (LikeC4 rejects a
// second declaration). model.ts emits them in folder mode too, so views that filter on #wiring or #imports
// stay valid when an atlas switches modes.
export function unitsSpec(atlas: Atlas) {
  const handKinds = new Set<string>(), handTags = new Set<string>();
  for (const f of listFiles(atlas.content("model"), ".c4")) {
    if (path.basename(f) === "components.generated.c4") continue;
    for (const m of fs.readFileSync(f, "utf8").matchAll(/^\s*(element|tag)\s+(\w+)\s*(\{|$)/gm)) (m[1] === "element" ? handKinds : handTags).add(m[2]!);
  }
  return [
    ...["component", "external"].filter((k) => !handKinds.has(k)).map((k) => (k === "external" ? "  element external {\n    style {\n      color muted\n    }\n  }" : `  element ${k}`)),
    ...["unit", "entry", "wiring", "imports", ...ENTRY_KINDS].filter((t) => !handTags.has(t)).map((t) => `  tag ${t}`),
  ];
}

export function unitsModel(atlas: Atlas, { owner, comp, files, q, ident }: { owner: Record<string, string>; comp: Record<string, Comp>; files: Files; q: (s: unknown) => string; ident: (s: string) => string }) {
  const units: Units | null = readJSON(atlas.facts("units.json"), null);
  if (!units) return { note: "no framework units in facts/units.json (no adapter for this code); components come from folders" };
  const graph: Graph = readJSON(atlas.facts("graph.json"), { decls: {}, refs: [] });
  const cfgExt = atlas.config.units?.externals ?? {};
  const declOf = (id: string) => id.replace(/(#[^.#]+)\..*$/, "$1");
  const areaOfFile = (f: string): string | undefined => owner[f];
  const containerOf = (key: string | undefined) => key?.split(".")[0];
  const span = (id: string) => graph.decls[id] ?? null;
  const layers: Record<string, Layer> = Object.fromEntries(units.layers.map((L) => [L.id, L]));
  const services: Record<string, Service> = Object.fromEntries(units.services.map((s) => [s.id, s]));
  const isWiring = (L: Layer | undefined) => L && (L.kinds.includes("composite") || L.kinds.includes("program"));

  // --- Service components: union services that share a provider ------------------------------------
  const parent: Record<string, string> = {};
  const find = (x: string): string => (parent[x] === x ? x : (parent[x] = find(parent[x]!)));
  for (const s of units.services) parent[s.id] = s.id;
  const providersOf = (s: Service) => [...s.providedBy, ...(s.providedInline ?? [])].filter((p) => !isWiring(layers[p]));
  const byProvider: Record<string, string[]> = {};
  for (const s of units.services) for (const p of providersOf(s)) (byProvider[p] ??= []).push(s.id);
  for (const ss of Object.values(byProvider)) for (const s of ss.slice(1)) parent[find(s)] = find(ss[0]!);

  const comps: Record<string, UnitComp> = {}; // key -> component
  const member: Record<string, string> = {}; // decl id -> component key
  const addMember = (c: UnitComp, d: string) => { if (d && !member[d] && graph.decls[d] && !files[graph.decls[d]!.file]?.test) { member[d] = c.key; c.decls.add(d); } };
  for (const s of units.services) {
    const root = find(s.id);
    const area = areaOfFile(s.file);
    if (!area) continue;
    const c = (comps[root] ??= { key: root, kind: "service", area, services: [], providers: new Set(), decls: new Set(), tags: new Set(["unit"]), entries: [] });
    c.services.push(s);
    for (const p of providersOf(s)) c.providers.add(p);
  }
  for (const c of Object.values(comps)) {
    for (const s of c.services) addMember(c, s.id);
    for (const p of c.providers) addMember(c, declOf(p));
  }

  // --- Entry elements: per file, declarations that start or wire work ------------------------------
  const inbound = new Set(units.uses.filter((u) => INBOUND_RE.test(u.to.replace(/^external:/, ""))).map((u) => u.from));
  const entryUnits: EntryUnit[] = [
    ...units.entries.map((e) => ({ unit: e.unit, kind: e.kind, label: e.label, file: e.file, line: e.line })),
    ...[...inbound].map((u) => ({ unit: u, kind: "http", label: `${u.split("#")[1]} handles HTTP requests`, file: u.split("#")[0]!, line: span(declOf(u))?.start })),
    ...units.layers.filter(isWiring).map((L) => ({ unit: L.id, wiring: true, label: `${L.name} composes ${L.composes.length} layers`, file: L.file, line: L.start })),
  ];
  for (const e of entryUnits) {
    const d = declOf(e.unit);
    const area = areaOfFile(e.file);
    if (!area) continue;
    const kind = e.wiring ? "wiring" : ENTRY_KINDS.includes(e.kind!) ? e.kind! : "process";
    // An entry inside a service component (a fork in a provider) tags that component instead.
    const owned = member[d] ? comps[member[d]!] : undefined;
    if (owned?.kind === "service") { owned.tags.add(kind); owned.entries.push(e); continue; }
    const key = `entry:${e.file}`;
    const c = (comps[key] ??= { key, kind: "entry", area, services: [], providers: new Set(), decls: new Set(), tags: new Set(["entry"]), entries: [], file: e.file });
    c.tags.add(kind);
    c.entries.push(e);
    addMember(c, d);
    if (!graph.decls[d]) c.decls.add(d);
  }

  // --- Declarations that only serve one component join it -----------------------------------------
  const referrers: Record<string, Set<string>> = {};
  for (const r of graph.refs) if (!files[graph.decls[r.from]?.file ?? ""]?.test && r.from !== r.to) (referrers[r.to] ??= new Set()).add(r.from);
  for (let changed = true; changed; ) {
    changed = false;
    for (const [d, dd] of Object.entries(graph.decls)) {
      if (member[d] || files[dd.file]?.test || dd.name === "(top-level)") continue;
      const rs = [...(referrers[d] ?? [])];
      if (!rs.length) continue;
      const k = member[rs[0]!];
      if (!k || !rs.every((r) => member[r] === k) || containerOf(areaOfFile(dd.file)) !== containerOf(comps[k]!.area)) continue;
      addMember(comps[k]!, d);
      changed = true;
    }
  }

  // A service component lives in the area that holds most of its lines, so a port declared in one folder and
  // implemented with its helpers in another sits with the implementation. Ties keep the declaring area.
  for (const c of Object.values(comps)) {
    if (c.kind !== "service") continue;
    const loc: Record<string, number> = {};
    for (const d of c.decls) { const dd = graph.decls[d]!, a = areaOfFile(dd.file); if (a && containerOf(a) === containerOf(c.area)) loc[a] = (loc[a] ?? 0) + dd.end - dd.start + 1; }
    const best = Object.entries(loc).sort((x, y) => y[1] - x[1])[0];
    if (best && best[1] > (loc[c.area] ?? 0)) c.area = best[0];
  }

  // --- Ids, titles ------------------------------------------------------------------------------------
  // Siblings: other units in the area, and for units placed on a container itself, its folder components.
  const taken: Record<string, Set<string>> = {};
  for (const c of Object.values(comps).sort((a, b) => a.key.localeCompare(b.key))) {
    let names = c.kind === "service" ? c.services.map((s) => s.name) : [...new Set(c.entries.map((e) => e.unit.split("#")[1]!.replace(/^\(top-level\)$/, path.posix.basename(e.file))))];
    // Several services from one provider are named after it (MailerLive -> Mailer); a file with wiring is its composition root.
    const shared = c.services.length > 1 && [...c.providers].find((p) => c.services.every((s) => providersOf(s).includes(p)));
    if (shared) names = [`${shared.split("#")[1]!.replace(/(Live|Sql|Layer|Impl)$/, "")} (${c.services.length} services)`];
    if (c.entries.some((e) => e.wiring)) names = [`${path.posix.basename(c.file!)} composition`];
    const base = ident(names[0]!.replace(/ \(.*$/, ""));
    const sib = (taken[c.area] ??= new Set(c.area.includes(".") ? [] : Object.values(comp).filter((x) => x.container === c.area).map((x) => x.id)));
    let id = base, i = 2;
    while (sib.has(id)) id = `${base}${i++}`;
    sib.add(id);
    c.id = id;
    c.ref = `system.${c.area}.${id}`;
    c.title = names.length > 3 ? `${names.slice(0, 3).join(", ")} +${names.length - 3}` : names.join(", ");
  }

  // --- Edges: who yields which service ---------------------------------------------------------------
  const compOfService: Record<string, UnitComp> = {};
  for (const c of Object.values(comps)) for (const s of c.services) compOfService[s.id] = c;
  const externals: Record<string, Units["externals"][number] & { ref: string; own: boolean; title: string; users: string[] }> = {};
  for (const x of units.externals) {
    if (CONTEXT_RE.test(x.name) || cfgExt[x.name] === false) continue;
    const o = cfgExt[x.name] || {};
    externals[x.name] = { ...x, ref: o.element ?? `ext${ident(x.name.split(".")[0]!).replace(/^./, (ch) => ch.toUpperCase())}`, own: !o.element, title: o.title ?? `${KNOWN.find(([re]) => re.test(x.name))?.[1] ?? x.name} (${x.name.split(".")[0]})`, users: [] };
  }
  const rel: Record<string, Relation> = {}; // "from\tto" -> {from, to, names:Set, ev:[], count, tags}
  let unattributed = 0;
  for (const u of units.uses) {
    const from = comps[member[declOf(u.from)] ?? ""];
    const ext = u.to.startsWith("external:") ? externals[u.to.slice(9)] : null;
    const to = ext ? null : compOfService[u.to];
    if (!ext && !to) continue;
    if (!from) { unattributed++; continue; }
    if (to === from) continue;
    const k = `${from.ref}\t${ext ? ext.ref : to!.ref}`;
    const r = (rel[k] ??= { from: from.ref!, to: ext ? ext.ref : to!.ref!, names: new Set(), ev: [], count: 0, tags: [] });
    r.names.add(ext ? u.to.slice(9).split(".")[0]! : services[u.to]!.name);
    r.ev.push(`${u.file}:${u.line}`);
    r.count += u.count;
    if (ext) ext.users.push(`${u.file}:${u.line}`);
  }
  const compOfLayer = (id: string) => comps[member[declOf(id)] ?? ""];
  for (const c of Object.values(comps)) {
    for (const e of c.entries.filter((e) => e.wiring)) {
      for (const sub of layers[e.unit]!.composes) {
        const to = compOfLayer(sub);
        if (!to || to === c) continue;
        const k = `${c.ref}\t${to.ref}`;
        const r = (rel[k] ??= { from: c.ref!, to: to.ref!, names: new Set(), ev: [], count: 0, tags: ["wiring"], wiring: true });
        r.names.add(sub.split("#")[1]!);
        if (!r.ev.length) r.ev.push(`${e.file}:${e.line}`);
        r.count++;
      }
    }
  }

  // --- LikeC4 -----------------------------------------------------------------------------------------
  const spec = unitsSpec(atlas);
  const ev = (id: string) => {
    const L = layers[id], d = graph.decls[declOf(id)];
    const s = L && !graph.decls[id] ? L : d;
    return s ? `${s.file}:${s.start}-${s.end}` : null;
  };
  const children: Record<string, string[]> = {};
  for (const c of Object.values(comps)) {
    const decls = [...c.decls].filter((d) => graph.decls[d]);
    const fl = [...new Set(decls.map((d) => graph.decls[d]!.file))].sort();
    const loc = decls.reduce((a, d) => a + graph.decls[d]!.end - graph.decls[d]!.start + 1, 0);
    const named = c.kind === "service" ? [...c.services.map((s) => s.id), ...c.providers] : [...new Set(c.entries.map((e) => e.unit))];
    const helpers = decls.filter((d) => !named.some((n) => declOf(n) === d));
    const requires = [...new Set(Object.values(rel).filter((r) => r.from === c.ref && !r.wiring).flatMap((r) => [...r.names]))].sort();
    let desc: string;
    if (c.kind === "service") {
      const prov = [...c.providers].map((p) => p.split("#")[1]);
      desc = `${c.services.length > 1 ? `Services ${c.services.map((s) => s.name).join(", ")}; p` : "P"}${prov.length ? `rovided by ${prov.join(", ")}` : "rovider not found in the repository"}.`;
    } else desc = `${[...new Set(c.entries.map((e) => e.label))].slice(0, 2).join("; ")}${c.entries.length > 2 ? "; …" : ""}.`;
    desc += ` ${fl.length} file${fl.length === 1 ? "" : "s"}, ${loc} lines.`;
    const evidence = [...new Set([...named.map(ev), ...c.entries.map((e) => e.line && `${e.file}:${e.line}`)].filter(Boolean))];
    const L: string[] = [`${c.id} = component '${q(c.title)}' {`];
    for (const t of [...c.tags].sort()) L.push(`  #${t}`);
    L.push(`  technology '${q(c.kind === "service" ? [...new Set(c.services.map((s) => s.style))].join(", ") : [...c.tags].filter((t) => t !== "entry").sort().join(", "))}'`);
    L.push(`  description '${q(desc)}'`);
    if (c.kind === "entry") L.push("  style {", "    color secondary", "  }");
    L.push("  metadata {", "    source 'static'");
    if (requires.length) L.push(`    requires '${q(requires.join(", "))}'`);
    L.push(`    declarations '${q(`${named.length} declared units, ${helpers.length} helper declarations that only they use`)}'`);
    L.push(`    evidence '${q(`${evidence.slice(0, 12).join("; ")}${fl.length ? `; files: ${fl.slice(0, 12).join(", ")}${fl.length > 12 ? ", …" : ""}` : ""}`)}'`);
    L.push(`    rule '${q(c.kind === "service" ? "service with its providers and the declarations only they use (facts/units.json)" : "entry points and wiring in one file (facts/units.json)")}'`);
    L.push("  }", "}");
    (children[c.area] ??= []).push(...L.map((l) => "      " + l));
  }
  const lines: string[] = [];
  for (const x of Object.values(externals).filter((x) => x.own && x.users.length)) {
    lines.push(`  ${x.ref} = external '${q(x.title)}' {`, "    #unit", `    description '${q(`Required from ${x.module}, not provided in the repository; ${new Set(x.requiredBy).size} declarations yield it.`)}'`, "    metadata {", "      source 'static'", `      evidence '${q(`yield* ${x.name} at ${x.users.slice(0, 6).join("; ")}`)}'`, "    }", "  }");
  }
  let relations = 0;
  for (const r of Object.values(rel).sort((a, b) => (a.from + a.to).localeCompare(b.from + b.to))) {
    relations++;
    const names = [...r.names].sort();
    const label = r.wiring ? `composes ${names.slice(0, 3).join(", ")}${names.length > 3 ? ", …" : ""}` : `yields ${names.slice(0, 4).join(", ")}${names.length > 4 ? ", …" : ""}`;
    lines.push(`  ${r.from} -> ${r.to} '${q(label)}' {`);
    for (const t of r.tags) lines.push(`    #${t}`);
    lines.push("    metadata {", "      source 'static'", `      evidence '${q(`${r.wiring ? "Layer composition" : `yield* (${r.count}x)`} at ${[...new Set(r.ev)].slice(0, 5).join("; ")}`)}'`, "    }", "  }");
  }
  // An import edge between areas stays only where no unit edge already connects them in that direction.
  const areaOfRef = (ref: string) => ref.replace(/^system\./, "").split(".").slice(0, -1).join(".");
  const explained = new Set(Object.values(rel).filter((r) => r.to.startsWith("system.")).map((r) => `${areaOfRef(r.from)} -> ${areaOfRef(r.to)}`));
  return {
    spec,
    children,
    lines,
    importEdge: (a: string, b: string) => (explained.has(`${a} -> ${b}`) ? null : ["imports"]),
    stats: { services: Object.values(comps).filter((c) => c.kind === "service").length, entries: Object.values(comps).filter((c) => c.kind === "entry").length, externals: Object.values(externals).filter((x) => x.own && x.users.length).length, relations, unattributed },
  };
}
