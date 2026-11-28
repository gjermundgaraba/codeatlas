"""Python call sites for `atlas flow`, from the stdlib ast, in the schema of facts/calls.json (see calls.mjs).

Usage: python3 -I python_calls.py <repo> <files.txt> [pyproject entry scripts as JSON]   (prints JSON)

What it resolves, and what it leaves out:
  scopes    module functions and classes (`path#name`), methods (`path#Class.method`), nested functions, and
            `path#(main)` for an `if __name__ == "__main__":` block
  sites     call      a call or reference to an in-repo function, class (its __init__) or method: names defined in
                      the file, names imported from in-repo modules, `module.name` for an imported in-repo module,
                      and `self.m()` / `cls.m()` / `super().m()` through the class and its in-repo bases
            dynamic   `self.m()` where in-repo subclasses override m, so the object decides which one runs
            sql       `.execute*()` with a SQL string literal, with the tables it reads and writes
            external  a call into a third-party package, or into a stdlib module that reaches another system
                      (subprocess, socket, http, urllib, sqlite3, smtplib, ...)
  entries   `__main__` blocks, [project.scripts] targets, and functions decorated as routes (`@app.get("/x")`,
            `@app.route`) or commands (`@click.command`, `@group.command`)
  Not resolved: calls on objects whose class is not known from a constructor in the same function, and
  callbacks registered with libraries (reported only when the decorator marks an entry).
"""
import ast
import json
import os
import re
import sys

repo, listing = sys.argv[1], sys.argv[2]
scripts = json.loads(sys.argv[3]) if len(sys.argv) > 3 else {}
files = [l.strip() for l in open(listing) if l.strip()]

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
        mod = (f[len(r) + 1:] if r else f)[:-3].replace("/", ".")
        if mod.endswith(".__init__"):
            mod = mod[: -len(".__init__")]
        modmap.setdefault(mod, f)
filemod = {}
for m, f in modmap.items():
    if f not in filemod or len(m) < len(filemod[f]):
        filemod[f] = m

SYSTEM_STDLIB = {"subprocess", "socket", "http", "urllib", "sqlite3", "smtplib", "ftplib", "imaplib", "poplib", "ssl", "asyncio", "multiprocessing", "webbrowser", "shutil"}
STDLIB = set(getattr(sys, "stdlib_module_names", ()))
SQL = re.compile(r"\b(INSERT\s+(?:OR\s+\w+\s+)?INTO|UPDATE|DELETE\s+FROM|SELECT|WITH|REPLACE\s+INTO)\b", re.I)
HANDLER = re.compile(r"^(catch\w*|on_?error|except\w*)$")


def sql_of(q):
    if not SQL.search(q):
        return None
    writes = [m.lower() for m in re.findall(r"\b(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|REPLACE\s+INTO|UPDATE|DELETE\s+FROM)\s+[\"`]?(\w+)", q, re.I)]
    reads = [m.lower() for m in re.findall(r"\b(?:FROM|JOIN)\s+[\"`]?(\w+)", q, re.I)]
    frm = re.search(r"\bSELECT\b[\s\S]*?\bFROM\s+[\"`]?(\w+)", q, re.I)
    return {"op": "write" if writes else "read", "from": frm.group(1).lower() if frm else None,
            "writes": sorted(set(writes)), "reads": sorted(set(reads)), "keyword": SQL.search(q).group(0)}


def resolve_mod(name):
    while name:
        if name in modmap:
            return modmap[name]
        name = name.rpartition(".")[0]
    return None


trees = {}
for f in files:
    try:
        trees[f] = ast.parse(open(os.path.join(repo, f), encoding="utf8").read())
    except Exception:  # noqa: BLE001 - a file that does not parse simply has no call facts
        pass

# --- Scopes and classes -------------------------------------------------------------------------------
scopes, classes = {}, {}  # classes: id -> {"bases": [nodes], "methods": {name: id}, "file": f}
node_scope = {}


def add_scope(f, node, name, parent, kind):
    sid = f"{f}#{name}" if not parent else f"{parent}.{name}"
    if sid in scopes:
        sid += f"@{node.lineno}"
    scopes[sid] = {"id": sid, "file": f, "name": sid.split("#", 1)[1], "start": node.lineno, "end": node.end_lineno,
                   "kind": kind, "parent": parent, "fn": isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) or None}
    node_scope[node] = sid
    return sid


for f, tree in trees.items():
    def walk(n, parent, cls):
        for c in ast.iter_child_nodes(n):
            if isinstance(c, (ast.FunctionDef, ast.AsyncFunctionDef)):
                if any(ast.unparse(d).split(".")[-1] == "overload" for d in c.decorator_list):
                    continue  # a typing stub; the implementation follows under the same name
                sid = add_scope(f, c, c.name, parent, "member" if cls else ("local" if parent else "decl"))
                if cls:
                    classes[cls]["methods"][c.name] = sid
                walk(c, sid, None)
            elif isinstance(c, ast.ClassDef):
                sid = add_scope(f, c, c.name, parent, "decl")
                classes[sid] = {"bases": c.bases, "methods": {}, "file": f}
                walk(c, sid, sid)
            elif isinstance(c, ast.If) and not parent and ast.unparse(c.test).replace("'", '"') == '__name__ == "__main__"':
                add_scope(f, c, "(main)", None, "decl")
                walk(c, None, None)
            else:
                walk(c, parent, cls)
    walk(tree, None, None)

# --- Names: what each module-level name in a file refers to -----------------------------------------
names = {}  # file -> {local name: ("scope", id) | ("module", file) | ("external", module)}
for f, tree in trees.items():
    m = {}
    pkg = filemod.get(f, "").rpartition(".")[0] if not f.endswith("__init__.py") else filemod.get(f, "")
    for n in tree.body:
        if n in node_scope:
            m[getattr(n, "name", "(main)")] = ("scope", node_scope[n])
    for n in ast.walk(tree):
        if isinstance(n, ast.Import):
            for a in n.names:
                t = resolve_mod(a.name) if a.name in modmap else None
                m.setdefault(a.asname or a.name.split(".")[0], ("module", t) if t else ("external", a.name if a.asname else a.name.split(".")[0]))
        elif isinstance(n, ast.ImportFrom):
            base = n.module or ""
            if n.level:
                parts = pkg.split(".") if pkg else []
                up = parts[: len(parts) - (n.level - 1)] if n.level > 1 else parts
                base = ".".join([p for p in up if p] + ([n.module] if n.module else []))
            for a in n.names:
                local = a.asname or a.name
                if f"{base}.{a.name}" in modmap:
                    m.setdefault(local, ("module", modmap[f"{base}.{a.name}"]))
                elif base in modmap:
                    m.setdefault(local, ("from", modmap[base], a.name))
                elif not n.level:
                    m.setdefault(local, ("external", base))
    names[f] = m


def lookup(f, name, depth=0):
    """What `name` at module level of `f` refers to, following in-repo `from x import y` chains."""
    v = names.get(f, {}).get(name)
    if not v or depth > 5:
        return None
    if v[0] == "from":
        tf, attr = v[1], v[2]
        sid = f"{tf}#{attr}"
        return ("scope", sid) if sid in scopes else lookup(tf, attr, depth + 1)
    return v


def class_method(cid, meth, seen=None):
    seen = seen or set()
    if cid in seen or cid not in classes:
        return None
    seen.add(cid)
    if meth in classes[cid]["methods"]:
        return classes[cid]["methods"][meth]
    for b in classes[cid]["bases"]:
        bid = base_id(classes[cid]["file"], b)
        r = bid and class_method(bid, meth, seen)
        if r:
            return r
    return None


def base_id(f, b):
    if isinstance(b, ast.Name):
        v = lookup(f, b.id)
        return v[1] if v and v[0] == "scope" and v[1] in classes else None
    if isinstance(b, ast.Attribute) and isinstance(b.value, ast.Name):
        v = lookup(f, b.value.id)
        if v and v[0] == "module":
            sid = f"{v[1]}#{b.attr}"
            return sid if sid in classes else None
    return None


subclasses = {}
for cid, c in classes.items():
    for b in c["bases"]:
        bid = base_id(c["file"], b)
        if bid:
            subclasses.setdefault(bid, []).append(cid)


def overrides(cid, meth):
    out, todo = [], list(subclasses.get(cid, []))
    while todo:
        s = todo.pop()
        if meth in classes[s]["methods"]:
            out.append(classes[s]["methods"][meth])
        todo.extend(subclasses.get(s, []))
    return out


def target_of_scope(sid):
    """A class called as a constructor runs its __init__ when it defines one."""
    if sid in classes:
        return class_method(sid, "__init__") or sid
    return sid


# --- Sites ---------------------------------------------------------------------------------------------
sites, entries = [], []


def ext_system(mod):
    root = mod.split(".")[0]
    if root in STDLIB and root not in SYSTEM_STDLIB:
        return None
    return mod


for f, tree in trees.items():
    def visit(n, scope, cls, stack):
        if n in node_scope:
            scope = node_scope[n]
            stack = []
            if isinstance(n, ast.ClassDef):
                cls = scope
            for d in getattr(n, "decorator_list", []):
                call = d.func if isinstance(d, ast.Call) else d
                attr = call.attr if isinstance(call, ast.Attribute) else call.id if isinstance(call, ast.Name) else ""
                lit = [a.value for a in getattr(d, "args", []) if isinstance(a, ast.Constant) and isinstance(a.value, str)]
                if attr in ("route", "get", "post", "put", "patch", "delete", "websocket") and lit:
                    entries.append({"kind": "route", "label": f"{attr.upper() if attr != 'route' else ''} {lit[0]}".strip(), "file": f, "line": d.lineno, "end": n.lineno, "unit": scope})
                elif attr in ("command", "group") and isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    entries.append({"kind": "command", "label": lit[0] if lit else n.name, "file": f, "line": d.lineno, "end": n.lineno, "unit": scope})
            if getattr(n, "name", None) is None and isinstance(n, ast.If):
                entries.append({"kind": "main", "label": f"__main__ ({f})", "file": f, "line": n.lineno, "end": n.lineno, "unit": scope})
        owner = scope or f"{f}#(top-level)"

        def add(node, **s):
            cond = None
            for kind, test, line in reversed(stack):
                cond = {"kind": kind, "test": test, "line": line}
                break
            sites.append({"scope": owner, "file": f, "line": node.lineno, "end": node.end_lineno or node.lineno,
                          "text": ast.unparse(node).split("\n")[0][:80], **s, "cond": cond})

        if isinstance(n, ast.Call):
            fn = n.func
            if isinstance(fn, ast.Name):
                v = lookup(f, fn.id)
                if v and v[0] == "scope":
                    add(fn, via="call", to=target_of_scope(v[1]), text=fn.id)
                elif v and v[0] == "external" and ext_system(v[1]):
                    add(fn, via="external", system=ext_system(v[1]), text=fn.id)
            elif isinstance(fn, ast.Attribute):
                base = fn.value
                text = ast.unparse(fn)[:80]
                if isinstance(base, ast.Name) and base.id in ("self", "cls") and cls:
                    t = class_method(cls, fn.attr)
                    alts = overrides(cls, fn.attr)
                    if t and alts:
                        add(fn, via="dynamic", iface=scopes[cls]["name"], member=fn.attr, decl=f"{f}:{scopes[t]['start']}", text=text, candidates=[t, *alts])
                    elif t:
                        add(fn, via="call", to=t, text=text)
                elif isinstance(base, ast.Call) and isinstance(base.func, ast.Name) and base.func.id == "super" and cls:
                    for b in classes[cls]["bases"]:
                        bid = base_id(f, b)
                        t = bid and class_method(bid, fn.attr)
                        if t:
                            add(fn, via="call", to=t, text=text)
                            break
                elif isinstance(base, ast.Name):
                    v = lookup(f, base.id)
                    if v and v[0] == "module":
                        sid = f"{v[1]}#{fn.attr}"
                        if sid in scopes:
                            add(fn, via="call", to=target_of_scope(sid), text=text)
                    elif v and v[0] == "scope" and v[1] in classes:
                        t = class_method(v[1], fn.attr)
                        if t:
                            add(fn, via="call", to=t, text=text)
                    elif v and v[0] == "external" and ext_system(v[1]):
                        add(fn, via="external", system=ext_system(v[1]), text=text)
                if fn.attr in ("execute", "executemany", "executescript") and n.args and isinstance(n.args[0], ast.Constant) and isinstance(n.args[0].value, str):
                    q = sql_of(n.args[0].value)
                    if q:
                        add(n, via="sql", system="sql", **q, text=q["keyword"])
        for c in ast.iter_child_nodes(n):
            st = stack
            if isinstance(n, ast.If) and c is not n.test:
                st = stack + [("if" if c in n.body else "else", ast.unparse(n.test)[:80], n.lineno)]
            elif isinstance(n, ast.ExceptHandler):
                st = stack + [("catch", "", n.lineno)]
            elif isinstance(n, ast.BoolOp) and c is not n.values[0]:
                st = stack + [("&&" if isinstance(n.op, ast.And) else "||", ast.unparse(n.values[0])[:80], n.lineno)]
            elif isinstance(n, ast.IfExp) and c is not n.test:
                st = stack + [("if" if c is n.body else "else", ast.unparse(n.test)[:80], n.lineno)]
            visit(c, scope, cls, st)

    visit(tree, None, None, [])

for name, target in scripts.items():
    mod, _, attr = target.partition(":")
    f = modmap.get(mod)
    sid = f and f"{f}#{attr.split('.')[0]}"
    if sid in scopes:
        entries.append({"kind": "main", "label": f"{name} (console script)", "file": f, "line": scopes[sid]["start"], "end": scopes[sid]["start"], "unit": sid})

# Dynamic sites carry their candidates directly; flow.mjs reads them through ifaceImpls.
iface_impls = {}
for s in sites:
    if s["via"] == "dynamic":
        key = f"{s['file']}#{s['iface']}"
        s["ifaceKey"] = key
        iface_impls.setdefault(key, {})[s["member"]] = s.pop("candidates")
print(json.dumps({"scopes": scopes, "sites": sites, "impls": {}, "ifaceImpls": iface_impls, "entries": entries}))
