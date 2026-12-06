import * as Schema from "effect/Schema";
export const REFLEXION_CLASSES = ["drift", "absence", "undocumented", "divergence", "convergence"] as const;
export const REFLEXION_CLASS_LABELS: Record<(typeof REFLEXION_CLASSES)[number], string> = { drift: "drift", divergence: "unjudged divergences", absence: "unjudged absences", undocumented: "undocumented", convergence: "convergences" };
export const REFLEXION_LEVELS = ["container", "component", "unit"] as const;
export type ReflexionLevelId = (typeof REFLEXION_LEVELS)[number];
export const ReflexionLevel = Schema.Struct({
  nodes: Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String, title: Schema.String })),
  arrows: Schema.Array(Schema.Struct({ from: Schema.String, to: Schema.String, cls: Schema.Literals(REFLEXION_CLASSES), total: Schema.Number, weak: Schema.Boolean, row: Schema.String })),
});
export type ReflexionLevel = typeof ReflexionLevel.Type;
