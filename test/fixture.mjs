import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ATLAS_BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../bin/atlas.ts");

const FILES = {
  "README.md": "# shop\n\nA tiny shop: an API that stores orders.\n",
  "package.json": JSON.stringify({ name: "shop", private: true, workspaces: ["packages/*"] }, null, 1),
  "packages/api/package.json": JSON.stringify({ name: "@shop/api", type: "module", dependencies: { "@shop/store": "*" } }, null, 1),
  "packages/api/src/server.ts": `import { saveOrder } from "../../store/src/orders.js";\n\nexport function handleRequest(body: string) {\n  const order = JSON.parse(body);\n  return saveOrder(order);\n}\n`,
  "packages/api/src/health.ts": `export function health() {\n  return "ok";\n}\n`,
  "packages/store/package.json": JSON.stringify({ name: "@shop/store", type: "module" }, null, 1),
  "packages/store/src/orders.ts": `import { db } from "./db.js";\n\nexport function saveOrder(order: { id: string }) {\n  db.push(order);\n  return order.id;\n}\n`,
  "packages/store/src/db.ts": `export const db: { id: string }[] = [];\n`,
};

export function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codeatlas-test-"));
  const repo = path.join(root, "shop");
  for (const [f, text] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
    fs.writeFileSync(path.join(repo, f), text);
  }
  const git = (...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "init");
  const dir = path.join(root, "atlas");
  const atlas = (...args) => {
    const r = spawnSync(process.execPath, [ATLAS_BIN, ...args], { cwd: fs.existsSync(dir) ? dir : root, encoding: "utf8" });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  const init = atlas("init", repo, "--out", dir);
  if (init.code !== 0) throw new Error(init.out);
  fs.writeFileSync(path.join(dir, "content/model/intended.c4"), "model {\n  system.api -> system.store 'stores orders' {\n    metadata {\n      evidence '⟦README.md#L3⟧'\n    }\n  }\n}\n");
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  const writeRepo = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), text);
  };
  const read = (rel) => fs.readFileSync(path.join(dir, rel), "utf8");
  const setConfig = (fn) => {
    const c = JSON.parse(read("atlas.json"));
    c.model ??= {};
    fn(c);
    write("atlas.json", JSON.stringify(c, null, 1));
  };
  return { root, repo, dir, git, atlas, write, writeRepo, read, setConfig, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}
