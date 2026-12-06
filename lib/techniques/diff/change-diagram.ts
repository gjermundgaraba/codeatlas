import * as Order from "effect/Order";
import { GRAPH_BUDGET } from "../../core/budget.ts";
import { plural } from "../../core/text.ts";
import { OUTSIDE, type Change, type DiagramEdge, type EdgeRisk, type DiagramNode, type Shown } from "./schema.ts";
import { declOf, type FileEdge, type Files, type Graph } from "../../facts/schema.ts";

interface Side { readonly graph: Graph; readonly files: Files; readonly fileEdges: ReadonlyArray<FileEdge>; readonly fileOwner: Readonly<Record<string, string>> }
type Item = Extract<DiagramNode, { kind: "declaration" | "file" }>;
type Partner = Extract<DiagramNode, { kind: "partner" }>;
type Ranked = { readonly id: string; readonly rank: readonly [number, number, number, number] };
type Ref = { from: string; to: string; line: number; side: "base" | "head" };

const basename = (p: string) => p.split("/").pop()!;
export const fileOf = (node: string) => node.split("#")[0];
const CHANGE_RANK: Record<Shown, number> = { added: 0, removed: 0, edited: 1, unchanged: 2 };
const byRank: Order.Order<Ranked> = Order.combine(
  Order.mapInput(Order.Tuple([Order.Number, Order.Number, Order.Number, Order.Number]), (x: Ranked) => x.rank),
  Order.mapInput(Order.String, (x: Ranked) => x.id),
);
const rollUp = (c: string, level: number) => (c === OUTSIDE ? c : c.split(".").slice(0, level).join("."));

export interface Mark { readonly of: object; readonly risk: EdgeRisk; readonly ends: ReadonlyArray<{ readonly from: string; readonly to: string }> }
export type CoChange = Pick<Change["risks"]["missingPartners"][number], "changed" | "partner" | "degree" | "imports">;

export function changeDiagram(B: Side, H: Side, r: Pick<Change, "files" | "decls" | "components">, marks: readonly Mark[], partners: readonly CoChange[]): Pick<Change, "headline" | "diagram"> & { placed: ReadonlySet<object> } {
  const headPath = new Map(r.files.map((f) => [f.from ?? f.path, f.path]));
  const toHead = (node: string) => { const f = fileOf(node); return (headPath.get(f) ?? f) + node.slice(f.length); };
  const test = (f: Change["files"][number]) => H.files[f.path]?.test ?? B.files[f.from ?? f.path]?.test ?? false;
  const ownerOf = (f: Change["files"][number]) => H.fileOwner[f.path] ?? B.fileOwner[f.from ?? f.path] ?? OUTSIDE;

  const itemOf = new Map<string, string>();
  const item = (node: string) => itemOf.get(node) ?? itemOf.get(toHead(node));
  const drafts: Item[] = [];
  for (const f of r.files.filter((f) => !test(f))) {
    const parent = ownerOf(f), mine = r.decls.filter((d) => (d.headFile ?? d.file) === f.path);
    const at = f.change === "removed" ? f.from ?? f.path : f.path, span = f.hunks[0]?.[f.change === "removed" ? "old" : "new"] ?? [1, 1];
    if (f.change !== "edited" || !mine.length) {
      drafts.push({ kind: "file", id: f.path, parent, change: f.change, name: basename(f.path), file: at, start: span[0], end: Math.max(span[0], span[1]), names: mine.map((d) => d.name) });
      for (const d of [...mine.map((d) => d.id), at]) itemOf.set(d, f.path);
    } else for (const d of mine) {
      drafts.push({ kind: "declaration", id: d.id, parent, change: d.change, name: d.name, file: d.file, start: d.start, end: d.end });
      itemOf.set(d.id, d.id);
    }
  }

  const pairs = (S: Side, side: Ref["side"], key: (d: string) => string) => {
    const m = new Map<string, Ref>(), declared = new Set(Object.values(S.graph.decls).map((d) => d.file));
    const add = (from: string, to: string, line: number) => { if (!S.files[fileOf(from)]?.test) m.set(`${key(from)}>${key(to)}`, { from, to, line, side }); };
    for (const x of S.graph.refs) add(x.from, x.to, x.lines[0] ?? 1);
    for (const e of S.fileEdges) if (!declared.has(e.from)) add(e.from, e.to, e.line);
    return m;
  };
  const baseRefs = pairs(B, "base", toHead), headRefs = pairs(H, "head", (d) => d);
  const delta = [...[...headRefs].filter(([k]) => !baseRefs.has(k)), ...[...baseRefs].filter(([k]) => !headRefs.has(k))].map(([, x]) => x).filter((x) => item(x.from) || item(x.to));
  const crossing = new Map<string, number>();
  for (const x of delta) if (fileOf(toHead(x.from)) !== fileOf(toHead(x.to))) for (const d of [x.from, x.to]) if (item(d)) crossing.set(toHead(d), (crossing.get(toHead(d)) ?? 0) + 1);
  const crossingOf = (i: Item) => i.kind === "declaration" ? crossing.get(toHead(i.id)) ?? 0 : i.names.reduce((n, name) => n + (crossing.get(`${i.id}#${name}`) ?? 0), 0);
  const items = drafts.map((d) => ({
    item: d.kind === "file" ? { ...d, names: [...d.names].sort((a, b) => (crossing.get(`${d.id}#${b}`) ?? 0) - (crossing.get(`${d.id}#${a}`) ?? 0)) } : d,
    id: d.id, rank: [0, -crossingOf(d), CHANGE_RANK[d.change], -(d.end - d.start)] as const,
  })).sort(byRank);

  const edited = new Set(drafts.filter((i) => i.change === "edited" && i.kind === "declaration").map((i) => i.id));
  const callers = new Map<string, { item: Item; id: string; rank: Ranked["rank"] }>();
  for (const x of headRefs.values()) {
    const d = H.graph.decls[x.from];
    if (!d || !edited.has(x.to) || item(x.from) || fileOf(x.from) === fileOf(x.to)) continue;
    const uses = (callers.get(x.from)?.rank[1] ?? 0) - 1;
    callers.set(x.from, { id: x.from, rank: [1, uses, 0, 0], item: { kind: "declaration", id: x.from, parent: H.fileOwner[d.file] ?? OUTSIDE, change: "unchanged", name: d.name, file: d.file, start: d.start, end: d.end } });
  }

  const ownerIn = (S: Side, node: string) => S.fileOwner[fileOf(node)];
  const neighbors = new Map<string, number>();
  for (const x of delta) for (const d of [x.from, x.to]) { const owner = !item(d) && ownerIn(x.side === "base" ? B : H, d); if (owner) neighbors.set(owner, (neighbors.get(owner) ?? 0) + 1); }
  const changedComps = [...new Set(drafts.map((i) => i.parent))];
  let level = Math.max(1, ...changedComps.map((c) => c.split(".").length));
  while (level > 1 && new Set(changedComps.map((c) => rollUp(c, level))).size > GRAPH_BUDGET.nodes) level--;
  const box = (c: string) => rollUp(c, level);
  const shown = new Map<string, number>(changedComps.map((c) => [box(c), 0]));
  const leaves = () => [...shown.values()].reduce((n, k) => n + Math.max(1, k), 0);
  const drawn = new Map<string, Item>();
  for (const { item: i } of items) place(i);
  const context = [...callers.values(), ...[...neighbors].filter(([c]) => !shown.has(box(c))).map(([c, n]) => ({ id: box(c), rank: [1, -n, 0, 0] as const, item: undefined }))].sort(byRank);
  for (const c of context) {
    if (c.item) place(c.item);
    else if (!shown.has(c.id) && leaves() < GRAPH_BUDGET.nodes) shown.set(c.id, 0);
  }
  function place(i: Item) {
    const c = box(i.parent), k = shown.get(c);
    if (leaves() + (k === 0 ? 0 : 1) > GRAPH_BUDGET.nodes) return;
    shown.set(c, (k ?? 0) + 1);
    drawn.set(i.id, { ...i, parent: c });
  }

  const nodeOf = (id: string, S: Side) => {
    const d = declOf(id), i = item(d) ?? (callers.has(d) ? d : undefined);
    if (i && drawn.has(i)) return i;
    const owner = ownerIn(S, d);
    return owner && shown.has(box(owner)) ? box(owner) : null;
  };
  const placeEdge = (x: string, y: string, S: Side) => {
    const a = nodeOf(x, S), b = nodeOf(y, S);
    if (!a || !b) return null;
    const lifted = !drawn.has(a) || !drawn.has(b), from = lifted ? drawn.get(a)?.parent ?? a : a, to = lifted ? drawn.get(b)?.parent ?? b : b;
    return from === to ? null : { from, to };
  };
  const edges = new Map<string, DiagramEdge>();
  const draw = (x: Ref, change: DiagramEdge["change"]) => {
    const p = placeEdge(x.from, x.to, x.side === "base" ? B : H);
    if (!p || (change === "unchanged" && !(drawn.has(p.from) && drawn.has(p.to)))) return;
    const { from, to } = p, k = `${from}>${to}`, e = edges.get(k);
    if (e) { if (e.change === change) edges.set(k, { ...e, count: e.count + 1 }); return; }
    edges.set(k, { from, to, change, file: fileOf(x.from), line: x.line, count: 1, risks: [] });
  };
  for (const x of delta) draw(x, x.side === "head" ? "added" : "removed");
  for (const [k, x] of headRefs) if (baseRefs.has(k) && item(x.to) && fileOf(x.from) !== fileOf(x.to)) draw(x, "unchanged");

  const comps = new Map(r.components.map((c) => [c.id, c.change]));
  const hidden = (c: string) => drafts.filter((i) => box(i.parent) === c && !drawn.has(i.id)).length;
  const nodes: DiagramNode[] = [
    ...[...shown.keys()].map((id): DiagramNode => ({ kind: "component", id, change: comps.get(id) ?? (changedComps.some((c) => box(c) === id) ? "edited" : "unchanged"), hidden: hidden(id) })),
    ...drawn.values(),
  ];
  const kept = [...edges.values()].sort((a, b) => CHANGE_RANK[a.change] - CHANGE_RANK[b.change] || b.count - a.count).slice(0, GRAPH_BUDGET.edgesPerNode * leaves());

  const risky = new Map(kept.filter((e) => e.change === "added").map((e) => [`${e.from}>${e.to}`, new Map<string, EdgeRisk>()]));
  const placed = new Set<object>();
  for (const { of, risk, ends } of marks) for (const x of ends) {
    const p = placeEdge(x.from, x.to, H), on = p && risky.get(`${p.from}>${p.to}`);
    if (on) { on.set(JSON.stringify(risk), risk); placed.add(of); }
  }
  const ghosts = new Map<string, Partner>();
  for (const m of partners) {
    const node = [...drawn.keys()].find((d) => fileOf(toHead(d)) === m.changed) ?? nodeOf(m.changed, H);
    if (!node) continue;
    const home = H.fileOwner[m.partner], parent = home && shown.has(box(home)) ? box(home) : null;
    const ghost = ghosts.get(m.partner) ?? { kind: "partner", id: m.partner, parent, with: [] };
    ghosts.set(m.partner, { ...ghost, with: [...ghost.with, { node, changed: m.changed, degree: m.degree, imports: m.imports }] });
    placed.add(m);
  }
  return {
    headline: headline(items.map((x) => x.item)),
    diagram: { nodes: [...nodes, ...ghosts.values()], edges: kept.map((e) => ({ ...e, risks: [...(risky.get(`${e.from}>${e.to}`)?.values() ?? [])] })) },
    placed,
  };
}

const headline = (items: readonly Item[]) => {
  const named = (i: Item) => `\`${i.name}\`${i.kind === "file" && i.names.length > 1 ? ` (${plural(i.names.length, "declaration")})` : ""}`;
  const list = (xs: readonly Item[]) => xs.length > 3 ? `${xs.slice(0, 3).map(named).join(", ")} and ${xs.length - 3} more` : xs.map(named).join(", ").replace(/, ([^,]*)$/, " and $1");
  const of = (c: Shown) => items.filter((i) => i.change === c);
  const edited = of("edited"), decls = edited.filter((i) => i.kind === "declaration").length;
  const parts = [
    of("added").length && `adds ${list(of("added"))}`,
    of("removed").length && `removes ${list(of("removed"))}`,
    edited.length && `edits ${[decls && plural(decls, "declaration"), edited.length - decls && plural(edited.length - decls, "file")].filter(Boolean).join(" and ")}`,
  ].filter((p): p is string => !!p);
  return parts.length ? `This change ${parts.join("; ")}` : "This change touches only tests";
};
