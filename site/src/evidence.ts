import type { Cited } from "../../lib/facts.ts";

export type { Cited };

export const evidence: Record<string, Cited> = {};

export const readIsland = <A>(el: Element | null): A | undefined => (el?.textContent ? JSON.parse(el.textContent) : undefined);

const sources = new Map<string, Promise<string | null>>();
const source = (f: string) => {
  if (!sources.has(f)) sources.set(f, fetch(`data/src/${f.split("/").map(encodeURIComponent).join("/")}.txt`).then((r) => (r.ok ? r.text() : null), () => null));
  return sources.get(f)!;
};

/** The chip's entry in `evidence`, fetching the analysed source for an Explore chip (`data-f`) the first time it is asked for. */
export const citedBy = async (a: HTMLElement | SVGElement): Promise<Cited | undefined> => {
  const { k = "", f, s = "1", t = "1", h } = a.dataset;
  if (evidence[k] || !f) return evidence[k];
  const text = await source(f);
  if (text == null) return undefined;
  const lines = text.split("\n").slice(+s - 1, +t);
  return (evidence[k] ??= { path: f, start: +s, end: +s + lines.length - 1, lines, cut: 0, gh: a.getAttribute("href") ?? "#", claims: [], sha: "", ...(h ? { hl: +h } : {}) });
};
