import * as Effect from "effect/Effect";
import { Argument, Command } from "effect/cli";
import { described, withAtlas } from "../../core/cli.ts";
import { STAMPS, readTimeline, stamp } from "./timeline.ts";
import type { Technique } from "../technique.ts";

export const timeline: Technique = {
  name: "timeline",
  commands: [
    Command.make("stamp", { event: Argument.Literals("event", STAMPS), name: Argument.String("name").pipe(Argument.withDescription("the stage or subagent, such as writers or model")) }, (c) => withAtlas((atlas) => stamp(atlas, c.event, c.name))).pipe(described("appends a start or end stamp to work/timeline.tsv; atlas status prints the durations")),
  ],
  status: (atlas) => Effect.map(readTimeline(atlas), (text) => ["", text]),
};
