// The site's reflexion page: build/reflexion.json (written by `atlas check`) as an arrow view colored by
// class and a table with the file:line evidence behind every present arrow. See lib/reflexion.ts.
import path from "node:path";
import { esc, readJSON, type Atlas, type CitedMap } from "./util.ts";
import type { Reflexion, ReflexionRow } from "./reflexion.ts";

const EVIDENCE_SHOWN = 40;
const KIND_LABEL: Record<string, string> = { import: "import", "type-import": "type import", ref: "reference", "type-ref": "type reference", service: "Effect service", "external-import": "package import", "external-service": "external service" };

type Shell = (rel: string, current: string, title: string, body: string, ev?: CitedMap) => string;
export function reflexionPage(atlas: Atlas, { shell, write, evidencePayload }: { shell: Shell; write: (rel: string, html: string) => void; evidencePayload: (ev: CitedMap, p: string, a: number, b: number, claim: string) => string }) {
  const r: Reflexion | null = readJSON(atlas.build("reflexion.json"), null);
  if (!r) return false;
  const ev: Record<string, any> = {};
  const short = (id: string) => id.replace(/^system\./, "");
  const chip = (i: ReflexionRow["items"][number]) => {
    const k = evidencePayload(ev, i.file, i.line, i.line, esc(i.detail));
    return `<li><a class="cite" tabindex="0" href="${esc(ev[k].gh)}" data-k="${esc(k)}">${esc(path.posix.basename(i.file))}#L${i.line}</a> <span class="rx-kind">${esc(KIND_LABEL[i.kind] ?? i.kind)}</span> ${esc(i.detail)}${i.target ? ` <span class="ui-muted">→ ${esc(i.target)}${i.targetLine ? `:${i.targetLine}` : ""}</span>` : ""}</li>`;
  };
  const rowHtml = (row: ReflexionRow, n: number) => {
    const kinds = Object.entries(row.byKind).map(([k, v]) => `${v} ${KIND_LABEL[k] ?? k}${v > 1 && !k.endsWith("s") ? "s" : ""}`).join(", ");
    const decl = row.declared.length
      ? row.declared.map((d) => `<div>'${esc(d.title)}' <span class="ui-muted">(${esc(d.source)}: ${esc(d.evidence)})</span></div>`).join("")
      : row.via.length ? `<div class="ui-muted">allowed by ${row.via.map((d) => `<code>${esc(short(d.from))} → ${esc(short(d.to))}</code>`).join(", ")}</div>` : `<span class="ui-muted">not declared</span>`;
    const evid = row.total
      ? `<details><summary>${row.total} ${row.total === 1 ? "dependency" : "dependencies"} from ${row.files} ${row.files === 1 ? "file" : "files"}${row.weak ? ' <span class="rx-weak">weak</span>' : row.typeOnly ? ' <span class="rx-weak">types only</span>' : ""}<div class="ui-caption">${esc(kinds)}</div></summary><ul class="rx-ev">${row.items.slice(0, EVIDENCE_SHOWN).map(chip).join("")}</ul>${row.total > EVIDENCE_SHOWN ? `<p class="ui-caption">${row.total - EVIDENCE_SHOWN} more: <code>atlas reflexion --level ${row.level} --evidence ${row.total}</code></p>` : ""}</details>`
      : `<span class="ui-muted">no dependency in the code</span>`;
    return `<tr id="rx-${row.level}-${n}" data-level="${row.level}" data-class="${row.class}" data-weak="${row.weak && row.total ? 1 : 0}"><td><span class="rx-class ${row.class}">${row.class}</span></td><td><code>${esc(short(row.from))}</code> → <code>${esc(short(row.to))}</code><div class="ui-caption">${esc(row.fromTitle)} → ${esc(row.toTitle)}</div></td><td>${decl}</td><td>${evid}</td></tr>`;
  };
  const data: Record<string, unknown> = {};
  const sections = ["container", "component"].map((level) => {
    const rows = r.levels[level]!;
    const nodes = [...new Set(rows.flatMap((x) => [x.from, x.to]))].map((id) => ({ id, label: short(id), title: rows.find((x) => x.from === id)?.fromTitle ?? rows.find((x) => x.to === id)?.toTitle ?? id }));
    data[level] = { nodes, arrows: rows.map((x, n) => ({ from: x.from, to: x.to, cls: x.class, total: x.total, weak: !!(x.weak && x.total), row: `rx-${level}-${n}` })) };
    const c = r.counts[level]!;
    return `<h2>${level === "container" ? "Containers" : "Components"}</h2><p class="ui-muted">${c.convergence} convergences, ${c.divergence} divergences, ${c.absence} absences${c.weak ? `; ${c.weak} weak (only type-only evidence from one file pair)` : ""}.</p>
<div class="rx-view" data-level="${level}"><svg role="img" aria-label="Reflexion arrows between ${level}s"></svg></div>
<table class="rx-table" id="rx-table-${level}"><thead><tr><th>Class</th><th>Arrow</th><th>Declared</th><th>Evidence</th></tr></thead><tbody>${rows.map(rowHtml).join("")}</tbody></table>`;
  });
  const body = `<link rel="stylesheet" href="assets/reflexion.css"><article class="prose" style="max-width:none"><h1>Reflexion: declared vs actual dependencies</h1>
<p style="max-width:76ch">The declared architecture is the hand-owned relations in <code>content/model/*.c4</code>; the generated relations are what the code has, so they are not declarations. Files map to containers and components by the <code>model</code> rules in <code>atlas.json</code>. Each arrow is a <b class="rx-c convergence">convergence</b> (declared and in the code), a <b class="rx-c divergence">divergence</b> (in the code, not declared) or an <b class="rx-c absence">absence</b> (declared, not in the code). Evidence is file imports, declaration references and, for Effect code, services: code that yields a service depends on the layer that provides it. A relation declared between parents allows the arrows below it. Open any row for the lines behind it; <code>atlas reflexion</code> prints the same.</p>
<div class="stats"><div class="stat"><div class="v">${r.declared}</div><div class="l">declared relations checked</div></div><div class="stat"><div class="v">${r.unchecked.length}</div><div class="l">declared, not checkable</div></div>${["convergence", "divergence", "absence"].map((k) => `<div class="stat"><div class="v rx-c ${k}">${r.counts.component![k]}</div><div class="l">component ${k}s</div></div>`).join("")}</div>
<div class="filter rx-controls"><label><input type="checkbox" data-cls="convergence" checked> convergences</label><label><input type="checkbox" data-cls="divergence" checked> divergences</label><label><input type="checkbox" data-cls="absence" checked> absences</label><label><input type="checkbox" data-weak checked> weak arrows</label><input type="search" placeholder="Filter arrows" data-rx-filter aria-label="Filter arrows"></div>
${sections.join("")}
${r.unchecked.length ? `<h2>Declared but not checkable</h2><p class="ui-muted" style="max-width:76ch">One end is neither mapped to code nor bound to an external package or service. Bind it in <code>atlas.json</code> under <code>reflexion.bind</code> to check it.</p><ul>${r.unchecked.map((u) => `<li><code>${esc(short(u.from))} → ${esc(short(u.to))}</code> '${esc(u.title)}'</li>`).join("")}</ul>` : ""}
<p class="ui-caption">Weak edges ${r.weakRule === "allow" ? "count as present, and weak divergences do not warn" : "warn like any other divergence"}. ${r.strict.length ? `atlas check fails on: ${r.strict.join(", ")}.` : "atlas check reports divergences and absences as warnings."}</p></article>
<script type="application/json" id="rx-data">${JSON.stringify(data).replace(/</g, "\\u003c")}</script><script src="assets/reflexion.js" defer></script>`;
  write("reflexion.html", shell("reflexion.html", "reflexion.html", "Reflexion", body, ev));
  return true;
}
