const SITE_EDGE_LABEL_PX = 11, LIKEC4_EDGE_LABEL_PX = 14;
export const READABLE_VIEW_SCALE = SITE_EDGE_LABEL_PX / LIKEC4_EDGE_LABEL_PX;

export interface Box { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
export interface ViewFrame { readonly bounds: Box; readonly nodes: ReadonlyArray<Box> }

/** The top-left corner, in view coordinates, of the `width` × `height` window onto a view that shows the most whole nodes; of those, the one nearest the view's centre. */
export const frame = ({ bounds, nodes }: ViewFrame, width: number, height: number) => {
  const starts = (lo: number, size: number, span: number, sides: ReadonlyArray<readonly [number, number]>) =>
    span >= size ? [lo + (size - span) / 2] : sides.flatMap(([a, b]) => [Math.min(Math.max(a, lo), lo + size - span), Math.min(Math.max(b - span, lo), lo + size - span)]);
  const xs = starts(bounds.x, bounds.width, width, nodes.map((n) => [n.x, n.x + n.width]));
  const ys = starts(bounds.y, bounds.height, height, nodes.map((n) => [n.y, n.y + n.height]));
  const cx = bounds.x + (bounds.width - width) / 2, cy = bounds.y + (bounds.height - height) / 2;
  let best = { x: cx, y: cy, whole: -1, off: Infinity };
  for (const x of xs) for (const y of ys) {
    const whole = nodes.filter((n) => n.x >= x && n.x + n.width <= x + width && n.y >= y && n.y + n.height <= y + height).length;
    const off = Math.hypot(x - cx, y - cy);
    if (whole > best.whole || (whole === best.whole && off < best.off)) best = { x, y, whole, off };
  }
  return { x: best.x, y: best.y };
};
