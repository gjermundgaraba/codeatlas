import type { EmbedKind, Technique } from "./technique.ts";
import { query } from "./query/index.ts";
import { walkthrough } from "./walkthrough/index.ts";
import { views } from "./views/index.ts";
import { diff } from "./diff/index.ts";
import { model } from "./model/index.ts";
import { rules } from "./rules/index.ts";
import { reflexion } from "./reflexion/index.ts";
import { charts } from "./charts/index.ts";
import { agentFiles } from "./agent-files/index.ts";
import { evals } from "./evals/index.ts";
import { timeline } from "./timeline/index.ts";

export const TECHNIQUES: readonly (Technique<any> | Technique<any, string>)[] = [query, walkthrough, views, diff, model, rules, reflexion, charts, agentFiles, evals, timeline];
export const embedKinds: Record<string, EmbedKind> = Object.assign({}, ...TECHNIQUES.map((t) => t.embeds ?? {}));
export const proseFiles = TECHNIQUES.flatMap((t) => t.prose ?? []);
