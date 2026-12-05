import crypto from "node:crypto";
import path from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { type Atlas, exists, readText, listFiles } from "../core/io.ts";
import { decodeJSONL } from "../core/decode.ts";
import { AtlasError } from "../core/config.ts";
export const hash16 = (text: string) => crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);
export const VERDICTS = ["confirmed", "wrong"] as const;
export type Verdict = (typeof VERDICTS)[number];
export const LineEvidence = Schema.Struct({ path: Schema.String, start: Schema.Number, end: Schema.Number, ok: Schema.Boolean, sha256: Schema.optionalKey(Schema.String), error: Schema.optionalKey(Schema.String) });
export type LineEvidence = typeof LineEvidence.Type;
const Evidence = Schema.Union([LineEvidence, Schema.Struct({ commit: Schema.String, ok: Schema.Boolean })]);
export type Evidence = typeof Evidence.Type;
const Claim = Schema.Struct({
  id: Schema.String, key: Schema.String, kind: Schema.Literals(["page", "rules", "walkthrough", "view", "model"]), page: Schema.String,
  line: Schema.optionalKey(Schema.Number), claim: Schema.String, evidence: Schema.Array(Evidence),
});
export type Claim = typeof Claim.Type;
const ClaimRow = Schema.Struct({ ...Claim.fields, head: Schema.String });
export const loadClaims = (atlas: Atlas) => Effect.gen(function* () {
  const file = atlas.build("claims.jsonl");
  if (!(yield* exists(file))) return [];
  const rows = decodeJSONL(ClaimRow, yield* readText(file));
  const bad = rows.find((r) => r.problems.length);
  if (bad) return yield* new AtlasError({ message: `build/claims.jsonl:${bad.line}: ${bad.problems.join("; ")}; rerun \`atlas check\`` });
  return rows.flatMap((r) => (r.value ? [r.value] : []));
});
export interface Problem { file: string; text: string; pending?: true }
export interface Audit { page: string; claim: string; verdict: Verdict; note: string; by: string }

export const auditTally = (audits: readonly Audit[]) => ({
  audited: audits.length,
  verdicts: Object.fromEntries(VERDICTS.map((v) => [v, audits.filter((a) => a.verdict === v).length])) as Record<Verdict, number>,
});
export const describeAudits = (audits: readonly Audit[]) => {
  const t = auditTally(audits);
  return `${t.audited} audited (${VERDICTS.filter((v) => t.verdicts[v]).map((v) => `${t.verdicts[v]} ${v}`).join(", ")})`;
};

const VerdictRow = Schema.Struct({ id: Schema.String, key: Schema.String, text: Schema.String, verdict: Schema.Literals(VERDICTS), note: Schema.String, by: Schema.String });
export const loadAudits = (atlas: Atlas) =>
  Effect.flatMap(listFiles(atlas.content("audits"), ".jsonl"), (files) =>
    Effect.map(Effect.forEach(files, (f) => Effect.map(readText(f), (raw) => decodeJSONL(VerdictRow, raw).map((r) => ({ file: path.basename(f), ...r })))), (rows) => rows.flat()));

export interface EvidenceRange { path: string; start: number; end: number }
export const titleClaim = (claims: Claim[], kind: Claim["kind"], slug: string, title: string, before: number) =>
  claims.push({ id: `${slug}#title`, key: hash16(`${slug}\ntitle\n${title}`), kind, page: slug, claim: title, evidence: claims.slice(before).flatMap((c) => c.evidence) });
