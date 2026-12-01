import { plural } from "./util.ts";

interface Edge { source: string; target: string; label: string | null }
export interface DrawnView {
  id: string; type: string; title: string; nodes: string[]; boxes: string[]; edges: Edge[]; unconnected: string[];
  leftOut: { source: string; target: string; why: string }[];
}

export const within = (id: string, root: string) => id === root || id.startsWith(root + ".");
const refId = (x: any): string | null => (x.ref && !x.selector ? x.ref.model ?? x.ref.deployment : null);
const relationPredicates = (rules: any[]): any[] => rules.flatMap((r) => r.groupRules ? relationPredicates(r.groupRules) : (r.include ?? []).map(function unwrap(p: any): any {
  return p.customRelation ? unwrap(p.customRelation.expr) : p.where ? unwrap(p.where.expr) : p;
}).filter((p: any) => p.source && p.target));

export function drawnView(view: any, parsed: any): DrawnView {
  const edges: Edge[] = view.edges.map((e: any) => ({ source: e.source, target: e.target, label: e.label }));
  const leaves = view.nodes.filter((n: any) => !n.children.length);
  const draws = (a: string, b: string) => edges.some((e) => within(e.source, a) && within(e.target, b));
  const leftOut = relationPredicates(parsed.rules).flatMap((p) => {
    const source = refId(p.source), target = refId(p.target);
    if (!source || !target || draws(source, target) || (p.isBidirectional && draws(target, source))) return [];
    const nested = within(source, target) || within(target, source);
    return [{ source, target, why: nested ? "LikeC4 draws no edge between an element and one nested in it" : "nothing in the model joins them, or a later exclude removed the edge" }];
  });
  return {
    id: view.id, type: view._type, title: view.title ?? view.id,
    nodes: leaves.map((n: any) => n.id), boxes: view.nodes.filter((n: any) => n.children.length).map((n: any) => n.id), edges,
    unconnected: leaves.filter((n: any) => !n.inEdges.length && !n.outEdges.length).map((n: any) => n.id),
    leftOut,
  };
}

export const drawnViewText = (v: DrawnView) => [
  `${v.id}: ${v.title} (${v.type} view): ${plural(v.nodes.length, "node")}, ${plural(v.edges.length, "edge")}${v.boxes.length ? `, inside ${plural(v.boxes.length, "box", "boxes")}` : ""}`,
  `  nodes: ${v.nodes.join(", ") || "none"}`,
  ...(v.boxes.length ? [`  boxes: ${v.boxes.join(", ")}`] : []),
  ...v.edges.map((e) => `  edge ${e.source} -> ${e.target}${e.label ? `: ${e.label.replace(/\s+/g, " ")}` : ""}`),
  ...(v.unconnected.length ? [`  drawn with no edge: ${v.unconnected.join(", ")}`] : []),
  ...v.leftOut.map((x) => `  left out: ${x.source} -> ${x.target}: ${x.why}`),
].join("\n");
