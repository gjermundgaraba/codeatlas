import { createElement } from "react";
import { defineCustomComponents } from "likec4/react";

import { READABLE_VIEW_SCALE } from "../../lib/view-scale.ts";

export default defineCustomComponents(({ wrap }) => ({
  LikeC4Diagram: wrap(({ Original, ...props }) => {
    const { width, height } = props.view.bounds;
    const fits = Math.min(innerWidth / width, innerHeight / height) >= READABLE_VIEW_SCALE;
    return createElement(Original, { ...props, key: props.view.id, ...(fits ? {} : { initialZoom: READABLE_VIEW_SCALE }) });
  }),
}));
