import path from "node:path";
import * as Effect from "effect/Effect";
import type { Io } from "../../core/io.ts";
import type { Files } from "../schema.ts";
import type * as Types from "effect/Types";

export const analyzeGo = (files: Types.DeepMutable<Files>, manifests: string[], source: (f: string) => Io<string>) => Effect.gen(function* () {
  const goFiles = Object.keys(files).filter((f) => files[f].lang === "go");
  if (!goFiles.length) return null;
  const mods = (yield* Effect.forEach(manifests.filter((m) => m.endsWith("go.mod")), (m) => Effect.map(source(m), (t) => ({ dir: path.posix.dirname(m), mod: t.match(/^module\s+(\S+)/m)?.[1] }))))
    .filter((m): m is { dir: string; mod: string } => !!m.mod).sort((a, b) => b.mod.length - a.mod.length);
  const byDir: Record<string, string[]> = {};
  for (const f of goFiles) (byDir[path.posix.dirname(f)] ??= []).push(f);
  for (const f of goFiles) {
    const src = yield* source(f);
    const block = [...src.matchAll(/^import\s*\(([\s\S]*?)\)|^import\s+(?:\w+\s+)?"([^"]+)"/gm)];
    const lineAt = (i: number) => src.slice(0, i).split("\n").length;
    const specs = block.flatMap((m) => (m[2] ? [{ spec: m[2], line: lineAt(m.index) }] : [...m[1].matchAll(/"([^"]+)"/g)].map((x) => ({ spec: x[1], line: lineAt(m.index + m[0].indexOf("(") + 1 + x.index) }))));
    for (const { spec, line } of specs) {
      const m = mods.find((m) => spec === m.mod || spec.startsWith(m.mod + "/"));
      if (!m) { files[f].imports.push({ spec, external: true, line }); continue; }
      const dir = path.posix.join(m.dir, spec.slice(m.mod.length).replace(/^\//, "")).replace(/^\.\//, "");
      const targets = (byDir[dir === "" ? "." : dir] ?? []).filter((t) => !files[t].test);
      if (!targets.length) files[f].imports.push({ spec, unresolved: true, line });
      for (const t of targets) files[f].imports.push({ spec, file: t, names: ["*"], weight: 1 / targets.length, line });
    }
    for (const m of src.matchAll(/^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)|^type\s+([A-Za-z_]\w*)/gm)) {
      const name = m[1] ?? m[2];
      const line = src.slice(0, m.index).split("\n").length;
      files[f].defs.push({ name, kind: m[1] ? "func" : "type", start: line, end: line, exported: /^[A-Z]/.test(name) });
    }
  }
  return { files: goFiles.length, modules: mods.map((m) => m.mod) };
});
