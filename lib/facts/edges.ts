import { EDGE_KINDS, entryId, type EdgeKind, type Entry, type FileEdge, type Files, type Graph, type Ref, type Units } from "./schema.ts";
import type { Digraph } from "../core/digraph.ts";

export const EDGES = {
  needs: "needs", wires: "wires in", runs: "runs", provides: "provides", "provided-by": "is provided by", ref: "uses", import: "imports",
  package: "imports package", member: "has member", "ref-type": "uses the type", "import-type": "imports types from", "package-type": "imports types from package",
} as const satisfies Record<EdgeKind, string>;
export const EDGE_RANK = Object.fromEntries(EDGE_KINDS.map((k, i) => [k, i])) as Record<EdgeKind, number>;
export const typeOnly = (k: EdgeKind) => k.endsWith("-type");
export const follows = (k: EdgeKind, types: boolean) => k !== "provides" && (types || !typeOnly(k));
export const declName = (id: string) => id.split("#")[1] ?? id;

export interface Endpoint { id: string; file?: string; node?: string; external?: string; package?: string; export?: string }
export interface Edge { from: Endpoint; to: Endpoint; kind: EdgeKind; file: string; line: number; count?: number; names?: readonly string[] }

interface EdgeFacts {
  graph: { decls: Readonly<Record<string, { file: string; start: number }>>; refs: readonly Ref[] };
  units: Units | null;
  entries: readonly Entry[];
  fileEdges: readonly Pick<FileEdge, "from" | "to" | "typeOnly" | "line" | "names">[];
}

const unit = (id: string): Endpoint => (id.startsWith("external:") ? { id, external: id.slice(9) } : { id, file: id.split("#")[0], node: id });

export function depEdges({ graph, units, entries, fileEdges }: EdgeFacts): Edge[] {
  const edges: Edge[] = [];
  const file = (f: string): Endpoint => ({ id: f, file: f });
  for (const e of fileEdges) edges.push({ from: file(e.from), to: file(e.to), kind: e.typeOnly ? "import-type" : "import", file: e.from, line: e.line, names: e.names });
  for (const r of graph.refs) {
    const a = graph.decls[r.from], b = graph.decls[r.to];
    if (a && b) edges.push({ from: unit(r.from), to: unit(r.to), kind: r.kind === "type" ? "ref-type" : "ref", file: a.file, line: r.lines[0]!, count: r.count });
  }
  if (units) {
    const layers = new Map(units.layers.map((L) => [L.id, L]));
    for (const u of units.uses) edges.push({ from: unit(u.from), to: unit(u.to), kind: "needs", file: u.file, line: u.line, count: u.count });
    for (const L of units.layers) {
      const parent = L.id.replace(/\.[^.#/]+$/, "");
      if (parent !== L.id && (graph.decls[parent] || layers.has(parent))) edges.push({ from: unit(parent), to: unit(L.id), kind: "member", file: L.file, line: L.start });
      for (const c of L.composes) edges.push({ from: unit(L.id), to: unit(c), kind: "wires", file: L.file, line: L.start });
      for (const p of L.provides) edges.push({ from: unit(L.id), to: unit(p), kind: "provides", file: L.file, line: L.start });
    }
    for (const s of units.services) for (const p of s.providedBy) {
      const at = layers.get(p) ?? graph.decls[p];
      edges.push({ from: unit(s.id), to: unit(p), kind: "provided-by", file: at?.file ?? p.split("#")[0], line: at?.start ?? 1 });
    }
  }
  for (const e of entries) edges.push({ from: { id: entryId(e), file: e.file }, to: unit(e.unit), kind: "runs", file: e.file, line: e.line });
  return edges;
}

export function finestEdges({ fileEdges, ...facts }: EdgeFacts): Edge[] {
  const filesWithDeclarations = new Set(Object.values(facts.graph.decls).map((d) => d.file));
  const fallbackImports = fileEdges.filter(({ from, to }) => !filesWithDeclarations.has(from) && !filesWithDeclarations.has(to));
  return depEdges({ ...facts, fileEdges: fallbackImports });
}

export function packageEdges(files: Files, graph: Pick<Graph, "decls" | "packageRefs">): Edge[] {
  const edges: Edge[] = graph.packageRefs.map((r) => ({ from: unit(r.from), to: { id: `package:${r.package}#${r.name}`, package: r.package, export: r.name }, kind: r.kind === "type" ? "package-type" : "package", file: unit(r.from).file!, line: r.lines[0]!, count: r.count }));
  const filesWithDeclarations = new Set(Object.values(graph.decls).map((d) => d.file));
  for (const [f, r] of Object.entries(files)) {
    if (filesWithDeclarations.has(f)) continue;
    const byName = new Map<string, Edge>();
    for (const i of r.imports) {
      if (!i.external) continue;
      const kind = i.typeOnly ? "package-type" : "package";
      for (const name of i.names?.length ? i.names : [undefined]) {
        const id = `package:${i.spec}${name ? `#${name}` : ""}`;
        const e = byName.get(id);
        if (e) { if (kind === "package") e.kind = kind; }
        else byName.set(id, { from: { id: f, file: f }, to: { id, package: i.spec, ...(name && { export: name }) }, kind, file: f, line: i.line ?? 1 });
      }
    }
    edges.push(...byName.values());
  }
  return edges;
}

export function componentImports(files: Record<string, { test?: boolean }>, fileEdges: readonly FileEdge[], owner: Readonly<Record<string, string>>) {
  const pairs = new Map<string, { from: string; to: string; edges: FileEdge[] }>();
  for (const e of fileEdges) {
    const a = owner[e.from], b = owner[e.to];
    if (files[e.from]?.test || !a || !b || a === b) continue;
    const k = `${a} -> ${b}`;
    (pairs.get(k) ?? pairs.set(k, { from: a, to: b, edges: [] }).get(k)!).edges.push(e);
  }
  return pairs;
}

export function importGraph(files: Record<string, { test?: boolean }>, fileEdges: readonly Pick<FileEdge, "from" | "to" | "typeOnly">[], { types }: { types: boolean }): Digraph {
  const g: Digraph = {};
  for (const e of fileEdges) if (!files[e.from]?.test && (types || !e.typeOnly)) (g[e.from] ??= []).push(e.to);
  return g;
}
