import { BrowserHost } from "@effect/ui/html";
import { each, readIsland, type Mounts } from "../../../core/browser/dom.ts";
import type { WalkthroughSpec } from "../schema.ts";
import { Walkthrough } from "./Walkthrough.ts";

export const mounts: Mounts = () => each('[data-mount="walkthrough"]').map((el) => BrowserHost.mount(Walkthrough, readIsland<WalkthroughSpec>(document.getElementById("wt-data"))!, el));
