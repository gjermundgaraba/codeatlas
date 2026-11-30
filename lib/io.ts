import path from "node:path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";
import { AtlasConfig, AtlasError, ROOT } from "./util.ts";
import type { Calls, FileEdge, Files, Graph, Units } from "./facts.ts";

export type Io<A> = Effect.Effect<A, AtlasError, FileSystem.FileSystem | ChildProcessSpawner.ChildProcessSpawner>;
export type Atlas = Effect.Success<ReturnType<typeof loadAtlas>>;
export type Git = (...args: string[]) => Io<string>;
export type Lines = (p: string) => Io<string[] | null>;

const failed = (e: { readonly message: string }) => new AtlasError({ message: e.message });
const fsDo = <A, R = never>(f: (fs: FileSystem.FileSystem) => Effect.Effect<A, { readonly message: string }, R>) =>
  Effect.gen(function* () { return yield* Effect.mapError(f(yield* FileSystem.FileSystem), failed); });

export const exists = (p: string) => fsDo((fs) => fs.exists(p));
export const readText = (p: string) => fsDo((fs) => fs.readFileString(p));
export const writeText = (p: string, text: string) =>
  fsDo((fs) => Effect.andThen(fs.makeDirectory(path.dirname(p), { recursive: true }), fs.writeFileString(p, text)));
export const remove = (p: string) => fsDo((fs) => fs.remove(p, { recursive: true, force: true }));
export const makeDirectory = (p: string) => fsDo((fs) => fs.makeDirectory(p, { recursive: true }));
export const copyFile = (from: string, to: string) => fsDo((fs) => fs.copyFile(from, to));
export const fsStatSize = (p: string) => fsDo((fs) => fs.stat(p)).pipe(Effect.map((i) => Number(i.size)), Effect.orElseSucceed(() => null));
export const readDirectory = (p: string) => fsDo((fs) => fs.readDirectory(p));
export const makeTempDirectory = (prefix: string) => fsDo((fs) => fs.makeTempDirectoryScoped({ prefix }));

export const readJSON = (p: string, fallback?: unknown): Io<any> =>
  Effect.flatMap(exists(p), (has) =>
    has ? Effect.flatMap(readText(p), (t) => Effect.try({ try: () => JSON.parse(t), catch: (e) => new AtlasError({ message: (e as Error).message }) }))
    : fallback !== undefined ? Effect.succeed(fallback) : Effect.fail(new AtlasError({ message: `missing ${p}` })));
const formatIssue = SchemaIssue.makeFormatterStandardSchemaV1();
export function decodeJSON<S extends Schema.ConstraintDecoder<unknown>>(schema: S, raw: string): { value?: S["Type"]; problems: string[] } {
  let json: unknown;
  try { json = JSON.parse(raw); } catch (e) { return { problems: [`invalid JSON ${(e as Error).message}`] }; }
  const r = Schema.decodeUnknownResult(schema)(json, { errors: "all", onExcessProperty: "error" });
  if (Result.isSuccess(r)) return { value: r.success, problems: [] };
  return { problems: formatIssue(r.failure.issue).issues.map((i) => `${i.message}${i.path?.length ? ` (${i.path.join(".")})` : ""}`) };
}
export const writeJSON = (p: string, v: unknown) => writeText(p, JSON.stringify(v, null, 1) + "\n");
export const readJSONL = (p: string): Io<any[]> =>
  Effect.flatMap(exists(p), (has) => (has ? Effect.flatMap(readText(p), (t) => Effect.try({ try: () => t.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l)), catch: (e) => new AtlasError({ message: (e as Error).message }) })) : Effect.succeed([])));
export const writeJSONL = (p: string, rows: unknown[]) => writeText(p, rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : ""));

export const listFiles = (dir: string, ext?: string): Io<string[]> =>
  Effect.gen(function* () {
    if (!(yield* exists(dir))) return [];
    const all = yield* fsDo((fs) => fs.readDirectory(dir, { recursive: true }));
    const out: string[] = [];
    for (const rel of all) {
      const f = path.join(dir, rel);
      if ((!ext || f.endsWith(ext)) && (yield* fsDo((fs) => fs.stat(f))).type === "File") out.push(f);
    }
    return out.sort();
  });

interface Ran { code: number; stdout: string; stderr: string }
export const run = (cmd: string, args: readonly string[], options: { cwd?: string; env?: Record<string, string | undefined> } = {}): Io<Ran> =>
  Effect.scoped(Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const handle = yield* spawner.spawn(ChildProcess.make(cmd, args, { ...options, extendEnv: true }));
    const text = (s: Stream.Stream<Uint8Array, { readonly message: string }>) => Stream.mkString(Stream.decodeText(s));
    const [stdout, stderr, code] = yield* Effect.all([text(handle.stdout), text(handle.stderr), handle.exitCode], { concurrency: "unbounded" });
    return { code: Number(code), stdout, stderr };
  })).pipe(Effect.mapError(failed));

export const likec4 = (args: readonly string[]) => run(path.join(ROOT, "node_modules/.bin/likec4"), args, { env: { OPENAI_API_KEY: undefined, ANTHROPIC_API_KEY: undefined } });

export const exec = (cmd: string, args: readonly string[], options: { cwd?: string } = {}): Io<string> =>
  Effect.flatMap(run(cmd, args, options), (r) =>
    r.code === 0 ? Effect.succeed(r.stdout) : Effect.fail(new AtlasError({ message: `Command failed: ${[cmd, ...args].join(" ")}${r.stderr ? `\n${r.stderr}` : ""}` })));

export const gitIn = (repo: string): Git => (...args) => exec("git", ["-C", repo, ...args]);

const revReader = (git: Git): ((rev: string) => Lines) => {
  const cache = new Map<string, string[] | null>();
  return (rev) => (p) => {
    const k = `${rev}:${p}`;
    return cache.has(k)
      ? Effect.succeed(cache.get(k)!)
      : git("show", k).pipe(
          Effect.map((t) => t.split("\n")),
          Effect.orElseSucceed(() => null),
          Effect.tap((v) => Effect.sync(() => cache.set(k, v))),
        );
  };
};

export const loadLines = (read: Lines, paths: Iterable<string>) =>
  Effect.map(
    Effect.forEach(new Set(paths), (p) => Effect.map(read(p), (l) => [p, l] as const), { concurrency: 16 }),
    (rows) => { const m = new Map(rows); return (p: string) => m.get(p) ?? null; },
  );

export const trackedFiles = (git: Git) => Effect.map(git("ls-files", "-z"), (t) => t.split("\0").filter(Boolean));

export const loadAtlas = (dir = ".") =>
  Effect.gen(function* () {
    let d = path.resolve(dir);
    while (!(yield* exists(path.join(d, "atlas.json")))) {
      const up = path.dirname(d);
      if (up === d) return yield* new AtlasError({ message: `no atlas.json in ${path.resolve(dir)} or its parents; run \`atlas init <target>\` first or pass --atlas <dir>` });
      d = up;
    }
    const file = path.join(d, "atlas.json");
    const { value: config, problems } = decodeJSON(AtlasConfig, yield* readText(file));
    if (!config) return yield* new AtlasError({ message: `${file}: ${problems.join("; ")}` });
    const target = path.resolve(d, config.target);
    if (!(yield* exists(path.join(target, ".git")))) return yield* new AtlasError({ message: `target ${target} is not a git checkout` });
    const p = (...a: string[]) => path.join(d, ...a);
    const git = gitIn(target);
    return {
      dir: d,
      config,
      target,
      facts: (...a: string[]) => p("facts", ...a),
      content: (...a: string[]) => p("content", ...a),
      build: (...a: string[]) => p("build", ...a),
      git,
      at: revReader(git),
    };
  });

export const readEntries = (atlas: Atlas) => Effect.map(readJSON(atlas.facts("calls.json"), null), (c) => (c as Calls | null)?.entries ?? []);
export type Facts = Effect.Success<ReturnType<typeof loadFacts>>;
export const loadFacts = (atlas: Atlas) =>
  Effect.gen(function* () {
    return {
      head: (yield* readText(atlas.facts("head.txt"))).trim(),
      files: (yield* readJSON(atlas.facts("files.json"))) as Files,
      graph: (yield* readJSON(atlas.facts("graph.json"))) as Graph,
      units: (yield* readJSON(atlas.facts("units.json"), null)) as Units | null,
      entries: yield* readEntries(atlas),
      fileEdges: (yield* readJSON(atlas.facts("edges.json"))) as FileEdge[],
      owner: (yield* readJSON(atlas.facts("model-map.json"))) as Record<string, string>,
      moduleOrder: (yield* readText(atlas.facts("module-order.txt"))).split("\n").filter(Boolean),
    };
  });
