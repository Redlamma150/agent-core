# Conversation, subtasks and assignee (M30) Implementation Plan

**Goal:** A conversation on each task that the agents read, subtasks linked to a parent, and who has the ball.

**Spec:** docs/superpowers/specs/2026-12-20-conversation-subtasks-design.md

## Global Constraints

- Code and comments in English; text the owner sees in Hebrew. No new dependencies.
- Branch `m30-issues`; no merge to main without Rafael's approval.
- Comments 1-5000 characters. Subtasks nest one level.

## Review Focus

1. An existing database opens: `task_comments` is created and `tasks.split_parent_id` is added as null.
2. The parent's status never changes because of a subtask.
3. Agents' own comments never reach a prompt; the operator's do, marked as passed on.
4. Assignee stays correct for every status (merged has none).

### Task 1: Storage and services
- [x] `task_comments` table, `tasks.split_parent_id`; `CommentService` (`list`, `add`, `promptNote`), `subtaskNote`, `subtaskCounts`; `TaskService.createSubtask`
- [x] Tests in `tests/comments.test.ts`

### Task 2: Pipeline and operator
- [x] Comments and the subtask note in planner and builder prompts; planner and builder post comments; duplicate keeps the parent
- [x] Operator tools `comment_task`, `create_subtask`; `operator.md`

### Task 3: API
- [x] `GET/POST /tasks/:id/comments`, `GET/POST /tasks/:id/subtasks`; task rows carry `split_parent_id`, subtask counts and `assignee`

### Task 4: App
- [x] "שיחה" tab, subtasks card and sheet, parent link, "אצל:" line, card line; `FLOW.md` 2.12
- [x] `npm run typecheck`, `npm test`, app `tsc` and `vite build`
