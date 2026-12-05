import { Calls, type Param, FUNCTION_PARAMETER_MEMBER, type Site, type Scope } from "./schema.ts";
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
