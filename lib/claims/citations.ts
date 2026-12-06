export const CITE_RE = /⟦([^⟧#]+)#L(\d+)(?:-L(\d+))?⟧|commit:([0-9a-f]{7,40})\b/g;

export const citedRange = (m: readonly (string | null | undefined)[]) => ({ path: m[1]!.trim(), start: +m[2]!, end: +(m[3] ?? m[2]!) });
export const citation = (p: string, a: number, b = a) => (a === b ? `⟦${p}#L${a}⟧` : `⟦${p}#L${a}-L${b}⟧`);
export function markdownLines(text: string) {
  let fence = false;
  return text.split("\n").map((line) => {
    const delimiter = /^\s*```/.test(line);
    if (delimiter) fence = !fence;
    return { line, prose: !delimiter && !fence };
  });
}

interface CitationGroup { textStart: number; index: number; end: number; items: RegExpExecArray[] }
export function citationGroups(line: string) {
  const groups: CitationGroup[] = [];
  let cur: CitationGroup | null = null, last = 0;
  for (const m of line.matchAll(CITE_RE)) {
    if (cur && !/^[\s,;)(]*$/.test(line.slice(cur.end, m.index))) { groups.push(cur); last = cur.end; cur = null; }
    if (!cur) cur = { textStart: last, index: m.index, end: 0, items: [] };
    cur.items.push(m);
    cur.end = m.index + m[0].length;
  }
  if (cur) groups.push(cur);
  let sentence = 0;
  return groups.map((g, i) => {
    const prev = groups[i - 1];
    if (prev && (/[.!?]\s*$/.test(line.slice(prev.textStart, prev.index)) || /[.!?](\s|$)|\|/.test(line.slice(g.textStart, g.index)))) sentence++;
    return { ...g, sentence, claim: line.slice(g.textStart, g.index).replace(CITE_RE, "").replace(/^[\s|*\->#\d.]+/, "").replace(/\s+/g, " ").trim() };
  });
}
