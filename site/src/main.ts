import { BrowserHost } from "@effect/ui/html";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { BadgeToggle, MenuToggle, savedTheme, TableFilter, ThemeSwitch } from "./Chrome.ts";
import { CitePopover } from "./CitePopover.ts";
import { DiagramPan } from "./DiagramPan.ts";
import type { Cited } from "../../lib/core/labels.ts";
import { each, readIsland, type Mounts } from "../../lib/core/browser/dom.ts";
import { evidence } from "./evidence.ts";

export const start = (techniques: Mounts[]) => {
  Object.assign(evidence, readIsland<Record<string, Cited>>(document.getElementById("ev")));
  const popoverHost = document.body.appendChild(document.createElement("div"));
  addEventListener("message", (m: MessageEvent) => {
    const height = (m.data as { atlasHeight?: unknown } | null)?.atlasHeight;
    if (typeof height !== "number") return;
    for (const f of each("iframe.view")) if ((f as HTMLIFrameElement).contentWindow === m.source) f.style.height = `${height}px`;
  });
  Effect.runFork(Layer.launch(Layer.mergeAll(
    BrowserHost.mount(CitePopover, {}, popoverHost),
    ...each('[data-mount="theme"]').map((el) => BrowserHost.mount(ThemeSwitch, { theme: savedTheme() }, el)),
    ...each('[data-mount="menu"]').map((el) => BrowserHost.mount(MenuToggle, {}, el)),
    ...each('[data-mount="badges"]').map((el) => BrowserHost.mount(BadgeToggle, {}, el)),
    ...each('[data-mount="filter"]').map((el) => BrowserHost.mount(TableFilter, { table: el.dataset.table ?? "", placeholder: el.dataset.placeholder ?? "" }, el)),
    ...each('[data-mount="pan"]').map((el) => BrowserHost.mount(DiagramPan, {}, el)),
    ...techniques.flatMap((m) => m()),
  )));
};
