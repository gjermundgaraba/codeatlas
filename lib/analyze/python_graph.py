"""Python adapter: top-level definitions and resolved imports for each file, from the stdlib ast.

Usage: python3 -I python_graph.py <repo> <files.txt>   (prints JSON {path: {defs, imports}})
Resolution maps dotted module names to tracked files under every plausible source root
(repo root, src/, and each directory holding pyproject.toml/setup.py/setup.cfg).
"""
import ast
import json
import os
import sys

repo, listing = sys.argv[1], sys.argv[2]
files = [l.strip() for l in open(listing) if l.strip()]
fileset = set(files)

roots = {""}
for f in files:
    parts = f.split("/")
    if "src" in parts[:-1]:
        roots.add("/".join(parts[: parts.index("src") + 1]))
for dirpath, _, names in os.walk(repo):
    if "/." in dirpath or "node_modules" in dirpath:
        continue
    if {"pyproject.toml", "setup.py", "setup.cfg"} & set(names):
        rel = os.path.relpath(dirpath, repo)
        roots.add("" if rel == "." else rel)

modmap = {}
for f in files:
    for r in roots:
        if r and not f.startswith(r + "/"):
            continue
        rel = f[len(r) + 1:] if r else f
        mod = rel[:-3].replace("/", ".")
        if mod.endswith(".__init__"):
            mod = mod[: -len(".__init__")]
        modmap.setdefault(mod, f)


def resolve(name):
    while name:
        if name in modmap:
            return modmap[name]
        name = name.rpartition(".")[0]
    return None


out = {}
for f in files:
    try:
        src = open(os.path.join(repo, f), encoding="utf8").read()
        tree = ast.parse(src)
    except Exception as e:  # noqa: BLE001 - any parse failure is reported, not fatal
        out[f] = {"defs": [], "imports": [], "parseError": str(e)[:200]}
        continue
    pkg = f.rsplit("/", 1)[0].replace("/", ".") if "/" in f else ""
    if f.endswith("__init__.py"):
        pkg = f[: -len("/__init__.py")].replace("/", ".")
    defs, imports = [], []
    for n in tree.body:
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            defs.append({"name": n.name, "kind": type(n).__name__.replace("Def", "").replace("Async", ""),
                         "start": n.lineno, "end": n.end_lineno, "exported": not n.name.startswith("_")})
        elif isinstance(n, ast.Assign) and len(n.targets) == 1 and isinstance(n.targets[0], ast.Name) and n.targets[0].id.isupper():
            defs.append({"name": n.targets[0].id, "kind": "Constant", "start": n.lineno, "end": n.end_lineno, "exported": True})
    # Imports under `if TYPE_CHECKING:` (or typing.TYPE_CHECKING) never run: they are type-only.
    type_only = {id(m) for g in ast.walk(tree) if isinstance(g, ast.If) and ast.unparse(g.test).split(".")[-1] == "TYPE_CHECKING"
                 for b in g.body for m in ast.walk(b) if isinstance(m, (ast.Import, ast.ImportFrom))}
    for n in ast.walk(tree):
        typed = {"typeOnly": True} if id(n) in type_only else {}
        if isinstance(n, ast.Import):
            for a in n.names:
                t = resolve(a.name)
                imports.append({"spec": a.name, "file": t, "names": [a.asname or a.name], **typed, "line": n.lineno} if t else {"spec": a.name, "external": True, **typed, "line": n.lineno})
        elif isinstance(n, ast.ImportFrom):
            base = n.module or ""
            if n.level:
                parts = pkg.split(".") if pkg else []
                up = parts[: len(parts) - (n.level - 1)] if n.level > 1 else parts
                base = ".".join([p for p in up if p] + ([n.module] if n.module else []))
            names = [a.name for a in n.names]
            # `from pkg import submodule` resolves to the submodule's file when it exists.
            targets = {resolve(f"{base}.{nm}") if f"{base}.{nm}" in modmap else resolve(base) for nm in names}
            targets.discard(None)
            if targets:
                for t in sorted(targets):
                    imports.append({"spec": ("." * n.level) + (n.module or ""), "file": t, "names": names, **typed, "line": n.lineno})
            else:
                imports.append({"spec": ("." * n.level) + (n.module or ""), "external": True, **typed, "line": n.lineno})
    out[f] = {"defs": defs, "imports": imports}
print(json.dumps(out))
