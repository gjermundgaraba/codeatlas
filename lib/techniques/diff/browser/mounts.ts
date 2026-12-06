import { BrowserHost } from "@effect/ui/html";
import { each, type Mounts } from "../../../core/browser/dom.ts";
import { Chapters } from "./Chapters.ts";

export const mounts: Mounts = () => each('[data-mount="chapters"]').map((el) => BrowserHost.mount(Chapters, { count: Number(el.dataset.count) }, el));
