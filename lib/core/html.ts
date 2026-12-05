import { Marked } from "marked";
import { esc } from "./text.ts";
import { type CitedMap, chipLabel, nameParts } from "./labels.ts";

export const island = (data: unknown, id?: string) => `<script type="application/json"${id ? ` id="${id}"` : ""}>${JSON.stringify(data).replace(/</g, "\\u003c")}</script>`;

export const chip = (k: string, href: string, file: string, start: number, end = start) => `<a class="cite" tabindex="0" href="${esc(href)}" data-k="${esc(k)}">${esc(chipLabel(file, start, end))}</a>`;

export type CiteChip = (ev: CitedMap, evidence: { path: string; start: number; end: number; sha256?: string | undefined }, claimText: string) => string;

/** Inline code whose name parts never break inside but wrap between each other; site.css sets the code `normal` and each part `nowrap`, since `<wbr>` alone does not wrap under `nowrap` in Firefox. */
export const code = (text: string) => `<code>${nameParts(text).map((part) => `<span>${esc(part)}</span>`).join("<wbr>")}</code>`;

export const withCode = (text: string) => text.split(/`([^`]+)`/).map((part, i) => (i % 2 ? code(part) : esc(part))).join("");

export const commitChip = (href: string, sha: string) => `<a class="commit" href="${esc(href)}" target="_blank" rel="noopener">${esc(sha.slice(0, 8))}</a>`;

export const figure = (svg: string, captionHtml: string, title?: string) =>
  `<figure class="diagram">${title ? `<p class="dg-heading">${withCode(title)}</p>` : ""}<div class="dg-pan" data-mount="pan"></div><div class="dg-scroll">${svg}</div><figcaption class="ui-caption">${captionHtml}</figcaption></figure>`;

export interface Bar { label: string; value: number; ctx?: boolean }
export function bars(items: Bar[], fmt: (v: number) => string) {
  if (!items.length) return `<p class="ui-muted">No data.</p>`;
  const max = Math.max(...items.map((i) => i.value), 1);
  return `<div class="chart-bars">${items.map((i) => `<span class="lab">${code(i.label)}</span><span class="bar${i.ctx ? " ctx" : ""}" style="width:${(100 * i.value) / max}%"></span><span class="val">${esc(fmt(i.value))}</span>`).join("")}</div>`;
}

export const marked = new Marked({ renderer: { codespan: ({ text }) => code(text) } });

export const diagramFigure = (title: string, svg: string, caption: string, more = "") =>
  figure(svg, `${withCode(caption.replace(/([^.])$/, "$1."))}${caption ? " " : ""}Select an arrow or box for the code behind it.${more}`, title);
