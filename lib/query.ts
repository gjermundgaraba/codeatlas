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
import * as Effect from "effect/Effect";
import { loadFacts, type Atlas } from "./io.ts";
import { fail } from "./util.ts";
import { QUESTION, answerText, ask, buildIndex, levels, matrix, matrixText, type Index, type Params, type QueryOpts, type QuestionArg } from "./query-core.ts";

export interface QueryFlags extends QueryOpts, Partial<Record<QuestionArg, string>> { level?: string }

/** CLI arguments to the named parameters of a question: positional in order, or as flags named like
 *  the `query:` embed parameters (`--thing`, `--to`), so `path A --to B` works as `path A B` does. */
function paramsFrom(cmd: string, args: string[], opts: QueryFlags): Params {
  if (cmd === "map") return { focus: opts.focus ?? args.join(" ") };
  const pos = [...args];
  return Object.fromEntries((QUESTION[cmd]?.args ?? []).map((k) => [k, opts[k] ?? pos.shift()]));
}

export const query = (atlas: Atlas, cmd: string, args: string[], opts: QueryFlags) =>
  Effect.map(loadFacts(atlas), (facts) => answer(buildIndex(facts), cmd, args, opts));

function answer(ix: Index, cmd: string, args: string[], opts: QueryFlags) {
  if (cmd === "matrix") {
    const level = opts.level ?? "module";
    if (!levels(ix).includes(level)) fail(`no ${level} level in this atlas; available: ${levels(ix).join(", ")}`);
    const m = matrix(ix, { level, tests: !!opts.tests });
    return { text: matrixText(m), json: m };
  }
  const a = ask(ix, cmd, paramsFrom(cmd, args, opts), opts);
  if (a.error !== undefined) fail(a.error);
  return { text: answerText(ix, a), json: a.json };
}
