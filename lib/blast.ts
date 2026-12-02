import { GRAPH_BUDGET } from "./util.ts";
import { buildIndex, reach, type IndexFacts } from "./query-core.ts";
import type { BlastNode, Change, Changed } from "./facts.ts";

type TreeEdge = Change["blast"]["tree"]["edges"][number];

export function blast(H: IndexFacts, seeds: ReadonlyMap<string, Changed>): Change["blast"] {
  const ix = buildIndex(H);
  const changed = new Map([...seeds].filter(([s]) => ix.nodes.has(s) && !ix.nodes.get(s)!.test));
  const users = reach(ix, [...changed.keys()]);
  const roots = [...users].filter(([id, x]) => x.depth && reach(ix, [id], { depth: 1 }).size === 1)
    .map(([id, x]) => { const n = ix.nodes.get(id)!; return { id, kind: n.kind!, label: n.label, file: n.file!, line: n.line!, steps: x.depth }; })
    .sort((a, b) => a.steps - b.steps || a.label.localeCompare(b.label));
  const changedFiles = new Set([...changed.keys()].map((id) => ix.nodes.get(id)!.file));
  const files = new Set([...users.keys()].flatMap((id) => { const n = ix.nodes.get(id)!; return n.kind !== "Entry" && n.file && !changedFiles.has(n.file) ? [n.file] : []; }));

  const rootIds = new Set(roots.map((r) => r.id)), down = reach(ix, [...rootIds], { toUsers: false });
  const boxOf = (id: string) => (changed.has(id) || rootIds.has(id) ? id : ix.nodes.get(id)!.file!);
  const nodes = new Map<string, BlastNode>(), edges = new Map<string, TreeEdge>();
  const reached = [...changed.keys()].filter((s) => down.has(s)).sort((a, b) => down.get(a)!.depth - down.get(b)!.depth || a.localeCompare(b));
  for (const seed of reached) {
    const full = [seed];
    for (let via = down.get(seed)!.via; via; via = down.get(via.from)!.via) full.push(via.from);
    const path = full.slice(full.findLastIndex((id) => changed.has(id)));
    const boxes = path.map(boxOf);
    if (nodes.size + new Set(boxes.filter((b) => !nodes.has(b))).size > GRAPH_BUDGET.nodes) continue;
    path.forEach((id, i) => {
      const n = ix.nodes.get(id)!, b = boxes[i]!, at = nodes.get(b), change = changed.get(id), line = n.line ?? 1;
      if (change) nodes.set(b, { role: "changed", id, name: n.label, change, file: n.file!, line });
      else if (rootIds.has(id)) nodes.set(b, { role: "entry", id, kind: n.kind!, label: n.label, file: n.file!, line });
      else nodes.set(b, { role: "between", id: b, names: [...new Set([...(at?.role === "between" ? at.names : []), n.label])], file: b, line });
      const via = down.get(id)!.via, up = via && boxOf(via.from);
      if (via && up !== b && !edges.has(`${up}>${b}`)) edges.set(`${up}>${b}`, { from: up!, to: b, kind: via.kind, file: via.file, line: via.line });
    });
  }
  return { files: files.size, entries: roots.map(({ id: _, ...e }) => e), tree: { nodes: [...nodes.values()], edges: [...edges.values()] } };
}
