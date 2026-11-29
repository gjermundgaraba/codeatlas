import path from "node:path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { AtlasError, type AtlasConfig } from "./util.ts";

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
export const writeJSON = (p: string, v: unknown) => writeText(p, JSON.stringify(v, null, 1) + "\n");
export const readJSONL = (p: string): Io<any[]> =>
  Effect.flatMap(exists(p), (has) => (has ? Effect.map(readText(p), (t) => t.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l))) : Effect.succeed([])));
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

export interface Ran { code: number; stdout: string; stderr: string }
export const run = (cmd: string, args: readonly string[], options: { cwd?: string; env?: Record<string, string | undefined> } = {}): Io<Ran> =>
  Effect.scoped(Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const handle = yield* spawner.spawn(ChildProcess.make(cmd, args, { ...options, extendEnv: true }));
    const text = (s: Stream.Stream<Uint8Array, { readonly message: string }>) => Stream.mkString(Stream.decodeText(s));
    const [stdout, stderr, code] = yield* Effect.all([text(handle.stdout), text(handle.stderr), handle.exitCode], { concurrency: "unbounded" });
    return { code: Number(code), stdout, stderr };
  })).pipe(Effect.mapError(failed));

export const exec = (cmd: string, args: readonly string[], options: { cwd?: string } = {}): Io<string> =>
  Effect.flatMap(run(cmd, args, options), (r) =>
    r.code === 0 ? Effect.succeed(r.stdout) : Effect.fail(new AtlasError({ message: `Command failed: ${[cmd, ...args].join(" ")}${r.stderr ? `\n${r.stderr}` : ""}` })));

export const have = (cmd: string) => Effect.map(run("sh", ["-c", `command -v ${cmd}`]), (r) => r.code === 0).pipe(Effect.orElseSucceed(() => false));

export const gitIn = (repo: string): Git => (...args) => exec("git", ["-C", repo, ...args]);

export const revReader = (git: Git, rev: string): Lines => {
  const cache = new Map<string, string[] | null>();
  return (p) =>
    cache.has(p)
      ? Effect.succeed(cache.get(p)!)
      : git("show", `${rev}:${p}`).pipe(
          Effect.map((t) => t.split("\n")),
          Effect.orElseSucceed(() => null),
          Effect.tap((v) => Effect.sync(() => cache.set(p, v))),
        );
};

/** Runs a pure `render` that reads source lines by key, loading the keys it asked for and rerunning it until it asks for none it lacks. */
export const renderWith = <A>(read: Lines, render: (lines: (key: string) => string[] | null) => A): Io<A> =>
  Effect.gen(function* () {
    const got = new Map<string, string[] | null>();
    for (;;) {
      const missing = new Set<string>();
      const out = render((k) => (got.has(k) ? got.get(k)! : (missing.add(k), null)));
      if (!missing.size) return out;
      yield* Effect.forEach(missing, (k) => Effect.map(read(k), (L) => void got.set(k, L)), { concurrency: 16, discard: true });
    }
  });

export const trackedFiles = (git: Git) => Effect.map(git("ls-files", "-z"), (t) => t.split("\0").filter(Boolean));

export const loadAtlas = (dir = ".") =>
  Effect.gen(function* () {
    let d = path.resolve(dir);
    while (!(yield* exists(path.join(d, "atlas.json")))) {
      const up = path.dirname(d);
      if (up === d) return yield* new AtlasError({ message: `no atlas.json in ${path.resolve(dir)} or its parents; run \`atlas init <target>\` first or pass --atlas <dir>` });
      d = up;
    }
    const config: AtlasConfig = yield* readJSON(path.join(d, "atlas.json"));
    const target = path.resolve(d, config.target);
    if (!(yield* exists(path.join(target, ".git")))) return yield* new AtlasError({ message: `target ${target} is not a git checkout` });
    const p = (...a: string[]) => path.join(d, ...a);
    return {
      dir: d,
      config,
      target,
      facts: (...a: string[]) => p("facts", ...a),
      content: (...a: string[]) => p("content", ...a),
      build: (...a: string[]) => p("build", ...a),
      git: gitIn(target),
      save: () => writeJSON(p("atlas.json"), config),
    };
  });
