export type Digraph = Record<string, string[]>;

export function scc(g: Digraph): string[][] {
  let i = 0;
  const idx: Record<string, number> = {}, low: Record<string, number> = {}, on = new Set<string>(), st: string[] = [], out: string[][] = [];
  const nodes = new Set([...Object.keys(g), ...Object.values(g).flat()]);
  for (const root of nodes) {
    if (root in idx) continue;
    const work: [string, number][] = [[root, 0]];
    idx[root] = low[root] = i++; st.push(root); on.add(root);
    while (work.length) {
      const top = work[work.length - 1], [v] = top, ws = g[v] ?? [];
      if (top[1] < ws.length) {
        const w = ws[top[1]++];
        if (!(w in idx)) { idx[w] = low[w] = i++; st.push(w); on.add(w); work.push([w, 0]); }
        else if (on.has(w)) low[v] = Math.min(low[v], idx[w]);
        continue;
      }
      work.pop();
      if (work.length) { const u = work[work.length - 1][0]; low[u] = Math.min(low[u], low[v]); }
      if (low[v] === idx[v]) { const c: string[] = []; let w; do { w = st.pop()!; on.delete(w); c.push(w); } while (w !== v); out.push(c.sort()); }
    }
  }
  return out;
}

export const cycles = (g: Digraph) => scc(g).filter((c) => c.length > 1);

export function lift(g: Digraph, keyOf: (n: string) => string | null | undefined): Digraph {
  const out: Record<string, Set<string>> = {};
  for (const [a, bs] of Object.entries(g)) {
    const ka = keyOf(a);
    if (!ka) continue;
    for (const b of bs) { const kb = keyOf(b); if (kb && kb !== ka) (out[ka] ??= new Set()).add(kb); }
  }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v]]));
}

export function shortestCycle(g: Digraph, members: string[]) {
  const inC = new Set(members), start = members[0], prev = new Map<string, string | null>([[start, null]]);
  let q = [start], hit: string | null = null;
  while (q.length && !hit) {
    const next: string[] = [];
    for (const n of q) for (const m of g[n] ?? []) {
      if (!inC.has(m)) continue;
      if (m === start) { hit = n; break; }
      if (!prev.has(m)) { prev.set(m, n); next.push(m); }
    }
    q = hit ? [] : next;
  }
  const cycle = [start];
  for (let n = hit; n && n !== start; n = prev.get(n) ?? null) cycle.splice(1, 0, n);
  cycle.push(start);
  return cycle;
}

export function layerOrder(names: string[], deps: Digraph, rank: (n: string) => [number, string]) {
  const cmp = (a: string, b: string) => { const x = rank(a), y = rank(b); return x[0] - y[0] || x[1].localeCompare(y[1]); };
  const named = new Set(names);
  const g: Digraph = Object.fromEntries(names.map((n) => [n, (deps[n] ?? []).filter((d) => named.has(d))]));
  const comps = scc(g).map((c) => c.sort(cmp));
  const compOf = new Map<string, number>();
  comps.forEach((c, k) => c.forEach((n) => compOf.set(n, k)));
  const pending = comps.map((c) => new Set(c.flatMap((n) => g[n].map((d) => compOf.get(d)!))));
  pending.forEach((s, k) => s.delete(k));
  const done = new Set<number>(), order: string[] = [];
  while (done.size < comps.length) {
    const ready = comps.map((c, k) => k).filter((k) => !done.has(k) && [...pending[k]].every((d) => done.has(d)));
    const k = ready.sort((a, b) => cmp(comps[a][0], comps[b][0]))[0];
    done.add(k);
    order.push(...comps[k]);
  }
  return order;
}

export function pageRank(out: [number, number][][], restart: number[], { damping, iterations }: { damping: number; iterations: number }) {
  let rank = [...restart];
  for (let it = 0; it < iterations; it++) {
    const next = restart.map((x) => (1 - damping) * x);
    let dangling = 0;
    out.forEach((o, i) => {
      const tot = o.reduce((s, [, w]) => s + w, 0);
      if (!tot) { dangling += rank[i]; return; }
      for (const [j, w] of o) next[j] += damping * rank[i] * (w / tot);
    });
    rank = next.map((v, i) => v + damping * dangling * restart[i]);
  }
  return rank;
}
