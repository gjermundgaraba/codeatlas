import { BrowserHost } from "@effect/ui/html";
import { each, readIsland, type Mounts } from "../../../core/browser/dom.ts";
import type { ReflexionLevel } from "../schema.ts";
import { ReflexionFilter, ReflexionView } from "./Reflexion.ts";

export const mounts: Mounts = () => {
  const reflexion = readIsland<Record<string, ReflexionLevel>>(document.getElementById("rx-data"));
  return [
    ...each('[data-mount="rx-filter"]').map((el) => BrowserHost.mount(ReflexionFilter, {}, el)),
    ...each(".rx-view").map((el) => BrowserHost.mount(ReflexionView, { level: el.dataset.level!, ...reflexion![el.dataset.level!] }, el)),
  ];
};
