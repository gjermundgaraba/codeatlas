---
name: landing-a-change
description: "The order a change follows from finished code to a merged pull request: verify, push, a no-comments pass and a deslop review thread, the PR, the bot review loop and merging on green checks. Load it once a change is built, when told to ship, and for \"Ready to merge\" when a PR you own gets new comments."
---

# Landing a change

Load the `review-findings` skill with this one.

## The order

1. Run the verify command AGENTS.md names, then check the change by hand with the project's verification skill, end to end where the skill can run it. Say in your report what you ran and what you could not run. When the project has no verification skill yet, write one with the `create-verification-skill` skill; when the skill no longer matches the app, fix it with `maintain-verification-skill`.
2. Push the branch.
3. Start one fresh thread with `create_thread`, with the model, effort and features AGENTS.md's "Review threads" names for the no-comments pass, to run the `no-comments` skill on the pushed branch. Its prompt names the repository and the branch, pre-approves encoding each constraint comment as the cheapest in-scope type, runtime check, test or lint rule, asks it to push what it accepts to that branch, and asks it to reply to you with its report. Wait for its reply and pull its commits before step 4, so the review sees the branch that merges.
4. Start one fresh thread with `create_thread` to review the pushed branch. Its prompt is the text below, word for word, with SCOPE/DIFF replaced by the repository and the branch and OUTCOME by the issue's "Done when" and the requester's words, quoted, followed only by a line that asks it to reply to you with its findings:

   > Use the deslop and architecture skills to review SCOPE/DIFF for correctness and worthwhile simplifications in code and architecture. The change exists to reach this outcome: OUTCOME. Judge the branch against that outcome, not against its own mechanism, and question every part of it: could less reach the outcome, by dropping pieces, or with no code at all, such as a setting in config, the tracker or a platform? Identify concrete opportunities to improve maintainability, reduce hand-rolled solutions, cut special handling for unlikely corner cases, and remove product or code constraints that are unnecessarily restrictive (including agent behavior better left to prompts or skills). Do not assume all requirements and special cases need to be maintained, especially if removing them opens up opportunities. For each finding, say what to change, roughly how much it removes, and the tradeoff. List the alternatives you ruled out, each with how much it would remove and why it loses. Do not edit files.

5. Handle its findings with the `review-findings` skill, and push again.
6. Open the PR, and set the issue In Review as `linear-issues` says. Subscribe to the PR's checks and comments so a result wakes you.

When a PR was opened without steps 3 to 5, run them now. New comments on a PR don't restart them: handle those as "Ready to merge" says.

## Ready to merge

A PR is fully ready once every CI check on its head commit is green or skipped, every bot and human comment is fixed or answered, and it merges cleanly with the latest main.

- Merge or rebase main into the PR only when it conflicts: each push costs a full CI run.
- Keep the bot loop short. Handle the bots' comments with the `review-findings` skill in one push, and answer each one you don't act on, on the PR, with a reason. Don't wait for the bots to review again or resolve their comments. When a later bot round names a real bug or a design problem, fix it; answer anything else and merge.
- Human comments always get fixed or answered.

Merge it once it is fully ready. After the merge, check the deployed change with the project's live-check skill if it has one; that skill says how to tell the change is live, since a check before the rollout sees the old version. Then set the issue Done, and report as `.agents/handoff.md` says.
