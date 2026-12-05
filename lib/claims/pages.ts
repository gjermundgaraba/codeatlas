import path from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { marked, type Token, type Tokens } from "marked";
import { listFiles, readText, type Atlas } from "../core/io.ts";
import { CITE_RE, markdownLines } from "./citations.ts";

export const NAV_GROUPS = ["Start", "Changes", "Guide", "Flows", "Architecture", "Wiki", "For agents", "Evaluation", "Notes"];
const GROUP_OF_KIND = { guide: "Guide", wiki: "Wiki", note: "Notes" };

type PageMeta = Record<string, any>;
export type Page = ReturnType<typeof parsePage>;
export const loadPages = (atlas: Atlas) =>
  Effect.flatMap(listFiles(atlas.content("pages"), ".md"), (files) =>
    Effect.forEach(files, (f) => Effect.map(readText(f), (raw) => parsePage(path.relative(atlas.content("pages"), f), raw))));
export function parsePage(rel: string, raw: string) {
  const slug = rel.replace(/\\/g, "/").replace(/\.md$/, "");
  const meta: PageMeta = {};
  let body = raw, bodyOffset = 0;
  const fm = raw.match(/^---\n([\s\S]*?)\n---\n/);
  if (fm) {
    for (const line of fm[1].split("\n")) {
      const m = line.match(/^([A-Za-z][\w-]*):\s*(.*)$/);
      if (!m) continue;
      let v: string | string[] | boolean | number = m[2].trim();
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
  const kind: keyof typeof GROUP_OF_KIND = Object.hasOwn(GROUP_OF_KIND, meta.kind) ? meta.kind : slug.startsWith("wiki/") ? "wiki" : "guide";
  return { slug, meta, body, bodyOffset, kind, title: meta.title ?? h1 ?? slug, group: meta.group ?? GROUP_OF_KIND[kind], order: meta.order ?? 100 };
}

export const EMBED_RE = /!\[([^\]]*)\]\((view|walkthrough|model|chart|eval|agentfile|query):([^)\s]+)\)/g;
export const pageEmbeds = (text: string) => markdownLines(text).flatMap(({ line, prose }, li) => prose ? [...line.matchAll(EMBED_RE)].map((m) => ({ caption: m[1], kind: m[2], arg: m[3], li })) : []);

const FACTS_RE = /\(facts:[^)]*\)/g;

const embedOnly = (t: Token | undefined) => (t?.type === "paragraph" || t?.type === "text") && !t.raw.replace(EMBED_RE, "").trim();
const EMBED_AT_END_RE = new RegExp(`:\\s*${EMBED_RE.source}\\s*$`);

function uncitedEnding(text: string, beforeEmbed: boolean) {
  if (/\bUNVERIFIED:/.test(text)) return null;
  const citedThrough = Math.max(0, ...[...text.matchAll(CITE_RE), ...text.matchAll(FACTS_RE)].map((m) => m.index + m[0].length));
  const rest = text.slice(citedThrough);
  const introducesEmbed = beforeEmbed || EMBED_AT_END_RE.test(rest);
  const tail = rest.replace(EMBED_RE, "").replace(/\[\[[^\]]*\]\]|\[[^\]]*\]\([^)]*\)|<[^>]*>/g, "").replace(/^[\s.,;:)]+/, "").trim();
  return /[\p{L}\p{N}]/u.test(tail) && !tail.endsWith("?") && !(introducesEmbed && tail.endsWith(":")) ? tail : null;
}

const lineCount = (raw: string) => raw.replace(/\n+$/, "").split("\n").length;
export function uncitedEndings(markdown: string) {
  const out: { line: number; text: string }[] = [];
  const judge = (line: number, text: string, beforeEmbed = false) => { const tail = uncitedEnding(text, beforeEmbed); if (tail) out.push({ line, text: tail }); };
  const walk = (tokens: readonly Token[], line: number, after: Token | undefined) => {
    for (const [i, t] of tokens.entries()) {
      const next = tokens.slice(i + 1).find((x) => x.type !== "space") ?? after;
      if (t.type === "paragraph" || t.type === "text") judge(line + lineCount(t.raw) - 1, t.raw, embedOnly(next));
      else if (t.type === "list") walk((t as Tokens.List).items, line, next);
      else if (t.type === "list_item" || t.type === "blockquote") walk((t as Tokens.ListItem | Tokens.Blockquote).tokens, line, next);
      else if (t.type === "table") (t as Tokens.Table).rows.forEach((row, i) => judge(line + 2 + i, row.map((c) => c.text).join(" | ")));
      line += t.raw.split("\n").length - 1;
    }
  };
  walk(marked.lexer(markdown), 1, undefined);
  return out;
}
