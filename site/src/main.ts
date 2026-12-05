import { BrowserHost } from "@effect/ui/html";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { BadgeToggle, MenuToggle, savedTheme, TableFilter, ThemeSwitch } from "./Chrome.ts";
import { Chapters } from "../../lib/techniques/diff/browser/Chapters.ts";
import { CitePopover } from "./CitePopover.ts";
import { DiagramPan } from "./DiagramPan.ts";
import type { Cited } from "../../lib/core/labels.ts";
import type { ReflexionLevel } from "../../lib/techniques/reflexion/schema.ts";
import type { WalkthroughSpec } from "../../lib/techniques/walkthrough/schema.ts";
import { ReflexionFilter, ReflexionView } from "../../lib/techniques/reflexion/browser/Reflexion.ts";
import { Walkthrough } from "../../lib/techniques/walkthrough/browser/Walkthrough.ts";
import { evidence, readIsland } from "./evidence.ts";
import { Explore } from "../../lib/techniques/query/browser/Explore.ts";
import { loadExploreFacts, type ExploreFacts } from "../../lib/techniques/query/browser/ExploreFacts.ts";
import { Matrix } from "../../lib/techniques/query/browser/Matrix.ts";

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
  ...each('[data-mount="chapters"]').map((el) => BrowserHost.mount(Chapters, { count: Number(el.dataset.count) }, el)),
  ...each('[data-mount="pan"]').map((el) => BrowserHost.mount(DiagramPan, {}, el)),
  ...each('[data-mount="walkthrough"]').map((el) => BrowserHost.mount(Walkthrough, readIsland<WalkthroughSpec>(document.getElementById("wt-data"))!, el)),
  ...each('[data-mount="rx-filter"]').map((el) => BrowserHost.mount(ReflexionFilter, {}, el)),
  ...each(".rx-view").map((el) => BrowserHost.mount(ReflexionView, { level: el.dataset.level!, ...reflexion![el.dataset.level!] }, el)),
  ...each('[data-mount="explore"]').map((el) => withFacts(el, (facts) => BrowserHost.mount(Explore(facts), {}, el))),
  ...each('[data-mount="matrix"]').map((el) => withFacts(el, (facts) => BrowserHost.mount(Matrix(facts), {}, el))),
)));
