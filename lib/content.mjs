// Content conventions. Everything an agent writes lives under <atlas>/content and is plain text:
//
//   content/pages/<slug>.md         Markdown with a small frontmatter block (see parsePage). Subfolders
//                                   become slug prefixes: pages/wiki/billing.md -> slug "wiki/billing".
//   content/walkthroughs/<id>.json  One flow trace (schema in templates/walkthrough.example.json).
//   content/model/*.c4              LikeC4 model; components.generated.c4 is written by `atlas analyze`.
//   content/audits/<name>.jsonl     Verifier verdicts: {id, key, verdict, note, fixed?}.
//   content/views/<name>.html       Free-form visual (chart, diagram, mockup); embedded with ![](view:name).
//   content/agent-files/**          Drafted agent context files (AGENTS.md, nested files, skills) mirroring
//                                   their target paths; the site diffs them against the target repo.
//   content/evals/<name>.json       Eval tables: {title, columns, rows, notes}.
import fs from "node:fs";
import path from "node:path";
import { CITE_RE } from "./util.mjs";

const KINDS = ["overview", "guide", "wiki", "flow", "decision", "eval", "agents", "note"];

export function parsePage(atlas, file) {
  const rel = path.relative(atlas.content("pages"), file).replace(/\\/g, "/");
  const slug = rel.replace(/\.md$/, "");
  const raw = fs.readFileSync(file, "utf8");
  const meta = {};
  let body = raw, bodyOffset = 0;
  const fm = raw.match(/^---\n([\s\S]*?)\n---\n/);
  if (fm) {
    for (const line of fm[1].split("\n")) {
      const m = line.match(/^([A-Za-z][\w-]*):\s*(.*)$/);
      if (!m) continue;
      let v = m[2].trim();
      if (/^\[.*\]$/.test(v)) v = v.slice(1, -1).split(",").map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
      else if (/^(true|false)$/.test(v)) v = v === "true";
      else if (/^-?\d+(\.\d+)?$/.test(v)) v = +v;
      else v = v.replace(/^["']|["']$/g, "");
      meta[m[1]] = v;
    }
    body = raw.slice(fm[0].length);
    bodyOffset = fm[0].split("\n").length - 1;
  }
  const h1 = body.match(/^#\s+(.+)$/m)?.[1];
  const kind = KINDS.includes(meta.kind) ? meta.kind : slug.startsWith("wiki/") ? "wiki" : "guide";
  return { file, slug, meta, body, bodyOffset, kind, title: meta.title ?? h1 ?? slug, group: meta.group ?? defaultGroup(kind), order: meta.order ?? 100 };
}

/** Splits one Markdown line into claims: each claim is the text before a run of citations that are
 *  separated only by spaces, commas, semicolons or parentheses. Shared by `atlas check` and the site,
 *  so the claim ids (<slug>#<n>) the verifier audits are the ones the site badges. */
export function citationGroups(line) {
  const groups = [];
  let cur = null, last = 0;
  for (const m of line.matchAll(CITE_RE)) {
    if (cur && !/^[\s,;)(]*$/.test(line.slice(cur.end, m.index))) { groups.push(cur); last = cur.end; cur = null; }
    if (!cur) cur = { textStart: last, index: m.index, end: 0, items: [] };
    cur.items.push(m);
    cur.end = m.index + m[0].length;
  }
  if (cur) groups.push(cur);
  return groups.map((g) => ({ ...g, claim: line.slice(g.textStart, g.index).replace(CITE_RE, "").replace(/^[\s|*\->#\d.]+/, "").replace(/\s+/g, " ").trim() }));
}

function defaultGroup(kind) {
  return { overview: "Start", guide: "Guide", wiki: "Wiki", flow: "Flows", decision: "Decisions", eval: "Evaluation", agents: "For agents", note: "Notes" }[kind];
}
