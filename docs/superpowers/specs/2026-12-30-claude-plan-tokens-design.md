# M33: token control against the Claude plan (phase 5)

Rafael's feedback on 2026-12-30: agent-core runs on the same Claude subscription he uses in Claude Code, so it needs control in terms of that plan. Approved with the full plan.

- `QuotaService.ceiling(kind)` / `setCeiling`: defaults 70% (5 hour) and 85% (7 day); 100 disables. `overCeiling()` returns the window over its ceiling (the later reset when both). Snapshots carry `updated_at` and `ceiling`.
- `Pipeline.run`: a task in a working stage is not started while over the ceiling; it waits with `pause_reason = 'ceiling'` until the reset plus a minute. `continueTask` passes `force` so the owner's explicit continue is not held back.
- `MonthlyBudgets` (`src/core/budgets.ts`): optional monthly token budgets per agent role and per goal, stored in settings. `check()` is called before each agent call from `executeAgent`: a once-a-month warning at 80% (note and `budget_warning` event, pushed without task content), and at 100% an outcome `paused` with reason `budget` until the first of next month. Raising a budget reschedules the waiting tasks to now.
- API: `GET /usage/claude`, `PUT /budgets`, and ceilings on `/settings`.
- Tests: `tests/tokens.test.ts`. The quota tests turn the ceiling off, because their refusal leaves the window at 100% while real time does not move.
