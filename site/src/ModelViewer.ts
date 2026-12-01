import { createElement } from "react";
import { defineCustomComponents } from "likec4/react";

import { READABLE_VIEW_SCALE, frame } from "../../lib/view-frame.ts";

const LIKEC4_TOOLBAR_PX = 58;

export default defineCustomComponents(({ wrap }) => ({
  LikeC4Diagram: wrap(({ Original, ...props }) => {
    const { bounds, nodes, edges } = props.view;
    if (Math.min(innerWidth / bounds.width, (innerHeight - LIKEC4_TOOLBAR_PX) / bounds.height) >= READABLE_VIEW_SCALE) return createElement(Original, { ...props, key: props.view.id });
    const { x, y } = frame({ bounds, nodes, edges }, innerWidth / READABLE_VIEW_SCALE, (innerHeight - LIKEC4_TOOLBAR_PX) / READABLE_VIEW_SCALE);
    return createElement(Original, {
      ...props,
      key: props.view.id,
      initialZoom: READABLE_VIEW_SCALE,
      onInitialized: (init) => {
        props.onInitialized?.(init);
        void init.xyflow.setViewport({ x: -x * READABLE_VIEW_SCALE, y: LIKEC4_TOOLBAR_PX - y * READABLE_VIEW_SCALE, zoom: READABLE_VIEW_SCALE });
      },
    });
  }),
}));
