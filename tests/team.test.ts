import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { executeAgent } from "../src/agents/execute.js";
import { AgentRunner } from "../src/agents/runner.js";
import { buildApp } from "../src/api/server.js";
import { BudgetService } from "../src/core/budget.js";
import { SettingsService } from "../src/core/settings.js";
import { TeamError, TeamService } from "../src/core/team.js";
import { TaskService } from "../src/core/tasks.js";
import { openDb } from "../src/db/index.js";
import { services } from "./api.test.js";
import { fakeAgents } from "./fake-agents.js";

function setup() {
  const db = openDb(":memory:");
  db.prepare("INSERT INTO projects (name, repo_path) VALUES ('p', '/r')").run();
  const settings = new SettingsService(db);
  return { db, settings, team: new TeamService(db, settings) };
}

describe("team (M28)", () => {
  it("seeds the default org chart once, with the operator at the top", () => {
    const { db, settings, team } = setup();
    const list = team.list();
    expect(list.map((m) => m.role)).toEqual(["operator", "planner", "builder", "tester", "red_team"]);
    expect(list.find((m) => m.role === "operator")!.reports_to).toBeNull();
    expect(list.find((m) => m.role === "builder")!.reports_to).toBe("planner");
    expect(list.find((m) => m.role === "tester")!.status).toBe("active"); // M31: the tester and red team work now

    team.update("builder", { name: "דני" });
    new TeamService(db, settings); // a restart must not overwrite owner edits
    expect(team.get("builder").name).toBe("דני");
  });

  it("wakes up the tester and red team that an older version left as placeholders", () => {
    const { db, settings } = setup();
    db.prepare("UPDATE agents SET status = 'planned' WHERE role IN ('tester','red_team')").run();
    const again = new TeamService(db, settings);
    expect(again.get("tester").status).toBe("active");
    expect(again.get("red_team").status).toBe("active");
  });

  it("refuses loops in the org chart", () => {
    const { team } = setup();
    expect(() => team.update("operator", { reports_to: "builder" })).toThrow(TeamError);
    expect(() => team.update("planner", { reports_to: "planner" })).toThrow(TeamError);
    team.update("tester", { reports_to: "operator" });
    expect(team.get("tester").reports_to).toBe("operator");
  });

  it("stores the model in the same setting the router and insights use", () => {
    const { settings, team } = setup();
    team.update("planner", { model: "haiku" });
    expect(settings.roleModel("planner")).toBe("haiku");
    expect(team.get("planner").model).toBe("haiku");
    team.update("planner", { model: "sonnet" }); // the default clears the override
    expect(settings.roleModel("planner")).toBeUndefined();
    expect(() => team.update("operator", { model: "haiku" })).toThrow(TeamError);
    expect(() => team.update("operator", { status: "paused" })).toThrow(TeamError);
    team.update("red_team", { status: "paused" });
    expect(team.isPaused("red_team")).toBe(true);
  });

  it("counts a member's work from the last 7 days and shows what it works on now", () => {
    const { db, team } = setup();
    db.prepare("INSERT INTO tasks (project_id, description, title, status) VALUES (1, 'x', 'כותרת', 'in_progress')").run();
    db.prepare("INSERT INTO llm_calls (task_id, agent, model, input_tokens, output_tokens) VALUES (1, 'builder', 'sonnet', 100, 20)").run();
    db.prepare("INSERT INTO llm_calls (task_id, agent, model, input_tokens, output_tokens, created_at) VALUES (1, 'builder', 'sonnet', 999, 0, datetime('now', '-8 days'))").run();
    const b = team.get("builder");
    expect(b.tokens_7d).toBe(120);
    expect(b.tasks_7d).toBe(1);
    expect(b.working_on).toEqual({ task_id: 1, title: "כותרת" });
    expect(team.get("planner").working_on).toBeNull();
  });

  it("blocks a task instead of running a paused member, and lets it continue once back", async () => {
    const { db, settings, team } = setup();
    const tasks = new TaskService(db);
    const task = tasks.create(1, "do it");
    tasks.transition(task.id, "planning");
    const agents = fakeAgents();
    const runner = new AgentRunner(db, tasks, agents.query);
    const deps = { tasks, runner, budget: new BudgetService(tasks, 1_000_000), settings, team };
    const req = { taskId: task.id, role: "planner" as const, prompt: `Task ${task.id}`, systemPrompt: "planner agent", cwd: tmpdir() };

    team.update("planner", { status: "paused" });
    const out = await executeAgent(deps, req);
    expect(out.kind).toBe("blocked");
    expect(tasks.get(task.id).status).toBe("blocked");
    expect(agents.calls).toHaveLength(0);

    team.update("planner", { status: "active" });
    tasks.transition(task.id, "planning");
    expect((await executeAgent(deps, req)).kind).toBe("completed");
  });

  it("serves the team over the API", async () => {
    const { db, team } = setup();
    const token = "t".repeat(40);
    const headers = { authorization: `Bearer ${token}` };
    const app = buildApp({ db, accessToken: token, ...services(db), team });
    const list = await app.inject({ method: "GET", url: "/team", headers });
    expect(list.statusCode).toBe(200);
    expect(list.json()).toHaveLength(5);

    const ok = await app.inject({ method: "PATCH", url: "/team/builder", headers, payload: { title: "מפתח ראשי" } });
    expect(ok.json()).toMatchObject({ role: "builder", title: "מפתח ראשי" });
    const loop = await app.inject({ method: "PATCH", url: "/team/operator", headers, payload: { reports_to: "builder" } });
    expect(loop.statusCode).toBe(409);
    const bad = await app.inject({ method: "PATCH", url: "/team/nobody", headers, payload: { title: "x" } });
    expect(bad.statusCode).toBe(404);
    const empty = await app.inject({ method: "PATCH", url: "/team/builder", headers, payload: {} });
    expect(empty.statusCode).toBe(400);
    expect(await app.inject({ method: "GET", url: "/team" })).toMatchObject({ statusCode: 401 });
  });
});
