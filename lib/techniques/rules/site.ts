import { esc, pluralWord } from "../../core/text.ts";
import type { CitedMap } from "../../core/labels.ts";
import { code, withCode, type CiteChip } from "../../core/html.ts";
import type { EvidenceRow } from "../../facts/schema.ts";
import * as Effect from "effect/Effect";
import { plural } from "../../core/text.ts";
import { type RuleResult, type RulesResult, type Violation, describeRules, ruleCounts } from "./rules.ts";
import type { SitePart } from "../technique.ts";

const STATUS_BADGE: Record<string, string> = { holds: "confirmed", "holds with exceptions": "exceptions", violated: "wrong", invalid: "invalid" };

function invariantsPage(result: RulesResult, { render, cite }: { render: (md: string) => { html: string; ev: CitedMap }; cite: CiteChip }) {
  const byId = new Map(result.rules.map((r) => [r.id, r]));
  const badge = (r: RuleResult) => `<span class="badge ${STATUS_BADGE[r.status!]}">${esc(r.status)}</span>`;
  let fence: string | null = null, pending: string | null = null;
  const out: string[] = [];
  if (!/^#\s/m.test(result.source.split(/^##\s/m)[0])) out.push("# Invariants", "");
  for (const line of result.source.split("\n")) {
    if (fence) {
      const end = /^\s*```\s*$/.test(line);
      if (fence !== "rule") out.push(line);
      if (end) fence = null;
      continue;
    }
    const f = line.match(/^\s*```\s*(\S*)/);
    if (f) { fence = f[1] === "rule" ? "rule" : "code"; if (fence === "code") out.push(line); continue; }
    const h = line.match(/^##\s+(.+?)\s*$/);
    if (h) {
      out.push("", pending ?? "<!--rules-summary-->", "");
      pending = `<!--rule:${h[1]}-->`;
      const r = byId.get(h[1]);
      out.push(`<h2 id="rule-${esc(h[1])}">${esc(h[1])} ${r ? badge(r) : ""}</h2>`, "");
      continue;
    }
    out.push(line);
  }
  out.push("", pending ?? "<!--rules-summary-->", "");
  const { html, ev } = render(out.join("\n"));
  const chip = (e: EvidenceRow) => cite(ev, { path: e.file, start: e.line, end: e.line }, "");
  const evList = (v: Violation) => v.evidence.map((e) => `${chip(e)} <span class="ui-muted">${esc(e.what)}</span>`).join("<br>");
  const item = (v: Violation) => `<li>${v.cycle ? v.cycle.map(code).join(" → ") : `${code(v.from)} → ${code(v.to)}`}${v.cycle ? ` <span class="ui-muted">(a group of ${v.members!.length} joined by ${v.count} edges: ${esc(v.members!.join(", "))})</span>` : v.count > 1 ? ` <span class="ui-muted">(${v.count} edges)</span>` : ""}<div>${evList(v)}</div></li>`;
  const items = (xs: Violation[]) => `<ul>${xs.slice(0, 60).map(item).join("")}${xs.length > 60 ? `<li>… ${xs.length - 60} more in build/rules.json</li>` : ""}</ul>`;
  const panel = (r: RuleResult) => {
    return `<div class="rule-panel"><pre style="white-space:pre-wrap"><code>${esc(r.block.trim())}</code></pre>
<p class="ui-caption">${r.status === "invalid" ? "Not evaluated." : `${r.checked} ${r.type === "acyclic" ? "edges inside the scope" : "edges examined"} (${esc(r.edgesLabel ?? "")})${r.skippedTests ? `, ${r.skippedTests} from test files skipped` : ""}; ${r.violations.length} violations, ${r.exceptions.length} known exceptions.`}</p>
${r.errors.length ? `<ul>${r.errors.map((e) => `<li class="marker">${esc(e)}</li>`).join("")}</ul>` : ""}${r.violations.length ? `<h4>Violations (${r.violations.length})</h4>${items(r.violations)}` : ""}${r.exceptions.length ? `<h4>Known exceptions (${r.exceptions.length})</h4>${r.exceptions.map((x) => `<p>${code(x.from)} → ${code(x.to)}, <em>allowed because:</em> ${withCode(x.reason)}</p>${items(x.excused)}`).join("")}` : ""}${r.staleExceptions.length ? `<p class="marker">Stale exceptions: ${r.staleExceptions.map((x) => esc(`${x.from} -> ${x.to}`)).join(", ")}</p>` : ""}</div>`;
  };
  const s = result.summary;
  const tile = ([n, label]: [number, string]) => `<div class="stat"><div class="v">${n}</div><div class="l">${esc(label)}</div></div>`;
  const summary = `<div class="stats">${[[s.rules, pluralWord(s.rules, "rule")] as [number, string], ...ruleCounts(s)].map(tile).join("")}</div>
<p class="ui-caption">Checked by <code>atlas check</code> at <code>${esc(result.head.slice(0, 8))}</code> against ${result.facts.edges} dependency facts: file imports, ${result.facts.declarations ? "declaration references" : "no declaration graph"}${result.facts.units ? ", Effect units" : ""}. A violation fails the check unless the rule lists it as a known exception.</p>
<table><thead><tr><th>Rule</th><th>Statement</th><th>Status</th></tr></thead><tbody>${result.rules.map((r) => `<tr><td style="white-space:nowrap"><a href="#rule-${esc(r.id)}"><code>${esc(r.id)}</code></a></td><td>${withCode(r.statement)}</td><td>${badge(r)}</td></tr>`).join("")}</tbody></table>`;
  const body = html.replace("<!--rules-summary-->", summary).replace(/<!--rule:([^>]+)-->/g, (_, id: string) => (byId.has(id) ? panel(byId.get(id)!) : ""));
  return { body: `<article class="prose">${body}</article>`, ev };
}

export const rulesSite = (rules: RulesResult | null) => Effect.succeed<SitePart>(!rules ? {} : {
  groups: { Architecture: 4 },
  nav: [{ group: "Architecture", href: "invariants.html", title: "Invariants", order: 30 }],
  cards: [{ order: 50, href: "invariants.html", title: "Invariants", sub: `${plural(rules.summary.rules, "architecture rule")}: ${describeRules(rules.summary)}` }],
  claimHref: { rules: (c) => `${c.page}.html` },
  render: (r) => {
    const { body, ev } = invariantsPage(rules, { render: (md) => r.renderMarkdown(md, "invariants.html", "invariants"), cite: r.cite });
    return [["invariants.html", r.shell("invariants.html", "Invariants", body, ev)]];
  },
});
