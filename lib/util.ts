// Shared helpers: atlas loading, git access, file reading, citation parsing.
import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export interface Container { id: string; title: string; technology: string; paths: string[] }
export interface ComponentRule { id?: string; container: string; title?: string; paths: string[] }
export interface ReflexionBind { element: string; imports?: string[]; services?: string[] }
export interface AtlasConfig {
  name: string;
  target: string;
  repoUrl: string;
  scope?: { include?: string[]; exclude?: string[] };
  gitMonths?: number;
  reader?: string;
  repoMapChars?: number;
  ts?: { tsconfig?: string };
  units?: { entryCalls?: { call: string; kind?: string }[]; externals?: Record<string, false | { element?: string; title?: string }> };
  model?: { containers?: Container[]; components?: ComponentRule[]; componentsFrom?: "folders" | "units" };
  reflexion?: { strict?: boolean | string[]; bind?: ReflexionBind[]; weak?: "warn" | "allow" };
}
export type Git = (...args: string[]) => string;
export type Atlas = ReturnType<typeof loadAtlas>;
export type Lines = (p: string) => string[] | null;
export interface Cited { path: string; start: number; end: number; lines: string[]; cut: number; gh: string; claims: string[]; sha: string }
/** The cited lines a page's popover shows, keyed by `path#La-Lb` in the page's `#ev` payload. */
export type CitedMap = Record<string, Cited>;

export function die(msg: string): never {
  console.error(`atlas: ${msg}`);
  process.exit(1);
}

export const readJSON = (p: string, fallback?: any): any => {
  if (!fs.existsSync(p)) {
    if (fallback !== undefined) return fallback;
    die(`missing ${p}`);
  }
  return JSON.parse(fs.readFileSync(p, "utf8"));
};
export const writeJSON = (p: string, v: unknown) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(v, null, 1) + "\n");
};
export const readJSONL = (p: string): any[] =>
  fs.existsSync(p) ? fs.readFileSync(p, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l)) : [];
export const writeJSONL = (p: string, rows: unknown[]) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : ""));
};

export const hash16 = (text: string) => crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);
export const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c as "&"]);

/** Loads the atlas (the output workspace for one target repo) from a directory, default cwd. */
export function loadAtlas(dir = process.env.ATLAS_DIR || ".") {
  let d = path.resolve(dir);
  while (!fs.existsSync(path.join(d, "atlas.json"))) {
    const up = path.dirname(d);
    if (up === d) die(`no atlas.json in ${path.resolve(dir)} or its parents; run \`atlas init <target>\` first or pass --atlas <dir>`);
    d = up;
  }
  const config: AtlasConfig = readJSON(path.join(d, "atlas.json"));
  const target = path.resolve(d, config.target);
  if (!fs.existsSync(path.join(target, ".git"))) die(`target ${target} is not a git checkout`);
  const p = (...a: string[]) => path.join(d, ...a);
  return {
    dir: d,
    config,
    target,
    facts: (...a: string[]) => p("facts", ...a),
    content: (...a: string[]) => p("content", ...a),
    build: (...a: string[]) => p("build", ...a),
    git: gitIn(target),
    save() {
      writeJSON(p("atlas.json"), config);
    },
  };
}

export function gitIn(repo: string): Git {
  return (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", maxBuffer: 1 << 30, stdio: ["ignore", "pipe", "pipe"] });
}

/** Lines of a file at a revision (cached). Returns null when the file does not exist there. */
export function revReader(git: Git, rev: string): Lines {
  const cache = new Map<string, string[] | null>();
  return (p) => {
    if (!cache.has(p)) {
      try {
        cache.set(p, git("show", `${rev}:${p}`).split("\n"));
      } catch {
        cache.set(p, null);
      }
    }
    return cache.get(p)!;
  };
}

export function trackedFiles(git: Git) {
  return git("ls-files", "-z").split("\0").filter(Boolean);
}

/** GitHub-style links; repoUrl may be empty, then links point nowhere useful but still render. */
export function linker(config: AtlasConfig, head: string) {
  const base = (config.repoUrl || "").replace(/\.git$/, "").replace(/\/$/, "");
  return {
    file: (p: string, a?: number | string, b?: number | string) => (base ? `${base}/blob/${head}/${p}${a ? `#L${a}${b && b !== a ? `-L${b}` : ""}` : ""}` : "#"),
    commit: (sha: string) => (base ? `${base}/commit/${sha}` : "#"),
  };
}

// Citation syntax used everywhere in content: ⟦path#L10-L20⟧, ⟦path#L10⟧, and commit:<sha>.
export const CITE_RE = /⟦([^⟧#]+)#L(\d+)(?:-L(\d+))?⟧|commit:([0-9a-f]{7,40})\b/g;
export const citeKey = (p: string, a: number | string, b: number | string) => `${p}#L${a}-L${b}`;

export function have(cmd: string) {
  return spawnSync("sh", ["-c", `command -v ${cmd}`], { stdio: "ignore" }).status === 0;
}

export function listFiles(dir: string, ext?: string) {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else if (!ext || f.endsWith(ext)) out.push(f);
    }
  };
  walk(dir);
  return out.sort();
}

const BOOLEAN_FLAGS = new Set(["json", "types", "tests", "relink", "force", "no-model", "tree", "no-cross", "warnings"]);
export type Opts = Record<string, string | true>;
export function parseArgs(argv: string[]) {
  const pos: string[] = [], opts: Opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const [k, v] = a.slice(2).split("=");
      if (v !== undefined) opts[k] = v;
      else if (!BOOLEAN_FLAGS.has(k) && argv[i + 1] && !argv[i + 1].startsWith("--")) opts[k] = argv[++i];
      else opts[k] = true;
    } else pos.push(a);
  }
  return { pos, opts };
}

export const GRAPH_BUDGET = { nodes: 12, edgesPerNode: 2 };
const STEP_BUDGET: Record<string, { nodes: number; steps: number }> = { sequence: { nodes: 8, steps: 30 }, dynamic: { nodes: 20, steps: 30 } };
export function overBudget(kind: string, nodes: number, edges: number): string | null {
  const s = STEP_BUDGET[kind];
  if (s) return nodes > s.nodes || edges > s.steps ? `${nodes} nodes and ${edges} steps; keep it to ${s.nodes} nodes and ${s.steps} steps` : null;
  const max = GRAPH_BUDGET.edgesPerNode * nodes;
  return nodes > GRAPH_BUDGET.nodes || edges > max ? `${nodes} nodes and ${edges} edges; keep it to ${GRAPH_BUDGET.nodes} nodes and ${GRAPH_BUDGET.edgesPerNode} edges per node (${max} for ${nodes} nodes)` : null;
}
