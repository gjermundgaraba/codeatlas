---
name: landing-a-change
description: "The order a codeatlas change follows from finished code to a merged pull request: verify, simplify, push, a no-comments thread, a deslop review thread, the PR, and merging once it is ready. Load it once a change is built, when told to ship, and for \"Ready to merge\" when a PR you own gets new comments."
---

# Landing a change

Ship means open or update the PR, never push to main.

## The order

1. Check the change with the `verify-codeatlas` skill, end to end where the skill can run it. Say in your report what you ran and what you could not run.
2. Run the `simplify-work-package` skill on the change.
3. Push the branch.
4. Start one fresh thread with `create_thread`, with model `openai/gpt-6.2-sol`, effort `high` and features `["fast"]`, to run the `no-comments` skill on the pushed branch. Its prompt names the repository and the branch, pre-approves encoding each constraint comment as the cheapest in-scope check, test or `atlas check` rule, asks it to push what it accepts to that branch, and asks it to reply to you with its report. Wait for its reply and pull its commits before step 5, so the review sees the branch it will merge.
5. Start one fresh thread with `create_thread` to review the pushed branch. Its prompt is the text below, word for word, with SCOPE/DIFF replaced by the repository and the branch, followed only by a line that asks it to reply to you with its findings:

   > Use the deslop and architecture skills to review SCOPE/DIFF for correctness and worthwhile simplifications in code and architecture. Identify concrete opportunities to improve maintainability, reduce hand-rolled solutions, cut special handling for unlikely corner cases, and remove product or code constraints that are unnecessarily restrictive (including agent behavior better left to prompts or skills). Do not assume all requirements and special cases need to be maintained, especially if removing them opens up opportunities. Do not edit files.

6. Handle its findings with the `review-findings` skill, and push again.
7. Open the PR, with the issue's GG number in its title when the change has one, and move the issue as the `linear-issues` skill says.

When a PR was opened without steps 2 to 6, run them now. New comments on a PR don't restart them: handle those as "Ready to merge" says.

## Ready to merge

codeatlas has no CI, so the checks run on your machine. A PR is ready once `npm test` passes on its head commit merged with the latest main, the `verify-codeatlas` checks the change needs pass there, and every comment is fixed or answered.

- Merge or rebase main into the PR only when it conflicts. Another change may have landed first; the one that lands second adapts to it.
- Handle comments with the `review-findings` skill in one push, and answer each one you don't act on, on the PR, with a reason. Human comments always get fixed or answered.

Once the PR is ready, merge it without asking, recheck that main still passes `npm test`, and set the issue to Done once its "Done when" is met.
