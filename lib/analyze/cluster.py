"""Candidate components: Leiden clusters on imports, co-change, and both, scored against the module layout.

Agentic LLM recovery tends to mirror folders, so disagreements between clusters and modules are the
findings worth explaining. Needs igraph, leidenalg and scikit-learn; run through:
  uv run -q --with igraph --with leidenalg --with scikit-learn python -I cluster.py <facts_dir>
"""
import collections
import json
import math
import pathlib
import sys

import igraph as ig
import leidenalg
from sklearn.metrics import adjusted_rand_score, normalized_mutual_info_score

facts = pathlib.Path(sys.argv[1])
files = json.loads((facts / "files.json").read_text())
edges = json.loads((facts / "edges.json").read_text())
cochange = json.loads((facts / "cochange-pairs.json").read_text()) if (facts / "cochange-pairs.json").exists() else []

nodes = sorted(f for f, r in files.items() if not r["test"])
index = {f: i for i, f in enumerate(nodes)}
imports, co = collections.Counter(), collections.Counter()
for e in edges:
    a, b = e["from"], e["to"]
    if a in index and b in index and a != b:
        imports[tuple(sorted((index[a], index[b])))] += math.log1p(e["weight"])
for p in cochange:
    if p["a"] in index and p["b"] in index:
        co[tuple(sorted((index[p["a"]], index[p["b"]])))] += math.log1p(p["shared"])
combined = collections.Counter()
for srcw in (imports, co):
    total = sum(srcw.values()) or 1
    for k, v in srcw.items():
        combined[k] += v / total

truth = [files[f]["module"] for f in nodes]
results = {"nodes": len(nodes)}
for name, weights in [("imports", imports), ("cochange", co), ("combined", combined)]:
    if not weights:
        results[name] = {"skipped": "no edges"}
        continue
    g = ig.Graph(n=len(nodes))
    pairs = list(weights)
    g.add_edges(pairs)
    g.es["weight"] = [weights[p] for p in pairs]
    part = leidenalg.find_partition(g, leidenalg.ModularityVertexPartition, weights="weight", seed=42)
    labels = part.membership
    clusters = collections.defaultdict(list)
    for f, c in zip(nodes, labels):
        if g.degree(index[f]) > 0:
            clusters[c].append(f)
    described = []
    for c, members in sorted(clusters.items(), key=lambda kv: -len(kv[1])):
        if len(members) < 2:
            continue
        mix = collections.Counter(files[m]["module"] for m in members)
        top, n = mix.most_common(1)[0]
        described.append({"cluster": c, "size": len(members), "main_module": top, "purity": round(n / len(members), 2),
                          "modules": dict(mix.most_common()), "outsiders": sorted(m for m in members if files[m]["module"] != top),
                          "members": sorted(members)})
    connected = [i for i in range(len(nodes)) if g.degree(i) > 0]
    t = [truth[i] for i in connected]
    l = [labels[i] for i in connected]
    # Modules split across several clusters are the strongest hint the layout and the dependencies disagree.
    spread = collections.defaultdict(collections.Counter)
    for i in connected:
        spread[truth[i]][labels[i]] += 1
    split = sorted(({"module": m, "clusters": len(c), "sizes": sorted(c.values(), reverse=True)} for m, c in spread.items() if len(c) > 1),
                   key=lambda r: -r["clusters"])
    results[name] = {"clusters": len(described), "modularity": round(part.modularity, 3),
                     "ari_vs_modules": round(adjusted_rand_score(t, l), 3), "nmi_vs_modules": round(normalized_mutual_info_score(t, l), 3),
                     "split_modules": split, "detail": described}
(facts / "clusters.json").write_text(json.dumps(results, indent=1))
print(json.dumps({k: ({kk: vv for kk, vv in v.items() if kk not in ("detail", "split_modules")} if isinstance(v, dict) else v) for k, v in results.items()}))
