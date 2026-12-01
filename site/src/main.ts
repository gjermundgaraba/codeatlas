import { BrowserHost } from "@effect/ui/html";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { BadgeToggle, MenuToggle, savedTheme, TableFilter, ThemeSwitch } from "./Chrome.ts";
import { CitePopover } from "./CitePopover.ts";
import { Diagram } from "./Diagram.ts";
import type { Cited, DiagramSpec, ReflexionLevel, WalkthroughSpec } from "../../lib/facts.ts";
import { ReflexionFilter, ReflexionView } from "./Reflexion.ts";
import { Walkthrough } from "./Walkthrough.ts";
import { evidence, readIsland } from "./evidence.ts";
import { Explore } from "./Explore.ts";
import { loadExploreFacts, type ExploreFacts } from "./ExploreFacts.ts";
import { Matrix } from "./Matrix.ts";
import { frame, type ViewFrame } from "../../lib/view-frame.ts";

Object.assign(evidence, readIsland<Record<string, Cited>>(document.getElementById("ev")));

const reflexion = readIsland<Record<string, ReflexionLevel>>(document.getElementById("rx-data"));
const each = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const withFacts = (el: HTMLElement, mount: (facts: ExploreFacts) => Layer.Layer<never>) =>
  Layer.unwrap(loadExploreFacts.pipe(
    Effect.map((facts) => { el.replaceChildren(); return mount(facts); }),
    Effect.catch((e) => Effect.sync(() => {
      const p = el.ownerDocument.createElement("p"), code = el.ownerDocument.createElement("code");
      p.className = "marker";
      code.textContent = "python3 -m http.server -d build/site";
      p.append(`Could not load the facts: ${e.message}. Serve the site over HTTP (for example `, code, ").");
      el.replaceChildren(p);
      return Layer.empty;
    })),
  ));
const LIKEC4_EMBED_PADDING_PX = 16;
for (const f of each("figure.model-view")) {
  const view = readIsland<ViewFrame>(f.querySelector('script[type="application/json"]'));
  if (!view) continue;
  const { bounds } = view, w = f.scrollWidth, h = (w * bounds.height) / bounds.width;
  const scale = Math.min((w - 2 * LIKEC4_EMBED_PADDING_PX) / bounds.width, (h - 2 * LIKEC4_EMBED_PADDING_PX) / bounds.height);
  f.scrollLeft = w / 2 + (frame(view, f.clientWidth / scale, bounds.height).x - bounds.x - bounds.width / 2) * scale;
}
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
  ...each('[data-mount="walkthrough"]').map((el) => BrowserHost.mount(Walkthrough, readIsland<WalkthroughSpec>(document.getElementById("wt-data"))!, el)),
  ...each('[data-mount="rx-filter"]').map((el) => BrowserHost.mount(ReflexionFilter, {}, el)),
  ...each(".rx-view").map((el) => BrowserHost.mount(ReflexionView, { level: el.dataset.level!, ...reflexion![el.dataset.level!] }, el)),
  ...each('[data-mount="explore"]').map((el) => withFacts(el, (facts) => BrowserHost.mount(Explore(facts), {}, el))),
  ...each('[data-mount="matrix"]').map((el) => withFacts(el, (facts) => BrowserHost.mount(Matrix(facts), {}, el))),
  ...each("figure.diagram").map((fig) => {
    const host = fig.insertBefore(document.createElement("div"), fig.querySelector("figcaption"));
    return BrowserHost.mount(Diagram, readIsland<DiagramSpec>(fig.querySelector('script[type="application/json"]'))!, host);
  }),
)));
