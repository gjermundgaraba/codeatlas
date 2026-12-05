import path from "node:path";
import * as Effect from "effect/Effect";
import { type Atlas, listFiles, readText } from "../../core/io.ts";
import { decodeJSON } from "../../core/decode.ts";
import { WalkthroughFile } from "./schema.ts";
export const loadWalkthroughs = (atlas: Atlas) =>
  Effect.flatMap(listFiles(atlas.content("walkthroughs"), ".json"), (files) =>
    Effect.forEach(files, (f) => Effect.map(readText(f), (raw) => ({ id: path.basename(f, ".json"), ...decodeJSON(WalkthroughFile, raw) }))));
