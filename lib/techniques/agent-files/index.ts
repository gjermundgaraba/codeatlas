import { lazy, type Technique } from "../technique.ts";

export const agentFiles: Technique<unknown, "agentfile"> = {
  content: [{ dir: "agent-files" }],
  embeds: { agentfile: { diagram: false, files: ["agent-files/{}"] } },
  site: (ctx) => lazy(() => import("./agent-files.ts"), (m) => m.agentFilesSite(ctx)),
};
