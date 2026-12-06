import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { appendText, readText, type Atlas } from "../../core/io.ts";

export const STAMPS = ["start", "end"] as const;

const file = (atlas: Atlas) => atlas.work("timeline.tsv");
const LINE = new RegExp(`^(\\d+)\\t(${STAMPS.join("|")})\\t(.+)$`, "gm");

export const stamp = (atlas: Atlas, event: (typeof STAMPS)[number], name: string) =>
  Effect.flatMap(Clock.currentTimeMillis, (ms) => appendText(file(atlas), `${Math.floor(ms / 1000)}\t${event}\t${name}\n`));

const timelineText = (tsv: string) => {
  const spans = new Map<string, { open: number[]; took: number; runs: number }>();
  const times: number[] = [];
  for (const [, at, event, name] of tsv.matchAll(LINE)) {
    const t = Number(at), span = spans.get(name!) ?? { open: [], took: 0, runs: 0 };
    spans.set(name!, span);
    times.push(t);
    if (event === "start") span.open.push(t);
    else if (span.open.length) { span.took += t - span.open.pop()!; span.runs++; }
  }
  if (!times.length) return "timeline: no stamps yet; stages and subagents write them with `atlas stamp`";
  const width = Math.max(...[...spans.keys()].map((n) => n.length));
  const rows = [...spans].map(([name, s]) => {
    const notes = [s.runs > 1 ? `${s.runs} runs` : "", s.open.length ? "running" : ""].filter(Boolean).join(", ");
    return `  ${name.padEnd(width)}  ${s.runs ? Duration.format(Duration.seconds(s.took)) : ""}${notes ? ` (${notes})` : ""}`.trimEnd();
  });
  return [`timeline (work/timeline.tsv): ${Duration.format(Duration.seconds(Math.max(...times) - Math.min(...times)))} from the first stamp to the last`, ...rows].join("\n");
};

export const readTimeline = (atlas: Atlas) => readText(file(atlas)).pipe(Effect.orElseSucceed(() => ""), Effect.map(timelineText));
