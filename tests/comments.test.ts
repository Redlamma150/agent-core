import { describe, expect, it } from "vitest";
import { AgentRunner } from "../src/agents/runner.js";
import { buildApp } from "../src/api/server.js";
import { ApprovalService } from "../src/core/approvals.js";
import { BudgetService } from "../src/core/budget.js";
import { CommentService, MAX_PROMPT_COMMENTS, subtaskCounts, subtaskNote } from "../src/core/comments.js";
import { GoalService } from "../src/core/goals.js";
import { operatorTools } from "../src/core/operator.js";
import { Pipeline } from "../src/core/pipeline.js";
import { InvalidActionError, NotFoundError, TaskService } from "../src/core/tasks.js";
import { openDb } from "../src/db/index.js";
import { services } from "./api.test.js";
import { fakeAgents } from "./fake-agents.js";
import { makeRepo } from "./repo-helper.js";

function setup() {
  const db = openDb(":memory:");
  db.prepare("INSERT INTO projects (name, repo_path) VALUES ('p', '/r')").run();
  db.prepare("INSERT INTO projects (name, repo_path) VALUES ('q', '/q')").run();
  const tasks = new TaskService(db);
  return { db, tasks, comments: new CommentService(db), goals: new GoalService(db) };
}

describe("task comments (M30)", () => {
  it("keeps the conversation in order and refuses empty text or an unknown task", () => {
    const { tasks, comments } = setup();
    const t = tasks.create(1, "x");
    comments.add(t.id, "owner", "  רק בעברית  ");
    comments.add(t.id, "planner", "תוכנית");
    expect(comments.list(t.id).map((c) => [c.author, c.body])).toEqual([["owner", "רק בעברית"], ["planner", "תוכנית"]]);
    expect(() => comments.add(t.id, "owner", "   ")).toThrow();
    expect(() => comments.add(999, "owner", "x")).toThrow(NotFoundError);
  });

  it("gives the agents only the owner's comments, the newest ten, oldest first", () => {
    const { tasks, comments } = setup();
    const t = tasks.create(1, "x");
    expect(comments.promptNote(t.id)).toBe("");
    for (let i = 1; i <= MAX_PROMPT_COMMENTS + 2; i++) comments.add(t.id, "owner", `comment ${i}`);
    comments.add(t.id, "builder", "my own summary");
    comments.add(t.id, "operator", "from the chat");
    const note = comments.promptNote(t.id);
    expect(note).not.toContain("comment 1:");
    expect(note).not.toContain("comment 3\n");
    expect(note).toContain("comment 12");
    expect(note).toContain("from the chat");
    expect(note).toContain("passed on by the operator");
    expect(note).not.toContain("my own summary");
    expect(note.indexOf("comment 12")).toBeLessThan(note.indexOf("from the chat"));
  });
});

describe("subtasks (M30)", () => {
  it("inherit the parent's project, goal and sensitivity, and nest one level only", () => {
    const { db, tasks, goals } = setup();
    const g = goals.create({ name: "השקה" });
    const parent = tasks.create(2, "big job", true);
    tasks.setGoal(parent.id, g.id);
    const child = tasks.createSubtask(parent.id, "part one");
    expect(child).toMatchObject({ project_id: 2, goal_id: g.id, flagged: 1, split_parent_id: parent.id, status: "received" });
    expect(tasks.get(parent.id).status).toBe("received"); // the parent is not touched
    expect(() => tasks.createSubtask(child.id, "too deep")).toThrow(InvalidActionError);
    db.prepare("UPDATE tasks SET status = 'merged' WHERE id = ?").run(child.id);
    tasks.createSubtask(parent.id, "part two");
    expect(subtaskCounts(db, parent.id)).toEqual({ total: 2, merged: 1 });
    db.prepare("UPDATE tasks SET deleted_at = datetime('now') WHERE id = ?").run(parent.id);
    expect(() => tasks.createSubtask(parent.id, "x")).toThrow(InvalidActionError);
  });

  it("tells a subtask's agents what the parent asks and what the siblings cover", () => {
    const { db, tasks } = setup();
    const parent = tasks.create(1, "build the signup flow");
    const a = tasks.createSubtask(parent.id, "the form");
    tasks.createSubtask(parent.id, "the email");
    const note = subtaskNote(db, tasks.get(a.id));
    expect(note).toContain("subtask of task 1");
    expect(note).toContain("build the signup flow");
    expect(note).toContain("the email");
    expect(note).toContain(`Do only task ${a.id}`);
    expect(subtaskNote(db, tasks.get(parent.id))).toBe("");
  });
});

describe("pipeline with comments and subtasks (M30)", () => {
  it("puts the owner's comments and the parent in both prompts, and posts the plan and the result as comments", async () => {
    const { repo, git } = await makeRepo();
    const db = openDb(":memory:");
    db.prepare("INSERT INTO projects (name, repo_path) VALUES ('proj', ?)").run(repo);
    const tasks = new TaskService(db);
    const comments = new CommentService(db);
    const agents = fakeAgents();
    const pipeline = new Pipeline({ db, tasks, approvals: new ApprovalService(db, tasks, { reminderMinutes: 10, reminderCount: 2 }), runner: new AgentRunner(db, tasks, agents.query), budget: new BudgetService(tasks, 1_000_000), git, comments }, () => {});
    const parent = tasks.create(1, "the whole feature");
    const child = tasks.createSubtask(parent.id, "add hello.txt");
    comments.add(child.id, "owner", "keep it to one line");
    pipeline.start(child.id);
    await pipeline.idle();
    expect(agents.calls.map((c) => c.role)).toEqual(["planner", "builder"]);
    for (const c of agents.calls) {
      expect(c.prompt).toContain("keep it to one line");
      expect(c.prompt).toContain("the whole feature");
    }
    expect(comments.list(child.id).map((c) => c.author)).toEqual(["owner", "planner", "builder"]);
    expect(tasks.get(child.id).status).toBe("awaiting_approval");
    const copy = pipeline.duplicate(child.id);
    expect(tasks.get(copy.id).split_parent_id).toBe(parent.id);
    pipeline.stop(copy.id);
    await pipeline.idle();
  });
});

describe("operator (M30)", () => {
  it("comments on a task and opens a subtask", async () => {
    const { db, comments } = setup();
    const s = services(db);
    const parent = s.tasks.create(1, "parent");
    const actions: { type: string; task_id: number }[] = [];
    const t = operatorTools({ db, tasks: s.tasks, driver: s.driver, comments }, actions as never);
    expect((await t.comment_task({ id: parent.id, text: "use blue" })).isError).toBeUndefined();
    expect(comments.list(parent.id)[0]).toMatchObject({ author: "operator", body: "use blue" });
    const made = JSON.parse((await t.create_subtask({ parent_id: parent.id, description: "child" })).content[0]!.text);
    expect(s.tasks.get(made.created).split_parent_id).toBe(parent.id);
    expect(s.started).toContain(made.created);
    expect(actions).toContainEqual({ type: "created", task_id: made.created });
    expect((await t.create_subtask({ parent_id: made.created, description: "too deep" })).isError).toBe(true);
    expect((await t.comment_task({ id: 999, text: "x" })).isError).toBe(true);
  });
});

describe("API (M30)", () => {
  it("serves comments and subtasks, and shows who has the ball", async () => {
    const { db, comments } = setup();
    const token = "t".repeat(40);
    const headers = { authorization: `Bearer ${token}` };
    const s = services(db);
    const app = buildApp({ db, accessToken: token, ...s, comments });
    s.tasks.create(1, "parent");

    const posted = await app.inject({ method: "POST", url: "/tasks/1/comments", headers, payload: { body: "שים לב לנייד" } });
    expect(posted.statusCode).toBe(201);
    expect(posted.json()).toMatchObject({ author: "owner", body: "שים לב לנייד" });
    expect((await app.inject({ method: "GET", url: "/tasks/1/comments", headers })).json()).toHaveLength(1);
    expect((await app.inject({ method: "POST", url: "/tasks/1/comments", headers, payload: { body: " " } })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/tasks/999/comments", headers, payload: { body: "x" } })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/tasks/1/comments" })).statusCode).toBe(401);

    const sub = await app.inject({ method: "POST", url: "/tasks/1/subtasks", headers, payload: { description: "part" } });
    expect(sub.statusCode).toBe(201);
    expect(sub.json()).toMatchObject({ split_parent_id: 1, assignee: "planner" });
    expect(s.started).toContain(sub.json().id);
    const held = await app.inject({ method: "POST", url: "/tasks/1/subtasks", headers, payload: { description: "later", hold: true } });
    expect(s.started).not.toContain(held.json().id);
    expect((await app.inject({ method: "GET", url: "/tasks/1/subtasks", headers })).json()).toHaveLength(2);
    expect((await app.inject({ method: "POST", url: `/tasks/${sub.json().id}/subtasks`, headers, payload: { description: "x" } })).statusCode).toBe(409);

    db.prepare("UPDATE tasks SET status = 'merged' WHERE id = ?").run(sub.json().id);
    db.prepare("UPDATE tasks SET status = 'awaiting_approval' WHERE id = 1").run();
    const row = (await app.inject({ method: "GET", url: "/tasks/1", headers })).json();
    expect(row).toMatchObject({ subtasks_total: 2, subtasks_merged: 1, assignee: "owner" });
  });
});
