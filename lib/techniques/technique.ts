import * as Effect from "effect/Effect";
import type { AtlasCommand } from "../core/cli.ts";
import type { Atlas, Io, Lines } from "../core/io.ts";
import type { CitedMap, linker } from "../core/labels.ts";
import type { CiteChip } from "../core/html.ts";
import type { CodeRef, Laid } from "../core/figure.ts";
import type { Facts } from "../facts/load.ts";
import type { Embed, Page } from "../claims/pages.ts";
import type { Audit, Claim, Evidence, LineEvidence } from "../claims/claims.ts";

export interface Technique<Checked = unknown, Kind extends string = never> {
  content?: { dir: string; ext?: string }[];
  prose?: Prose[];
  embeds?: Record<Kind, EmbedKind>;
  commands?: AtlasCommand[];
  analyze?: (atlas: Atlas, inScope: readonly string[]) => Io<string[]>;
  status?: (atlas: Atlas) => Io<Status>;
  check?: (ctx: CheckContext) => Io<Checked>;
  site?: (ctx: SiteLoad, checked: Checked | null) => Io<SitePart<Kind>>;
}

export interface Prose { file: string; kind: string; slug: string }
export interface EmbedKind { diagram: boolean; files?: string[] }
export interface Status { rows?: [string, string | number][]; text?: string }

export interface CheckContext {
  atlas: Atlas;
  lines: Lines;
  facts: Io<Facts>;
  problem: (file: string, text: string, pending?: true) => void;
  todo: (at: string) => void;
  note: (line: string) => void;
  file: (entry: { at: string; claims?: readonly Claim[]; size?: string }) => void;
  evidenceFor: (file: string, path: string, start: number, end: number, where: string, read?: Lines) => Io<LineEvidence>;
  citations: (file: string, items: RegExpExecArray[], where: string, read?: Lines) => Io<Evidence[]>;
  embeds: (kind: string) => Embed[];
  result: <C>(technique: Technique<C, any>) => Io<C | null>;
}

export interface SiteLoad {
  atlas: Atlas;
  out: string;
  facts: Facts;
  embeds: (kind: string) => Embed[];
}

export interface EmbedArgs { arg: string; caption: string; up: string; ev: CitedMap }
export type SitePart<Kind extends string = never> = [Kind] extends [never] ? Part : Part & { embeds: Record<Kind, Renderer> };
export type Renderer = (r: SiteRender, e: EmbedArgs) => string;
interface Part {
  embeds?: Record<string, Renderer>;
  groups?: Record<string, number>;
  nav?: { group: string; href: string; title: string; order: number }[];
  cards?: { order: number; href: string; title: string; sub: string }[];
  pictures?: { order: number; render: (r: SiteRender, ev: CitedMap) => string }[];
  claimHref?: Record<string, (c: Claim) => string | null>;
  read?: Iterable<string>;
  summary?: string;
  render?: (r: SiteRender) => [rel: string, text: string][];
}

export interface SiteRender {
  head: string;
  link: ReturnType<typeof linker>;
  pages: Page[];
  pageAudits: (page: string) => Audit[];
  lines: (path: string) => string[] | null;
  has: (rel: string) => boolean;
  shell: (rel: string, title: string, body: string, ev?: CitedMap) => string;
  renderMarkdown: (md: string, rel: string, slug: string) => { html: string; ev: CitedMap };
  cite: CiteChip;
  evidence: (ev: CitedMap, path: string, start: number, end: number, claimText: string) => string;
  drawn: (id: string, title: string, laid: Laid<CodeRef>, ev: CitedMap) => string;
}

export const lazy = <M, A>(module: () => Promise<M>, f: (m: M) => Io<A>): Io<A> => Effect.flatMap(Effect.promise(module), f);
