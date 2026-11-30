import * as Effect from "effect/Effect";
import { citeSpan, type Cite } from "../../lib/answer-view.ts";
import { linker } from "../../lib/facts.ts";
import { buildIndex, unpackFacts, type Index, type Level, type Packed } from "../../lib/query-core.ts";

export type ExploreData = Packed & { name: string; head: string; repoUrl: string; levels: Level[] };
export interface ExploreFacts { data: ExploreData; ix: Index; cite: Cite }

export const loadExploreFacts = Effect.tryPromise({
  try: async () => {
    const res = await fetch("data/explore.json");
    if (!res.ok) throw new Error(`data/explore.json: HTTP ${res.status}`);
    return (await res.json()) as ExploreData;
  },
  catch: (e) => (e instanceof Error ? e : new Error(String(e))),
}).pipe(Effect.map((data): ExploreFacts => {
  const ix = buildIndex(unpackFacts(data));
  const link = linker(data.repoUrl, data.head);
  const cite: Cite = (ev) => {
    const line = ev.line ?? 1;
    const [s, t] = citeSpan(ev, ix.files[ev.file]?.loc ?? line + 5);
    return { href: link.file(ev.file, line, ev.decl ? t : line), "data-k": `q:${ev.file}:${s}-${t}${ev.decl ? "" : `:${line}`}`, "data-f": ev.file, "data-s": String(s), "data-t": String(t), ...(ev.decl ? {} : { "data-h": String(line) }) };
  };
  return { data, ix, cite };
}));
