import { Component, Mount } from "@effect/ui";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type { Cite } from "../../lib/answer-view.ts";
import { buildIndex, unpackFacts, type Index, type Packed } from "../../lib/query-core.ts";
import { evidence } from "./evidence.ts";

export type ExploreData = Packed & { name: string; head: string; repoUrl: string; levels: string[] };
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
  const repo = data.repoUrl.replace(/\.git$/, "").replace(/\/$/, "");
  const gh = (p: string, a: number, b: number) => (repo ? `${repo}/blob/${data.head}/${p}#L${a}${b !== a ? `-L${b}` : ""}` : "#");
  // A reference shows a few lines around its line; a declaration its head.
  const cite: Cite = ({ file, line = 1, end, decl }) => {
    const loc = ix.files[file]?.loc ?? line + 5;
    const [s, t] = decl ? [line, Math.min(end ?? line, line + 40, loc)] : [Math.max(1, line - 3), Math.min(loc, line + 5)];
    return { href: gh(file, line, decl ? t : line), "data-k": `q:${file}:${s}-${t}${decl ? "" : `:${line}`}`, "data-f": file, "data-s": String(s), "data-t": String(t), ...(decl ? {} : { "data-h": String(line) }) };
  };
  return { data, ix, cite };
}));

const sources = new Map<string, Promise<string | null>>();
const source = (f: string) => {
  if (!sources.has(f)) sources.set(f, fetch(`data/src/${f.split("/").map(encodeURIComponent).join("/")}.txt`).then((r) => (r.ok ? r.text() : null), () => null));
  return sources.get(f)!;
};

const fill = (root: HTMLElement) => Promise.all([...root.querySelectorAll<HTMLAnchorElement>("a.cite[data-f]")].map(async (a) => {
  const { k = "", f = "", s = "1", t = "1", h } = a.dataset;
  if (evidence[k]) return;
  const text = await source(f);
  if (text == null) return;
  const lines = text.split("\n").slice(+s - 1, +t);
  evidence[k] = { path: f, start: +s, end: +s + lines.length - 1, lines, cut: 0, gh: a.href, claims: [], sha: "", ...(h ? { hl: +h } : {}) };
}));

/** Loads the source behind every citation chip under the node, each time `answer` changes, so the popover can show it. */
export const FillEvidence = Mount.make("FillEvidence", { args: { answer: Schema.String } }, (node: HTMLElement, _args, changes) =>
  Stream.runForEach(changes, () => Effect.promise(() => fill(node))).pipe(Effect.as(Component.noop)));
