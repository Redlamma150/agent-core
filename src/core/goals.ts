import type { EventBus } from "../api/events.js";
import type { Db } from "../db/index.js";
import { NotFoundError, type Task } from "./tasks.js";

export const GOAL_STATUSES = ["active", "achieved", "archived"] as const;
export type GoalStatus = (typeof GOAL_STATUSES)[number];

/** How many of the goal's other tasks an agent is told about, so a big goal does not inflate every prompt. */
export const MAX_LISTED_TASKS = 15;

export interface Goal {
  id: number;
  name: string;
  /** What success looks like, in the owner's words. May be empty. */
  success: string;
  status: GoalStatus;
  created_at: string;
  updated_at: string;
  /** All the goal's tasks that are not in the trash. */
  total: number;
  /** Merged and not reverted. */
  merged: number;
  /** Waiting for the owner: an approval or a blocked task. */
  needs: number;
  /** Queued or being worked on. */
  active: number;
}

export interface GoalPatch {
  name?: string;
  success?: string;
  status?: GoalStatus;
}

/** A goal action the owner should read about; the message is in Hebrew. */
export class GoalError extends Error {}

const SELECT = `SELECT g.id, g.name, g.success, g.status, g.created_at, g.updated_at,
  COUNT(t.id) AS total,
  COUNT(CASE WHEN t.status = 'merged' AND t.reverted_at IS NULL THEN 1 END) AS merged,
  COUNT(CASE WHEN t.status IN ('awaiting_approval','blocked') THEN 1 END) AS needs,
  COUNT(CASE WHEN t.status IN ('received','planning','in_progress') THEN 1 END) AS active
  FROM goals g LEFT JOIN tasks t ON t.goal_id = g.id AND t.deleted_at IS NULL`;

/** Goals group tasks from any project and give the agents the "why" behind a task. */
export class GoalService {
  constructor(private db: Db, private bus?: EventBus) {}

  /** Active goals first, then achieved, then archived; newest first inside each. */
  list(): Goal[] {
    return this.db.prepare(`${SELECT} GROUP BY g.id ORDER BY CASE g.status WHEN 'active' THEN 0 WHEN 'achieved' THEN 1 ELSE 2 END, g.id DESC`).all() as Goal[];
  }

  get(id: number): Goal {
    const goal = this.db.prepare(`${SELECT} WHERE g.id = ? GROUP BY g.id`).get(id) as Goal | undefined;
    if (!goal) throw new NotFoundError(`Goal ${id} not found`);
    return goal;
  }

  /** A goal that can take tasks. */
  requireActive(id: number): Goal {
    const goal = this.get(id);
    if (goal.status !== "active") throw new GoalError(`היעד "${goal.name}" סגור, ולכן אי אפשר לשייך אליו משימות.`);
    return goal;
  }

  create(input: { name: string; success?: string }): Goal {
    const info = this.db.prepare("INSERT INTO goals (name, success) VALUES (?, ?)").run(input.name, input.success ?? "");
    return this.changed(Number(info.lastInsertRowid));
  }

  update(id: number, patch: GoalPatch): Goal {
    const g = this.get(id);
    this.db
      .prepare("UPDATE goals SET name = ?, success = ?, status = ?, updated_at = datetime('now') WHERE id = ?")
      .run(patch.name ?? g.name, patch.success ?? g.success, patch.status ?? g.status, id);
    return this.changed(id);
  }

  /** The goal's part of an agent's prompt, or an empty string for a task without a goal. */
  promptNote(task: Task): string {
    if (task.goal_id === null) return "";
    const goal = this.get(task.goal_id);
    const others = this.db
      .prepare(
        `SELECT t.id, substr(COALESCE(t.title, t.description), 1, 80) AS title, t.status, t.reverted_at, t.project_id, p.name AS project
         FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.goal_id = ? AND t.id <> ? AND t.deleted_at IS NULL ORDER BY t.id DESC`,
      )
      .all(goal.id, task.id) as { id: number; title: string; status: string; reverted_at: string | null; project_id: number; project: string }[];
    const lines = [`\n\nThis task is part of a goal: ${goal.name}`];
    if (goal.success) lines.push(`What success looks like: ${goal.success}`);
    if (others.length > 0) {
      lines.push("Other tasks of this goal, as background only (they are handled separately):");
      for (const o of others.slice(0, MAX_LISTED_TASKS)) {
        lines.push(`- #${o.id}${o.project_id === task.project_id ? "" : ` [project ${o.project}]`} (${o.reverted_at ? "merged, then reverted" : o.status}) ${o.title.replace(/\s+/g, " ")}`);
      }
      if (others.length > MAX_LISTED_TASKS) lines.push(`and ${others.length - MAX_LISTED_TASKS} more`);
    }
    lines.push(`Use the goal to make better choices. Do only task ${task.id}, not the rest of the goal.`);
    return lines.join("\n");
  }

  private changed(id: number): Goal {
    this.bus?.publish({ type: "goal.updated", data: { id } });
    return this.get(id);
  }
}
