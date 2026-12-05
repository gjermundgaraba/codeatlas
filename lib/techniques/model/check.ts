import * as Effect from "effect/Effect";
import { CITE_RE } from "../../claims/citations.ts";
import { describeSize, overBudget } from "../../core/budget.ts";
import { hash16, loadClaims, type Evidence, type EvidenceRange } from "../../claims/claims.ts";
import { sample } from "../../core/text.ts";
import { loadModel, modelStyles, READABLE_ZOOM, viewerZoom } from "./views.ts";
import type { CheckContext } from "../technique.ts";

interface ModelRelation { id: string; where: string; target: string; ranges: EvidenceRange[] }
export type ModelChecked =
  | { skipped: string[] }
  | { skipped: null; model: any; code: Map<string, EvidenceRange[]>; relations: ModelRelation[] }
  | null;

export const checkModel = (ctx: CheckContext): Effect.Effect<ModelChecked, any, any> => Effect.gen(function* () {
  const embeds = ctx.embeds("model").filter((e) => e.page);
  if (!ctx.model) {
    ctx.carry((yield* loadClaims(ctx.atlas).pipe(Effect.orElseSucceed(() => []))).filter((c) => c.kind === "model" && c.head === ctx.head));
    return { skipped: embeds.map((e) => `${e.at} model:${e.arg}`) };
  }
  return yield* loadModel(ctx.atlas).pipe(
    Effect.flatMap((loaded) => Effect.gen(function* () {
      for (const e of embeds) if (!loaded?.model.views[e.arg]) ctx.problem(e.file, `${e.at}: model:${e.arg} is not a view in content/model`, true);
      if (!loaded) return null;
      return yield* checkLoaded(ctx, loaded.model, loaded.at, loaded.parsedViews);
    })),
    Effect.catchTag("ModelInvalid", (e) => Effect.sync(() => { for (const p of e.errors) ctx.problem("model", p); return null; })),
  );
});

const checkLoaded = (ctx: CheckContext, model: any, at: Record<string, string>, parsedViews: any[]) => Effect.gen(function* () {
  const { claims, problem } = ctx;
  const before = claims.length;
  const allRelations: Record<string, any> = { ...model.relations, ...model.deployments.relations };
  const end = (x: any): string => x.model ?? x.deployment;
  const items: [string, string, any][] = [
    ...Object.entries<any>(model.elements ?? {}).map(([k, v]): [string, string, any] => ["element", k, v]),
    ...Object.entries<any>(model.relations ?? {}).map(([k, v]): [string, string, any] => ["relation", k, v]),
    ...Object.entries<any>(model.deployments.relations).map(([k, v]): [string, string, any] => ["deployment", k, v]),
    ...Object.entries<any>(model.deployments.elements).filter(([, v]) => v.kind || v.metadata).map(([k, v]): [string, string, any] => ["deployment", k, v]),
  ];
  const code = new Map<string, EvidenceRange[]>();
  const relations: ModelRelation[] = [];
  const generated = (item: any) => (item.tags ?? []).includes("generated");
  const describe = (item: any): string => item.description?.md ?? item.description?.txt ?? item.description ?? "";
  const relationEvidence = new Map<string, Evidence[]>();
  const drawn = (e: any): Evidence[] => e.relations.flatMap((id: string) => relationEvidence.get(id) ?? []);
  for (const [kind, key, item] of items) {
    const label = item.source ? `${end(item.source)} -> ${end(item.target)}` : key;
    const where = `${at[`${kind} ${key}`]}: model ${kind} ${label}`;
    const description = describe(item);
    if (/\bTODO:/.test(`${item.title ?? ""} ${description}`)) ctx.todo(where);
    const evidence = yield* ctx.citations("model", [...String(item.metadata?.evidence ?? "").matchAll(CITE_RE)], where);
    if (!evidence.some((e) => "path" in e)) problem("model", `${where}: cites no lines; its evidence needs a ⟦path#La-Lb⟧ citation (see \`atlas brief model\`)`);
    const ranges = evidence.flatMap((e) => ("path" in e && e.ok ? [e] : []));
    if (kind === "element") code.set(key, ranges);
    if (item.source) relationEvidence.set(key, evidence);
    if (kind === "relation" && !generated(item)) relations.push({ id: key, where, target: item.target.model, ranges });
    if (!generated(item)) {
      const claim = `${item.title ?? label}${description ? ": " + description : ""}`;
      claims.push({ id: `model/${kind}/${label}`, key: hash16(`model\n${kind}\n${label}\n${claim}`), kind: "model", page: "model", claim, evidence });
    }
  }
  const styles = modelStyles(model);
  const views: { at: string; size: string }[] = [];
  const merged: { where: string; e: any }[] = [];
  for (const v of Object.values<any>(model.views ?? {})) {
    if (!v.sourcePath) continue;
    const where = `${at[`view ${v.id}`]}: model view ${v.id}`;
    const nodes = (v.nodes ?? []).filter((n: any) => !n.children?.length).length, edges = (v.edges ?? []).length;
    views.push({ at: `model view ${v.id}`, size: describeSize(nodes, edges) });
    const over = overBudget(nodes, edges);
    if (over) problem("model", `${where}: ${over}, not counting the parent boxes LikeC4 draws around included elements (split it by area, exclude #weak relations and shared utility components, or show the whole picture on the dependency matrix)`);
    const zoom = yield* viewerZoom(v, styles);
    if (zoom < READABLE_ZOOM) problem("model", `${where}: the viewer opens it at zoom ${zoom.toFixed(2)}, below the ${READABLE_ZOOM} at which its text reads; split it where its question splits, such as one view per stage or per container it crosses, and keep edge titles to a few words (\`atlas model ${v.id}\` prints its zoom)`);
    for (const e of v.edges ?? []) if (e.relations.length > 1 && (!e.label || e.label === "[...]")) merged.push({ where: `${at[`view ${v.id}`]} ${v.id}`, e });
    if (generated(v)) continue;
    const title = [v.title, describe(v)].filter(Boolean).join(": ");
    if (title) claims.push({ id: `model/view/${v.id}`, key: hash16(`model\nview\n${v.id}\n${title}`), kind: "model", page: "model", claim: title, evidence: (v.edges ?? []).flatMap(drawn) });
    for (const e of v.edges ?? []) {
      if (!e.label || e.label === "[...]" || e.relations.some((id: string) => allRelations[id].title === e.label)) continue;
      const claim = `${e.source} -> ${e.target}: ${e.label}`;
      claims.push({ id: `model/view/${v.id}/${e.source} -> ${e.target}`, key: hash16(`model\nview\n${v.id}\n${claim}`), kind: "model", page: "model", claim, evidence: drawn(e) });
    }
  }
  for (const group of Map.groupBy(merged, ({ e }) => `${e.source} -> ${e.target}`).values()) {
    const { source, target } = group[0]!.e;
    const rels = new Set<string>(group.flatMap(({ e }) => e.relations));
    const titles = [...new Set<string>([...rels].map((id) => allRelations[id].title).filter(Boolean))];
    problem("model", `model ${group.length > 1 ? "views" : "view"} ${group.map((g) => g.where).join(", ")}: edge ${source} -> ${target} merges ${rels.size} relations${titles.length ? ` (${sample(titles.map((t) => `'${t}'`), 3)})` : ""} and has no one title; say what they carry in one title: include ${source} -> ${target} with { title '…' } in ${group.length > 1 ? "each" : "the"} view${model.elements[source] && model.elements[target] ? `, or declare the relation ${source} -> ${target} itself with that title and its evidence, which titles the edge in every view that draws both; a relation between their parents or children does not` : ""}`);
  }
  const refs = (x: unknown): string[] => Array.isArray(x) ? x.flatMap(refs) : x && typeof x === "object" ? Object.entries(x).flatMap(([k, v]) => (k === "model" && typeof v === "string" ? [v] : refs(v))) : [];
  for (const v of parsedViews) if (v.viewOf) for (const id of new Set(refs(v.rules))) {
    const name = id.slice(id.lastIndexOf(".") + 1);
    if (id !== name && model.elements[name]) problem("model", `${at[`view ${v.id}`]}: model view ${v.id}: ${id} shares its name with the top-level ${name}, and a view of ${v.viewOf} resolves a bare \`${name}\` to ${id}; drop \`of ${v.viewOf}\` and name nested elements by their full id`);
  }
  ctx.file({ at: "model", claims: claims.length - before });
  for (const v of views) ctx.file(v);
  return { skipped: null, model, code, relations } as const;
});
