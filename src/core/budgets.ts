import type { AgentRole } from "../agents/contract.js";
import type { EventBus } from "../api/events.js";
import type { Db } from "../db/index.js";
import type { SettingsService } from "./settings.js";
import { sqliteTime, type TaskService } from "./tasks.js";

export const BUDGET_WARN = 0.8;

export type BudgetScope = { kind: "agent"; role: AgentRole } | { kind: "goal"; id: number };

export interface BudgetLine {
  scope: "agent" | "goal";
  key: string;
  name: string;
  /** Tokens this calendar month (input + output). */
  used: number;
  /** The monthly budget in tokens, or null when none is set. */
  budget: number | null;
}

export interface BudgetCheck {
  state: "ok" | "warn" | "stop";
  /** The budget that decided the state, when it is not ok. */
  line?: BudgetLine;
}

/** The first moment of the month after `now`, in the computer's local time. */
export function nextMonth(now: Date): Date {
  return new Date(now.getFullYear(), now.getMonth() + 1, 1, 0, 0, 0, 0);
}
const monthStart = (now: Date) => new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);

/**
 * Optional monthly token budgets per agent and per goal (Paperclip-style cost control), on top of each task's own cap.
 * A warning once a month at 80%, and at 100% the work waits for the next month or for a bigger budget, without failing.
 */
export class MonthlyBudgets {
  constructor(private db: Db, private settings: SettingsService, private tasks: TaskService, private bus?: EventBus) {}

  get(scope: BudgetScope): number | null {
    const raw = this.settings.get(key(scope));
    const n = raw === null ? NaN : Number(raw);
    return Number.isInteger(n) && n > 0 ? n : null;
  }

  /** Sets or clears a budget. Raising one lets the tasks that waited for it continue right away. */
  set(scope: BudgetScope, tokens: number | null, now = new Date()): void {
    this.settings.set(key(scope), tokens === null ? null : String(tokens));
    this.settings.set(`${key(scope)}.warned`, null);
    const waiting = this.db.prepare("SELECT id FROM tasks WHERE pause_reason = 'budget' AND deleted_at IS NULL AND status IN ('received','planning','in_progress')").all() as { id: number }[];
    for (const { id } of waiting) this.db.prepare("UPDATE tasks SET scheduled_for = ? WHERE id = ?").run(sqliteTime(now), id);
    this.bus?.publish({ type: "budgets.updated", data: { scope: scope.kind } });
  }

  used(scope: BudgetScope, now = new Date()): number {
    const since = sqliteTime(monthStart(now));
    const row = scope.kind === "agent"
      ? this.db.prepare("SELECT COALESCE(SUM(input_tokens + output_tokens), 0) AS n FROM llm_calls WHERE agent = ? AND created_at >= ?").get(scope.role, since)
      : this.db.prepare("SELECT COALESCE(SUM(c.input_tokens + c.output_tokens), 0) AS n FROM llm_calls c JOIN tasks t ON t.id = c.task_id WHERE t.goal_id = ? AND c.created_at >= ?").get(scope.id, since);
    return (row as { n: number }).n;
  }

  /** Every agent and goal with its use this month, and its budget if it has one. */
  lines(now = new Date()): BudgetLine[] {
    const agents = this.db.prepare("SELECT role, name FROM agents ORDER BY rowid").all() as { role: AgentRole; name: string }[];
    const goals = this.db.prepare("SELECT id, name FROM goals WHERE status = 'active' ORDER BY id").all() as { id: number; name: string }[];
    return [
      ...agents.map((a) => ({ scope: "agent" as const, key: a.role, name: a.name, used: this.used({ kind: "agent", role: a.role }, now), budget: this.get({ kind: "agent", role: a.role }) })),
      ...goals.map((g) => ({ scope: "goal" as const, key: String(g.id), name: g.name, used: this.used({ kind: "goal", id: g.id }, now), budget: this.get({ kind: "goal", id: g.id }) })),
    ];
  }

  /**
   * Called before each agent call. The warning is noted on the task and published once per budget per month; at 100%
   * the caller pauses the task until next month.
   */
  check(taskId: number, role: AgentRole, now = new Date()): BudgetCheck {
    const task = this.tasks.get(taskId);
    const scopes: BudgetScope[] = [{ kind: "agent", role }];
    if (task.goal_id !== null) scopes.push({ kind: "goal", id: task.goal_id });
    let result: BudgetCheck = { state: "ok" };
    for (const scope of scopes) {
      const budget = this.get(scope);
      if (budget === null) continue;
      const used = this.used(scope, now);
      const line: BudgetLine = { scope: scope.kind, key: scope.kind === "agent" ? scope.role : String(scope.id), name: this.name(scope), used, budget };
      if (used >= budget) return { state: "stop", line };
      if (used >= budget * BUDGET_WARN) {
        result = { state: "warn", line };
        const month = `${now.getFullYear()}-${now.getMonth() + 1}`;
        const flag = `${key(scope)}.warned`;
        if (this.settings.get(flag) !== month) {
          this.settings.set(flag, month);
          this.tasks.note(taskId, "budget_warning", `${line.name} השתמש ב־${Math.round((used / budget) * 100)}% מהתקציב החודשי שלו`);
          this.bus?.publish({ type: "budget_warning", data: { task_id: taskId, scope: scope.kind, key: line.key, name: line.name, percent: Math.round((used / budget) * 100) } });
        }
      }
    }
    return result;
  }

  private name(scope: BudgetScope): string {
    if (scope.kind === "agent") return (this.db.prepare("SELECT name FROM agents WHERE role = ?").get(scope.role) as { name: string } | undefined)?.name ?? scope.role;
    return `היעד "${(this.db.prepare("SELECT name FROM goals WHERE id = ?").get(scope.id) as { name: string } | undefined)?.name ?? scope.id}"`;
  }
}

const key = (scope: BudgetScope) => (scope.kind === "agent" ? `budget.agent.${scope.role}` : `budget.goal.${scope.id}`);
