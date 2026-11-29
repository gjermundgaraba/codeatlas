---
name: architecture
description: "Principles for modular, acyclic architecture in codeatlas, the boundary between CLI code and the codebase-atlas skill's instructions, and structural smells. Use when designing a feature or refactor, deciding where code or state belongs, wiring modules or layers, or reviewing a change's structure. Not for language- or framework-specific idioms."
---

# Architecture

Keep the system made of small, general, acyclic modules that compose cleanly. Inspect the codebase for its current folders and boundaries rather than assuming a fixed layout. Repository-specific invariants and deliberate exceptions in `AGENTS.md` take precedence.

## Acyclic layers and dependency direction

Separate concerns into clear layers from low-level I/O and isolated primitives (file, git and parser access) up through standalone capabilities (fact extraction, content parsing, queries), orchestration (stages, `check`, the site build), and thin external surfaces (the `atlas` CLI, the static site's browser code).

- **Dependencies point strictly downward:** Lower layers know nothing about higher layers or specific product flows. Never import upward, never introduce a cycle between modules, and never paper over a cycle with a mutable late-bound link box or service locator.
- **Thin surfaces:** CLI commands and browser code map inputs and outputs onto the modules below. Keep domain rules below the surface layer.
- **Orchestration sits on top:** Multi-step workflows compose lower primitives from above—never underneath shared capabilities.

## Code vs agent instructions

Put **hard boundaries** in code: what `atlas check` verifies, the stage handoffs, and the integrity of an atlas's content.

Put **judgement, guidance, and multi-step phases** in the `codebase-atlas` skill and its stage briefs instead of encoding narrow process rules as rigid state machines in the CLI. Do not hardcode phases, prompt gates, or fallback branches in code just to make an agent's behavior strictly deterministic or exhaustively testable—a workflow should guide an agent through simple composable phases, not lock it into a bespoke engine.

## General primitives over narrow rules

Build core modules around general, composable primitives rather than baking narrow use-case rules, fallbacks, or hardcoded conventions into lower layers, such as one target repository's layout or framework.

- **One capability per module:** Reject god modules and grab-bag dependency objects that bundle unrelated concerns together. When a module or function pulls in many unrelated dependencies, split its responsibilities or move the wiring to the composition root, the command that composes them.
- **No special handling for unlikely corner cases:** When a clean, simple design has a harmless outcome on a rare input or edge case, accept that outcome. Do not add branches, extra state, fallbacks, comments, or tests to guard against it unless the failure breaches a hard boundary (a check that lets an unverified atlas pass, lost or corrupted atlas content, or a rule in `AGENTS.md`).
- **Delete instead of wrapping:** Keep no compatibility shims, dead hooks left "for later", or fallback branches "just in case". Every wrapper around a third-party library must earn its indirection over calling it directly.

## Structural standards

- **Explicit state models:** Prefer discriminated/tagged unions over empty-string sentinels, ambiguous nullable combinations, or parallel booleans that must stay in sync.
- **Separate typed storage for distinct domain entities:** An atlas's storage is its files. Give each kind of atlas file (each facts file, walkthroughs, views, changes, audits, `atlas.json`) its own typed shape so its invariants are explicit, and share pure helper functions rather than folding unrelated kinds into one generic shape. Content agents write is still judged by `atlas check`, whose problems are the contract.
- **One owner and one cache per fact:** Compute a fact or rule in one place and derive the rest from it, as `citationGroups` in `lib/content.mjs` serves both `check` and the site. Avoid a second copy in another module, file or in-memory map that can drift, and read a fact once per command instead of keeping layers that each cache it.
- **One execution model to the boundary:** Keep domain logic in one execution model all the way to true foreign boundaries (the TypeScript compiler API, marked, the likec4 CLI, the DOM). Avoid Effect-to-Promise-to-Effect round-trips within our own code, which lose typed errors and obscure control flow.
