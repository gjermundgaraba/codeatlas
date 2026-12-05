import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { appendText, exists, readText, type Atlas } from "./io.ts";

export const STAMPS = ["start", "end"] as const;
type Stamp = (typeof STAMPS)[number];

const file = (atlas: Atlas) => atlas.work("timeline.tsv");

export const stamp = (atlas: Atlas, event: Stamp, name: string) =>
  Effect.flatMap(Clock.currentTimeMillis, (ms) => appendText(file(atlas), `${Math.floor(ms / 1000)}\t${event}\t${name}\n`));

const duration = (s: number) =>
  s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s` : `${Math.floor(s / 3600)}h ${String(Math.floor(s / 60) % 60).padStart(2, "0")}m`;

const timelineText = (tsv: string) => {
  const spans = new Map<string, Record<Stamp, number[]>>();
  const times: number[] = [];
  for (const m of tsv.matchAll(/^(\d+)\t(start|end)\t(.+)$/gm)) {
    const t = Number(m[1]), span = spans.get(m[3]!) ?? { start: [], end: [] };
    span[m[2] as Stamp].push(t);
    spans.set(m[3]!, span);
    times.push(t);
  }
  if (!times.length) return "timeline: no stamps yet";
  const first = Math.min(...times);
  const rows = [...spans].filter(([, s]) => s.start.length).map(([name, s]) => {
    const done = Math.min(s.start.length, s.end.length);
    const took = s.end.slice(0, done).reduce((a, t, i) => a + t - s.start[i]!, 0);
    const notes = [done > 1 ? `the sum of ${done} runs` : "", s.start.length > done ? "running" : ""].filter(Boolean).join(", ");
    return `  +${duration(s.start[0]! - first).padEnd(8)} ${(done ? duration(took) : "").padStart(8)}  ${name}${notes ? ` (${notes})` : ""}`;
  });
  return [`timeline (work/timeline.tsv): ${duration(Math.max(...times) - first)} from the first stamp to the last`, "  started   took", ...rows].join("\n");
};

export const readTimeline = (atlas: Atlas) =>
  Effect.flatMap(exists(file(atlas)), (has) => (has ? Effect.map(readText(file(atlas)), timelineText) : Effect.succeed("timeline: none; stages and subagents write it with `atlas stamp`")));
