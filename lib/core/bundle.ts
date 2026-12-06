import fs from "node:fs";
import path from "node:path";
import * as Effect from "effect/Effect";
import { buildSync } from "esbuild";
import { ROOT } from "./config.ts";
import { readText } from "./io.ts";

const TECHNIQUES_DIR = path.join(ROOT, "lib/techniques");
const techniqueFiles = (rel: string) => fs.readdirSync(TECHNIQUES_DIR).sort().map((t) => path.join(TECHNIQUES_DIR, t, rel)).filter((f) => fs.existsSync(f));

export const siteScript = () => {
  const mounts = techniqueFiles("browser/mounts.ts");
  const entry = [
    `import { start } from ${JSON.stringify(path.join(ROOT, "site/src/main.ts"))};`,
    ...mounts.map((f, i) => `import { mounts as m${i} } from ${JSON.stringify(f)};`),
    `start([${mounts.map((_, i) => `m${i}`).join(", ")}]);`,
  ].join("\n");
  return buildSync({
    stdin: { contents: entry, resolveDir: ROOT, loader: "ts" },
    bundle: true,
    format: "iife",
    minify: true,
    conditions: ["production"],
    write: false,
    logLevel: "silent",
  }).outputFiles[0].text;
};

export const siteStyles = Effect.map(
  Effect.forEach([path.join(ROOT, "site/assets/site.css"), path.join(ROOT, "site/assets/diagram.css"), ...techniqueFiles("assets").flatMap((d) => fs.readdirSync(d).sort().filter((f) => f.endsWith(".css")).map((f) => path.join(d, f)))], readText),
  (css) => css.join("\n"),
);
