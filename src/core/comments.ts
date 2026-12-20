import type { EventBus } from "../api/events.js";
import type { Db } from "../db/index.js";
import { NotFoundError } from "./tasks.js";

export const COMMENT_AUTHORS = ["owner", "operator", "planner", "builder", "tester", "red_team", "system"] as const;
export type CommentAuthor = (typeof COMMENT_AUTHORS)[number];

export interface Comment {
  id: number;
  task_id: number;
  author: CommentAuthor;
  body: string;
  created_at: string;
}

export const MAX_COMMENT = 5000;
/** How many of the owner's comments reach an agent's prompt, newest kept, so a long thread does not swell every run. */
export const MAX_PROMPT_COMMENTS = 10;
const PROMPT_COMMENT_CHARS = 1500;

/** The conversation on a task: the owner writes, the agents answer with what they planned and did. */
export class CommentService {
  constructor(private db: Db, private bus?: EventBus) {}

  list(taskId: number): Comment[] {
    this.requireTask(taskId);
    return this.db.prepare("SELECT id, task_id, author, body, created_at FROM task_comments WHERE task_id = ? ORDER BY id").all(taskId) as Comment[];
  }

  add(taskId: number, author: CommentAuthor, body: string): Comment {
    this.requireTask(taskId);
    const text = body.trim().slice(0, MAX_COMMENT);
    if (!text) throw new Error("empty comment");
    const info = this.db.prepare("INSERT INTO task_comments (task_id, author, body) VALUES (?, ?, ?)").run(taskId, author, text);
    const comment = this.db.prepare("SELECT id, task_id, author, body, created_at FROM task_comments WHERE id = ?").get(Number(info.lastInsertRowid)) as Comment;
    this.bus?.publish({ type: "comment", data: { task_id: taskId, id: comment.id } });
    return comment;
  }

  /**
   * The owner's comments for an agent's prompt, oldest of the kept ones first. Comments the operator wrote on the
   * owner's behalf count too. Agents' own comments are left out: they already have their plan and results.
   */
  promptNote(taskId: number): string {
    const rows = this.db
      .prepare("SELECT author, body, created_at FROM task_comments WHERE task_id = ? AND author IN ('owner','operator') ORDER BY id DESC LIMIT ?")
      .all(taskId, MAX_PROMPT_COMMENTS) as { author: string; body: string; created_at: string }[];
    if (rows.length === 0) return "";
    const lines = ["\n\nComments the owner wrote on this task (oldest first). Take them into account; the newest wins where they disagree:"];
    for (const r of rows.reverse()) {
      const text = r.body.length > PROMPT_COMMENT_CHARS ? `${r.body.slice(0, PROMPT_COMMENT_CHARS)}…` : r.body;
      lines.push(`- ${r.created_at}${r.author === "operator" ? " (passed on by the operator)" : ""}: ${text.replace(/\s+/g, " ")}`);
    }
    return lines.join("\n");
  }

  private requireTask(taskId: number): void {
    if (!this.db.prepare("SELECT 1 FROM tasks WHERE id = ?").get(taskId)) throw new NotFoundError(`Task ${taskId} not found`);
  }
}

/** Subtask counts for a parent: all not in the trash, and merged (not reverted). */
export function subtaskCounts(db: Db, parentId: number): { total: number; merged: number } {
  return db
    .prepare("SELECT COUNT(*) AS total, COUNT(CASE WHEN status = 'merged' AND reverted_at IS NULL THEN 1 END) AS merged FROM tasks WHERE split_parent_id = ? AND deleted_at IS NULL")
    .get(parentId) as { total: number; merged: number };
}

/**
 * For a subtask's agents: what the parent asks for and what its other subtasks cover, so the agent does its own part
 * and not its siblings'. Empty for a task that is not a subtask.
 */
export function subtaskNote(db: Db, task: { id: number; split_parent_id: number | null }): string {
  if (task.split_parent_id === null) return "";
  const parent = db.prepare("SELECT id, description FROM tasks WHERE id = ?").get(task.split_parent_id) as { id: number; description: string } | undefined;
  if (!parent) return "";
  const siblings = db
    .prepare("SELECT id, substr(COALESCE(title, description), 1, 80) AS title, status FROM tasks WHERE split_parent_id = ? AND id <> ? AND deleted_at IS NULL ORDER BY id")
    .all(parent.id, task.id) as { id: number; title: string; status: string }[];
  const lines = [`\n\nThis task is a subtask of task ${parent.id}. Task ${parent.id} asks for: ${parent.description.slice(0, 2000)}`];
  if (siblings.length > 0) {
    lines.push("Its other subtasks are handled separately:");
    for (const s of siblings.slice(0, 15)) lines.push(`- #${s.id} (${s.status}) ${s.title.replace(/\s+/g, " ")}`);
  }
  lines.push(`Do only task ${task.id}, not the rest of task ${parent.id}.`);
  return lines.join("\n");
}
