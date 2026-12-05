import * as Effect from "effect/Effect";
import { Command, Flag } from "effect/cli";
import { described, json, opt, withAtlas } from "../../core/cli.ts";
import { AtlasError } from "../../core/config.ts";
import { exists, readText } from "../../core/io.ts";
import { plural } from "../../core/text.ts";
import { lazy, statusRow, type Prose, type Technique } from "../technique.ts";
import type { RulesResult, Violation } from "./rules.ts";

export const RULES_PROSE: Prose = { file: "rules.md", kind: "rules", slug: "invariants" };

const rulesCmd = Command.make("rules", { try: opt(Flag.String("try").pipe(Flag.withDescription("evaluate this one rule instead of content/rules.md, such as \"forbid: path:src/a/** -> package:pg; tests: include\""))), json }, (c) => withAtlas((atlas) => Effect.gen(function* () {
    const file = atlas.content(RULES_PROSE.file);
    if (!c.try && !(yield* exists(file))) return yield* new AtlasError({ message: `no ${file}; write one (see \`atlas brief rules\`) or pass --try "<rule>"` });
    const { loadFacts } = yield* Effect.promise(() => import("../../facts/load.ts"));
    const { describeRules, draftRule, parseRules, ruleFacts, runRules, violationLabel } = yield* Effect.promise(() => import("./rules.ts"));
    const facts = yield* loadFacts(atlas);
    const r = runRules(ruleFacts(facts), facts.head, c.try ? draftRule(c.try) : parseRules(yield* readText(file)));
    if (c.json) { process.stdout.write(JSON.stringify(r.rules, null, 2) + "\n"); return; }
    for (const p of r.parseProblems) console.log(p);
    const show = (label: string, v: Violation, indent: string) => {
      console.log(`${indent}${label}${violationLabel(v)}${v.cycle ? `  (a group of ${v.members!.length} joined by ${v.count} edges: ${v.members!.join(", ")})` : v.count > 1 ? `  (${v.count} edges)` : ""}`);
      for (const e of v.evidence) console.log(`${indent}    ${e.file}:${e.line}  ${e.what}`);
      if (v.cycle && v.count > v.evidence.length) console.log(`${indent}    … ${v.count - v.evidence.length} more edges inside the group`);
    };
    for (const x of r.rules) {
      console.log(`\n${x.id}: ${x.status!.toUpperCase()}  (${x.checked} edges examined${x.skippedTests ? `, ${x.skippedTests} from test files skipped (tests: include checks them)` : ""}; ${plural(x.violations.length, "violation")}, ${plural(x.exceptions.length, "known exception")})`);
      for (const e of x.errors) console.log(`  error: ${e}`);
      for (const v of x.violations) show("violation: ", v, "  ");
      for (const e of x.exceptions) {
        console.log(`  exception at ${e.at}: ${e.from} -> ${e.to}  — ${e.reason}`);
        for (const v of e.excused) show("", v, "    ");
      }
      for (const e of x.staleExceptions) console.log(`  stale exception at ${e.at}: ${e.from} -> ${e.to} (matches nothing; remove it)`);
    }
    console.log(`\n${plural(r.summary.rules, "rule")}: ${describeRules(r.summary)}`);
    if (r.problems.length) process.exitCode = 1;
}))).pipe(described("evaluates content/rules.md (or one draft rule with --try \"<rule>\") and lists every violation"));

export const rules: Technique<RulesResult | null> = {
  name: "rules",
  prose: [RULES_PROSE],
  commands: [rulesCmd],
  status: (atlas) => Effect.map(exists(atlas.content(RULES_PROSE.file)), (x) => [statusRow("rules (rules.md)", x ? "yes" : "no")]),
  check: (ctx) => lazy(() => import("./check.ts"), (m) => m.checkRules(ctx)),
  site: (_, r) => lazy(() => import("./site.ts"), (m) => m.rulesSite(r)),
};
