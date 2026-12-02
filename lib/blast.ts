import { GRAPH_BUDGET } from "./util.ts";
import { buildIndex, reach, type IndexFacts } from "./query-core.ts";
import { entryId, type BlastNode, type Change } from "./facts.ts";

type TreeEdge = Change["blast"]["tree"]["edges"][number];

export function blast(H: IndexFacts, seeds: readonly string[]): Change["blast"] {
  const ix = buildIndex(H);
  const changed = new Set(seeds.filter((s) => ix.nodes.has(s) && !ix.nodes.get(s)!.test));
  const users = reach(ix, [...changed]);
  const unused = (id: string) => reach(ix, [id], { depth: 1 }).size === 1;
  const tops = H.entries.length
    ? H.entries.map((e) => ({ id: entryId(e), kind: e.kind, label: e.label, file: e.file, line: e.line }))
    : [...users.keys()].filter((id) => users.get(id)!.depth && unused(id)).map((id) => { const n = ix.nodes.get(id)!; return { id, kind: n.kind ?? "file", label: n.label, file: n.file!, line: n.line ?? 1 }; });
  const roots = tops.flatMap(({ id, ...e }) => { const at = users.get(id); return at ? [{ id, ...e, steps: at.depth }] : []; })
    .sort((a, b) => a.steps - b.steps || a.label.localeCompare(b.label));
  const entries = roots.map(({ id: _, ...e }) => e);
  const changedFiles = new Set([...changed].map((id) => ix.nodes.get(id)!.file));
  const files = new Set([...users.keys()].flatMap((id) => { const n = ix.nodes.get(id)!; return n.kind !== "Entry" && n.file && !changedFiles.has(n.file) ? [n.file] : []; }));

  const rootIds = new Set(roots.map((r) => r.id)), down = reach(ix, [...rootIds], { toUsers: false });
  const boxOf = (id: string) => (changed.has(id) || rootIds.has(id) ? id : ix.nodes.get(id)!.file!);
  const nodes = new Map<string, BlastNode>(), edges = new Map<string, TreeEdge>();
  const reached = [...changed].filter((s) => down.has(s)).sort((a, b) => down.get(a)!.depth - down.get(b)!.depth || a.localeCompare(b));
  for (const seed of reached) {
    const path = [seed];
    for (let via = down.get(seed)!.via; via; via = down.get(via.from)!.via) path.push(via.from);
    if (path.slice(1).some((id) => changed.has(id))) continue;
    const boxes = path.map(boxOf), fresh = new Set(boxes.filter((b) => !nodes.has(b)));
    if (nodes.size + fresh.size > GRAPH_BUDGET.nodes) continue;
    path.forEach((id, i) => {
      const n = ix.nodes.get(id)!, b = boxes[i]!, via = down.get(id)!.via;
      const role = changed.has(id) ? "changed" : rootIds.has(id) ? "entry" : "between";
      const at = nodes.get(b);
      if (!at) nodes.set(b, { id: b, name: role === "between" ? b.split("/").pop()! : n.label, file: n.file ?? b, line: n.line ?? 1, role, names: role === "between" ? [n.label] : [] });
      else if (role === "between" && !at.names.includes(n.label)) nodes.set(b, { ...at, names: [...at.names, n.label], line: n.line ?? at.line });
      const up = via && boxOf(via.from);
      if (via && up !== b && !edges.has(`${up}>${b}`)) edges.set(`${up}>${b}`, { from: up!, to: b, kind: via.kind, file: via.file, line: via.line });
    });
  }
  return { files: files.size, entries, tree: { nodes: [...nodes.values()], edges: [...edges.values()] } };
}
