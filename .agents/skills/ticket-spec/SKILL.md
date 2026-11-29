---
name: ticket-spec
description: "Gjermund's principles for a codeatlas change's spec: how simple, how far to design for the future, when breaking changes are fine. Load it when starting a change to codeatlas, to decide whether it needs a spec, before writing or revising one, and when reviewing one. Not for building the change or reviewing its code."
---

# Ticket spec

A change gets a reviewed spec before any code, unless it is small: the change is obvious, adds no part, state, setting, stage or CLI command, and stays out of the critical parts in principle 6, such as a one-line fix or a wording change. A small change goes straight to the build.

## Writing a spec

1. Load the `architecture` skill so the design stays clean, layered, and modular.
2. For a feature, plan and design it. For a bug, reproduce it and find the root cause, then spec the change.
3. Choose the design by the principles below.
4. Write the spec as a Linear document on the change's issue, not as a comment, and add a comment on the issue that links it. The `linear-issues` skill says where the issue lives; file one first if the change has none.
5. Start one fresh thread with `create_thread` that loads this skill and reviews the spec as "Reviewing a spec" says. Give it the issue, the spec and the requester's words.
6. Handle its findings with the `review-findings` skill and update the spec. Then build without waiting for a go-ahead, unless the requester said the spec waits for their approval.

## Principles

These are Gjermund's preferences, said about cosmos-bot and applied here, with his words in quotation marks. They choose between designs that all work. Where another skill holds the method, the principle names it.

1. **Simple, simple, simple.** Pick the design with the least to know: the fewest parts, states, settings, copies and special cases. He said "just keep things simple, simple, simple", and "I want this repo to become simpler so I don't want to add complexity." Simple means less to understand, not fewer lines or a smaller diff: a shared module is simpler where it replaces two drifting copies of one rule, as `citationGroups` in `lib/content.mjs` serves both `check` and the site. The method is in `principle-subtract-before-you-add` and `principle-minimize-reader-load`.

2. **General, composable modules designed for the future.** He wants to avoid unnecessary complexity "but design for the future", with "robust, general modules that don't hardcode a million rules, fallbacks and convoluted logic to fit a narrow set of use cases". Of a simple design he asked: "Is this the correct way to do this for a generalized system that matches future needs that have been discussed and that are in the backlog/progress/etc?" In codeatlas the CLI computes facts and checks content, and judgement lives in the `codebase-atlas` skill and its stage briefs: put guidance and multi-step judgement there instead of in rigid code (see the `architecture` skill). Check the design against the open issues of the codeatlas project in Linear and what Gjermund has said is coming, and say which ones each choice was checked against. When a simple option fits them all, take it—do not build speculative generality ahead of need. When the simple option would force one of them into a redesign, the fuller general design is the simple one.

3. **No special handling for unlikely corner cases.** He said "Just keep it simple, i dont want to add a bunch of logic and complexity for corner cases" and "This is exactly the kind of weird corner case that is so unlikely to happen that I absolutely dont want special handling for it." Do not add branches, state, fallbacks, comments, or tests for unlikely inputs or edge cases—and do not frame harmless incidental behavior of the simplest design as a feature or a formal decision to preserve. The only exception is a corner case that breaches a hard boundary (principle 6).

4. **Churn and breaking changes are fine.** "churn and breaking changes are fine." Keep no old shape or compatibility path only to avoid a break: change every caller, brief and doc, and delete the old way in the same change, as `principle-migrate-callers-then-delete-legacy-apis` says. codeatlas has no deployment; the only stored data is the atlases people have already built. When a change alters what an atlas holds, say in the spec what an existing atlas must rerun, and keep no code to read the old shape. Claim ids are the deliberate exception AGENTS.md names.

5. **The change can include the refactor.** He has asked for an elegant, simple design, and a change can include the refactoring that makes it simpler. Put that refactor in the spec instead of bolting the feature onto the old shape (`principle-redesign-from-first-principles`).

6. **No added complexity in the critical parts.** The critical parts are `atlas check` and the handoffs between stages, plus the constraints AGENTS.md lists. A mistake there lets an atlas pass that is not verified, or breaks every stage after it. When a feature seems to need a new state, branch or setting there, look for a design that doesn't. A break that makes them simpler is still welcome.

## Reviewing a spec

Read the spec, the issue and the code the spec changes, load the `architecture` skill, don't edit the spec, and check it against each principle above, the requester's words, AGENTS.md and the repo's other skills. Check the future the spec names in principle 2 against the open issues yourself.

Do not invent or escalate unlikely corner cases that don't cross a critical boundary (principle 3); if the simplest design already handles normal use cleanly, accept its incidental behavior on rare inputs instead of asking for special handling or a veto decision.

Reply with what is wrong, what is missing and what is more complex than it needs to be, the finding with the most impact first. Each finding quotes the spec, names the principle, says what it costs, and gives the simpler alternative when you see one. List separately the questions only Gjermund can answer, written as AGENTS.md's "Questions for Gjermund" says. When nothing is wrong, say so and list what you checked.
