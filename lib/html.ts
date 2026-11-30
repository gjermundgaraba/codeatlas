import { esc, type CitedMap } from "./util.ts";
import type { DiagramSpec } from "./facts.ts";
import { chipLabel } from "./answer-view.ts";

export const island = (data: unknown, id?: string) => `<script type="application/json"${id ? ` id="${id}"` : ""}>${JSON.stringify(data).replace(/</g, "\\u003c")}</script>`;

export const chip = (k: string, href: string, file: string, start: number, end = start) => `<a class="cite" tabindex="0" href="${esc(href)}" data-k="${esc(k)}">${esc(chipLabel(file, start, end))}</a>`;

export type Cite = (ev: CitedMap, evidence: { path: string; start: number; end: number; sha256?: string | undefined }, claimText: string) => string;

export const commitChip = (href: string, sha: string) => `<a class="commit" href="${esc(href)}" target="_blank" rel="noopener">${esc(sha.slice(0, 8))}</a>`;

export const figure = (d: DiagramSpec, captionHtml: string) =>
  `<figure class="diagram"><p class="dg-title">${esc(d.title ?? "")}</p>${island(d)}<figcaption class="ui-caption">${captionHtml}</figcaption></figure>`;

export interface Bar { label: string; value: number; ctx?: boolean }
export function bars(items: Bar[], { mono = true, fmt = (v: number, _i?: Bar) => String(v) } = {}) {
  if (!items.length) return `<p class="ui-muted">No data.</p>`;
  const max = Math.max(...items.map((i) => i.value), 1);
  return `<div class="chart-bars">${items.map((i) => `<span class="lab" title="${esc(i.label)}" style="${mono ? "" : "font-family:var(--font-sans);font-size:12px"}">${esc(i.label)}</span><span class="bar${i.ctx ? " ctx" : ""}" style="width:${(100 * i.value) / max}%"></span><span class="val">${esc(fmt(i.value, i))}</span>`).join("")}</div>`;
}
