// `atlas query`: answers structural questions from facts/ (graph.json, units.json, files.json, edges.json),
// for people and agents. Every answer carries file:line evidence. The questions themselves live in
// query-core.mjs, which the site also runs in the browser (Explore and matrix pages, `query:` embeds).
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
import { readJSON } from "./util.mjs";
import { QUESTION, answerText, ask, buildIndex, levels, matrix, matrixText } from "./query-core.mjs";

export function loadFacts(atlas) {
  const files = readJSON(atlas.facts("files.json"), {});
  const order = fs.existsSync(atlas.facts("module-order.txt")) ? fs.readFileSync(atlas.facts("module-order.txt"), "utf8").split("\n").filter(Boolean) : [];
  return {
    graph: readJSON(atlas.facts("graph.json"), { decls: {}, refs: [] }),
    units: readJSON(atlas.facts("units.json"), null),
    files,
    fileEdges: readJSON(atlas.facts("edges.json"), []),
    components: componentsOf(atlas.config, files),
    moduleOrder: order,
  };
}

export function loadIndex(atlas) {
  return { atlas, ...buildIndex(loadFacts(atlas)) };
}

// Components from atlas.json `model.components`: regexes on file paths, first match wins, as in
// analyze/model.mjs. Without rules there is no component level (it would repeat the modules).
function componentsOf(config, files) {
  const rules = (config.model?.components ?? []).map((r) => ({ key: r.id ? `${r.container}.${r.id}` : null, res: r.paths.map((p) => new RegExp(p)) }));
  if (!rules.some((r) => r.key)) return null;
  const out = {};
  for (const f of Object.keys(files)) { const r = rules.find((x) => x.res.some((re) => re.test(f))); if (r?.key) out[f] = r.key; }
  return out;
}

/** Positional CLI arguments to the named parameters of a question. */
export function paramsFrom(cmd, args, opts) {
  if (cmd === "map") return { focus: String(opts.focus ?? args.join(" ")) };
  return Object.fromEntries((QUESTION[cmd]?.args ?? []).map((k, i) => [k, args[i]]));
}

export function query(atlas, cmd, args, opts) {
  const ix = loadIndex(atlas);
  if (cmd === "matrix") {
    const level = opts.level ?? "module";
    if (!levels(ix).includes(level)) throw new Error(`no ${level} level in this atlas; available: ${levels(ix).join(", ")}`);
    const m = matrix(ix, { level, tests: !!opts.tests });
    return { text: matrixText(m), json: m };
  }
  if (!QUESTION[cmd]) throw new Error("usage: atlas query <path|who-provides|uses|blast|why|cycles|entries|map|matrix> … [--json] [--types] [--tests]");
  const a = ask(ix, cmd, paramsFrom(cmd, args, opts), opts);
  if (a.error) throw new Error(a.error);
  return { text: answerText(ix, a), json: a.json };
}
