import * as Effect from "effect/Effect";
import { readDecoded, readText, type Atlas, type Io } from "./io.ts";
import { AtlasError } from "./util.ts";
import { Calls, Change, Clusters, Coupling, FileEdges, Files, GitSummary, Graph, Hotspots, Inventory, ModuleEdges, Modules, Owners, Units } from "./facts.ts";

const REQUIRED = { files: Files, edges: FileEdges, graph: Graph, modules: Modules, "module-edges": ModuleEdges, inventory: Inventory, hotspots: Hotspots, coupling: Coupling, "git-summary": GitSummary, "model-map": Owners };
const OPTIONAL = { calls: Calls, units: Units, clusters: Clusters, "unit-map": Owners };
type Required = typeof REQUIRED;
type Optional = typeof OPTIONAL;

const RERUN = "rerun `atlas analyze`";

export const readFact = <K extends keyof Required>(atlas: Atlas, name: K): Io<Required[K]["Type"]> =>
  Effect.flatMap(readDecoded(REQUIRED[name], atlas.facts(`${name}.json`), RERUN), (v) =>
    v === null ? Effect.fail(new AtlasError({ message: `no facts/${name}.json; run \`atlas analyze\`` })) : Effect.succeed(v));

export const readOptionalFact = <K extends keyof Optional>(atlas: Atlas, name: K): Io<Optional[K]["Type"] | null> =>
  readDecoded(OPTIONAL[name], atlas.facts(`${name}.json`), RERUN);

export const readChange = (atlas: Atlas, id: string) => readDecoded(Change, atlas.facts("changes", `${id}.json`), "rerun `atlas diff`");

export type Facts = Effect.Success<ReturnType<typeof loadFacts>>;
export const loadFacts = (atlas: Atlas) =>
  Effect.gen(function* () {
    const calls = yield* readOptionalFact(atlas, "calls");
    const files = yield* readFact(atlas, "files");
    return {
      head: (yield* readText(atlas.facts("head.txt"))).trim(),
      files,
      graph: yield* readFact(atlas, "graph"),
      units: yield* readOptionalFact(atlas, "units"),
      calls,
      entries: calls?.entries ?? [],
      names: calls ?? { scopes: {}, impls: {}, ifaceImpls: {}, sites: [] },
      fileEdges: yield* readFact(atlas, "edges"),
      owner: Object.fromEntries(Object.entries(yield* readFact(atlas, "model-map")).filter(([f]) => files[f])),
      unitMap: (yield* readOptionalFact(atlas, "unit-map")) ?? {},
      moduleOrder: (yield* readText(atlas.facts("module-order.txt"))).split("\n").filter(Boolean),
    };
  });
