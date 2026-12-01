const SITE_EDGE_LABEL_PX = 11, LIKEC4_EDGE_LABEL_PX = 14;
export const READABLE_VIEW_SCALE = SITE_EDGE_LABEL_PX / LIKEC4_EDGE_LABEL_PX;

export interface Box { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
export interface ViewFrame {
  readonly bounds: Box;
  readonly nodes: ReadonlyArray<Box & { readonly id: string; readonly children: ReadonlyArray<string> }>;
  readonly edges: ReadonlyArray<{ readonly source: string; readonly target: string; readonly labelBBox?: Box | null }>;
}

export const frame = ({ bounds, nodes, edges }: ViewFrame, width: number, height: number) => {
  const leaves = nodes.filter((n) => !n.children.length);
  const drawn: ReadonlyArray<Box> = [...leaves, ...edges.flatMap((e) => (e.labelBBox ? [e.labelBBox] : []))];
  const candidateStarts = (lo: number, size: number, span: number, sides: ReadonlyArray<number>) => {
    const center = lo + (size - span) / 2;
    return span >= size ? [center] : [center, ...sides.flatMap((s) => [s, s - span]).map((s) => Math.min(Math.max(s, lo), lo + size - span))];
  };
  const xs = candidateStarts(bounds.x, bounds.width, width, drawn.flatMap((b) => [b.x, b.x + b.width]));
  const ys = candidateStarts(bounds.y, bounds.height, height, drawn.flatMap((b) => [b.y, b.y + b.height]));
  const cx = bounds.x + (bounds.width - width) / 2, cy = bounds.y + (bounds.height - height) / 2;
  const better = (a: ReadonlyArray<number>, b: ReadonlyArray<number>) => { const i = a.findIndex((v, i) => v !== b[i]); return i >= 0 && a[i]! < b[i]!; };
  let best = { x: cx, y: cy, rank: [Infinity] as ReadonlyArray<number> };
  for (const x of xs) for (const y of ys) {
    const inside = (b: Box) => b.x >= x && b.x + b.width <= x + width && b.y >= y && b.y + b.height <= y + height;
    const overlaps = (b: Box) => b.x < x + width && b.x + b.width > x && b.y < y + height && b.y + b.height > y;
    const whole = new Set(leaves.filter(inside).map((n) => n.id));
    const shown = whole.size + edges.filter((e) => whole.has(e.source) && whole.has(e.target)).length;
    const cut = drawn.filter((b) => overlaps(b) && !inside(b)).length;
    const rank = [-shown, cut, Math.hypot(x - cx, y - cy)];
    if (better(rank, best.rank)) best = { x, y, rank };
  }
  return { x: best.x, y: best.y };
};
