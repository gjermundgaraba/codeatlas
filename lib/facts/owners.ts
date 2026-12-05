import type { ast } from "likec4";
import * as Effect from "effect/Effect";
import { type Atlas, writeJSON } from "../core/io.ts";
import { Files } from "./schema.ts";
import { globRe } from "../core/text.ts";
import type { ComponentRule } from "../core/config.ts";
export const writeOwners = (atlas: Atlas, files: Files, inScope: readonly string[]) => Effect.gen(function* () {
  const cfg = atlas.config.model ?? {};
  const depth = (p: string) => (p === "." ? -1 : p.length);
  const containers = cfg.containers ?? [...new Set(Object.values(files).map((r) => r.package))].sort((a, b) => depth(b) - depth(a) || a.localeCompare(b)).map((p) => ({
    id: containerId(p),
    title: p === "." ? atlas.config.name : p,
    paths: [p === "." ? "**" : p + "/"],
  }));
  const containerRes = containers.map((c) => ({ c, res: c.paths.map((p) => globRe(p)) }));
  const containerOf = (mod: string) => containerRes.find(({ res }) => res.some((re) => re.test(mod)))?.c;
  const rules = (cfg.components ?? []).map((r) => ({ ...r, res: r.paths.map((p) => globRe(p)) }));
  const owner: Record<string, string> = {}, unmatched: string[] = [], ruleOf: Record<string, ComponentRule> = {};
  for (const f of inScope) {
    const rule = rules.find((x) => x.res.some((re) => re.test(f)));
    if (rule) { ruleOf[f] = rule; owner[f] = `${rule.container}.${rule.id}`; continue; }
    const r = files[f];
    if (!r) continue;
    const c = containerOf(r.module);
    if (!c) { if (!r.test) unmatched.push(f); continue; }
    owner[f] = componentKey(c.id, r.module);
    if (rules.length && !r.test) unmatched.push(f);
  }
  const components = new Set(Object.entries(owner).filter(([f]) => !files[f]?.test).map(([, key]) => key));
  for (const f of Object.keys(owner)) if (!components.has(owner[f])) delete owner[f];
  yield* writeJSON(atlas.facts("model-map.json"), owner);
  return { containers, owner, unmatched, ruleOf };
});
type Word<K extends string> = K extends Uppercase<K> & Lowercase<K> ? never : K;
const LIKEC4_KEYWORDS = new Set(Object.keys({
  BottomTop: 0, LeftRight: 0, RightLeft: 0, TopBottom: 0, add: 0, agent: 0, alt: 0, amber: 0, and: 0, auto: 0, autoLayout: 0, blue: 0, border: 0,
  bottom: 0, break: 0, browser: 0, bucket: 0, catch: 0, color: 0, component: 0, crow: 0, cylinder: 0, dashed: 0, deployment: 0, deploymentNode: 0,
  description: 0, descriptionFile: 0, diagram: 0, diamond: 0, diff: 0, document: 0, dot: 0, dotted: 0, dynamic: 0, dynamicPredicateGroup: 0, element: 0,
  "element.kind": 0, "element.tag": 0, else: 0, exclude: 0, extend: 0, extends: 0, finally: 0, fixed: 0, from: 0, global: 0, gray: 0, green: 0,
  group: 0, head: 0, icon: 0, iconColor: 0, iconPosition: 0, iconSize: 0, icons: 0, if: 0, import: 0, include: 0, includeAncestors: 0, indigo: 0,
  instance: 0, instanceOf: 0, is: 0, kind: 0, large: 0, left: 0, lg: 0, likec4lib: 0, line: 0, link: 0, loop: 0, max: 0, md: 0, medium: 0, metadata: 0,
  min: 0, mobile: 0, model: 0, multiple: 0, muted: 0, navigateTo: 0, node: 0, none: 0, normal: 0, not: 0, notation: 0, notes: 0, odiamond: 0, odot: 0,
  of: 0, onormal: 0, opacity: 0, open: 0, opt: 0, or: 0, order: 0, ortho: 0, padding: 0, par: 0, parallel: 0, person: 0, predicate: 0, predicateGroup: 0,
  primary: 0, queue: 0, rank: 0, rectangle: 0, red: 0, relationship: 0, remove: 0, rgb: 0, rgba: 0, right: 0, routing: 0, same: 0, secondary: 0,
  sequence: 0, shape: 0, sink: 0, size: 0, sizing: 0, sky: 0, slate: 0, sm: 0, small: 0, solid: 0, source: 0, specification: 0, spline: 0, storage: 0,
  style: 0, styleGroup: 0, summary: 0, tag: 0, tail: 0, target: 0, technology: 0, textSize: 0, title: 0, top: 0, try: 0, variant: 0, vee: 0, view: 0,
  views: 0, when: 0, where: 0, with: 0, xl: 0, xlarge: 0, xs: 0, xsmall: 0,
} satisfies Record<Word<ast.LikeC4KeywordNames>, 0>));
export const ident = (s: string) => {
  const id = (s.replace(/[^A-Za-z0-9]+(.)?/g, (_: string, c: string | undefined) => (c ? c.toUpperCase() : "")).replace(/^[^A-Za-z]+/, "") || "x").replace(/^./, (c: string) => c.toLowerCase());
  return LIKEC4_KEYWORDS.has(id) ? `${id}_` : id;
};
const containerId = (pkg: string) => ident(pkg === "." ? "root" : pkg.split("/").pop()!);
const componentKey = (container: string, module: string) => `${container}.${ident(module.split("/").pop()!)}`;
