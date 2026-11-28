# Quick brief: a one-pass overview in under half an hour

You are writing a fast first overview of the repository at {{TARGET}} for {{READER}}, in one pass and without the full pipeline. It is a baseline: useful today, unverified, and replaced later by the guide and wiki. It goes in the same atlas at {{ATLAS}}, so the site shows it next to anything else that exists.

Work read-only on the target. Write only `{{ATLAS}}/content/pages/overview.md` and `{{ATLAS}}/content/views/overview-map.html`.

## Do

1. Read `{{ATLAS}}/facts/SUMMARY.md` and `{{ATLAS}}/facts/repo-map.md` (run `node <codeatlas>/bin/atlas.mjs analyze` from {{ATLAS}} first if they are missing), the README, any contributor or agent guide (AGENTS.md, CLAUDE.md, CONTRIBUTING), the entry points, and the release or deploy files.
2. Write `overview.md` with frontmatter `kind: overview`, `navTitle: Quick overview`, `order: 0`, `summary: One-pass overview, not yet audited`, and sections: what it is; the main parts, one bullet each with its folder; how one typical unit of work flows (a request for a service, a command run for a CLI, a call for a library), as numbered steps; how to run, test and release or deploy it; where to start reading. Cite what you open with ⟦path#La-Lb⟧, where the path is relative to the target's root; it costs little and `atlas check` keeps it honest.
3. Draw `overview-map.html`, a component map as an HTML fragment (no `<html>` or `<head>`; the site loads it in its own iframe, which provides the variables below but not the page's styles) that colors itself only with the CSS variables `--foreground`, `--muted-foreground`, `--background`, `--muted`, `--border`, `--link` and `--chart-1` to `--chart-5`, so it follows light and dark mode, with nodes for the main parts and edges only where you saw an import or a call. Embed it in the main-parts section with `![Component map](view:overview-map)`, on its own line.
4. Run `node <codeatlas>/bin/atlas.mjs build --no-model` from {{ATLAS}} and fix every problem it lists for your page. `--no-model` skips the model, whose starter files stay unfinished until the model stage runs.

The parts most likely to be wrong in a one-pass overview are diagram edges and what it leaves out, so end the page with `## Not covered`, listing the modules from SUMMARY.md the overview does not mention. Your final message says which parts you are least sure of.
