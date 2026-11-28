// Shared helpers: atlas loading, git access, file reading, citation parsing.
import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function die(msg) {
  console.error(`atlas: ${msg}`);
  process.exit(1);
}

export const readJSON = (p, fallback) => {
  if (!fs.existsSync(p)) {
    if (fallback !== undefined) return fallback;
    die(`missing ${p}`);
  }
  return JSON.parse(fs.readFileSync(p, "utf8"));
};
export const writeJSON = (p, v) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(v, null, 1) + "\n");
};
export const readJSONL = (p) =>
  fs.existsSync(p) ? fs.readFileSync(p, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l)) : [];
export const writeJSONL = (p, rows) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : ""));
};

export const hash16 = (text) => crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** Loads the atlas (the output workspace for one target repo) from a directory, default cwd. */
export function loadAtlas(dir = process.env.ATLAS_DIR || ".") {
  let d = path.resolve(dir);
  while (!fs.existsSync(path.join(d, "atlas.json"))) {
    const up = path.dirname(d);
    if (up === d) die(`no atlas.json in ${path.resolve(dir)} or its parents; run \`atlas init <target>\` first or pass --atlas <dir>`);
    d = up;
  }
  const config = readJSON(path.join(d, "atlas.json"));
  const target = path.resolve(d, config.target);
  if (!fs.existsSync(path.join(target, ".git"))) die(`target ${target} is not a git checkout`);
  const p = (...a) => path.join(d, ...a);
  return {
    dir: d,
    config,
    target,
    facts: (...a) => p("facts", ...a),
    content: (...a) => p("content", ...a),
    build: (...a) => p("build", ...a),
    git: gitIn(target),
    save() {
      writeJSON(p("atlas.json"), config);
    },
  };
}

export function gitIn(repo) {
  return (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", maxBuffer: 1 << 30, stdio: ["ignore", "pipe", "pipe"] });
}

/** Lines of a file at a revision (cached). Returns null when the file does not exist there. */
export function revReader(git, rev) {
  const cache = new Map();
  return (p) => {
    if (!cache.has(p)) {
      try {
        cache.set(p, git("show", `${rev}:${p}`).split("\n"));
      } catch {
        cache.set(p, null);
      }
    }
    return cache.get(p);
  };
}

export function trackedFiles(git) {
  return git("ls-files", "-z").split("\0").filter(Boolean);
}

/** GitHub-style links; repoUrl may be empty, then links point nowhere useful but still render. */
export function linker(config, head) {
  const base = (config.repoUrl || "").replace(/\.git$/, "").replace(/\/$/, "");
  return {
    file: (p, a, b) => (base ? `${base}/blob/${head}/${p}${a ? `#L${a}${b && b !== a ? `-L${b}` : ""}` : ""}` : "#"),
    commit: (sha) => (base ? `${base}/commit/${sha}` : "#"),
  };
}

// Citation syntax used everywhere in content: ⟦path#L10-L20⟧, ⟦path#L10⟧, and commit:<sha>.
export const CITE_RE = /⟦([^⟧#]+)#L(\d+)(?:-L(\d+))?⟧|commit:([0-9a-f]{7,40})\b/g;
export const citeKey = (p, a, b) => `${p}#L${a}-L${b}`;

export function have(cmd) {
  return spawnSync("sh", ["-c", `command -v ${cmd}`], { stdio: "ignore" }).status === 0;
}

export function listFiles(dir, ext) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  const walk = (d) => {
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
export function parseArgs(argv) {
  const pos = [], opts = {};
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
