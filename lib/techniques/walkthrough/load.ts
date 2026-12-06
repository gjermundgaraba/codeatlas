import { type Atlas, loadDir } from "../../core/io.ts";
import { decodeJSON } from "../../core/decode.ts";
import { WalkthroughFile } from "./schema.ts";
export const loadWalkthroughs = (atlas: Atlas) => loadDir(atlas.content("walkthroughs"), ".json", (raw) => decodeJSON(WalkthroughFile, raw));
