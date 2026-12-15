import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AgentRunner } from "../src/agents/runner.js";
import { EventBus, type CoreEvent } from "../src/api/events.js";
import { buildApp } from "../src/api/server.js";
import { ApprovalService } from "../src/core/approvals.js";
import { BudgetService } from "../src/core/budget.js";
import { GoalError, GoalService, MAX_LISTED_TASKS } from "../src/core/goals.js";
import { operatorTools, type OperatorAction } from "../src/core/operator.js";
import { Pipeline } from "../src/core/pipeline.js";
import { NotFoundError, TaskService } from "../src/core/tasks.js";
import { openDb } from "../src/db/index.js";
import { services } from "./api.test.js";
import { fakeAgents } from "./fake-agents.js";
import { makeRepo } from "./repo-helper.js";

function setup() {
  const db = openDb(":memory:");
  db.prepare("INSERT INTO projects (name, repo_path) VALUES ('site', '/r'), ('app', '/a')").run();
  const bus = new EventBus();
  const events: CoreEvent[] = [];
  bus.subscribe((e) => void events.push(e));
  return { db, bus, events, tasks: new TaskService(db, bus), goals: new GoalService(db, bus) };
}

describe("goals (M29)", () => {
  it("counts progress across projects: reverted merges and trashed tasks do not count as done", () => {
    const { db, tasks, goals } = setup();
    const g = goals.create({ name: "השקה", success: "האתר באוויר" });
    expect(g).toMatchObject({ status: "active", total: 0, merged: 0, needs: 0, active: 0 });
    const add = (project: number, status: string, extra = "") => {
      const t = tasks.create(project, status);
      tasks.setGoal(t.id, g.id);
      db.prepare(`UPDATE tasks SET status = ?${extra} WHERE id = ?`).run(status, t.id);
    };
    add(1, "merged");
    add(2, "merged");
    add(1, "merged", ", reverted_at = datetime('now')");
    add(1, "merged", ", deleted_at = datetime('now')");
    add(1, "merged", ", archived_at = datetime('now')");
    add(1, "blocked");
    add(2, "in_progress");
    tasks.create(1, "without a goal");
    expect(goals.get(g.id)).toMatchObject({ total: 6, merged: 3, needs: 1, active: 1 });
  });

  it("lists active goals first, edits and closes them, and announces it", () => {
    const { events, goals } = setup();
    const a = goals.create({ name: "א" });
    const b = goals.create({ name: "ב" });
    expect(goals.update(b.id, { status: "achieved", success: "ok" })).toMatchObject({ status: "achieved", success: "ok", name: "ב" });
    expect(goals.list().map((g) => g.id)).toEqual([a.id, b.id]);
    expect(events.at(-1)).toEqual({ type: "goal.updated", data: { id: b.id } });
    expect(() => goals.requireActive(b.id)).toThrow(GoalError);
    expect(() => goals.get(99)).toThrow(NotFoundError);
  });

  it("opens a database from before goals and leaves its tasks without one", () => {
    const dir = mkdtempSync(join(tmpdir(), "goals-"));
    try {
      const path = join(dir, "core.db");
      const old = openDb(path);
      old.exec("INSERT INTO projects (name, repo_path) VALUES ('p', '/r'); INSERT INTO tasks (project_id, description) VALUES (1, 'old')");
      old.exec("DROP INDEX idx_tasks_goal; ALTER TABLE tasks DROP COLUMN goal_id; DROP TABLE goals");
      old.close();
      expect((new Database(path).pragma("table_info(tasks)") as { name: string }[]).some((c) => c.name === "goal_id")).toBe(false);
      const db = openDb(path);
      expect(new TaskService(db).get(1)).toMatchObject({ description: "old", goal_id: null });
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a follow-up inherits the goal, and changing a goal is written to the history", () => {
    const { db, tasks, goals } = setup();
    const g = goals.create({ name: "השקה" });
    const t = tasks.create(1, "x");
    tasks.setGoal(t.id, g.id);
    expect(tasks.hasNote(t.id, "goal_changed")).toBe(true);
    db.prepare("UPDATE tasks SET status = 'merged' WHERE id = ?").run(t.id);
    expect(tasks.createFollowUp(t.id, "עוד").goal_id).toBe(g.id);
    expect(tasks.setGoal(t.id, null).goal_id).toBeNull();
  });

  it("describes the goal to the agents, with a bounded list of the other tasks", () => {
    const { tasks, goals } = setup();
    const g = goals.create({ name: "השקת גרסה 1.0", success: "אפשר להירשם ולשלם" });
    const mine = tasks.setGoal(tasks.create(1, "המשימה שלי").id, g.id);
    expect(goals.promptNote(tasks.create(1, "x"))).toBe("");
    expect(goals.promptNote(mine)).not.toContain("Other tasks");
    for (let i = 0; i < MAX_LISTED_TASKS + 5; i++) tasks.setGoal(tasks.create(2, `אחרת ${i}`).id, g.id);
    const note = goals.promptNote(mine);
    expect(note).toContain("השקת גרסה 1.0");
    expect(note).toContain("אפשר להירשם ולשלם");
    expect(note).toContain("[project app]");
    expect(note).toContain("and 5 more");
    expect(note.match(/^- #/gm)).toHaveLength(MAX_LISTED_TASKS);
    expect(note).not.toContain("המשימה שלי");
    expect(note).toContain(`Do only task ${mine.id}`);
  });
});

describe("goals API (M29)", () => {
  const token = "t".repeat(40);
  const headers = { authorization: `Bearer ${token}` };
  function api() {
    const { db } = setup();
    const s = services(db);
    const goals = new GoalService(db);
    const app = buildApp({ db, accessToken: token, ...s, goals });
    const call = (method: "GET" | "POST" | "PATCH" | "PUT", url: string, payload?: object) => app.inject({ method, url, headers, payload });
    return { db, s, app, call };
  }

  it("creates, edits and closes a goal", async () => {
    const { app, call } = api();
    const made = await call("POST", "/goals", { name: " השקה ", success: "באוויר" });
    expect(made.statusCode).toBe(201);
    expect(made.json()).toMatchObject({ id: 1, name: "השקה", success: "באוויר", status: "active" });
    expect((await call("PATCH", "/goals/1", { status: "achieved" })).json().status).toBe("achieved");
    expect((await call("GET", "/goals")).json()).toHaveLength(1);
    expect((await call("PATCH", "/goals/1", {})).statusCode).toBe(400);
    expect((await call("POST", "/goals", { name: "  " })).statusCode).toBe(400);
    expect((await call("GET", "/goals/9")).statusCode).toBe(404);
    expect((await call("GET", "/goals/x")).statusCode).toBe(400);
    expect((await app.inject({ url: "/goals" })).statusCode).toBe(401);
  });

  it("attaches new and existing tasks, and lists a goal's tasks from every project", async () => {
    const { s, call } = api();
    await call("POST", "/goals", { name: "השקה" });
    const t = (await call("POST", "/tasks", { project_id: 1, description: "א", goal_id: 1 })).json();
    expect(t.goal_id).toBe(1);
    expect(s.started).toEqual([t.id]);
    const loose = (await call("POST", "/tasks", { project_id: 2, description: "ב" })).json();
    expect(loose.goal_id).toBeNull();
    expect((await call("PUT", `/tasks/${loose.id}/goal`, { goal_id: 1 })).json()).toMatchObject({ goal_id: 1, goal_name: "השקה" });
    expect((await call("GET", "/goals/1/tasks")).json().map((r: { id: number }) => r.id)).toEqual([loose.id, t.id]);
    expect((await call("PUT", `/tasks/${loose.id}/goal`, { goal_id: null })).json()).toMatchObject({ goal_id: null, goal_name: null });
    expect((await call("PUT", `/tasks/${loose.id}/goal`, {})).statusCode).toBe(400);
    expect((await call("PUT", "/tasks/99/goal", { goal_id: 1 })).statusCode).toBe(404);
  });

  it("refuses a closed or unknown goal without leaving a task behind", async () => {
    const { db, s, call } = api();
    await call("POST", "/goals", { name: "ישן" });
    await call("PATCH", "/goals/1", { status: "archived" });
    const closed = await call("POST", "/tasks", { project_id: 1, description: "א", goal_id: 1 });
    expect(closed.statusCode).toBe(409);
    expect(closed.json().message).toContain("סגור");
    expect((await call("POST", "/tasks", { project_id: 1, description: "א", goal_id: 7 })).statusCode).toBe(404);
    expect(db.prepare("SELECT COUNT(*) AS n FROM tasks").get()).toEqual({ n: 0 });
    expect(s.started).toEqual([]);
  });
});

describe("goals reach the agents (M29)", () => {
  it("puts the goal in the planner's and the builder's prompt, and a duplicate inherits it", async () => {
    const { repo, git } = await makeRepo();
    const db = openDb(":memory:");
    db.prepare("INSERT INTO projects (name, repo_path) VALUES ('proj', ?)").run(repo);
    const tasks = new TaskService(db);
    const goals = new GoalService(db);
    const agents = fakeAgents();
    const pipeline = new Pipeline({ db, tasks, approvals: new ApprovalService(db, tasks, { reminderMinutes: 10, reminderCount: 2 }), runner: new AgentRunner(db, tasks, agents.query), budget: new BudgetService(tasks, 1_000_000), git, goals }, () => {});
    const g = goals.create({ name: "Launch", success: "people can sign up" });
    const t = tasks.create(1, "do it");
    tasks.setGoal(t.id, g.id);
    pipeline.start(t.id);
    await pipeline.idle();
    expect(agents.calls.map((c) => c.role)).toEqual(["planner", "builder"]);
    for (const c of agents.calls) expect(c.prompt).toContain("people can sign up");

    agents.calls.length = 0;
    pipeline.start(tasks.create(1, "no goal").id);
    await pipeline.idle();
    expect(agents.calls).toHaveLength(2);
    for (const c of agents.calls) expect(c.prompt).not.toContain("part of a goal");

    expect(pipeline.duplicate(t.id).goal_id).toBe(g.id);
    await pipeline.idle();
  });

  it("lets the operator list, create and attach, but not use a closed goal", async () => {
    const { db, goals } = setup();
    const s = services(db);
    const actions: OperatorAction[] = [];
    const t = operatorTools({ db, tasks: s.tasks, driver: s.driver, goals }, actions);
    const json = (r: { content: { text: string }[] }) => JSON.parse(r.content[0]!.text);
    const made = json(await t.create_goal({ name: "השקה", success: "באוויר" }));
    expect(json(await t.list_goals())).toEqual([expect.objectContaining({ id: made.created, name: "השקה", total: 0 })]);
    const task = json(await t.create_task({ project_id: 1, description: "א", goal_id: made.created }));
    expect(s.tasks.get(task.created).goal_id).toBe(made.created);
    expect(json(await t.get_task({ id: task.created })).goal).toBe("השקה");
    goals.update(made.created, { status: "achieved" });
    expect(json(await t.list_goals())).toEqual([]);
    const refused = await t.create_task({ project_id: 1, description: "ב", goal_id: made.created });
    expect(refused.isError).toBe(true);
    expect(s.started).toEqual([task.created]);
  });
});
