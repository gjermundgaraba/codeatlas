# Handoff

What passes between the threads that work in the repository: what a spec review brief holds, when a ticket thread reports and in what shape, and who merges. The coordinator is the agent in the project's Amp Space that starts one ticket thread per issue and posts in the Space; a ticket thread starts its own review threads, and every thread reports to the thread that started it.

## A spec review brief

The ticket thread starts the spec review thread as `ticket-spec` says. Its brief holds:

- the repository, and that it loads the `spec-review` skill;
- the issue's key and title, and a link to the spec;
- the files the spec changes, on origin's main;
- the requester's words, quoted, as the ticket brief gave them;
- the neighbouring tickets;
- the reply line: "When finished, use send_thread_message to send your findings to thread `<ticket thread ID>`, the most important first. Include the same findings in your final response."

The no-comments and deslop review briefs are in `landing-a-change`.

## When to report

A ticket thread replies to the coordinator twice: once its spec is reviewed, with the decisions it made, if it writes one; and once its PR has merged and the issue's "Done when" is met. It also reports at once when the check on the deployed service fails.

## The report

A ticket thread's report starts with `Worker report from <thread URL>:`, has screenshots attached as media, and holds four parts:

- **Result:** what merged, with the PR link and the issue Done, what changed, and why it had no spec, if none; then each check it ran and what it showed; then what it took or rejected from each review and bot comment, and why.
- **Not done:** what it skipped, and why.
- **Where:** the merge commit on main.
- **Next:** what a person must do, and rebase notes for neighbours.

Name each choice the thread made by itself plainly: the coordinator lists them in its merge post for a person to veto.

A spec report holds the spec's link, the decisions the spec made, each in one line, and whose yes it waits for, if anyone's.

## Who merges

Nothing reaches main except through a merged PR, and the ticket thread merges its own, as `landing-a-change` says. Ship means open or update the PR.
