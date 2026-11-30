"""Python adapter, from the stdlib ast: each file's definitions and imports (facts/files.json) and its call
sites (facts/calls.json, schema in calls.ts), with one module resolver for both.

Usage: python3 -I python.py <repo> <listing.json>   (listing: {"files": [...], "tests": [...]}; prints JSON {files, calls})

Call sites, and what they leave out:
  scopes    module functions and classes (`path#name`), methods (`path#Class.method`), nested functions, and
            `path#(main)` for an `if __name__ == "__main__":` block
  sites     call      a call or reference to an in-repo function, class (its __init__) or method: names defined in
                      the file, names imported from in-repo modules, `module.name` for an imported in-repo module,
                      and `self.m()` / `cls.m()` / `super().m()` through the class and its in-repo bases
            dynamic   `self.m()` where in-repo subclasses override m, so the object decides which one runs
            sql       `.execute*()` with a string literal, as `sql`; calls.ts classifies it with the TypeScript rule
            external  a call into a third-party package, or into a stdlib module that reaches another system
                      (subprocess, socket, http, urllib, sqlite3, smtplib, ...)
  entries   `__main__` blocks, [project.scripts] targets, and functions decorated as routes (`@app.get("/x")`,
            `@app.route`) or commands (`@click.command`, `@group.command`), each spanning the code it runs
  Not resolved: calls on objects whose class is not known from a constructor in the same function, and
  callbacks registered with libraries (reported only when the decorator marks an entry).
"""
import ast
import json
import os
import sys
import tomllib

repo, listing = sys.argv[1], json.load(open(sys.argv[2]))
files, tests = listing["files"], set(listing["tests"])

roots, pyprojects = {""}, []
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
    if "pyproject.toml" in names:
        pyprojects.append(os.path.join(dirpath, "pyproject.toml"))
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


def resolve(name):
    while name:
        if name in modmap:
            return modmap[name]
        name = name.rpartition(".")[0]
    return None


def import_base(f, n):
    """The absolute module a `from ... import` in file f names, resolving relative levels from f's module."""
    if not n.level:
        return n.module or ""
    mod = filemod.get(f, "")
    parts = (mod if f.endswith("__init__.py") else mod.rpartition(".")[0]).split(".")
    up = parts[: len(parts) - (n.level - 1)] if n.level > 1 else parts
    return ".".join([p for p in up if p] + ([n.module] if n.module else []))


SYSTEM_STDLIB = {"subprocess", "socket", "http", "urllib", "sqlite3", "smtplib", "ftplib", "imaplib", "poplib", "ssl", "asyncio", "multiprocessing", "webbrowser", "shutil"}
STDLIB = set(getattr(sys, "stdlib_module_names", ()))


parsed, parse_errors = {}, {}
for f in files:
    try:
        parsed[f] = ast.parse(open(os.path.join(repo, f), encoding="utf8").read())
    except Exception as e:
        parse_errors[f] = str(e)[:200]


def file_facts(f, tree):
    defs, imports = [], []
    for n in tree.body:
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            defs.append({"name": n.name, "kind": type(n).__name__.replace("Def", "").replace("Async", ""),
                         "start": n.lineno, "end": n.end_lineno, "exported": not n.name.startswith("_")})
        elif isinstance(n, ast.Assign) and len(n.targets) == 1 and isinstance(n.targets[0], ast.Name) and n.targets[0].id.isupper():
            defs.append({"name": n.targets[0].id, "kind": "Constant", "start": n.lineno, "end": n.end_lineno, "exported": True})
    # Python's typing.TYPE_CHECKING is false at runtime and true for static type checkers.
    type_only = {id(m) for g in ast.walk(tree) if isinstance(g, ast.If) and ast.unparse(g.test).split(".")[-1] == "TYPE_CHECKING"
                 for b in g.body for m in ast.walk(b) if isinstance(m, (ast.Import, ast.ImportFrom))}
    for n in ast.walk(tree):
        typed = {"typeOnly": True} if id(n) in type_only else {}
        if isinstance(n, ast.Import):
            for a in n.names:
                t = resolve(a.name)
                imports.append({"spec": a.name, "file": t, "names": [a.asname or a.name], **typed, "line": n.lineno} if t else {"spec": a.name, "external": True, **typed, "line": n.lineno})
        elif isinstance(n, ast.ImportFrom):
            base = import_base(f, n)
            names = [a.name for a in n.names]
            targets = {resolve(f"{base}.{nm}") if f"{base}.{nm}" in modmap else resolve(base) for nm in names}
            targets.discard(None)
            spec = ("." * n.level) + (n.module or "")
            for t in sorted(targets):
                imports.append({"spec": spec, "file": t, "names": names, **typed, "line": n.lineno})
            if not targets:
                imports.append({"spec": spec, "external": True, **typed, "line": n.lineno})
    return {"defs": defs, "imports": imports}


file_out = {f: file_facts(f, t) for f, t in parsed.items()}
file_out.update({f: {"defs": [], "imports": [], "parseError": e} for f, e in parse_errors.items()})
trees = {f: t for f, t in parsed.items() if f not in tests}

scopes, classes = {}, {}
node_scope = {}


def add_scope(f, node, name, parent):
    sid = f"{f}#{name}" if not parent else f"{parent}.{name}"
    if sid in scopes:
        sid += f"@{node.lineno}"
    scopes[sid] = {"id": sid, "file": f, "name": sid.split("#", 1)[1], "start": node.lineno, "end": node.end_lineno,
                   "parent": parent, "fn": isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) or None}
    node_scope[node] = sid
    return sid


for f, tree in trees.items():
    def walk(n, parent, cls):
        for c in ast.iter_child_nodes(n):
            if isinstance(c, (ast.FunctionDef, ast.AsyncFunctionDef)):
                if any(ast.unparse(d).split(".")[-1] == "overload" for d in c.decorator_list):
                    continue  # typing.overload declares signatures, not the runtime implementation
                sid = add_scope(f, c, c.name, parent)
                if cls:
                    classes[cls]["methods"][c.name] = sid
                walk(c, sid, None)
            elif isinstance(c, ast.ClassDef):
                sid = add_scope(f, c, c.name, parent)
                classes[sid] = {"bases": c.bases, "methods": {}, "file": f}
                walk(c, sid, sid)
            elif isinstance(c, ast.If) and not parent and ast.unparse(c.test).replace("'", '"') == '__name__ == "__main__"':
                add_scope(f, c, "(main)", None)
                walk(c, None, None)
            else:
                walk(c, parent, cls)
    walk(tree, None, None)

names = {}
for f, tree in trees.items():
    m = {}
    for n in tree.body:
        if n in node_scope:
            m[getattr(n, "name", "(main)")] = ("scope", node_scope[n])
    for n in ast.walk(tree):
        if isinstance(n, ast.Import):
            for a in n.names:
                local, mod = (a.asname, a.name) if a.asname else (a.name.split(".")[0],) * 2
                t = modmap.get(mod)
                m.setdefault(local, ("module", t) if t else ("external", mod))
        elif isinstance(n, ast.ImportFrom):
            base = import_base(f, n)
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
                    entries.append({"kind": "route", "label": f"{attr.upper() if attr != 'route' else ''} {lit[0]}".strip(), "file": f, "line": d.lineno, "end": n.end_lineno, "unit": scope})
                elif attr in ("command", "group") and isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    entries.append({"kind": "command", "label": lit[0] if lit else n.name, "file": f, "line": d.lineno, "end": n.end_lineno, "unit": scope})
            if isinstance(n, ast.If):
                entries.append({"kind": "main", "label": f"__main__ ({f})", "file": f, "line": n.lineno, "end": n.end_lineno, "unit": scope})
        owner = scope or f"{f}#(top-level)"

        def add(node, **s):
            cond = {"kind": stack[-1][0], "test": stack[-1][1], "line": stack[-1][2]} if stack else None
            sites.append({"scope": owner, "file": f, "line": node.lineno, "end": node.end_lineno or node.lineno,
                          "text": ast.unparse(node).split("\n")[0][:80], **s, "cond": cond})

        handed_over = [c for c in [*n.args, *n.keywords] if isinstance(getattr(c, "value", c), (ast.Name, ast.Attribute))
                       or any(isinstance(x, ast.Lambda) for x in ast.walk(c))] if isinstance(n, ast.Call) else []
        for c in ast.iter_child_nodes(n):
            if c in handed_over:
                continue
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
                    add(n, via="sql", system="sql", sql=n.args[0].value)
        for c in handed_over:
            visit(c, scope, cls, stack)

    visit(tree, None, None, [])

scripts = {}
for p in pyprojects:
    with open(p, "rb") as fh:
        scripts.update(tomllib.load(fh).get("project", {}).get("scripts", {}))
for name, target in scripts.items():
    mod, _, attr = target.partition(":")
    f = modmap.get(mod)
    sid = f and f"{f}#{attr.split('.')[0]}"
    if sid in scopes:
        entries.append({"kind": "main", "label": f"{name} (console script)", "file": f, "line": scopes[sid]["start"], "end": scopes[sid]["end"], "unit": sid})

iface_impls = {}
for s in sites:
    if s["via"] == "dynamic":
        key = f"{s['file']}#{s['iface']}"
        s["ifaceKey"] = key
        iface_impls.setdefault(key, {})[s["member"]] = s.pop("candidates")
print(json.dumps({"files": file_out, "calls": {"scopes": scopes, "sites": sites, "impls": {}, "ifaceImpls": iface_impls, "entries": entries}}))
