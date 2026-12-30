import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "vitest";
import { AgentRunner, type QueryFn } from "../src/agents/runner.js";
import { notificationFor } from "../src/api/push.js";
import { ApprovalService } from "../src/core/approvals.js";
import { BudgetService } from "../src/core/budget.js";
import { MonthlyBudgets, nextMonth } from "../src/core/budgets.js";
import { GoalService } from "../src/core/goals.js";
import { Pipeline } from "../src/core/pipeline.js";
import { DEFAULT_CEILING, QuotaService } from "../src/core/quota.js";
import { SettingsService } from "../src/core/settings.js";
import { TaskService } from "../src/core/tasks.js";
import { TeamService } from "../src/core/team.js";
import { openDb } from "../src/db/index.js";
import { makeRepo } from "./repo-helper.js";

const done = (structured: unknown): SDKMessage =>
  ({ type: "result", subtype: "success", is_error: false, result: "", structured_output: structured, modelUsage: { m: { inputTokens: 10, outputTokens: 5, cacheCreationInputTokens: 0, cacheReadInputTokens: 0 } } }) as unknown as SDKMessage;
const handoff = (taskId: number, agent: string) => ({ task_id: String(taskId), agent, status: "done", summary: "סיכום", artifacts: [], open_items: ["שלב"], needs_approval: false, confidence: 0.9 });
const inHours = (h: number) => Math.floor((Date.now() + h * 3_600_000) / 1000);

async function setup() {
  const { repo, git } = await makeRepo();
  const db = openDb(":memory:");
  db.prepare("INSERT INTO projects (name, repo_path) VALUES ('p', ?)").run(repo);
  const tasks = new TaskService(db);
  const approvals = new ApprovalService(db, tasks, { reminderMinutes: 10, reminderCount: 2 });
  const settings = new SettingsService(db);
  settings.set("review.tester", "off");
  new TeamService(db, settings);
  const quota = new QuotaService(db, settings);
  const budgets = new MonthlyBudgets(db, settings, tasks);
  let calls = 0;
  const query: QueryFn = async function* ({ prompt, options }) {
    calls++;
    const planner = String(options.systemPrompt).includes("planner agent");
    const id = Number(/Task (\d+)/.exec(prompt)?.[1]);
    if (!planner) writeFileSync(join(String(options.cwd), "x.txt"), "x\n");
    yield done(handoff(id, planner ? "planner" : "builder"));
  };
  const runner = new AgentRunner(db, tasks, query, undefined, [], quota);
  const pipeline = new Pipeline({ db, tasks, approvals, runner, budget: new BudgetService(tasks, 1_000_000), git, settings, quota, budgets }, () => {});
  return { db, tasks, approvals, settings, quota, budgets, pipeline, calls: () => calls };
}

describe("ceiling on the Claude plan (M33)", () => {
  it("defaults to 70% of the 5 hour window and 85% of the week, and can be changed or switched off", async () => {
    const t = await setup();
    expect(t.quota.ceiling("five_hour")).toBe(DEFAULT_CEILING.five_hour);
    expect(t.quota.ceiling("seven_day")).toBe(85);
    t.quota.setCeiling("five_hour", 90);
    expect(t.quota.ceiling("five_hour")).toBe(90);
    t.quota.record({ unifiedWindows: { five_hour: { utilization: 0.8, resetsAt: inHours(2) } } });
    expect(t.quota.overCeiling()).toBeNull();
    t.quota.setCeiling("five_hour", 75);
    expect(t.quota.overCeiling()).toMatchObject({ kind: "five_hour", percent: 80, ceiling: 75 });
    t.quota.setCeiling("five_hour", 100);
    expect(t.quota.overCeiling()).toBeNull();
  });

  it("waits for the later reset when both windows are over, and forgets a window that already reset", async () => {
    const t = await setup();
    t.quota.record({ unifiedWindows: { five_hour: { utilization: 0.9, resetsAt: inHours(1) }, seven_day: { utilization: 0.95, resetsAt: inHours(40) } } });
    expect(t.quota.overCeiling()!.kind).toBe("seven_day");
    expect(t.quota.snapshot().five_hour).toMatchObject({ percent: 90, ceiling: 70 });
    expect(t.quota.snapshot().five_hour!.updated_at).toBeTruthy();
    expect(t.quota.overCeiling(new Date(Date.now() + 41 * 3_600_000))).toBeNull();
  });

  it("starts no new work above the ceiling: the task waits for the reset, and no agent is called", async () => {
    const t = await setup();
    t.quota.record({ unifiedWindows: { five_hour: { utilization: 0.72, resetsAt: inHours(2) } } });
    const task = t.tasks.create(1, "x");
    t.pipeline.start(task.id);
    await t.pipeline.idle();
    expect(t.calls()).toBe(0);
    const after = t.tasks.get(task.id);
    expect(after.pause_reason).toBe("ceiling");
    expect(after.scheduled_for).not.toBeNull();
    expect(t.db.prepare("SELECT summary FROM steps WHERE status = 'ceiling_paused'").get()).toMatchObject({ summary: expect.stringContaining("מעל התקרה של 70%") });
  });

  it("runs as usual below the ceiling", async () => {
    const t = await setup();
    t.quota.record({ unifiedWindows: { five_hour: { utilization: 0.5, resetsAt: inHours(2) } } });
    const task = t.tasks.create(1, "x");
    t.pipeline.start(task.id);
    await t.pipeline.idle();
    expect(t.tasks.get(task.id).status).toBe("awaiting_approval");
  });
});

describe("monthly budgets per agent and goal (M33)", () => {
  const spend = (db: ReturnType<typeof openDb>, agent: string, tokens: number, taskId: number | null = null) =>
    db.prepare("INSERT INTO llm_calls (task_id, agent, model, input_tokens, output_tokens) VALUES (?, ?, 'sonnet', ?, 0)").run(taskId, agent, tokens);

  it("the next month starts on the 1st at midnight, local time", () => {
    expect(nextMonth(new Date(2027, 0, 30, 15))).toEqual(new Date(2027, 1, 1));
    expect(nextMonth(new Date(2027, 11, 3))).toEqual(new Date(2028, 0, 1));
  });

  it("warns once at 80% and pauses the task at 100%, without counting a failure", async () => {
    const t = await setup();
    t.budgets.set({ kind: "agent", role: "planner" }, 10_000);
    const task = t.tasks.create(1, "x");
    spend(t.db, "planner", 8_500);
    expect(t.budgets.check(task.id, "planner").state).toBe("warn");
    t.budgets.check(task.id, "planner");
    expect(t.db.prepare("SELECT COUNT(*) AS n FROM steps WHERE status = 'budget_warning'").get()).toEqual({ n: 1 });

    spend(t.db, "planner", 2_000);
    t.pipeline.start(task.id);
    await t.pipeline.idle();
    expect(t.calls()).toBe(0);
    const after = t.tasks.get(task.id);
    expect(after.pause_reason).toBe("budget");
    expect(after.failures).toBe(0);
    expect(after.scheduled_for).toBe(nextMonth(new Date()).toISOString().slice(0, 19).replace("T", " "));
  });

  it("raising the budget lets the waiting tasks continue right away", async () => {
    const t = await setup();
    t.budgets.set({ kind: "agent", role: "planner" }, 1_000);
    spend(t.db, "planner", 1_000);
    const task = t.tasks.create(1, "x");
    t.pipeline.start(task.id);
    await t.pipeline.idle();
    expect(t.tasks.get(task.id).pause_reason).toBe("budget");
    t.budgets.set({ kind: "agent", role: "planner" }, 100_000);
    expect(Date.parse(t.tasks.get(task.id).scheduled_for!.replace(" ", "T") + "Z")).toBeLessThanOrEqual(Date.now() + 1000);
  });

  it("counts a goal's tasks against the goal's budget, and lists every agent and active goal", async () => {
    const t = await setup();
    const goals = new GoalService(t.db);
    const goal = goals.create({ name: "השקה" });
    const task = t.tasks.create(1, "x");
    t.tasks.setGoal(task.id, goal.id);
    spend(t.db, "builder", 3_000, task.id);
    t.budgets.set({ kind: "goal", id: goal.id }, 3_000);
    expect(t.budgets.check(task.id, "builder")).toMatchObject({ state: "stop", line: { scope: "goal", used: 3_000, budget: 3_000 } });
    const lines = t.budgets.lines();
    expect(lines.filter((l) => l.scope === "agent").map((l) => l.key)).toEqual(["operator", "planner", "builder", "tester", "red_team"]);
    expect(lines.find((l) => l.scope === "goal")).toMatchObject({ name: "השקה", used: 3_000, budget: 3_000 });
  });

  it("a monthly warning reaches the phone without task content", () => {
    expect(notificationFor({ type: "budget_warning", data: { scope: "agent", name: "בונה", percent: 82 } })).toEqual({ title: "תקציב חודשי", body: "בונה הגיע ל-82% מהתקציב החודשי", url: "/#/usage" });
    expect(notificationFor({ type: "budget_warning", data: { scope: "goal", name: "סוד", percent: 90 } })!.body).not.toContain("סוד");
  });
});

describe("usage and budgets over the API (M33)", () => {
  it("shows the windows with their ceilings, each agent's week and the budgets, and sets them", async () => {
    const { buildApp } = await import("../src/api/server.js");
    const { PushService } = await import("../src/api/push.js");
    const t = await setup();
    t.quota.record({ unifiedWindows: { five_hour: { utilization: 0.48, resetsAt: inHours(3) } } });
    t.db.prepare("INSERT INTO llm_calls (agent, model, input_tokens, output_tokens) VALUES ('builder', 'sonnet', 900, 100)").run();
    const token = "t".repeat(40);
    const headers = { authorization: `Bearer ${token}` };
    const app = buildApp({ db: t.db, accessToken: token, tasks: t.tasks, approvals: t.approvals, driver: t.pipeline, settings: t.settings, quota: t.quota, budgets: t.budgets, push: new PushService(t.db, async () => {}, () => {}), vapidPublicKey: "K" });

    const usage = (await app.inject({ method: "GET", url: "/usage/claude", headers })).json();
    expect(usage.windows.five_hour).toMatchObject({ percent: 48, ceiling: 70 });
    expect(usage.over_ceiling).toBeNull();
    expect(usage.week_by_agent).toEqual({ builder: 1000 });
    expect(usage.budgets.find((b: { key: string }) => b.key === "builder")).toMatchObject({ used: 1000, budget: null });

    const set = await app.inject({ method: "PUT", url: "/budgets", headers, payload: { scope: "agent", key: "builder", tokens: 50_000 } });
    expect(set.json().find((b: { key: string }) => b.key === "builder").budget).toBe(50_000);
    expect((await app.inject({ method: "PUT", url: "/budgets", headers, payload: { scope: "agent", key: "nobody", tokens: 50_000 } })).statusCode).toBe(400);
    expect((await app.inject({ method: "PUT", url: "/budgets", headers, payload: { scope: "goal", key: "99", tokens: 50_000 } })).statusCode).toBe(400);

    const s = await app.inject({ method: "PUT", url: "/settings", headers, payload: { ceiling_five_hour: 60 } });
    expect(s.json().ceiling_five_hour).toBe(60);
    expect(t.quota.overCeiling()).toBeNull();
  });
});
