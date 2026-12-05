import path from "node:path";
import { buildSync } from "esbuild";
import { ROOT } from "../core/config.ts";

export const siteScript = () =>
  buildSync({
    entryPoints: [path.join(ROOT, "site/src/main.ts")],
    bundle: true,
    format: "iife",
    minify: true,
    conditions: ["production"],
    write: false,
    logLevel: "silent",
  }).outputFiles[0].text;
