// `atlas refresh [rev]`: which claims need re-checking at another revision of the target.
// A claim is fine when the hash of its cited lines is unchanged; "moved" when the exact block
// still exists elsewhere in the file (relink, no re-check); stale otherwise. With --relink the
// moved citations are rewritten in place in content/pages, so only stale claims need an agent.
import * as Effect from "effect/Effect";
import { exists, readJSONL, readText, revReader, writeJSON, writeText, type Atlas } from "./io.ts";
import { AtlasError, hash16 } from "./util.ts";
import type { Claim, Evidence } from "./content.ts";

type Cited = Extract<Evidence, { start: number }>;
type Move = Cited & { newStart: number; newEnd: number };

export const refresh = (atlas: Atlas, rev = "HEAD", { relink = false } = {}) => Effect.gen(function* () {
  const claims: Claim[] = yield* readJSONL(atlas.build("claims.jsonl"));
  if (!claims.length) return yield* new AtlasError({ message: "no build/claims.jsonl; run `atlas check` first" });
  const head = claims[0].head!;
  const target = (yield* atlas.git("rev-parse", rev)).trim();
  const atHead = revReader(atlas.git, head);
  const atRev = revReader(atlas.git, target);
  const changed = new Set((yield* atlas.git("diff", "--name-only", head, target)).split("\n").filter(Boolean));
  const result = { from: head, to: target, changedFiles: changed.size, ok: 0, moved: [] as { id: string; page: string; moves: Move[] }[], stale: [] as { id: string; page: string; line: number | undefined; claim: string; evidence: string[] }[], gone: [] as string[], relinked: undefined as number | undefined };
  for (const c of claims) {
    const evs = (c.evidence ?? []).filter((e): e is Cited => !!e.path && e.ok);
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
    let n = 0;
    for (const m of result.moved.filter((m) => !m.page.startsWith("walkthrough/") && m.page !== "model")) {
      const file = atlas.content("pages", m.page + ".md");
      if (!(yield* exists(file))) continue;
      let text = yield* readText(file);
      for (const e of m.moves) {
        const old = e.end === e.start ? `⟦${e.path}#L${e.start}⟧` : `⟦${e.path}#L${e.start}-L${e.end}⟧`;
        const neu = e.newEnd === e.newStart ? `⟦${e.path}#L${e.newStart}⟧` : `⟦${e.path}#L${e.newStart}-L${e.newEnd}⟧`;
        if (text.includes(old)) { text = text.split(old).join(neu); n++; }
      }
      yield* writeText(file, text);
    }
    result.relinked = n;
  }
  yield* writeJSON(atlas.build("refresh.json"), result);
  return result;
});

function findBlock(L: string[], block: string[]) {
  if (!block.length) return -1;
  for (let i = 0; i + block.length <= L.length; i++) {
    let ok = true;
    for (let j = 0; j < block.length && ok; j++) ok = L[i + j] === block[j];
    if (ok) return i + 1;
  }
  return -1;
}
