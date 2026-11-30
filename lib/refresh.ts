import * as Effect from "effect/Effect";
import { exists, listFiles, readJSONL, readText, writeJSON, writeText, type Atlas } from "./io.ts";
import { AtlasError, hash16 } from "./util.ts";
import type { Claim, Evidence } from "./content.ts";

type Cited = Extract<Evidence, { start: number }>;
type Move = Cited & { newStart: number; newEnd: number };

export const refresh = (atlas: Atlas, rev = "HEAD", { relink = false } = {}) => Effect.gen(function* () {
  const claims: Claim[] = yield* readJSONL(atlas.build("claims.jsonl"));
  if (!claims.length) return yield* new AtlasError({ message: "no build/claims.jsonl; run `atlas check` first" });
  const head = claims[0].head!;
  const target = (yield* atlas.git("rev-parse", rev)).trim();
  const atHead = atlas.at(head);
  const atRev = atlas.at(target);
  const changed = new Set((yield* atlas.git("diff", "--name-only", head, target)).split("\n").filter(Boolean));
  const result = { from: head, to: target, changedFiles: changed.size, ok: 0, moved: [] as { id: string; page: string; moves: Move[] }[], stale: [] as { id: string; page: string; line: number | undefined; claim: string; evidence: string[] }[], gone: [] as string[], relinked: undefined as number | undefined };
  for (const c of claims) {
    const evs = c.evidence.filter((e): e is Cited => !!e.path && e.ok);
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
    if (state === "gone") result.gone.push(c.id);
    else if (state === "stale") result.stale.push({ id: c.id, page: c.page, line: c.line, claim: c.claim, evidence: evs.map((e) => `${e.path}#L${e.start}-L${e.end}`) });
    else if (moves.length) result.moved.push({ id: c.id, page: c.page, moves });
    else result.ok++;
  }
  if (relink) {
    const cite = (p: string, a: number, b: number) => (a === b ? `⟦${p}#L${a}⟧` : `⟦${p}#L${a}-L${b}⟧`);
    const moves = new Map(result.moved.flatMap((m) => m.moves).map((e) => [cite(e.path, e.start, e.end), cite(e.path, e.newStart, e.newEnd)]));
    let n = 0;
    const rules = atlas.content("rules.md");
    for (const file of [...(yield* listFiles(atlas.content("pages"), ".md")), ...((yield* exists(rules)) ? [rules] : [])]) {
      const text = yield* readText(file);
      const relinked = text.replace(/⟦[^⟧]+⟧/g, (old) => { const neu = moves.get(old); if (neu) n++; return neu ?? old; });
      if (relinked !== text) yield* writeText(file, relinked);
    }
    result.relinked = n;
  }
  yield* writeJSON(atlas.build("refresh.json"), result);
  return result;
});

function findBlock(L: string[], block: string[]) {
  const at: number[] = [];
  for (let i = 0; i + block.length <= L.length; i++) if (block.every((b, j) => L[i + j] === b)) at.push(i + 1);
  return at.length === 1 ? at[0] : -1;
}
