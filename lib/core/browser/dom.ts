import type * as Layer from "effect/Layer";

export const readIsland = <A>(el: Element | null): A | undefined => (el?.textContent ? JSON.parse(el.textContent) : undefined);
export const each = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
export type Mounts = () => Layer.Layer<never>[];
