import path from "node:path";
import type { AtlasConfig } from "../util.ts";
import { CONTEXT_RE, type Entry, type Files, type Graph, type Layer, type Service, type Units } from "../facts.ts";
import { EDGES } from "../edges.ts";

interface EntryUnit { unit: string; kind?: string; label: string; file: string; line: number | undefined; wiring?: boolean }
interface UnitComp {
  key: string; kind: "service" | "entry"; area: string; services: Service[]; providers: Set<string>; decls: Set<string>; tags: Set<string>; entries: EntryUnit[];
  file?: string; id?: string; ref?: string; title?: string;
}
interface Relation { from: string; to: string; needs: Set<string>; wires: Set<string>; ev: string[]; count: number }

export const q = (s: unknown) => String(s ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'");
export const ident = (s: string) => (s.replace(/[^A-Za-z0-9]+(.)?/g, (_: string, c: string | undefined) => (c ? c.toUpperCase() : "")).replace(/^[^A-Za-z]+/, "") || "x").replace(/^./, (c: string) => c.toLowerCase());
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
function relationLabel(rs: Relation[]) {
  return (["needs", "wires"] as const).flatMap((kind) => {
    const n: Record<string, number> = {};
    for (const r of rs) for (const x of r[kind]) n[x] = (n[x] ?? 0) + 1;
    const names = Object.keys(n).sort((a, b) => n[b] - n[a] || a.localeCompare(b));
    return names.length ? [`${EDGES[kind]} ${names.slice(0, 2).join(", ")}${names.length > 2 ? ` +${names.length - 2}` : ""}`] : [];
  }).join("; ");
}
const ENTRY_KINDS = ["main", "route", "handler", "http", "worker", "process", "background"];

// LikeC4 rejects a second declaration of an element kind or tag.
export function generatedSpec(handC4: string[]) {
  const handKinds = new Set<string>(), handTags = new Set<string>();
  for (const text of handC4) {
    for (const m of text.matchAll(/^\s*(element|tag)\s+(\w+)\s*(\{|$)/gm)) (m[1] === "element" ? handKinds : handTags).add(m[2]);
  }
  return [
    ...["component", "external"].filter((k) => !handKinds.has(k)).map((k) => (k === "external" ? "  element external {\n    style {\n      color muted\n    }\n  }" : `  element ${k}`)),
    ...["generated", "unit", "entry", "wiring", "imports", ...ENTRY_KINDS].filter((t) => !handTags.has(t)).map((t) => `  tag ${t}`),
  ];
}

export function unitsModel(config: AtlasConfig, { units, entries, graph, owner, comp, files }: { units: Units | null; entries: Entry[]; graph: Graph; owner: Record<string, string>; comp: Record<string, { id: string; container: string }>; files: Files }) {
  if (!units) return { note: "no framework units in facts/units.json (no adapter for this code); components come from folders" };
  const cfgExt = config.model?.externals ?? {};
  const declOf = (id: string) => id.replace(/(#[^.#]+)\..*$/, "$1");
  const areaOfFile = (f: string): string | undefined => owner[f];
  const containerOf = (key: string | undefined) => key?.split(".")[0];
  const span = (id: string) => graph.decls[id] ?? null;
  const layers: Record<string, Layer> = Object.fromEntries(units.layers.map((L) => [L.id, L]));
  const services: Record<string, Service> = Object.fromEntries(units.services.map((s) => [s.id, s]));
  const isWiring = (L: Layer | undefined) => L && (L.kinds.includes("composite") || L.kinds.includes("program"));

  const parent: Record<string, string> = {};
  const find = (x: string): string => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  for (const s of units.services) parent[s.id] = s.id;
  const providersOf = (s: Service) => s.providedBy.filter((p) => !isWiring(layers[p]));
  const byProvider: Record<string, string[]> = {};
  for (const s of units.services) for (const p of providersOf(s)) (byProvider[p] ??= []).push(s.id);
  for (const ss of Object.values(byProvider)) for (const s of ss.slice(1)) parent[find(s)] = find(ss[0]);

  const comps: Record<string, UnitComp> = {};
  const member: Record<string, string> = {};
  const addMember = (c: UnitComp, d: string) => { if (d && !member[d] && graph.decls[d] && !files[graph.decls[d].file]?.test) { member[d] = c.key; c.decls.add(d); } };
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

  const inbound = new Set(units.uses.filter((u) => INBOUND_RE.test(u.to.replace(/^external:/, ""))).map((u) => u.from));
  const entryUnits: EntryUnit[] = [
    ...entries.map((e) => ({ unit: e.unit, kind: e.kind, label: e.label, file: e.file, line: e.line })),
    ...[...inbound].map((u) => ({ unit: u, kind: "http", label: `${u.split("#")[1]} handles HTTP requests`, file: u.split("#")[0], line: span(declOf(u))?.start })),
    ...units.layers.filter(isWiring).map((L) => ({ unit: L.id, wiring: true, label: `${L.name} ${EDGES.wires} ${L.composes.length} layers`, file: L.file, line: L.start })),
  ];
  for (const e of entryUnits) {
    const d = declOf(e.unit);
    const area = areaOfFile(e.file);
    if (!area) continue;
    const kind = e.wiring ? "wiring" : ENTRY_KINDS.includes(e.kind!) ? e.kind! : "process";
    const owned = member[d] ? comps[member[d]] : undefined;
    if (owned?.kind === "service") { owned.tags.add(kind); owned.entries.push(e); continue; }
    const key = `entry:${e.file}`;
    const c = (comps[key] ??= { key, kind: "entry", area, services: [], providers: new Set(), decls: new Set(), tags: new Set(["entry"]), entries: [], file: e.file });
    c.tags.add(kind);
    c.entries.push(e);
    addMember(c, d);
  }

  const referrers: Record<string, Set<string>> = {};
  for (const r of graph.refs) if (!files[graph.decls[r.from]?.file ?? ""]?.test && r.from !== r.to) (referrers[r.to] ??= new Set()).add(r.from);
  for (let changed = true; changed; ) {
    changed = false;
    for (const [d, dd] of Object.entries(graph.decls)) {
      if (member[d] || files[dd.file]?.test || dd.name === "(top-level)") continue;
      const rs = [...(referrers[d] ?? [])];
      if (!rs.length) continue;
      const k = member[rs[0]];
      if (!k || !rs.every((r) => member[r] === k) || containerOf(areaOfFile(dd.file)) !== containerOf(comps[k].area)) continue;
      addMember(comps[k], d);
      changed = true;
    }
  }

  for (const c of Object.values(comps)) {
    if (c.kind !== "service") continue;
    const loc: Record<string, number> = {};
    for (const d of [...c.services.map((s) => s.id), ...[...c.providers].map(declOf)]) { const dd = graph.decls[d], a = dd && areaOfFile(dd.file); if (a && containerOf(a) === containerOf(c.area)) loc[a] = (loc[a] ?? 0) + dd.end - dd.start + 1; }
    const best = Object.entries(loc).sort((x, y) => y[1] - x[1])[0];
    if (best && best[1] > (loc[c.area] ?? 0)) c.area = best[0];
  }

  const taken: Record<string, Set<string>> = {};
  for (const c of Object.values(comps).sort((a, b) => a.key.localeCompare(b.key))) {
    let names = c.kind === "service" ? c.services.map((s) => s.name) : [...new Set(c.entries.map((e) => declOf(e.unit).split("#")[1].replace(/^\(top-level\)$/, path.posix.basename(e.file))))];
    const shared = c.services.length > 1 && [...c.providers].find((p) => c.services.every((s) => providersOf(s).includes(p)));
    if (shared) names = [`${shared.split("#")[1].replace(/(Live|Sql|Layer|Impl)$/, "")} (${c.services.length} services)`];
    if (c.entries.some((e) => e.wiring)) names = [`${path.posix.basename(c.file!)} composition`];
    const base = ident(names[0].replace(/ \(.*$/, ""));
    const sib = (taken[c.area] ??= new Set(c.area.includes(".") ? [] : Object.values(comp).filter((x) => x.container === c.area).map((x) => x.id)));
    let id = base, i = 2;
    while (sib.has(id)) id = `${base}${i++}`;
    sib.add(id);
    c.id = id;
    c.ref = `system.${c.area}.${id}`;
    c.title = names.length > 3 ? `${names.slice(0, 3).join(", ")} +${names.length - 3}` : names.join(", ");
  }

  const compOfService: Record<string, UnitComp> = {};
  for (const c of Object.values(comps)) for (const s of c.services) compOfService[s.id] = c;
  const externals: Record<string, Units["externals"][number] & { ref: string; own: boolean; title: string; users: string[] }> = {};
  for (const x of units.externals) {
    if (CONTEXT_RE.test(x.name) || cfgExt[x.name] === false) continue;
    const o = cfgExt[x.name] || {};
    externals[x.name] = { ...x, ref: o.element ?? `ext${ident(x.name.split(".")[0]).replace(/^./, (ch) => ch.toUpperCase())}`, own: !o.element, title: o.title ?? `${KNOWN.find(([re]) => re.test(x.name))?.[1] ?? x.name} (${x.name.split(".")[0]})`, users: [] };
  }
  const rel: Record<string, Relation> = {};
  let unattributed = 0;
  for (const u of units.uses) {
    const from = comps[member[declOf(u.from)]];
    const ext = u.to.startsWith("external:") ? externals[u.to.slice(9)] : null;
    const to = ext ? null : compOfService[u.to];
    if (!ext && !to) continue;
    if (!from) { unattributed++; continue; }
    if (to === from) continue;
    const k = `${from.ref}\t${ext ? ext.ref : to!.ref}`;
    const r = (rel[k] ??= { from: from.ref!, to: ext ? ext.ref : to!.ref!, needs: new Set(), wires: new Set(), ev: [], count: 0 });
    r.needs.add(ext ? u.to.slice(9).split(".")[0] : services[u.to].name);
    r.ev.push(`${u.file}:${u.line}`);
    r.count += u.count;
    if (ext) ext.users.push(`${u.file}:${u.line}`);
  }
  const compOfLayer = (id: string) => comps[member[declOf(id)]];
  for (const c of Object.values(comps)) {
    for (const e of c.entries.filter((e) => e.wiring)) {
      for (const sub of layers[e.unit].composes) {
        const to = compOfLayer(sub);
        if (!to || to === c) continue;
        const k = `${c.ref}\t${to.ref}`;
        const r = (rel[k] ??= { from: c.ref!, to: to.ref!, needs: new Set(), wires: new Set(), ev: [], count: 0 });
        r.wires.add(sub.split("#")[1]);
        r.ev.push(`${e.file}:${e.line}`);
        r.count++;
      }
    }
  }

  const ev = (id: string) => {
    const L = layers[id], d = graph.decls[declOf(id)];
    const s = L && !graph.decls[id] ? L : d;
    return s ? `${s.file}:${s.start}-${s.end}` : null;
  };
  const children: Record<string, string[]> = {};
  for (const c of Object.values(comps)) {
    const decls = [...c.decls];
    const fl = [...new Set(decls.map((d) => graph.decls[d].file))].sort();
    const loc = decls.reduce((a, d) => a + graph.decls[d].end - graph.decls[d].start + 1, 0);
    const named = c.kind === "service" ? [...c.services.map((s) => s.id), ...c.providers] : [...new Set(c.entries.map((e) => e.unit))];
    const helpers = decls.filter((d) => !named.some((n) => declOf(n) === d));
    const requires = [...new Set(Object.values(rel).filter((r) => r.from === c.ref).flatMap((r) => [...r.needs]))].sort();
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
    lines.push(`  ${r.from} -> ${r.to} '${q(relationLabel([r]))}' {`, "    #generated");
    if (!r.needs.size) lines.push("    #wiring");
    const how = [r.needs.size && "yield*", r.wires.size && "Layer composition"].filter(Boolean).join(" and ");
    lines.push("    metadata {", "      source 'static'", `      evidence '${q(`${how} (${r.count}x) at ${[...new Set(r.ev)].slice(0, 5).join("; ")}`)}'`, "    }", "  }");
  }
  const areaOfRef = (ref: string) => ref.replace(/^system\./, "").split(".").slice(0, -1).join(".");
  const byArea: Record<string, Relation[]> = {};
  for (const r of Object.values(rel)) if (r.to.startsWith("system.")) (byArea[`${areaOfRef(r.from)} -> ${areaOfRef(r.to)}`] ??= []).push(r);
  const areaRelations = Object.fromEntries(Object.entries(byArea).map(([k, rs]) => [k, { count: rs.reduce((n, r) => n + r.count, 0), label: relationLabel(rs) }]));
  return {
    children,
    lines,
    areaRelations,
    importEdge: (a: string, b: string) => (`${a} -> ${b}` in areaRelations ? null : ["imports"]),
    stats: { services: Object.values(comps).filter((c) => c.kind === "service").length, entries: Object.values(comps).filter((c) => c.kind === "entry").length, externals: Object.values(externals).filter((x) => x.own && x.users.length).length, relations, unattributed },
  };
}
