// The shapes of the facts files `atlas analyze` writes under facts/; every reader takes them from here.

export interface Def { name: string; kind: string; start: number; end: number; exported: boolean }
export interface Import {
  spec: string;
  file?: string | undefined;
  external?: boolean;
  unresolved?: boolean | undefined;
  names?: string[];
  typeOnly?: boolean | undefined;
  weight?: number;
  line?: number;
}
export interface FileRecord {
  lang: string;
  loc: number;
  test: boolean;
  package: string;
  module: string;
  defs: Def[];
  imports: Import[];
  parseError?: string;
  inbound?: number;
  rank?: number;
}
/** facts/files.json */
export type Files = Record<string, FileRecord>;
/** facts/edges.json */
export interface FileEdge { from: string; to: string; weight: number; names: string[]; typeOnly?: true | undefined }

export interface Decl extends Def { file: string }
export interface Ref { from: string; to: string; kind: "type" | "value"; count: number; line: number }
/** facts/graph.json */
export interface Graph { head?: string; decls: Record<string, Decl>; refs: Ref[] }

export interface Service { id: string; name: string; key?: string | undefined; file: string; start: number; end: number; style: string; providedBy: string[]; providedInline: string[]; usedBy: string[] }
export interface Layer { id: string; name: string; file: string; start: number; end: number; provides: string[]; requires: string[]; composes: string[]; kinds: string[] }
export interface External { name: string; module: string; requiredBy: string[] }
export interface Entry { kind: string; label: string; file: string; line: number; unit: string; method?: string | undefined; path?: string | undefined; end?: number }
export interface Use { from: string; to: string; count: number; file: string; line: number }
/** facts/units.json */
export interface Units { framework: string; services: Service[]; layers: Layer[]; externals: External[]; entries: Entry[]; uses: Use[] }

export interface Cond { kind: string; test?: string; line: number }
export interface Scope { id: string; file: string; name: string; start: number; end: number; kind: string; parent?: string | undefined; fn?: true | undefined; inline?: boolean; callable?: boolean; implements?: string | undefined }
export interface Site {
  scope: string; file: string; line: number; end: number; text: string; via: string; cond?: Cond | undefined;
  to?: string; ref?: boolean; service?: string; member?: string; system?: string; bind?: string | undefined; store?: boolean | undefined;
  handlers?: string[]; iface?: string; ifaceKey?: string | undefined; decl?: string;
  op?: string; from?: string | undefined; writes?: string[]; reads?: string[]; keyword?: string;
}
/** facts/calls.json */
export interface Calls { scopes: Record<string, Scope>; sites: Site[]; impls: Record<string, Record<string, string[]>>; ifaceImpls: Record<string, Record<string, string[]>>; entries: Entry[] }

/** facts/modules.json */
export interface ModuleRecord { package: string; files: number; testFiles: number; loc: number; langs: Record<string, number>; inbound: number; outbound: number }
export type Modules = Record<string, ModuleRecord>;
/** facts/module-edges.json */
export interface ModuleEdge { from: string; to: string; imports: number; example: string }
