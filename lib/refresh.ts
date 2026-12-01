import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { exists, listFiles, readText, writeJSON, writeText, type Atlas } from "./io.ts";
import { AtlasError, citation, decodeJSON, hash16 } from "./util.ts";
import { LineEvidence, loadClaims } from "./content.ts";

const Move = Schema.Struct({ ...LineEvidence.fields, newStart: Schema.Number, newEnd: Schema.Number });
type Move = typeof Move.Type;
const Stale = Schema.Struct({ id: Schema.String, page: Schema.String, line: Schema.optionalKey(Schema.Number), claim: Schema.String, evidence: Schema.Array(Schema.String) });
type Stale = typeof Stale.Type;
const Moved = Schema.Struct({ id: Schema.String, page: Schema.String, moves: Schema.Array(Move) });
type Moved = typeof Moved.Type;
const RefreshResult = Schema.Struct({
  from: Schema.String, to: Schema.String, changedFiles: Schema.Number, ok: Schema.Number,
  moved: Schema.Array(Moved), stale: Schema.Array(Stale), gone: Schema.Array(Schema.String), relinked: Schema.optionalKey(Schema.Number),
});
type RefreshResult = typeof RefreshResult.Type;

export const loadRefresh = (atlas: Atlas) => Effect.gen(function* () {
  const file = atlas.build("refresh.json");
  if (!(yield* exists(file))) return null;
  const { value, problems } = decodeJSON(RefreshResult, yield* readText(file));
  if (!value) return yield* new AtlasError({ message: `build/refresh.json: ${problems.join("; ")}; rerun \`atlas refresh\`` });
  return value;
});

export const refresh = (atlas: Atlas, rev = "HEAD", { relink = false } = {}) => Effect.gen(function* () {
  const claims = yield* loadClaims(atlas);
  if (!claims.length) return yield* new AtlasError({ message: "no build/claims.jsonl; run `atlas check` first" });
  const head = claims[0]!.head;
  const target = (yield* atlas.git("rev-parse", rev)).trim();
  const atHead = atlas.at(head);
  const atRev = atlas.at(target);
  const changed = new Set((yield* atlas.git("diff", "--name-only", head, target)).split("\n").filter(Boolean));
  let ok = 0;
  const moved: Moved[] = [], stale: Stale[] = [], gone: string[] = [];
  for (const c of claims) {
    const evs = c.evidence.filter((e): e is LineEvidence => "path" in e && e.ok);
    if (!evs.length) continue;
    let state = "ok";
    const moves: Move[] = [];
    for (const e of evs) {
      if (!changed.has(e.path)) continue;
      const L = yield* atRev(e.path);
      if (!L) { state = "gone"; break; }
      if (hash16(L.slice(e.start - 1, e.end).join("\n")) === e.sha256) continue;
      const block = (yield* atHead(e.path))!.slice(e.start - 1, e.end);
      const at = findBlock(L, block);
      if (at > 0) moves.push({ ...e, newStart: at, newEnd: at + block.length - 1 });
      else state = "stale";
    }
    if (state === "gone") gone.push(c.id);
    else if (state === "stale") stale.push({ id: c.id, page: c.page, line: c.line, claim: c.claim, evidence: evs.map((e) => `${e.path}#L${e.start}-L${e.end}`) });
    else if (moves.length) moved.push({ id: c.id, page: c.page, moves });
    else ok++;
  }
  const result: RefreshResult = { from: head, to: target, changedFiles: changed.size, ok, moved, stale, gone, relinked: relink ? yield* relinkCitations(atlas, moved) : undefined };
  yield* writeJSON(atlas.build("refresh.json"), result);
  return result;
});

const relinkCitations = (atlas: Atlas, moved: Moved[]) => Effect.gen(function* () {
  const moves = new Map(moved.flatMap((m) => m.moves).map((e) => [citation(e.path, e.start, e.end), citation(e.path, e.newStart, e.newEnd)]));
  let n = 0;
  const rules = atlas.content("rules.md");
  for (const file of [...(yield* listFiles(atlas.content("pages"), ".md")), ...((yield* exists(rules)) ? [rules] : [])]) {
    const text = yield* readText(file);
    const relinked = text.replace(/⟦[^⟧]+⟧/g, (old) => { const neu = moves.get(old); if (neu) n++; return neu ?? old; });
    if (relinked !== text) yield* writeText(file, relinked);
  }
  return n;
});

function findBlock(L: string[], block: string[]) {
  const at: number[] = [];
  for (let i = 0; i + block.length <= L.length; i++) if (block.every((b, j) => L[i + j] === b)) at.push(i + 1);
  return at.length === 1 ? at[0] : -1;
}
