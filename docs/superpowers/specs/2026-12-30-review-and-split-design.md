# M31: tester, red team and split proposals (phase 3b)

Approved by Rafael on 2026-12-30 as part of the full plan (artifact "agent-core עיצוב ותוכנית").

## Goal
Paperclip-style review before the owner sees work: a tester on every build, a red team on sensitive work, and a planner that can propose splitting a big task into subtasks, which the owner approves.

## Design
- New roles use the existing handoff contract. Reviewers always return `status: "done"`; problems go in `open_items`, and `needs_approval: true` means "must be fixed before merging".
- Reviewer tools: Read, Grep, Glob and Bash limited to the project's checks and read-only git. No Edit or Write.
- Pipeline: build -> commit -> project tests -> tester. While rounds are left (`review.rounds`, default 1), blocking problems send the work back to the builder with the list. On the final round the red team runs when `review.red_team` is `always`, or `auto` and the work is sensitive (flagged task, planner's `needs_approval`, or a sensitive path).
- Verdicts are saved as steps, posted to the task conversation, and added to the approval request.
- Handoff gains optional `subtasks` (planner only). Two or more on a task that is not a subtask -> approval of kind `split`. Approve: parent -> `stopped` with `pause_reason = 'split'`, subtasks created and started. Decline: parent -> `in_progress`, built as one task; never asked again.
- Settings: `review.tester`, `review.red_team`, `review.rounds`, exposed on `/settings`.
- Team: tester and red team become active (an older database is updated on start) and can be paused or routed to another model like the planner and builder. A paused reviewer is skipped.

## Tests
`tests/review.test.ts`: tester verdict in approval and conversation, send back and fix, rounds exhausted, minor remarks, off and paused, red team modes, red team once after tester, sensitivity rules, split ask / approve / decline / subtask.
