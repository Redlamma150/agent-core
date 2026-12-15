# M29: Goals (phase 2 of the Paperclip-style plan)

Approved by Rafael in chat on 2026-12-15.

**Intent.** Every task can belong to a goal, and the agents get the goal's context on every run, so the owner does not
explain the same background again and can see how much is left.

**Goals.** Create, edit and close goals from the phone; attach new and existing tasks; show progress; give the planner and
builder the goal in their prompt; let the operator see goals and attach tasks to them.

**Non-goals.** Budgets per goal (phase 5), a new bottom bar or dashboard (phase 6), subtasks (phase 3), sub-goals, due dates.

**Anti-goals.** An agent that starts doing other tasks of the goal. A small fix that cannot be sent because it has no goal.

**Behaviour**
- A goal has a name, "what success looks like" (one or two sentences, may be empty) and a status: active, achieved, archived. Only the owner closes a goal.
- A goal can hold tasks from several projects. An agent sees the titles of tasks in other projects, never their code.
- "No goal" is always possible. Existing tasks start without one and can be attached from the task screen, in any state.
- New tasks can only be attached to an active goal. Closing a goal keeps its tasks attached.
- Follow-up and duplicate inherit the goal.
- Progress = merged tasks out of all the goal's tasks. A reverted merge does not count as merged. Trashed tasks are not counted at all.
- The operator lists goals and attaches new tasks to them. It creates a goal only when the owner asks, and cannot close one.

**Approaches**
1. *Goals across projects* (picked): "launch version 1.0" covers a site and an app. Costs: task titles cross project borders.
2. *A goal inside one project*: simpler and isolated, but such a launch splits into two goals.

**Left to the builder (my calls).** The prompt lists at most 15 other tasks of the goal, newest first. Goals are archived, never deleted.
