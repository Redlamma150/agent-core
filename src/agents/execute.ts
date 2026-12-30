import type { BudgetService } from "../core/budget.js";
import { nextMonth, type MonthlyBudgets } from "../core/budgets.js";
import type { SettingsService } from "../core/settings.js";
import type { TeamService } from "../core/team.js";
import type { TaskService } from "../core/tasks.js";
import type { Handoff } from "./contract.js";
import { MIN_CONFIDENCE, route } from "./router.js";
import type { AgentRunner, RunRequest } from "./runner.js";

export type Outcome =
  | { kind: "completed"; handoff: Handoff }
  | { kind: "blocked"; reasons: string[]; handoff?: Handoff }
  | { kind: "stopped"; reason: string }
  /**
   * The task waits until then; nothing counts as a failure. "quota": the subscription refused the call. "budget": a
   * monthly budget of the agent or the goal is used up (`detail` names it).
   */
  | { kind: "paused"; until: Date; reason?: "quota" | "budget"; detail?: string };

/** Safety net: every loop iteration either returns, adds a failure or uses an escalation, so this is never reached in practice. */
const MAX_ATTEMPTS = 12;

/** The agent's own first sentence, short enough for a notification. The planner and builder write their summaries in Hebrew. */
export function shortReason(summary: string, max = 90): string {
  const first = (summary.split(/\n|(?<=[.!?])\s/)[0] ?? "").trim();
  return first.length > max ? `${first.slice(0, max - 1).trimEnd()}…` : first;
}

/**
 * Runs an agent for a task with routing, failure counting, escalation and the token cap.
 * Escalations and budget warnings are written to the task's step log.
 */
export async function executeAgent(
  deps: { tasks: TaskService; runner: AgentRunner; budget: BudgetService; settings?: SettingsService; team?: TeamService; budgets?: MonthlyBudgets },
  req: Omit<RunRequest, "model" | "escalated" | "taskId"> & {
    taskId: number;
    /**
     * Asked when the agent reports "blocked". Returning true means there is work worth showing the owner anyway (changes
     * already in the worktree): the result is then handed over as done, with the agent's reason as an open item, instead
     * of dead-ending the task.
     */
    salvage?: (handoff: Handoff) => Promise<boolean>;
  },
): Promise<Outcome> {
  const { tasks, runner, budget, settings, team, budgets } = deps;
  const id = req.taskId;
  let lastConfidence: number | undefined;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    if (budget.enforce(id) === "stop") return { kind: "stopped", reason: "token cap reached" };
    const task = tasks.get(id);
    if (task.status === "stopped") return { kind: "stopped", reason: "stopped by owner" };
    if (task.status === "blocked") return { kind: "blocked", reasons: ["blocked while running (time limit)"] };
    if (team?.isPaused(req.role)) {
      const name = team.get(req.role).name;
      tasks.transition(id, "blocked", `${req.role} is paused by the owner`, `ה${name} מושהה במסך הצוות. החזר אותו לעבודה ולחץ "המשך".`);
      return { kind: "blocked", reasons: [`${req.role} is paused`] };
    }

    const monthly = budgets?.check(id, req.role);
    if (monthly?.state === "stop") return { kind: "paused", until: nextMonth(new Date()), reason: "budget", detail: monthly.line?.name };

    const decision = route({ role: req.role, consecutiveFailures: task.failures, escalations: task.escalations, flagged: task.flagged === 1, lastConfidence, modelOverride: settings?.roleModel(req.role) });
    if (decision.action === "block") {
      tasks.transition(id, "blocked", decision.reasons.join("; "), "הסוכן נכשל או לא היה בטוח בעצמו, גם אחרי הסלמה למודל החזק");
      return { kind: "blocked", reasons: decision.reasons };
    }
    if (decision.escalate) {
      const n = tasks.recordEscalation(id);
      tasks.note(id, "escalation", `escalated to ${decision.model} (escalation ${n}): ${decision.reasons.join("; ")}`);
      lastConfidence = undefined;
    }

    const res = await runner.run({ ...req, model: decision.model, escalated: decision.escalate });
    if (budget.enforce(id) === "stop") return { kind: "stopped", reason: "token cap reached" };
    const after = tasks.get(id).status;
    if (after === "stopped") return { kind: "stopped", reason: "stopped by owner" };
    if (after === "blocked") return { kind: "blocked", reasons: ["blocked while running (time limit)"] };

    if (!res.ok && res.quotaUntil) return { kind: "paused", until: res.quotaUntil };
    if (!res.ok || res.handoff.status === "failed") {
      tasks.note(id, "agent_error", res.ok ? `${req.role} reported failure: ${res.handoff.summary}` : `${req.role}: ${res.reason}`);
      tasks.recordFailure(id);
      continue;
    }
    tasks.resetFailures(id);
    if (res.handoff.status === "blocked") {
      if (req.salvage && (await req.salvage(res.handoff))) {
        tasks.note(id, "salvaged", `הסוכן דיווח שהוא תקוע, אבל יש שינויים בעותק העבודה, ולכן הם הועברו לבדיקה שלך: ${shortReason(res.handoff.summary)}`);
        return { kind: "completed", handoff: { ...res.handoff, status: "done", open_items: [`הבונה דיווח שהוא נתקע: ${res.handoff.summary}`, ...res.handoff.open_items] } };
      }
      tasks.transition(id, "blocked", res.handoff.summary, `הסוכן דיווח שהוא תקוע: ${shortReason(res.handoff.summary)}`);
      return { kind: "blocked", reasons: [res.handoff.summary], handoff: res.handoff };
    }
    if (res.handoff.confidence < MIN_CONFIDENCE) {
      lastConfidence = res.handoff.confidence;
      continue;
    }
    return { kind: "completed", handoff: res.handoff };
  }
  tasks.transition(id, "blocked", `gave up after ${MAX_ATTEMPTS} attempts`, "הסוכן לא הצליח להתקדם אחרי כמה ניסיונות");
  return { kind: "blocked", reasons: [`gave up after ${MAX_ATTEMPTS} attempts`] };
}
