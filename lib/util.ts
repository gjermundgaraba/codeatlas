import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as Schema from "effect/Schema";
import type { Cited } from "./facts.ts";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export interface Container { id: string; title: string; technology: string; paths: string[] }
export interface ComponentRule { id?: string; container: string; title?: string; paths: string[] }
export interface ReflexionBind { element: string; imports?: string[]; services?: string[] }
export interface AtlasConfig {
  name: string;
  target: string;
  repoUrl: string;
  scope?: { include?: string[]; exclude?: string[] };
  gitMonths?: number;
  reader?: string;
  repoMapChars?: number;
  ts?: { tsconfig?: string };
  units?: { entryCalls?: { call: string; kind?: string }[]; externals?: Record<string, false | { element?: string; title?: string }> };
  model?: { containers?: Container[]; components?: ComponentRule[]; componentsFrom?: "folders" | "units" };
  reflexion?: { strict?: boolean | string[]; bind?: ReflexionBind[]; weak?: "warn" | "allow" };
}
/** The cited lines a page's popover shows, keyed by `path#La-Lb` in the page's `#ev` payload. */
export type CitedMap = Record<string, Cited>;

export class AtlasError extends Schema.TaggedError<AtlasError>()("AtlasError", { message: Schema.String }) {}
export function fail(message: string): never {
  throw new AtlasError({ message });
}

export const hash16 = (text: string) => crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);
export const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c as "&"]);

/** GitHub-style links; repoUrl may be empty, then links point nowhere useful but still render. */
export function linker(config: AtlasConfig, head: string) {
  const base = (config.repoUrl || "").replace(/\.git$/, "").replace(/\/$/, "");
  return {
    file: (p: string, a?: number | string, b?: number | string) => (base ? `${base}/blob/${head}/${p}${a ? `#L${a}${b && b !== a ? `-L${b}` : ""}` : ""}` : "#"),
    commit: (sha: string) => (base ? `${base}/commit/${sha}` : "#"),
  };
}

// Citation syntax used everywhere in content: ⟦path#L10-L20⟧, ⟦path#L10⟧, and commit:<sha>.
export const CITE_RE = /⟦([^⟧#]+)#L(\d+)(?:-L(\d+))?⟧|commit:([0-9a-f]{7,40})\b/g;
export const citeKey = (p: string, a: number | string, b: number | string) => `${p}#L${a}-L${b}`;

export const GRAPH_BUDGET = { nodes: 12, edgesPerNode: 2 };
const STEP_BUDGET: Record<string, { nodes: number; steps: number }> = { sequence: { nodes: 8, steps: 30 }, dynamic: { nodes: 20, steps: 30 } };
export function overBudget(kind: string, nodes: number, edges: number): string | null {
  const s = STEP_BUDGET[kind];
  if (s) return nodes > s.nodes || edges > s.steps ? `${nodes} nodes and ${edges} steps; keep it to ${s.nodes} nodes and ${s.steps} steps` : null;
  const max = GRAPH_BUDGET.edgesPerNode * nodes;
  return nodes > GRAPH_BUDGET.nodes || edges > max ? `${nodes} nodes and ${edges} edges; keep it to ${GRAPH_BUDGET.nodes} nodes and ${GRAPH_BUDGET.edgesPerNode} edges per node (${max} for ${nodes} nodes)` : null;
}
