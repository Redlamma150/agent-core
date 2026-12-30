# M32: wake on comment, parallel runs and routines (phase 4)

Approved by Rafael on 2026-12-30 with the full plan.

- `Pipeline` queue: a list of pending runs and up to `run.parallel` slots (1 to 3, default 1). A task is never started while another task of its project runs. `idle()` resolves when nothing is running or pending.
- `Pipeline.wake(taskId)`: a comment from the owner or the operator continues a blocked task, or a stopped one that is not a split parent. Off with `wake.on_comment = off`.
- `RoutineService` and table `routines`: hourly (every N hours, aligned to hours divisible by N), daily at HH:MM, weekly on a weekday at HH:MM, local time. Each run creates an ordinary task with the routine's project, goal and flag and starts it. A run is skipped while the previous task is open. Re-enabling or rescheduling counts from now. The scheduler's 30 second tick calls `runDue`.
- API: `/routines` CRUD and run now; `/settings` gains `run_parallel` and `wake_on_comment`; the comment response gains `woke`.
- Operator: `list_routines`, `create_routine`.
- Tests: `tests/wakeups.test.ts`.
