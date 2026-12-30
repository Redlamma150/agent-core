import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "vitest";
import { AgentRunner, type QueryFn } from "../src/agents/runner.js";
import { ApprovalService } from "../src/core/approvals.js";
import { BudgetService } from "../src/core/budget.js";
import { CommentService } from "../src/core/comments.js";
import { Pipeline, type TaskDriver } from "../src/core/pipeline.js";
import { checkSchedule, describeSchedule, nextRun, RoutineError, RoutineService } from "../src/core/routines.js";
import { Scheduler } from "../src/core/scheduler.js";
import { SettingsService } from "../src/core/settings.js";
import { TaskService } from "../src/core/tasks.js";
import { openDb } from "../src/db/index.js";
import { makeRepo } from "./repo-helper.js";

const done = (structured: unknown): SDKMessage =>
  ({ type: "result", subtype: "success", is_error: false, result: "", structured_output: structured, modelUsage: { m: { inputTokens: 10, outputTokens: 5, cacheCreationInputTokens: 0, cacheReadInputTokens: 0 } } }) as unknown as SDKMessage;
const handoff = (taskId: number, agent: string, over: Record<string, unknown> = {}) => ({ task_id: String(taskId), agent, status: "done", summary: "סיכום", artifacts: [], open_items: [], needs_approval: false, confidence: 0.9, ...over });

async function setup(opts: { builderGate?: (taskId: number) => Promise<void>; planner?: (taskId: number, n: number, prompt: string) => Record<string, unknown> | void } = {}) {
  const a = await makeRepo();
  const b = await makeRepo();
  const db = openDb(":memory:");
  db.prepare("INSERT INTO projects (name, repo_path) VALUES ('one', ?), ('two', ?)").run(a.repo, b.repo);
  const tasks = new TaskService(db);
  const approvals = new ApprovalService(db, tasks, { reminderMinutes: 10, reminderCount: 2 });
  const settings = new SettingsService(db);
  settings.set("review.tester", "off");
  const comments = new CommentService(db);
  const prompts: string[] = [];
  let plannerCalls = 0;
  const query: QueryFn = async function* ({ prompt, options }) {
    const planner = String(options.systemPrompt).includes("planner agent");
    const taskId = Number(/Task (\d+)/.exec(prompt)?.[1]);
    prompts.push(prompt);
    if (planner) {
      yield done(handoff(taskId, "planner", { open_items: ["שלב"], ...(opts.planner?.(taskId, ++plannerCalls, prompt) ?? {}) }));
      return;
    }
    await opts.builderGate?.(taskId);
    writeFileSync(join(String(options.cwd), "hello.txt"), "hi\n");
    yield done(handoff(taskId, "builder"));
  };
  const runner = new AgentRunner(db, tasks, query);
  // Both projects share one git helper; the worktree root is per repo path.
  const pipeline = new Pipeline({ db, tasks, approvals, runner, budget: new BudgetService(tasks, 1_000_000), git: a.git, settings, comments }, () => {});
  return { db, tasks, approvals, settings, comments, pipeline, prompts };
}

describe("parallel runs (M32)", () => {
  it("runs one task at a time by default", async () => {
    let running = 0;
    let most = 0;
    const t = await setup({ builderGate: async () => { running++; most = Math.max(most, running); await new Promise((r) => setTimeout(r, 30)); running--; } });
    const x = t.tasks.create(1, "one");
    const y = t.tasks.create(2, "two");
    t.pipeline.start(x.id);
    t.pipeline.start(y.id);
    await t.pipeline.idle();
    expect(most).toBe(1);
    expect(t.approvals.pending()).toHaveLength(2);
  });

  it("runs tasks of different projects side by side when allowed, never two of one project", async () => {
    let running = 0;
    let most = 0;
    const seen: number[][] = [];
    const t = await setup({ builderGate: async (id) => { running++; most = Math.max(most, running); seen.push([id, running]); await new Promise((r) => setTimeout(r, 40)); running--; } });
    t.settings.set("run.parallel", "3");
    const a1 = t.tasks.create(1, "one a");
    const a2 = t.tasks.create(1, "one b");
    const b1 = t.tasks.create(2, "two a");
    for (const task of [a1, a2, b1]) t.pipeline.start(task.id);
    await t.pipeline.idle();
    expect(most).toBe(2); // a1 with b1; a2 waits for a1, its project is busy
    expect(t.approvals.pending()).toHaveLength(3);
  });

  it("idle() waits for every queued task", async () => {
    const t = await setup();
    t.pipeline.start(t.tasks.create(1, "x").id);
    await t.pipeline.idle();
    expect(t.approvals.pending()).toHaveLength(1);
    await t.pipeline.idle(); // nothing left: resolves at once
  });
});

describe("a message wakes the task (M32)", () => {
  it("a blocked task continues when the owner writes, and the agents read the message", async () => {
    const t = await setup({ planner: (_id, n) => (n === 1 ? { status: "blocked", summary: "חסר לי מידע על הצבע" } : {}) });
    const task = t.tasks.create(1, "כפתור");
    t.pipeline.start(task.id);
    await t.pipeline.idle();
    expect(t.tasks.get(task.id).status).toBe("blocked");
    t.comments.add(task.id, "owner", "הצבע כחול");
    expect(t.pipeline.wake(task.id)).toBe(true);
    await t.pipeline.idle();
    expect(t.tasks.get(task.id).status).toBe("awaiting_approval");
    expect(t.prompts.at(-2)).toContain("הצבע כחול");
  });

  it("leaves alone tasks that are running, waiting for approval, split or in the trash, and can be turned off", async () => {
    const t = await setup();
    const task = t.tasks.create(1, "x");
    t.pipeline.start(task.id);
    await t.pipeline.idle();
    expect(t.pipeline.wake(task.id)).toBe(false); // awaiting approval

    const split = t.tasks.create(1, "big");
    t.tasks.stop(split.id);
    t.db.prepare("UPDATE tasks SET pause_reason = 'split' WHERE id = ?").run(split.id);
    expect(t.pipeline.wake(split.id)).toBe(false);

    const stopped = t.tasks.create(1, "y");
    t.tasks.stop(stopped.id);
    t.settings.set("wake.on_comment", "off");
    expect(t.pipeline.wake(stopped.id)).toBe(false);
    t.settings.set("wake.on_comment", null);
    expect(t.pipeline.wake(stopped.id)).toBe(true);
    await t.pipeline.idle();
  });
});

describe("routines (M32)", () => {
  const at = (s: string) => new Date(s); // local time

  it("works out the next run in local time", () => {
    const daily = checkSchedule({ cadence: "daily", at_time: "07:00" });
    expect(nextRun(daily, at("2027-01-04T06:30:00"))).toEqual(at("2027-01-04T07:00:00"));
    expect(nextRun(daily, at("2027-01-04T07:00:00"))).toEqual(at("2027-01-05T07:00:00"));
    const weekly = checkSchedule({ cadence: "weekly", at_time: "09:15", weekday: 0 }); // Sunday
    expect(nextRun(weekly, at("2027-01-04T10:00:00"))).toEqual(at("2027-01-10T09:15:00")); // Jan 4 2027 is a Monday
    expect(nextRun(weekly, at("2027-01-10T09:00:00"))).toEqual(at("2027-01-10T09:15:00"));
    const six = checkSchedule({ cadence: "hourly", every_hours: 6 });
    expect(nextRun(six, at("2027-01-04T07:20:00"))).toEqual(at("2027-01-04T12:00:00"));
    expect(nextRun(checkSchedule({ cadence: "hourly" }), at("2027-01-04T07:20:00"))).toEqual(at("2027-01-04T08:00:00"));
  });

  it("says the schedule in the owner's words and refuses bad ones", () => {
    expect(describeSchedule({ cadence: "daily", at_time: "07:00" })).toBe("כל יום ב־07:00");
    expect(describeSchedule({ cadence: "weekly", at_time: "09:00", weekday: 5 })).toBe("כל יום שישי ב־09:00");
    expect(describeSchedule({ cadence: "hourly", every_hours: 3 })).toBe("כל 3 שעות");
    expect(() => checkSchedule({ cadence: "daily", at_time: "7" })).toThrow(RoutineError);
    expect(() => checkSchedule({ cadence: "weekly", at_time: "07:00" })).toThrow(RoutineError);
    expect(() => checkSchedule({ cadence: "hourly", every_hours: 30 })).toThrow(RoutineError);
  });

  function routinesSetup() {
    const db = openDb(":memory:");
    db.prepare("INSERT INTO projects (name, repo_path) VALUES ('p', '/tmp/p')").run();
    const tasks = new TaskService(db);
    const started: number[] = [];
    const driver = { start: (id: number) => void started.push(id) } as unknown as TaskDriver;
    return { db, tasks, started, driver, routines: new RoutineService(db, tasks, driver) };
  }

  it("opens and starts a task when due, then schedules the next run", () => {
    const r = routinesSetup();
    const routine = r.routines.create({ project_id: 1, description: "לבדוק את הלוגים", cadence: "daily", at_time: "07:00" }, at("2027-01-04T06:00:00"));
    expect(r.routines.runDue(at("2027-01-04T06:59:00"))).toBe(0);
    expect(r.routines.runDue(at("2027-01-04T07:00:30"))).toBe(1);
    expect(r.started).toHaveLength(1);
    const task = r.tasks.get(r.started[0]!);
    expect(task.description).toBe("לבדוק את הלוגים");
    const after = r.routines.get(routine.id);
    expect(after.last_task_id).toBe(task.id);
    expect(after.next_run_at).toBe(new Date(at("2027-01-05T07:00:00")).toISOString().slice(0, 19).replace("T", " "));
  });

  it("skips a run while the previous task is still open, so work does not pile up", () => {
    const r = routinesSetup();
    r.routines.create({ project_id: 1, description: "x", cadence: "hourly" }, at("2027-01-04T06:30:00"));
    expect(r.routines.runDue(at("2027-01-04T07:00:00"))).toBe(1);
    expect(r.routines.runDue(at("2027-01-04T08:00:00"))).toBe(0); // task 1 is still "received"
    r.tasks.stop(r.started[0]!);
    expect(r.routines.runDue(at("2027-01-04T09:00:00"))).toBe(1);
    expect(() => r.routines.runNow(1)).toThrow(/עוד פתוחה/);
  });

  it("does not run a disabled routine, and switching it back on counts from now", () => {
    const r = routinesSetup();
    const routine = r.routines.create({ project_id: 1, description: "x", cadence: "daily", at_time: "07:00" }, at("2027-01-04T06:00:00"));
    r.routines.update(routine.id, { enabled: false });
    expect(r.routines.runDue(at("2027-01-08T08:00:00"))).toBe(0);
    r.routines.update(routine.id, { enabled: true }, at("2027-01-08T08:00:00"));
    expect(r.routines.runDue(at("2027-01-08T08:01:00"))).toBe(0); // no burst of missed days
    expect(r.routines.runDue(at("2027-01-09T07:00:00"))).toBe(1);
  });

  it("the scheduler's tick opens due routines too", () => {
    const r = routinesSetup();
    r.routines.create({ project_id: 1, description: "x", cadence: "daily", at_time: "07:00" }, at("2027-01-04T06:00:00"));
    const scheduler = new Scheduler(r.db, r.tasks, r.driver, r.routines);
    expect(scheduler.runDue(at("2027-01-04T07:00:00"))).toBe(1);
  });
});

describe("routines and settings over the API (M32)", () => {
  it("creates, lists, pauses, runs and deletes a routine, and stores the run settings", async () => {
    const { buildApp } = await import("../src/api/server.js");
    const { ApprovalService: Approvals } = await import("../src/core/approvals.js");
    const { PushService } = await import("../src/api/push.js");
    const db = openDb(":memory:");
    db.prepare("INSERT INTO projects (name, repo_path) VALUES ('p', '/r')").run();
    const tasks = new TaskService(db);
    const started: number[] = [];
    const driver = { start: (id: number) => void started.push(id), wake: () => true } as unknown as TaskDriver;
    const settings = new SettingsService(db);
    const routines = new RoutineService(db, tasks, driver);
    const comments = new CommentService(db);
    const token = "t".repeat(40);
    const headers = { authorization: `Bearer ${token}` };
    const app = buildApp({ db, accessToken: token, tasks, approvals: new Approvals(db, tasks, { reminderMinutes: 10, reminderCount: 2 }), driver, settings, routines, comments, push: new PushService(db, async () => {}, () => {}), vapidPublicKey: "K" });

    const made = await app.inject({ method: "POST", url: "/routines", headers, payload: { project_id: 1, description: "לבדוק לוגים", cadence: "daily", at_time: "07:00" } });
    expect(made.statusCode).toBe(201);
    const list = (await app.inject({ method: "GET", url: "/routines", headers })).json();
    expect(list[0]).toMatchObject({ description: "לבדוק לוגים", schedule_text: "כל יום ב־07:00", project_name: "p", enabled: 1 });
    expect((await app.inject({ method: "PATCH", url: `/routines/${made.json().id}`, headers, payload: { enabled: false } })).json().enabled).toBe(0);
    expect((await app.inject({ method: "POST", url: "/routines", headers, payload: { project_id: 1, description: "x", cadence: "daily", at_time: "7am" } })).statusCode).toBe(409);
    const run = await app.inject({ method: "POST", url: `/routines/${made.json().id}/run`, headers });
    expect(run.statusCode).toBe(201);
    expect(started).toEqual([run.json().task_id]);
    expect((await app.inject({ method: "DELETE", url: `/routines/${made.json().id}`, headers })).statusCode).toBe(204);

    const put = await app.inject({ method: "PUT", url: "/settings", headers, payload: { run_parallel: 2, wake_on_comment: false } });
    expect(put.json()).toMatchObject({ run_parallel: 2, wake_on_comment: false });
    expect((await app.inject({ method: "PUT", url: "/settings", headers, payload: { run_parallel: 5 } })).statusCode).toBe(400);

    const task = tasks.create(1, "t");
    const comment = await app.inject({ method: "POST", url: `/tasks/${task.id}/comments`, headers, payload: { body: "שלום" } });
    expect(comment.json()).toMatchObject({ body: "שלום", woke: true });
  });
});
