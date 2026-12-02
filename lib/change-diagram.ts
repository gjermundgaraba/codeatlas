import { GRAPH_BUDGET, plural } from "./util.ts";
import type { Change, DiagramEdge, DiagramNode, FileEdge, Files, Graph } from "./facts.ts";

export const OUTSIDE = "(no component)";

interface Side { readonly graph: Graph; readonly files: Files; readonly fileEdges: ReadonlyArray<FileEdge>; readonly fileOwner: Readonly<Record<string, string>> }
type Item = Extract<DiagramNode, { kind: "declaration" | "file" }> & { readonly rank: readonly number[] };
type Ref = { from: string; to: string; line: number; side: "base" | "head" };

const basename = (p: string) => p.split("/").pop()!;
const fileOf = (node: string) => node.split("#")[0];
const ownerIn = (S: Side, node: string) => S.fileOwner[S.graph.decls[node]?.file ?? (node.includes("#") ? "" : node)];
const CHANGE_RANK = { added: 0, removed: 0, edited: 1, unchanged: 2 } as const;
const byRank = (a: { rank: readonly number[]; id: string }, b: { rank: readonly number[]; id: string }) =>
  a.rank.reduce((d, x, i) => d || x - b.rank[i], 0) || a.id.localeCompare(b.id);

export function changeDiagram(B: Side, H: Side, r: Pick<Change, "files" | "decls" | "components">): Pick<Change, "headline" | "diagram"> {
  const headPath = new Map(r.files.map((f) => [f.from ?? f.path, f.path]));
  const toHead = (node: string) => { const f = fileOf(node); return (headPath.get(f) ?? f) + node.slice(f.length); };
  const test = (f: Change["files"][number]) => H.files[f.path]?.test ?? B.files[f.from ?? f.path]?.test ?? false;
  const ownerOf = (f: Change["files"][number]) => H.fileOwner[f.path] ?? B.fileOwner[f.from ?? f.path] ?? OUTSIDE;

  const itemOf = new Map<string, string>();
  const drafts: Omit<Item, "rank">[] = [];
  for (const f of r.files.filter((f) => !test(f))) {
    const parent = ownerOf(f), mine = r.decls.filter((d) => (d.headFile ?? d.file) === f.path);
    const whole = f.change !== "edited" || !mine.length;
    const at = f.change === "removed" ? f.from ?? f.path : f.path, span = f.hunks[0]?.[f.change === "removed" ? "old" : "new"] ?? [1, 1];
    if (whole) {
      drafts.push({ kind: "file", id: f.path, parent, change: f.change, name: basename(f.path), file: at, start: span[0], end: Math.max(span[0], span[1]), names: mine.map((d) => d.name) });
      for (const d of [...mine.map((d) => d.id), at]) itemOf.set(d, f.path);
    } else for (const d of mine) {
      drafts.push({ kind: "declaration", id: d.id, parent, change: d.change, name: d.name, file: d.file, start: d.start, end: d.end, names: [] });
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
  const delta = [...[...headRefs].filter(([k]) => !baseRefs.has(k)), ...[...baseRefs].filter(([k]) => !headRefs.has(k))].map(([, x]) => x).filter((x) => itemOf.has(x.from) || itemOf.has(x.to));
  const crossing = new Map<string, number>();
  for (const x of delta) if (fileOf(toHead(x.from)) !== fileOf(toHead(x.to))) for (const d of [x.from, x.to]) if (itemOf.has(d)) crossing.set(d, (crossing.get(d) ?? 0) + 1);
  const crossingOf = (i: Omit<Item, "rank">) => i.kind === "declaration" ? crossing.get(i.id) ?? 0 : i.names.reduce((n, name) => n + (crossing.get(`${i.file}#${name}`) ?? 0), 0);
  const items: Item[] = drafts.map((d) => ({
    ...d, names: [...d.names].sort((a, b) => (crossing.get(`${d.file}#${b}`) ?? 0) - (crossing.get(`${d.file}#${a}`) ?? 0)),
    rank: [0, -crossingOf(d), CHANGE_RANK[d.change], -(d.end - d.start)],
  })).sort(byRank);

  const edited = new Set(items.filter((i) => i.change === "edited" && i.kind === "declaration").map((i) => i.id));
  const callerRefs = [...headRefs.values()].filter((x) => edited.has(x.to) && !itemOf.has(x.from) && fileOf(x.from) !== fileOf(x.to));
  const callers = new Map<string, Item>();
  for (const x of callerRefs) {
    const d = H.graph.decls[x.from], prev = callers.get(x.from);
    if (d) callers.set(x.from, { kind: "declaration", id: x.from, parent: H.fileOwner[d.file] ?? OUTSIDE, change: "unchanged", name: d.name, file: d.file, start: d.start, end: d.end, names: [], rank: [1, (prev?.rank[1] ?? 0) - 1, 0, 0] });
  }

  const neighbors = new Map<string, number>();
  for (const x of delta) {
    const S = x.side === "base" ? B : H;
    for (const d of [x.from, x.to]) { const owner = !itemOf.has(d) && ownerIn(S, d); if (owner) neighbors.set(owner, (neighbors.get(owner) ?? 0) + 1); }
  }
  const changedComps = [...new Set(items.map((i) => i.parent))];
  let level = Math.max(1, ...changedComps.map((c) => c.split(".").length));
  while (level > 1 && new Set(changedComps.map((c) => lift(c, level))).size > GRAPH_BUDGET.nodes) level--;
  const box = (c: string) => lift(c, level);
  const shown = new Map<string, number>(changedComps.map((c) => [box(c), 0]));
  const leaves = () => [...shown.values()].reduce((n, k) => n + Math.max(1, k), 0);
  const drawn = new Map<string, Item>();
  const context = [
    ...[...callers.values()],
    ...[...neighbors].filter(([c]) => !shown.has(box(c))).map(([c, n]) => ({ id: box(c), rank: [1, -n, 0, 0] })),
  ].sort(byRank);
  for (const i of [...items, ...context]) {
    if (!("kind" in i)) { if (!shown.has(i.id) && leaves() < GRAPH_BUDGET.nodes) shown.set(i.id, 0); continue; }
    const c = box(i.parent), k = shown.get(c);
    if (leaves() + (k === 0 ? 0 : 1) > GRAPH_BUDGET.nodes) continue;
    shown.set(c, (k ?? 0) + 1);
    drawn.set(i.id, { ...i, parent: c });
  }

  const nodeOf = (d: string, S: Side) => {
    const i = itemOf.get(d) ?? (callers.has(d) ? d : undefined);
    if (i && drawn.has(i)) return i;
    const owner = ownerIn(S, d);
    return owner && shown.get(box(owner)) === 0 ? box(owner) : null;
  };
  const edges = new Map<string, DiagramEdge>();
  const draw = (x: Ref, change: DiagramEdge["change"]) => {
    const S = x.side === "base" ? B : H, from = nodeOf(x.from, S), to = nodeOf(x.to, S);
    if (!from || !to || from === to || (change === "unchanged" && !(drawn.has(from) && drawn.has(to)))) return;
    const k = `${from}>${to}`, e = edges.get(k);
    if (e) { if (e.change === change) edges.set(k, { ...e, count: e.count + 1 }); return; }
    edges.set(k, { from, to, change, file: S.graph.decls[x.from]?.file ?? fileOf(x.from), line: x.line, count: 1 });
  };
  for (const x of delta) draw(x, x.side === "head" ? "added" : "removed");
  for (const [k, x] of headRefs) if (baseRefs.has(k) && itemOf.has(x.to) && fileOf(x.from) !== fileOf(x.to)) draw(x, "unchanged");

  const comps = new Map(r.components.map((c) => [c.id, c.change]));
  const hidden = (c: string) => items.filter((i) => box(i.parent) === c && !drawn.has(i.id)).length;
  const nodes: DiagramNode[] = [
    ...[...shown.keys()].map((id): DiagramNode => ({ kind: "component", id, change: comps.get(id) ?? (changedComps.some((c) => box(c) === id) ? "edited" : "unchanged"), hidden: hidden(id) })),
    ...[...drawn.values()].map(({ rank: _, ...i }) => i),
  ];
  const kept = [...edges.values()].sort((a, b) => CHANGE_RANK[a.change] - CHANGE_RANK[b.change] || b.count - a.count).slice(0, GRAPH_BUDGET.edgesPerNode * leaves());
  return { headline: headline(items), diagram: { nodes, edges: kept } };
}

const headline = (items: readonly Item[]) => {
  const named = (i: Item) => `\`${i.name}\`${i.names.length > 1 ? ` (${plural(i.names.length, "declaration")})` : ""}`;
  const list = (xs: readonly Item[]) => xs.length > 3 ? `${xs.slice(0, 3).map(named).join(", ")} and ${xs.length - 3} more` : xs.map(named).join(", ").replace(/, ([^,]*)$/, " and $1");
  const of = (c: Item["change"]) => items.filter((i) => i.change === c);
  const edited = of("edited"), decls = edited.filter((i) => i.kind === "declaration").length;
  const parts = [
    of("added").length && `adds ${list(of("added"))}`,
    of("removed").length && `removes ${list(of("removed"))}`,
    edited.length && `edits ${[decls && plural(decls, "declaration"), edited.length - decls && plural(edited.length - decls, "file")].filter(Boolean).join(" and ")}`,
  ].filter((p): p is string => !!p);
  return parts.length ? `This change ${parts.join("; ")}` : "This change touches only tests";
};

const lift = (c: string, level: number) => (c === OUTSIDE ? c : c.split(".").slice(0, level).join("."));
