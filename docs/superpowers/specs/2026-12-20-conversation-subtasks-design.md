# M30: Conversation, subtasks and assignee (phase 3a of the Paperclip-style plan)

Rafael asked on 2026-12-20 to build phase 3 in this thread ("כן, תבנה כאן"). Phase 3 is split in two so each PR stays reviewable:
3a (this one) is the conversation, subtasks and the assignee; 3b is the tester and red-team agents and the planner proposing subtasks.

**Intent.** Talk to the agents about a task instead of rewriting it, split big work into parts that run on their own, and see
at a glance who has the ball.

**Goals.** A comment thread on every task that the planner and builder read; owner-created subtasks linked to a parent;
an "assignee" derived from the task's stage; operator tools for both.

**Non-goals.** A comment waking an agent (phase 4, heartbeats). The planner splitting work by itself, the tester, the red team (3b).
Changing the task state machine. Nested subtasks.

**Anti-goals.** A parent task that changes state because of its subtasks. Agents reading each other's comments as instructions.

**Behaviour**
- Authors: owner, operator (passing on the owner's words), planner, builder; tester and red_team are reserved for 3b; system.
- The planner posts its plan (summary and steps) after planning; the builder posts its summary when it hands over for approval.
- The planner and builder prompts carry the owner's (and operator's) last 10 comments, oldest first, each cut at 1500 characters, with "the newest wins". Agents' own comments are left out.
- A subtask takes the parent's project, goal and flagged state, records a step on both tasks, and starts unless held. The parent is never changed.
- A subtask's prompts say what the parent asks for and list up to 15 siblings, with "do only this task". A duplicate of a subtask stays under the same parent.
- Subtasks nest one level; a task in the trash takes no new subtasks.
- Assignee = planner for received and planning, builder for in progress, owner for awaiting approval, blocked and stopped, none when merged. It is computed, not stored.

**Approaches**
1. *Comments as context, owner-created subtasks, derived assignee* (picked): no state machine change, nothing for the owner to maintain.
2. *Stored assignee and planner-made subtasks now*: closer to Paperclip, but needs new task states (a parent waiting on children) and a split approval. Left for 3b, once the conversation is in use.
