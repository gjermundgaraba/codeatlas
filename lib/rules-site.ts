import { esc, type CitedMap } from "./util.ts";
import type { EvidenceRow, RuleResult, RulesResult, Violation } from "./rules.ts";

const STATUS_BADGE: Record<string, string> = { holds: "confirmed", "holds with exceptions": "partial", violated: "wrong", invalid: "unsupported" };

export function invariantsPage(result: RulesResult, { render, cite }: { render: (md: string) => { html: string; ev: CitedMap }; cite: (ev: CitedMap, m: (string | null | undefined)[]) => string }) {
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
  const chip = (e: EvidenceRow) => cite(ev, [null, e.file, String(e.line), String(e.line)]);
  const evList = (v: Violation) => v.evidence.map((e) => `${chip(e)} <span class="ui-muted">${esc(e.what)}</span>`).join("<br>");
  const inline = (t: string) => esc(t).replace(/`([^`]+)`/g, "<code>$1</code>");
  const item = (v: Violation) => `<li>${v.cycle ? v.cycle.map((x) => `<code>${esc(x)}</code>`).join(" → ") : `<code>${esc(v.from)}</code> → <code>${esc(v.to)}</code>`}${v.cycle ? ` <span class="ui-muted">(cycle group of ${v.members!.length}: ${esc(v.members!.join(", "))})</span>` : v.count > 1 ? ` <span class="ui-muted">(${v.count} edges)</span>` : ""}<div>${evList(v)}</div></li>`;
  const items = (xs: Violation[]) => `<ul>${xs.slice(0, 60).map(item).join("")}${xs.length > 60 ? `<li>… ${xs.length - 60} more in build/rules.json</li>` : ""}</ul>`;
  const list = (title: string, xs: Violation[]) => {
    if (!xs.length) return "";
    if (!xs[0].reason) return `<h4>${title} (${xs.length})</h4>${items(xs)}`;
    const byReason = new Map<string, Violation[]>();
    for (const x of xs) (byReason.get(x.reason!) ?? byReason.set(x.reason!, []).get(x.reason!)!).push(x);
    return `<h4>${title} (${xs.length})</h4>${[...byReason].map(([r, g]) => `<p><em>Allowed because:</em> ${inline(r)}</p>${items(g)}`).join("")}`;
  };
  const panel = (r: RuleResult) => `<div class="rule-panel"><pre style="white-space:pre-wrap"><code>${esc(r.block.trim())}</code></pre>
<p class="ui-caption">${r.status === "invalid" ? "Not evaluated." : `${r.checked} ${r.type === "acyclic" ? "edges inside the scope" : "edges examined"} (${esc(r.edgesLabel ?? "")}); ${r.violations.length} violations, ${r.exceptions.length} known exceptions.`}</p>
${r.errors.length ? `<ul>${r.errors.map((e) => `<li class="marker">${esc(e)}</li>`).join("")}</ul>` : ""}${list("Violations", r.violations)}${list("Known exceptions", r.exceptions)}${r.unusedExceptions.length ? `<p class="marker">Stale exceptions: ${r.unusedExceptions.map((x) => esc(`${x.from} -> ${x.to}`)).join(", ")}</p>` : ""}</div>`;
  const s = result.summary;
  const summary = `<div class="stats"><div class="stat"><div class="v">${s.rules}</div><div class="l">rules</div></div><div class="stat"><div class="v">${s.holds}</div><div class="l">hold</div></div><div class="stat"><div class="v">${s.excepted}</div><div class="l">hold with ${s.exceptions} known exceptions</div></div><div class="stat"><div class="v">${s.violated}</div><div class="l">violated</div></div>${s.invalid ? `<div class="stat"><div class="v">${s.invalid}</div><div class="l">invalid</div></div>` : ""}</div>
<p class="ui-caption">Checked by <code>atlas check</code> at <code>${esc(result.head.slice(0, 8))}</code> against ${result.facts.edges} dependency facts: file imports, ${result.facts.declarations ? "declaration references" : "no declaration graph"}${result.facts.units ? ", Effect units" : ""}. A violation fails the check unless the rule lists it as a known exception.</p>
<table><thead><tr><th>Rule</th><th>Statement</th><th>Status</th></tr></thead><tbody>${result.rules.map((r) => `<tr><td style="white-space:nowrap"><a href="#rule-${esc(r.id)}"><code>${esc(r.id)}</code></a></td><td>${inline(r.statement)}</td><td>${badge(r)}</td></tr>`).join("")}</tbody></table>`;
  const body = html.replace("<!--rules-summary-->", summary).replace(/<!--rule:([^>]+)-->/g, (_, id: string) => (byId.has(id) ? panel(byId.get(id)!) : ""));
  return { body: `<article class="prose">${body}</article>`, ev };
}
