import path from "node:path";
import * as Effect from "effect/Effect";
import { listFiles } from "../../core/io.ts";
import { CITE_RE, citationGroups } from "../../claims/citations.ts";
import { readChange, loadChangeNarration } from "./schema.ts";
import type { CheckContext } from "../technique.ts";

const CHANGE_WORDS = 300;

export const checkChanges = (ctx: CheckContext) => Effect.gen(function* () {
  const { atlas, problem } = ctx;
  for (const f of yield* listFiles(atlas.content("changes"), ".json")) {
    const id = path.basename(f, ".json"), slug = `change/${id}`;
    const facts = yield* readChange(atlas, id);
    if (!facts) { problem(slug, `${slug}: no facts/changes/${id}.json; run \`atlas diff <base>..<head> --id ${id}\` first`); continue; }
    const { value: n, problems: shape } = yield* loadChangeNarration(atlas, id);
    for (const p of shape) problem(slug, `${slug}: ${p}`);
    if (!n) continue;
    const atHead = atlas.at(facts.head);
    for (const x of n.chapters.flatMap((c) => c.files)) if (!facts.files.some((y) => y.path === x)) problem(slug, `${slug}: chapter file ${x} is not in the change`);
    const drawn = new Set(facts.diagram.nodes.map((x) => x.id));
    n.chapters.forEach((c, i) => { for (const x of c.nodes) if (!drawn.has(x)) problem(slug, `${slug}: chapter ${i + 1} names ${x}, which the diagram does not draw; pick its nodes from diagram.nodes in facts/changes/${id}.json`); });
    const texts = [{ where: "intent", text: n.intent }, ...n.chapters.map((c, i) => ({ where: `chapter ${i + 1}`, text: c.text })), ...n.callouts.map((c, i) => ({ where: `callout ${i + 1}`, text: c.text }))];
    const words = texts.reduce((sum, { text }) => sum + text.replace(CITE_RE, "").split(/\s+/).filter(Boolean).length, 0);
    if (words > CHANGE_WORDS) problem(slug, `${slug}: the narration has ${words} words, over the ${CHANGE_WORDS} a change page leaves to text; the diagram carries the rest`);
    for (const { where, text } of texts) for (const g of citationGroups(text)) yield* ctx.citations(slug, g.items, `${slug} ${where} at ${facts.head.slice(0, 8)}`, atHead);
  }
});
