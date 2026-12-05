import { BrowserHost } from "@effect/ui/html";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { each, type Mounts } from "../../../core/browser/dom.ts";
import { Explore } from "./Explore.ts";
import { loadExploreFacts, type ExploreFacts } from "./ExploreFacts.ts";
import { Matrix } from "./Matrix.ts";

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

export const mounts: Mounts = () => [
  ...each('[data-mount="explore"]').map((el) => withFacts(el, (facts) => BrowserHost.mount(Explore(facts), {}, el))),
  ...each('[data-mount="matrix"]').map((el) => withFacts(el, (facts) => BrowserHost.mount(Matrix(facts), {}, el))),
];
