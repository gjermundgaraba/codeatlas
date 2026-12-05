import * as Effect from "effect/Effect";
import type { SitePart } from "../technique.ts";
import { CITE_RE, citedRange } from "../../claims/citations.ts";
import { esc } from "../../core/text.ts";
import type { CitedMap } from "../../core/labels.ts";
import { code, island, type CiteChip } from "../../core/html.ts";
import { describeUnchecked, uncheckedReason, type Reflexion, type ReflexionRow } from "./reflexion.ts";
import { REFLEXION_CLASSES, REFLEXION_CLASS_LABELS, REFLEXION_LEVELS, type ReflexionLevel, type ReflexionLevelId } from "./schema.ts";
import type { EdgeKind } from "../../facts/schema.ts";
import { EDGES } from "../../facts/edges.ts";

const EVIDENCE_SHOWN = 40;
const HEADINGS: Record<ReflexionLevelId, string> = { container: "Containers", component: "Components", unit: "Units" };

function reflexionPage(r: Reflexion, cite: CiteChip) {
  const ev: CitedMap = {};
  const short = (id: string) => id.replace(/^system\./, "");
  const evidenceItem = (i: ReflexionRow["items"][number]) => `<li>${cite(ev, { path: i.file, start: i.line, end: i.line }, i.detail)} ${esc(i.detail)}${/^(import|ref)/.test(i.kind) || i.targetLine ? ` <span class="ui-muted">→ ${esc(i.to.split("#")[0])}${i.targetLine ? `:${i.targetLine}` : ""}</span>` : ""}</li>`;
  const rowHtml = (row: ReflexionRow, n: number) => {
    const kinds = Object.entries(row.byKind).map(([k, v]) => `${EDGES[k as EdgeKind]}\u00a0×${v}`).join(", ");
    const decl = `${row.why ? `<div><b>drift</b>: ${esc(row.why)}</div>` : ""}${row.declared.length
      ? row.declared.map((d) => `<div>'${esc(d.title)}' <span class="ui-muted">${esc(d.evidence.replace(CITE_RE, "").replace(/\s+/g, " ").trim())}</span> ${[...d.evidence.matchAll(CITE_RE)].flatMap((m) => (m[1] ? [cite(ev, citedRange(m), d.title)] : [])).join(" ")}</div>`).join("")
      : row.via.length ? `<div class="ui-muted">allowed by ${row.via.map((d) => code(d.declaredAs)).join(", ")}</div>`
      : row.class === "undocumented" ? `<span class="ui-muted">undocumented: no guidance states it</span>` : row.why ? "" : `<span class="ui-muted">not judged</span>`}${row.judgedBy.map((d) => `<div class="ui-muted">listed as ${code(`${d.from} -> ${d.to}`)}</div>`).join("")}`;
    const evid = row.total
      ? `<details><summary>${row.total} ${row.total === 1 ? "dependency" : "dependencies"} from ${row.files} ${row.files === 1 ? "file" : "files"}${row.weak ? ' <span class="rx-weak">weak</span>' : row.typeOnly ? ' <span class="rx-weak">types only</span>' : ""}<div class="ui-caption">${esc(kinds)}</div></summary><ul class="rx-ev">${row.items.slice(0, EVIDENCE_SHOWN).map(evidenceItem).join("")}</ul>${row.total > EVIDENCE_SHOWN ? `<p class="ui-caption">${row.total - EVIDENCE_SHOWN} more: ${code(`atlas reflexion --level ${row.level} --evidence ${row.total}`)}</p>` : ""}</details>`
      : `<span class="ui-muted">no dependency in the code</span>`;
    return `<tr id="rx-${row.level}-${n}" data-level="${row.level}" data-class="${row.class}" data-weak="${row.weak ? 1 : 0}"><td><span class="rx-class ${row.class}">${row.class}</span></td><td>${code(short(row.from))} → ${code(short(row.to))}<div class="ui-caption">${esc(row.fromTitle)} → ${esc(row.toTitle)}</div></td><td>${decl}</td><td>${evid}</td></tr>`;
  };
  const byRule = Map.groupBy(REFLEXION_LEVELS.flatMap((level) => r.levels[level].flatMap((x, n) => (x.class === "drift" ? [{ level, x, n }] : []))), ({ x }) => x.why ?? "");
  const drift = byRule.size ? `<section class="rx-drift"><h2 id="rx-drift">Drift: the code breaks a stated design</h2><ul>${[...byRule].map(([why, rows]) => `<li>${esc(why)}<div class="ui-caption">${rows.map(({ level, x, n }) => `<a href="#rx-${level}-${n}">${level} ${code(short(x.from))} → ${code(short(x.to))}</a>`).join(", ")}</div></li>`).join("")}</ul></section>` : "";
  const data: Record<string, ReflexionLevel> = {};
  const sections = REFLEXION_LEVELS.filter((level) => r.levels[level].length).map((level) => {
    const rows = r.levels[level];
    const nodes = [...new Set(rows.flatMap((x) => [x.from, x.to]))].map((id) => ({ id, label: short(id), title: rows.find((x) => x.from === id)?.fromTitle ?? rows.find((x) => x.to === id)?.toTitle ?? id }));
    data[level] = { nodes, arrows: rows.map((x, n) => ({ from: x.from, to: x.to, cls: x.class, total: x.total, weak: x.weak, row: `rx-${level}-${n}` })) };
    const c = r.counts[level];
    return `<h2>${HEADINGS[level]}</h2><p class="ui-muted">${REFLEXION_CLASSES.map((k) => `${c[k]} ${REFLEXION_CLASS_LABELS[k]}`).join(", ")}${c.weakDivergence ? `; ${c.weakDivergence} of the unjudged divergences are weak (only type-only evidence from one file pair)` : ""}.</p>
<div class="rx-view" data-level="${level}"></div>
<table class="rx-table" id="rx-table-${level}"><thead><tr><th>Class</th><th>Arrow</th><th>Declared</th><th>Evidence</th></tr></thead><tbody>${rows.map(rowHtml).join("")}</tbody></table>`;
  });
  const body = `<link rel="stylesheet" href="assets/reflexion.css"><article class="prose" style="max-width:none"><h1>Reflexion: declared vs actual dependencies</h1>
<p style="max-width:76ch">The declared architecture is the hand-owned relations in <code>content/model/*.c4</code>; the generated relations are what the code has, so they are not declarations. Files map to containers and components by the <code>model</code> rules in <code>atlas.json</code>. Each arrow is a <b class="rx-c convergence">convergence</b> (declared and in the code) or an <b class="rx-c absence">absence</b> (declared, not in the code), or is in the code and not declared (a divergence). Each absence and divergence is judged: <b class="rx-c drift">drift</b> when the code breaks a design the repository's guidance states, by having a dependency it forbids or lacking one it states (drawn dashed), <b class="rx-c undocumented">undocumented</b> for a divergence no guidance states or forbids, and <b class="rx-c absence">unjudged absence</b> or <b class="rx-c divergence">unjudged divergence</b> until someone judges it. Evidence is file imports, declaration references and, for Effect code, services: code that needs a service depends on the layer that provides it. A relation declared between parents allows the arrows below it. Open any row for the lines behind it; <code>atlas reflexion</code> prints the same.</p>
<div class="stats"><div class="stat"><div class="v">${r.declared}</div><div class="l">declared relations checked</div></div><div class="stat"><div class="v">${r.allowing}</div><div class="l">declared, allowing the pairs below</div></div><div class="stat"><div class="v">${r.unchecked.length}</div><div class="l">declared, not checkable</div></div>${REFLEXION_CLASSES.map((k) => `<div class="stat"><div class="v rx-c ${k}">${r.counts.component[k]}</div><div class="l">component ${REFLEXION_CLASS_LABELS[k]}</div></div>`).join("")}<div class="stat"><div class="v">${r.counts.component.weakDivergence}</div><div class="l">component weak divergences</div></div></div>
${drift}
${r.unchecked.length ? `<p class="ui-muted"><a href="#rx-unchecked">Not checkable</a>: ${esc(describeUnchecked(r))}.</p>` : ""}
<div data-mount="rx-filter"></div>
${sections.join("")}
${r.unchecked.length ? `<h2 id="rx-unchecked">Declared but not checkable</h2><p class="ui-muted" style="max-width:76ch">The code's dependencies can't show these relations. Where the target is neither mapped to code nor bound, bind it in <code>atlas.json</code> under <code>reflexion.bind</code> to check it.</p><ul>${r.unchecked.map((u) => `<li>${code(u.declaredAs)} '${esc(u.title)}'<div class="ui-caption">${esc(uncheckedReason(u))}</div></li>`).join("")}</ul>` : ""}
<p class="ui-caption">A weak divergence (only type-only evidence from one file pair) counts as present. atlas check fails on every other divergence and every absence until it is judged: <code>atlas.json</code> lists drift in <code>reflexion.drift</code>, and divergences no guidance states in <code>reflexion.undocumented</code>.</p></article>
${island(data, "rx-data")}`;
  return { body, ev };
}

export const reflexionSite = (r: Reflexion | null) => Effect.succeed<SitePart>(!r ? {} : {
  nav: [{ group: "Architecture", href: "reflexion.html", title: "Declared vs actual", order: 15 }],
  cards: [{ order: 60, href: "reflexion.html", title: "Declared vs actual", sub: "The architecture model checked against the dependencies in the code" }],
  render: (s) => { const { body, ev } = reflexionPage(r, s.cite); return [["reflexion.html", s.shell("reflexion.html", "Reflexion", body, ev)]]; },
});
