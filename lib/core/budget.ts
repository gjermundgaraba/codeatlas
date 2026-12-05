import { plural } from "./text.ts";
export const GRAPH_BUDGET = { nodes: 12, edgesPerNode: 2 };
const limit = (nodes: number) => `${GRAPH_BUDGET.nodes} nodes and ${GRAPH_BUDGET.edgesPerNode} edges per node, ${GRAPH_BUDGET.edgesPerNode * nodes} for ${plural(nodes, "node")}`;
export const describeSize = (nodes: number, edges: number) => `${plural(nodes, "node")} and ${plural(edges, "edge")}, at most ${limit(nodes)}`;
export const overBudget = (nodes: number, edges: number) =>
  nodes <= GRAPH_BUDGET.nodes && edges <= GRAPH_BUDGET.edgesPerNode * nodes ? null : `${plural(nodes, "node")} and ${plural(edges, "edge")}; keep it to ${limit(nodes)}`;
