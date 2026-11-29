import type { Cited } from "../../lib/facts.ts";

export type { Cited };

export const evidence: Record<string, Cited> = {};

export const readIsland = <A>(el: Element | null): A | undefined => (el?.textContent ? JSON.parse(el.textContent) : undefined);
