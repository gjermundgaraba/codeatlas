import * as Effect from "effect/Effect";
import { listFiles } from "../../core/io.ts";
import { lazy, statusRow, type Technique } from "../technique.ts";

export const agentFiles: Technique<unknown, "agentfile"> = {
  name: "agent-files",
  content: ["agent-files"],
  embeds: { agentfile: { diagram: false } },
  status: (atlas) => Effect.map(listFiles(atlas.content("agent-files")), (fs) => [statusRow("agent files", fs.length)]),
  check: (ctx) => lazy(() => import("./agent-files.ts"), (m) => m.checkAgentFiles(ctx)),
  site: (ctx) => lazy(() => import("./agent-files.ts"), (m) => m.agentFilesSite(ctx)),
};
