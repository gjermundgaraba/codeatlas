import { Calls, type Files, type Graph, type Param, FUNCTION_PARAMETER_MEMBER, type Site, type Scope } from "./schema.ts";
const bound = (binds: Calls["binds"], p: Param, member: string, seen: Set<string>): string[] =>
  (binds[p.fn] ?? []).flatMap((b) => {
    const v = b.args[p.i]?.[member];
    if (typeof v === "string" || !v) return v ? [v] : [];
    const key = `${v.fn}#${v.i}`;
    return seen.has(key) ? [] : (seen.add(key), bound(binds, v, FUNCTION_PARAMETER_MEMBER, seen));
  });
export const paramTargets = (binds: Calls["binds"], p: Param, member: string) => bound(binds, p, member, new Set());
export const boundTargets = (binds: Calls["binds"], v: string | Param) => typeof v === "string" ? [v] : paramTargets(binds, v, FUNCTION_PARAMETER_MEMBER);
export const callTargets = (impls: Calls["impls"], s: Site): readonly string[] => (s.via === "call" ? [s.to] : s.via === "service" ? impls[s.service]?.[s.member] ?? [] : []);
export const scopeChain = (scopes: Calls["scopes"], id: string) => { const out: string[] = []; for (let p = scopes[id]; p; p = scopes[p.parent!]) out.push(p.id); return out; };
export type Names = { scopes: Record<string, Pick<Scope, "id" | "file" | "name" | "parent">> } & Pick<Calls, "impls" | "ifaceImpls" | "sites">;
export function findScopes(calls: Names, q: string) {
  if (calls.scopes[q]) return [q];
  const all = Object.values(calls.scopes);
  let xs = all.filter((s) => s.name === q);
  if (!xs.length) xs = all.filter((s) => s.name.split(".").pop() === q);
  if (!xs.length) xs = all.filter((s) => !s.parent && (s.file === q || s.file.endsWith("/" + q)));
  if (xs.length) return xs.map((s) => s.id);
  const defined = calls.sites.filter((s) => s.via === "define").filter((s) => s.name === q).flatMap((s) => s.handlers);
  if (defined.length) return defined;
  const [owner, ...member] = q.split(".");
  return [...Object.entries(calls.impls), ...Object.entries(calls.ifaceImpls)].filter(([id]) => id.split("#")[1] === owner).flatMap(([, members]) => members[member.join(".")] ?? []);
}
const editDistance = (a: string, b: string) => {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + +(a[i - 1] !== b[j - 1]));
    row = next;
  }
  return row[b.length];
};
const nearNames = (q: string, names: Iterable<string>) => {
  const low = q.toLowerCase();
  return [...new Set(names)].filter((n) => { const x = n.toLowerCase(); return x !== low && (x.includes(low) || (x.length > 3 && low.includes(x)) || editDistance(x, low) <= 2); })
    .sort((a, b) => Math.abs(a.length - q.length) - Math.abs(b.length - q.length) || a.localeCompare(b)).slice(0, 5);
};
export const nearNameHint = (q: string, names: Iterable<string>) => { const xs = nearNames(q, names); return xs.length ? `; close names: ${xs.join(", ")}` : ""; };

export interface Use { file: string; line: number; to: string }
export function usesOf(calls: Calls, { graph, files }: { graph: Graph; files: Files }): Use[] {
  const sites = calls.sites.flatMap((s) => [...(s.via === "service" ? [s.service] : []), ...callTargets(calls.impls, s)].map((to) => ({ file: s.file, line: s.line, to })));
  const refs = graph.refs.flatMap((r) => (r.kind === "value" ? r.lines.map((line) => ({ file: graph.decls[r.from]!.file, line, to: r.to })) : []));
  const imports = Object.entries(files).flatMap(([file, f]) => f.imports.flatMap((i) => (i.file && !i.typeOnly ? (i.names ?? []).map((n) => `${i.file}#${n}`).filter((to) => graph.decls[to]).map((to) => ({ file, line: i.line, to })) : [])));
  return [...sites, ...refs, ...imports];
}

export function callsElsewhere(calls: Calls, uses: Use[], ranges: readonly { path: string; start: number; end: number }[], target: Set<string>) {
  const reaches = (id: string) => target.has(id) || scopeChain(calls.scopes, id).some((p) => target.has(p));
  const inRange = uses.filter((u) => ranges.some((r) => u.file === r.path && u.line >= r.start && u.line <= r.end)).map((u) => u.to);
  const overlapped = Object.values(calls.scopes).filter((s) => ranges.some((r) => s.file === r.path && s.start <= r.end && s.end >= r.start)).map((s) => s.id);
  if (!target.size || !inRange.length || !uses.some((u) => reaches(u.to)) || [...inRange, ...overlapped].some(reaches)) return null;
  return [...new Set(inRange.map((t) => t.split("#")[1]))].join(", ");
}
