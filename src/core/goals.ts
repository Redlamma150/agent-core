import type { EventBus } from "../api/events.js";
import type { Db } from "../db/index.js";

export type GoalStatus = "active" | "done" | "archived";

export interface Goal {
  id: number;
  title: string;
  description: string;
  parent_id: number | null;
  status: GoalStatus;
  done_at: string | null;
  created_at: string;
  updated_at: string;
  /** Tasks that serve this goal, not counting deleted ones. */
  tasks_total: number;
  tasks_merged: number;
  /** Tasks still on their way: queued, planning, building or waiting for approval. */
  tasks_open: number;
  tasks_blocked: number;
}

export class GoalError extends Error {}
export class GoalNotFoundError extends Error {}

const COLS = "g.id, g.title, g.description, g.parent_id, g.status, g.done_at, g.created_at, g.updated_at";
const STATS =
  "(SELECT COUNT(*) FROM tasks t WHERE t.goal_id = g.id AND t.deleted_at IS NULL) AS tasks_total," +
  " (SELECT COUNT(*) FROM tasks t WHERE t.goal_id = g.id AND t.deleted_at IS NULL AND t.status = 'merged' AND t.reverted_at IS NULL) AS tasks_merged," +
  " (SELECT COUNT(*) FROM tasks t WHERE t.goal_id = g.id AND t.deleted_at IS NULL AND t.status IN ('received','planning','in_progress','awaiting_approval')) AS tasks_open," +
  " (SELECT COUNT(*) FROM tasks t WHERE t.goal_id = g.id AND t.deleted_at IS NULL AND t.status IN ('blocked','stopped')) AS tasks_blocked";

export const MAX_GOAL_DEPTH = 3;

export interface GoalInput {
  title: string;
  description?: string;
  parent_id?: number | null;
}

export interface GoalPatch {
  title?: string;
  description?: string;
  parent_id?: number | null;
  status?: GoalStatus;
}

export class GoalService {
  constructor(private db: Db, private bus?: EventBus) {}

  /** Active goals first, then done; archived only when asked for. Newest first inside each group. */
  list(includeArchived = false): Goal[] {
    const where = includeArchived ? "" : "WHERE g.status != 'archived'";
    return this.db
      .prepare(`SELECT ${COLS}, ${STATS} FROM goals g ${where} ORDER BY CASE g.status WHEN 'active' THEN 0 WHEN 'done' THEN 1 ELSE 2 END, g.id DESC`)
      .all() as Goal[];
  }

  get(id: number): Goal {
    const g = this.db.prepare(`SELECT ${COLS}, ${STATS} FROM goals g WHERE g.id = ?`).get(id) as Goal | undefined;
    if (!g) throw new GoalNotFoundError(`goal ${id} not found`);
    return g;
  }

  /** The tasks that serve a goal, newest first, with their project name. */
  tasks(id: number): { id: number; title: string | null; description: string; status: string; project_name: string; updated_at: string }[] {
    this.get(id);
    return this.db
      .prepare("SELECT t.id, t.title, t.description, t.status, p.name AS project_name, t.updated_at FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.goal_id = ? AND t.deleted_at IS NULL ORDER BY t.id DESC LIMIT 200")
      .all(id) as never;
  }

  create(input: GoalInput): Goal {
    const parent = input.parent_id ?? null;
    if (parent !== null) this.checkParent(null, parent);
    const info = this.db.prepare("INSERT INTO goals (title, description, parent_id) VALUES (?, ?, ?)").run(input.title, input.description ?? "", parent);
    return this.changed(Number(info.lastInsertRowid));
  }

  update(id: number, patch: GoalPatch): Goal {
    const g = this.get(id);
    if (patch.parent_id !== undefined && patch.parent_id !== null) this.checkParent(id, patch.parent_id);
    const status = patch.status ?? g.status;
    this.db
      .prepare("UPDATE goals SET title = ?, description = ?, parent_id = ?, status = ?, done_at = CASE WHEN ? = 'done' THEN COALESCE(done_at, datetime('now')) ELSE NULL END, updated_at = datetime('now') WHERE id = ?")
      .run(patch.title ?? g.title, patch.description ?? g.description, patch.parent_id === undefined ? g.parent_id : patch.parent_id, status, status, id);
    return this.changed(id);
  }

  /** Puts a task under a goal, or takes it out with null. A task can join only an active goal. */
  assignTask(taskId: number, goalId: number | null): void {
    if (goalId !== null && this.get(goalId).status !== "active") throw new GoalError("אפשר לשייך משימה רק ליעד פעיל.");
    const info = this.db.prepare("UPDATE tasks SET goal_id = ?, updated_at = datetime('now') WHERE id = ?").run(goalId, taskId);
    if (info.changes === 0) throw new GoalNotFoundError(`task ${taskId} not found`);
    this.bus?.publish({ type: "task", data: { id: taskId } });
  }

  /** A new task may name only an active goal. */
  checkAssignable(goalId: number): void {
    if (this.get(goalId).status !== "active") throw new GoalError("אפשר לשייך משימה רק ליעד פעיל.");
  }

  private checkParent(id: number | null, parentId: number): void {
    if (id !== null && parentId === id) throw new GoalError("יעד לא יכול להיות תת יעד של עצמו.");
    let depth = 1;
    let up: number | null = parentId;
    const seen = new Set<number>();
    while (up !== null) {
      if (up === id) throw new GoalError("השינוי יוצר לולאה בין היעדים.");
      if (seen.has(up)) break;
      seen.add(up);
      up = this.get(up).parent_id;
      depth++;
    }
    if (depth > MAX_GOAL_DEPTH) throw new GoalError(`אפשר לקנן יעדים עד ${MAX_GOAL_DEPTH} רמות.`);
  }

  private changed(id: number): Goal {
    this.bus?.publish({ type: "goal", data: { id } });
    return this.get(id);
  }
}

/**
 * The goal behind a task, for the planner's and builder's prompts: its title, the owner's description and the goals
 * above it, so the agents know why the task exists and not only what it says. Empty when the task serves no goal.
 */
export function goalContext(db: Db, goalId: number | null): string {
  if (goalId === null) return "";
  const chain: { title: string; description: string; parent_id: number | null }[] = [];
  let id: number | null = goalId;
  while (id !== null && chain.length < MAX_GOAL_DEPTH + 1) {
    const g = db.prepare("SELECT title, description, parent_id FROM goals WHERE id = ?").get(id) as { title: string; description: string; parent_id: number | null } | undefined;
    if (!g) break;
    chain.push(g);
    id = g.parent_id;
  }
  if (chain.length === 0) return "";
  const [own, ...above] = chain;
  const lines = [`This task serves the owner's goal "${own!.title}".${own!.description ? ` The goal: ${own!.description}` : ""}`];
  if (above.length > 0) lines.push(`That goal is part of: ${above.map((g) => `"${g.title}"`).join(" > ")}.`);
  lines.push("Keep the work in line with this goal. Do not do work for the goal that the task did not ask for.");
  return `\n\n${lines.join("\n")}`;
}
