const SITE_EDGE_LABEL_PX = 11, LIKEC4_EDGE_LABEL_PX = 14;
export const READABLE_VIEW_SCALE = SITE_EDGE_LABEL_PX / LIKEC4_EDGE_LABEL_PX;

export interface Box { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
export interface ViewFrame {
  readonly bounds: Box;
  readonly nodes: ReadonlyArray<Box & { readonly id: string }>;
  readonly edges: ReadonlyArray<{ readonly source: string; readonly target: string }>;
}

export const frame = ({ bounds, nodes, edges }: ViewFrame, width: number, height: number) => {
  const candidateStarts = (lo: number, size: number, span: number, sides: ReadonlyArray<readonly [number, number]>) => {
    const center = lo + (size - span) / 2;
    return span >= size ? [center] : [center, ...sides.flatMap(([a, b]) => [Math.min(Math.max(a, lo), lo + size - span), Math.min(Math.max(b - span, lo), lo + size - span)])];
  };
  const xs = candidateStarts(bounds.x, bounds.width, width, nodes.map((n) => [n.x, n.x + n.width]));
  const ys = candidateStarts(bounds.y, bounds.height, height, nodes.map((n) => [n.y, n.y + n.height]));
  const cx = bounds.x + (bounds.width - width) / 2, cy = bounds.y + (bounds.height - height) / 2;
  let best = { x: cx, y: cy, shown: -1, distance: Infinity };
  for (const x of xs) for (const y of ys) {
    const whole = new Set(nodes.filter((n) => n.x >= x && n.x + n.width <= x + width && n.y >= y && n.y + n.height <= y + height).map((n) => n.id));
    const shown = whole.size + edges.filter((e) => whole.has(e.source) && whole.has(e.target)).length;
    const distance = Math.hypot(x - cx, y - cy);
    if (shown > best.shown || (shown === best.shown && distance < best.distance)) best = { x, y, shown, distance };
  }
  return { x: best.x, y: best.y };
};
