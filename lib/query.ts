//   path <from> <to> [--types]   shortest chain of references from one thing to another
//   who-provides <service>       layers that provide a service, and the composition chain up to an entry
//   uses <thing>                 direct users: references, `yield*`s, compositions
//   blast <thing> [--depth N]    everything that can reach <thing>, grouped by module
//   why <a> <b>                  every direct edge from a to b (files, modules, components or declarations)
//   cycles                       import cycles between files and between modules
//   entries                      entry points: main, routes, workers, processes
//   map --focus "<text>"         the repo map re-ranked toward files matching the text
//   matrix [--level L]           layered dependency matrix (module | component | unit): order, cycles, upward edges
//
// A <thing> is a declaration id (path#Name), a declaration name (Outbox), a file path or suffix
// (billing/outbox.ts), a module (apps/api/src/billing), an external service (SqlClient), or an
// explicit group: module:<m>, file:<f>, component:<container.id>, unit:<service id>.
import fs from "node:fs";
import { fail, readJSON, type Atlas } from "./util.ts";
import { QUESTION, answerText, ask, buildIndex, levels, matrix, matrixText, type IndexFacts, type Params, type QueryOpts } from "./query-core.ts";

/** The question's parameters given as flags (`--thing`, `--to`, `--focus`), the options, and `--level` for `matrix`. */
export interface QueryFlags extends QueryOpts { thing?: string; to?: string; focus?: string; level?: string }

export function loadFacts(atlas: Atlas): Required<IndexFacts> {
  const files = readJSON(atlas.facts("files.json"), {});
  const order = fs.existsSync(atlas.facts("module-order.txt")) ? fs.readFileSync(atlas.facts("module-order.txt"), "utf8").split("\n").filter(Boolean) : [];
  return {
    graph: readJSON(atlas.facts("graph.json"), { decls: {}, refs: [] }),
    units: readJSON(atlas.facts("units.json"), null),
    files,
    fileEdges: readJSON(atlas.facts("edges.json"), []),
    components: customComponentsOf(atlas),
    moduleOrder: order,
  };
}

export function loadIndex(atlas: Atlas) {
  return { atlas, ...buildIndex(loadFacts(atlas)) };
}

function customComponentsOf(atlas: Atlas) {
  if (!(atlas.config.model?.components ?? []).some((r) => r.id)) return null;
  const owner: Record<string, string> = readJSON(atlas.facts("model-map.json"), {});
  const out = Object.fromEntries(Object.entries(owner).filter(([, k]) => k.includes(".")));
  return Object.keys(out).length ? out : null;
}

/** CLI arguments to the named parameters of a question: positional in order, or as flags named like
 *  the `query:` embed parameters (`--thing`, `--to`), so `path A --to B` works as `path A B` does. */
export function paramsFrom(cmd: string, args: string[], opts: QueryFlags): Params {
  if (cmd === "map") return { focus: opts.focus ?? args.join(" ") };
  const pos = [...args];
  return Object.fromEntries((QUESTION[cmd]?.args ?? []).map((k) => [k, opts[k as "thing" | "to"] ?? pos.shift()]));
}

export function query(atlas: Atlas, cmd: string | undefined, args: string[], opts: QueryFlags) {
  const ix = loadIndex(atlas);
  if (cmd === "matrix") {
    const level = opts.level ?? "module";
    if (!levels(ix).includes(level)) fail(`no ${level} level in this atlas; available: ${levels(ix).join(", ")}`);
    const m = matrix(ix, { level, tests: !!opts.tests });
    return { text: matrixText(m), json: m };
  }
  if (!cmd || !QUESTION[cmd]) fail((cmd ? `unknown question "${cmd}". ` : "") + "usage: atlas query <path|who-provides|uses|blast|why|cycles|entries|map|matrix> … [--json] [--types] [--tests]");
  const a = ask(ix, cmd, paramsFrom(cmd, args, opts), opts);
  if (a.error !== undefined) fail(a.error);
  return { text: answerText(ix, a), json: a.json };
}
