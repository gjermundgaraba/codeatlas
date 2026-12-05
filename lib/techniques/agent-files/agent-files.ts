import path from "node:path";
import * as Effect from "effect/Effect";
import { diffLines } from "diff";
import { listFiles, readText, type Atlas } from "../../core/io.ts";
import { esc } from "../../core/text.ts";
import { code } from "../../core/html.ts";
import type { CheckContext, SiteLoad, SitePart, SiteRender } from "../technique.ts";

const dir = (atlas: Atlas) => atlas.content("agent-files");
const loadDrafts = (atlas: Atlas) =>
  Effect.flatMap(listFiles(dir(atlas)), (files) => Effect.forEach(files, (f) => Effect.map(readText(f), (text) => [path.relative(dir(atlas), f).replace(/\\/g, "/"), text] as const)));

export const checkAgentFiles = (ctx: CheckContext) => Effect.gen(function* () {
  const drafts = new Set((yield* listFiles(dir(ctx.atlas))).map((f) => path.relative(dir(ctx.atlas), f)));
  for (const e of ctx.embeds("agentfile")) if (!drafts.has(e.arg)) ctx.problem(e.file, `${e.at}: agentfile:${e.arg} has no content/agent-files/${e.arg}`, true);
});

export const agentFilesSite = ({ atlas }: SiteLoad) => Effect.gen(function* () {
  const drafts = new Map(yield* loadDrafts(atlas));
  const files = [...drafts.keys()];
  const agentDiff = (r: SiteRender, rel: string) => {
    const draft = drafts.get(rel);
    if (draft == null) return `<p class="marker">missing agent file ${esc(rel)}</p>`;
    const orig = r.lines(rel)?.join("\n");
    if (orig == null) return `<div class="diff"><table><thead><tr><td colspan="2">${esc(rel)} — new file, ${draft.split("\n").length} lines, ${(Buffer.byteLength(draft) / 1024).toFixed(1)} KB</td></tr></thead><tbody>${draft.split("\n").map((l, i) => `<tr class="add"><td class="n">${i + 1}</td><td class="r">${esc(l)}</td></tr>`).join("")}</tbody></table></div>`;
    let ln = 0, rn = 0;
    const rows: string[] = [];
    for (const p of diffLines(orig, draft)) {
      for (const l of p.value.replace(/\n$/, "").split("\n")) {
        if (p.added) rows.push(`<tr class="add"><td class="n"></td><td class="l"></td><td class="n">${++rn}</td><td class="r">${esc(l)}</td></tr>`);
        else if (p.removed) rows.push(`<tr class="del"><td class="n">${++ln}</td><td class="l">${esc(l)}</td><td class="n"></td><td class="r"></td></tr>`);
        else rows.push(`<tr><td class="n">${++ln}</td><td class="l">${esc(l)}</td><td class="n">${++rn}</td><td class="r">${esc(l)}</td></tr>`);
      }
    }
    return `<div class="diff"><table><colgroup><col style="width:40px"><col><col style="width:40px"><col></colgroup><thead><tr><td colspan="2">${esc(rel)} in the repo: ${orig.split("\n").length} lines, ${(Buffer.byteLength(orig) / 1024).toFixed(1)} KB</td><td colspan="2">Draft: ${draft.split("\n").length} lines, ${(Buffer.byteLength(draft) / 1024).toFixed(1)} KB</td></tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
  };
  return {
    read: files,
    nav: files.length ? [{ group: "For agents", href: "agent-files.html", title: "Agent context files", order: 50 }] : [],
    cards: files.length ? [{ order: 90, href: "agent-files.html", title: "Agent context files", sub: `${files.length} drafted files, diffed against the repo` }] : [],
    embeds: { agentfile: (r, { arg }) => agentDiff(r, arg) },
    render: (r) => {
      if (!files.length) return [];
      const why = r.pages.find((p) => p.slug === "agents");
      const body = `<article class="prose"><h1>Agent context files</h1><p>Drafted files for coding agents, compared with what the repository has today. They live in <code>content/agent-files/</code> at the paths they would have in the repo; nothing here is applied to the repository.</p>${why ? `<p>Read the rationale on <a href="agents.html">${esc(why.title)}</a>.</p>` : ""}
${files.map((f) => `<h2>${code(f)}</h2>${agentDiff(r, f)}`).join("")}</article>`;
      return [["agent-files.html", r.shell("agent-files.html", "Agent context files", body)]];
    },
  } satisfies SitePart<"agentfile">;
});
