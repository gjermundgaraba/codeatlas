import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";
const formatIssue = SchemaIssue.makeFormatterStandardSchemaV1();
export function decodeJSON<S extends Schema.ConstraintDecoder<unknown>>(schema: S, raw: string): { value?: S["Type"]; problems: string[] } {
  let json: unknown;
  try { json = JSON.parse(raw); } catch (e) { return { problems: [`invalid JSON ${(e as Error).message}`] }; }
  const r = Schema.decodeUnknownResult(schema)(json, { errors: "all", onExcessProperty: "error" });
  if (Result.isSuccess(r)) return { value: r.success, problems: [] };
  return { problems: formatIssue(r.failure.issue).issues.map((i) => `${i.message}${i.path?.length ? ` (${i.path.join(".")})` : ""}`) };
}
export const decodeJSONL = <S extends Schema.ConstraintDecoder<unknown>>(schema: S, raw: string) =>
  raw.split("\n").flatMap((l, i) => (l.trim() ? [{ line: i + 1, ...decodeJSON(schema, l) }] : []));
export const orEmpty = Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed("")));
export const none = <S extends Schema.Top>(item: S) => Schema.Array(item).pipe(Schema.withDecodingDefault(Effect.succeed([])));
