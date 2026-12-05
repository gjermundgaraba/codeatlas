import * as Effect from "effect/Effect";
import { Argument, Command, Flag } from "effect/cli";
import { bool, described, json, opt, withAtlas } from "../../core/cli.ts";
import { LEVEL_NAMES, QUESTIONS } from "./core.ts";
import { lazy, type Technique } from "../technique.ts";

const queryCmd = Command.make("query", {
  question: Argument.Literals("question", [...QUESTIONS.map((x) => x.q), "matrix"]).pipe(Argument.withDescription(`what to ask. ${QUESTIONS.map((x) => `${x.q}: ${x.help}`).join(" ")} matrix: the layered dependency matrix.`)),
  args: Argument.variadic(Argument.String("args")).pipe(Argument.withDescription("the question's things: a file, module, declaration, service or external system, and for path and why a second one; map takes words")),
  thing: opt(Flag.String("thing").pipe(Flag.withDescription("the first argument, as a flag"))),
  to: opt(Flag.String("to").pipe(Flag.withDescription("path and why: the second argument, as a flag"))),
  focus: opt(Flag.String("focus").pipe(Flag.withDescription("map: the words to rank files toward"))),
  types: bool("types", "count type-only references"),
  tests: bool("tests", "include test files"),
  depth: opt(Flag.Int("depth").pipe(Flag.withDescription("blast: how many hops"))),
  limit: opt(Flag.Int("limit").pipe(Flag.withDescription("map: how many files"))),
  level: opt(Flag.Literals("level", LEVEL_NAMES).pipe(Flag.withDescription("matrix: which groups to compare"))),
  json,
}, (c) => withAtlas((atlas) => Effect.gen(function* () {
    const { query } = yield* Effect.promise(() => import("./query.ts"));
    const r = yield* query(atlas, c.question, [...c.args], c);
    process.stdout.write((c.json && r.json !== undefined ? JSON.stringify(r.json, null, 2) : r.text) + "\n");
}))).pipe(described(`${QUESTIONS.map((x) => x.q).join(" | ")} | matrix (--json for agents); the site's explore.html, matrix.html and ![cap](query:…) embeds ask the same questions`));

export const query: Technique<unknown, "query"> = {
  name: "query",
  embeds: { query: { diagram: false } },
  commands: [queryCmd],
  check: (ctx) => lazy(() => import("./query.ts"), (m) => m.checkQueryEmbeds(ctx)),
  site: (ctx) => lazy(() => import("./site.ts"), (m) => m.querySite(ctx)),
};
