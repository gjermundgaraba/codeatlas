import { BrowserHost } from "@effect/ui/html";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { BadgeToggle, MenuToggle, savedTheme, TableFilter, ThemeSwitch } from "./Chrome.ts";
import { CitePopover } from "./CitePopover.ts";
import { Diagram, DiagramSpec } from "./Diagram.ts";
import { Cited, evidence, readIsland } from "./evidence.ts";

Object.assign(evidence, readIsland(Schema.Record(Schema.String, Cited), document.getElementById("ev")));
// Explore and the matrix are still plain scripts: they add the evidence for the answers they compute here.
Object.assign(window, { atlasEV: evidence });

const each = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const popoverHost = document.body.appendChild(document.createElement("div"));

/** Views in iframes report their height, so each frame fits its content. */
const fitFrames = Effect.acquireRelease(
  Effect.sync(() => {
    const fit = (m: MessageEvent) => {
      const height = (m.data as { atlasHeight?: unknown } | null)?.atlasHeight;
      if (typeof height !== "number") return;
      for (const f of each("iframe.view")) if ((f as HTMLIFrameElement).contentWindow === m.source) f.style.height = `${height}px`;
    };
    addEventListener("message", fit);
    return fit;
  }),
  (fit) => Effect.sync(() => removeEventListener("message", fit)),
);

Effect.runFork(Layer.launch(Layer.mergeAll(
  Layer.effectDiscard(fitFrames),
  BrowserHost.mount(CitePopover, {}, popoverHost),
  ...each('[data-mount="theme"]').map((el) => BrowserHost.mount(ThemeSwitch, { theme: savedTheme() }, el)),
  ...each('[data-mount="menu"]').map((el) => BrowserHost.mount(MenuToggle, {}, el)),
  ...each('[data-mount="badges"]').map((el) => BrowserHost.mount(BadgeToggle, {}, el)),
  ...each('[data-mount="filter"]').map((el) => BrowserHost.mount(TableFilter, { table: el.dataset.table ?? "", placeholder: el.dataset.placeholder ?? "" }, el)),
  ...each("figure.diagram").map((fig) => {
    const host = fig.insertBefore(document.createElement("div"), fig.querySelector("figcaption"));
    return BrowserHost.mount(Diagram, readIsland(DiagramSpec, fig.querySelector('script[type="application/json"]'))!, host);
  }),
)));
