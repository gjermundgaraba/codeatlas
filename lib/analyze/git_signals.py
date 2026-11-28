"""Git signals: hotspots, co-change coupling, ownership, and the commit log (the "why" source).

A stand-in for code-maat's `revisions`, `coupling` and `entity-ownership` that needs no JVM.
Coupling degree = shared revisions / mean revisions of the pair (code-maat's definition).
A test file counts as a change to the file it tests when that file exists (x.test.ts -> x.ts,
x_test.go -> x.go, tests/test_x.py -> x.py), so a feature and its test are one entity.

Usage: python3 -I git_signals.py <repo> <facts_dir> [months]
"""
import collections
import json
import pathlib
import re
import subprocess
import sys

repo, facts = sys.argv[1], pathlib.Path(sys.argv[2])
months = sys.argv[3] if len(sys.argv) > 3 else "12"
files = json.loads((facts / "files.json").read_text())
src = {f for f, r in files.items() if not r["test"]}
by_name = collections.defaultdict(list)
for f in src:
    by_name[f.rsplit("/", 1)[-1]].append(f)

MAX_CHANGESET, MIN_REVS, MIN_SHARED, MIN_COUPLING = 30, 3, 3, 30


def entity(path):
    if path in src:
        return path
    if path not in files:
        return None
    cand = re.sub(r"\.(test|spec)(\.[a-z]+)$", r"\2", path)
    cand = re.sub(r"_test\.(go|py)$", r".\1", cand)
    if cand in src:
        return cand
    name = path.rsplit("/", 1)[-1]
    m = re.match(r"test_(.+\.py)$", name)
    if m and len(by_name[m.group(1)]) == 1:
        return by_name[m.group(1)][0]
    return None


log = subprocess.run(
    ["git", "-C", repo, "log", "--no-merges", "--no-renames", "--numstat", f"--since={months}.months",
     "--format=@@%H\t%an\t%ad\t%s", "--date=short"], capture_output=True, text=True, check=True).stdout
commits = []
for block in log.split("@@")[1:]:
    head, *lines = block.strip("\n").split("\n")
    sha, author, date, subject = (head.split("\t", 3) + [""])[:4]
    touched, ents, tests = [], {}, set()
    for line in lines:
        parts = line.split("\t")
        if len(parts) != 3:
            continue
        added, deleted, path = parts
        touched.append(path)
        e = entity(path)
        if e is None or added == "-":
            continue
        ents[e] = ents.get(e, 0) + int(added) + int(deleted)
        if path != e:
            tests.add(e)
    commits.append({"sha": sha, "author": author, "date": date, "subject": subject, "files": touched,
                     "_ents": ents, "_tests": tests})

revs, test_revs, churn = collections.Counter(), collections.Counter(), collections.Counter()
authors = collections.defaultdict(collections.Counter)
pairs = collections.Counter()
for c in commits:
    for f, n in c["_ents"].items():
        revs[f] += 1
        test_revs[f] += f in c["_tests"]
        churn[f] += n
        authors[f][c["author"]] += n
    if 1 < len(c["_ents"]) <= MAX_CHANGESET:
        fs = sorted(c["_ents"])
        for i, a in enumerate(fs):
            for b in fs[i + 1:]:
                pairs[(a, b)] += 1

edges = {(e["from"], e["to"]) for e in json.loads((facts / "edges.json").read_text())}
hotspots = sorted(({"entity": f, "revisions": revs[f], "with_test": test_revs[f], "churn": churn[f],
                    "loc": files[f]["loc"], "module": files[f]["module"]} for f in revs),
                  key=lambda r: (-r["revisions"], -r["churn"]))
coupling = []
for (a, b), shared in pairs.items():
    if shared < MIN_SHARED or revs[a] < MIN_REVS or revs[b] < MIN_REVS:
        continue
    degree = round(100 * shared / ((revs[a] + revs[b]) / 2))
    if degree >= MIN_COUPLING:
        coupling.append({"entity": a, "coupled": b, "degree": degree, "shared": shared,
                         "cross_module": files[a]["module"] != files[b]["module"],
                         "imports": (a, b) in edges or (b, a) in edges})
coupling.sort(key=lambda r: (-r["degree"], -r["shared"]))
ownership = []
for f, counter in authors.items():
    total = sum(counter.values()) or 1
    top, n = counter.most_common(1)[0]
    ownership.append({"entity": f, "main_author": top, "share": round(n / total, 2), "authors": len(counter)})

dates = sorted(c["date"] for c in commits)
all_authors = collections.Counter(c["author"] for c in commits)
summary = {"months": int(months), "commits": len(commits), "from": dates[0] if dates else None,
           "to": dates[-1] if dates else None, "entities": len(revs), "coupled_pairs": len(coupling),
           "hidden_coupled_pairs": sum(1 for c in coupling if not c["imports"]),
           "authors": all_authors.most_common(20),
           "ownership_meaningful": len(all_authors) >= 3}
for name, data in [("hotspots", hotspots), ("coupling", coupling), ("ownership", ownership), ("git-summary", summary),
                   ("cochange-pairs", [{"a": a, "b": b, "shared": n} for (a, b), n in pairs.items() if n >= 2]),
                   ("commits", [{k: v for k, v in c.items() if not k.startswith("_")} for c in commits])]:
    (facts / f"{name}.json").write_text(json.dumps(data, indent=1))
print(json.dumps({k: v for k, v in summary.items() if k != "authors"}))
