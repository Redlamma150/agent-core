import { describe, expect, it } from "vitest";
import { AgentRunner } from "../src/agents/runner.js";
import { buildApp } from "../src/api/server.js";
import { ApprovalService } from "../src/core/approvals.js";
import { BudgetService } from "../src/core/budget.js";
import { GoalError, GoalService, goalContext } from "../src/core/goals.js";
import { operatorTools } from "../src/core/operator.js";
import { Pipeline } from "../src/core/pipeline.js";
import { TaskService } from "../src/core/tasks.js";
import { openDb } from "../src/db/index.js";
import { services } from "./api.test.js";
import { fakeAgents } from "./fake-agents.js";
import { makeRepo } from "./repo-helper.js";

function setup() {
  const db = openDb(":memory:");
  db.prepare("INSERT INTO projects (name, repo_path) VALUES ('p', '/r')").run();
  return { db, goals: new GoalService(db), tasks: new TaskService(db) };
}

describe("goals (M29)", () => {
  it("counts the tasks that serve a goal by state", () => {
    const { db, goals, tasks } = setup();
    const g = goals.create({ title: "השקת גרסה 1.0", description: "האתר באוויר עם הרשמה ותשלום" });
    const a = tasks.create(1, "a", false, null, false, g.id);
    tasks.create(1, "b", false, null, false, g.id);
    const c = tasks.create(1, "c", false, null, false, g.id);
    tasks.create(1, "not in the goal");
    db.prepare("UPDATE tasks SET status = 'merged' WHERE id = ?").run(a.id);
    db.prepare("UPDATE tasks SET deleted_at = datetime('now') WHERE id = ?").run(c.id);
    expect(goals.get(g.id)).toMatchObject({ tasks_total: 2, tasks_merged: 1, tasks_open: 1, tasks_blocked: 0 });
    expect(goals.tasks(g.id).map((t) => t.id)).toEqual([2, 1]);
  });

  it("nests goals up to three levels and refuses loops", () => {
    const { goals } = setup();
    const top = goals.create({ title: "top" });
    const mid = goals.create({ title: "mid", parent_id: top.id });
    const low = goals.create({ title: "low", parent_id: mid.id });
    expect(() => goals.create({ title: "too deep", parent_id: low.id })).toThrow(GoalError);
    expect(() => goals.update(top.id, { parent_id: low.id })).toThrow(GoalError);
    expect(() => goals.update(top.id, { parent_id: top.id })).toThrow(GoalError);
  });

  it("stamps done_at once and clears it when the goal reopens; hides archived goals by default", () => {
    const { goals } = setup();
    const g = goals.create({ title: "g" });
    const done = goals.update(g.id, { status: "done" });
    expect(done.done_at).not.toBeNull();
    expect(goals.update(g.id, { title: "renamed" }).done_at).toBe(done.done_at);
    expect(goals.update(g.id, { status: "active" }).done_at).toBeNull();
    goals.update(g.id, { status: "archived" });
    expect(goals.list()).toHaveLength(0);
    expect(goals.list(true)).toHaveLength(1);
  });

  it("lets a task join only an active goal, and leave it", () => {
    const { goals, tasks } = setup();
    const g = goals.create({ title: "g" });
    const t = tasks.create(1, "x");
    goals.assignTask(t.id, g.id);
    expect(tasks.get(t.id).goal_id).toBe(g.id);
    goals.assignTask(t.id, null);
    expect(tasks.get(t.id).goal_id).toBeNull();
    goals.update(g.id, { status: "done" });
    expect(() => goals.assignTask(t.id, g.id)).toThrow(GoalError);
  });

  it("describes the goal and the goals above it for the agents", () => {
    const { db, goals } = setup();
    const top = goals.create({ title: "צמיחה" });
    const g = goals.create({ title: "השקה", description: "באוויר עד סוף החודש", parent_id: top.id });
    const text = goalContext(db, g.id);
    expect(text).toContain('goal "השקה"');
    expect(text).toContain("באוויר עד סוף החודש");
    expect(text).toContain('"צמיחה"');
    expect(goalContext(db, null)).toBe("");
  });

  it("puts the goal in the planner's and builder's prompts, and keeps it on a duplicate", async () => {
    const { repo, git } = await makeRepo();
    const db = openDb(":memory:");
    db.prepare("INSERT INTO projects (name, repo_path) VALUES ('proj', ?)").run(repo);
    const tasks = new TaskService(db);
    const goals = new GoalService(db);
    const g = goals.create({ title: "השקת גרסה 1.0" });
    const agents = fakeAgents();
    const pipeline = new Pipeline({ db, tasks, approvals: new ApprovalService(db, tasks, { reminderMinutes: 10, reminderCount: 2 }), runner: new AgentRunner(db, tasks, agents.query), budget: new BudgetService(tasks, 1_000_000), git }, () => {});
    const task = tasks.create(1, "add hello.txt", false, null, false, g.id);
    pipeline.start(task.id);
    await pipeline.idle();
    expect(agents.calls.map((c) => c.role)).toEqual(["planner", "builder"]);
    for (const c of agents.calls) expect(c.prompt).toContain('goal "השקת גרסה 1.0"');
    tasks.stop(task.id);
    const copy = pipeline.duplicate(task.id);
    expect(tasks.get(copy.id).goal_id).toBe(g.id);
    pipeline.stop(copy.id);
    await pipeline.idle();
  });

  it("lets the operator list goals and create a task under one", async () => {
    const { db, goals } = setup();
    const s = services(db);
    const g = goals.create({ title: "g" });
    const actions: never[] = [];
    const t = operatorTools({ db, tasks: s.tasks, driver: s.driver, goals }, actions);
    const listed = JSON.parse((await t.list_goals()).content[0]!.text);
    expect(listed).toEqual([{ id: g.id, title: "g", parent_id: null, tasks_total: 0, tasks_merged: 0 }]);
    await t.create_task({ project_id: 1, description: "do it", goal_id: g.id });
    expect(s.tasks.get(1).goal_id).toBe(g.id);
    goals.update(g.id, { status: "done" });
    expect((await t.create_task({ project_id: 1, description: "again", goal_id: g.id })).isError).toBe(true);
  });

  it("serves goals over the API and assigns tasks", async () => {
    const { db, goals } = setup();
    const token = "t".repeat(40);
    const headers = { authorization: `Bearer ${token}` };
    const s = services(db);
    const app = buildApp({ db, accessToken: token, ...s, goals });
    const made = await app.inject({ method: "POST", url: "/goals", headers, payload: { title: "השקה" } });
    expect(made.statusCode).toBe(201);
    const id = made.json().id;
    const task = await app.inject({ method: "POST", url: "/tasks", headers, payload: { project_id: 1, description: "x", goal_id: id } });
    expect(task.json()).toMatchObject({ goal_id: id });
    const listed = await app.inject({ method: "GET", url: "/tasks", headers });
    expect(listed.json()[0]).toMatchObject({ goal_id: id, goal_title: "השקה" });
    const detail = await app.inject({ method: "GET", url: `/goals/${id}`, headers });
    expect(detail.json()).toMatchObject({ tasks_total: 1, tasks: [{ id: 1 }] });
    const out = await app.inject({ method: "PUT", url: "/tasks/1/goal", headers, payload: { goal_id: null } });
    expect(out.json()).toMatchObject({ goal_id: null, goal_title: null });
    expect((await app.inject({ method: "PATCH", url: `/goals/${id}`, headers, payload: { status: "done" } })).json()).toMatchObject({ status: "done" });
    expect((await app.inject({ method: "POST", url: "/tasks", headers, payload: { project_id: 1, description: "y", goal_id: id } })).statusCode).toBe(409);
    expect((await app.inject({ method: "GET", url: "/goals/999", headers })).statusCode).toBe(404);
  });
});
