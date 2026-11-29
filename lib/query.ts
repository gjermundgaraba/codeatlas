// `atlas query`: answers structural questions from facts/ (graph.json, units.json, files.json, edges.json),
// for people and agents. Every answer carries file:line evidence. The questions themselves live in
// query-core.ts, which the site also runs in the browser (Explore and matrix pages, `query:` embeds).
//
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
import { readJSON, type Atlas, type Opts } from "./util.ts";
import { QUESTION, answerText, ask, buildIndex, levels, matrix, matrixText, type IndexFacts, type Params } from "./query-core.ts";

export function loadFacts(atlas: Atlas): Required<IndexFacts> {
  const files = readJSON(atlas.facts("files.json"), {});
  const order = fs.existsSync(atlas.facts("module-order.txt")) ? fs.readFileSync(atlas.facts("module-order.txt"), "utf8").split("\n").filter(Boolean) : [];
  return {
    graph: readJSON(atlas.facts("graph.json"), { decls: {}, refs: [] }),
    units: readJSON(atlas.facts("units.json"), null),
    files,
    fileEdges: readJSON(atlas.facts("edges.json"), []),
    components: componentsOf(atlas),
    moduleOrder: order,
  };
}

export function loadIndex(atlas: Atlas) {
  return { atlas, ...buildIndex(loadFacts(atlas)) };
}

// Components: the file-to-component mapping `atlas analyze` wrote (lib/analyze/model.ts). Without any
// component rules in atlas.json the mapping is one component per module, which the module level already shows.
function componentsOf(atlas: Atlas) {
  if (!(atlas.config.model?.components ?? []).some((r) => r.id)) return null;
  const owner: Record<string, string> = readJSON(atlas.facts("model-map.json"), {});
  const out = Object.fromEntries(Object.entries(owner).filter(([, k]) => k.includes(".")));
  return Object.keys(out).length ? out : null;
}

/** CLI arguments to the named parameters of a question: positional in order, or as flags named like
 *  the `query:` embed parameters (`--thing`, `--to`), so `path A --to B` works as `path A B` does. */
export function paramsFrom(cmd: string, args: string[], opts: Opts): Params {
  if (cmd === "map") return { focus: String(opts.focus ?? args.join(" ")) };
  const pos = [...args];
  return Object.fromEntries((QUESTION[cmd]?.args ?? []).map((k) => [k, opts[k] != null && opts[k] !== true ? String(opts[k]) : pos.shift()]));
}

export function query(atlas: Atlas, cmd: string | undefined, args: string[], opts: Opts) {
  const ix = loadIndex(atlas);
  if (cmd === "matrix") {
    const level = String(opts.level ?? "module");
    if (!levels(ix).includes(level)) throw new Error(`no ${level} level in this atlas; available: ${levels(ix).join(", ")}`);
    const m = matrix(ix, { level, tests: !!opts.tests });
    return { text: matrixText(m), json: m };
  }
  if (!cmd || !QUESTION[cmd]) throw new Error((cmd ? `unknown question "${cmd}". ` : "") + "usage: atlas query <path|who-provides|uses|blast|why|cycles|entries|map|matrix> … [--json] [--types] [--tests]");
  const a = ask(ix, cmd, paramsFrom(cmd, args, opts), opts);
  if (a.error !== undefined) throw new Error(a.error);
  return { text: answerText(ix, a), json: a.json };
}
