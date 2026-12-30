import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "vitest";
import { AgentRunner, type QueryFn } from "../src/agents/runner.js";
import { ApprovalService } from "../src/core/approvals.js";
import { BudgetService } from "../src/core/budget.js";
import { CommentService } from "../src/core/comments.js";
import { isSensitive, Pipeline } from "../src/core/pipeline.js";
import { SettingsService } from "../src/core/settings.js";
import { TaskService, type Task } from "../src/core/tasks.js";
import { TeamService } from "../src/core/team.js";
import { openDb } from "../src/db/index.js";
import { makeRepo } from "./repo-helper.js";

type Role = "planner" | "builder" | "tester" | "red_team";
interface Call { role: Role; prompt: string; options: Options }
type Behaviour = (call: Call, n: number) => Record<string, unknown> | void;

const handoff = (taskId: number, agent: Role, over: Record<string, unknown> = {}) => ({
  task_id: String(taskId), agent, status: "done", summary: "סיכום", artifacts: [], open_items: [], needs_approval: false, confidence: 0.9, ...over,
});
const done = (structured: unknown): SDKMessage =>
  ({ type: "result", subtype: "success", is_error: false, result: "", structured_output: structured, modelUsage: { m: { inputTokens: 10, outputTokens: 5, cacheCreationInputTokens: 0, cacheReadInputTokens: 0 } } }) as unknown as SDKMessage;

async function setup(behaviour: Partial<Record<Role, Behaviour>> = {}, flagged = false) {
  const { repo, git } = await makeRepo();
  const db = openDb(":memory:");
  db.prepare("INSERT INTO projects (name, repo_path) VALUES ('proj', ?)").run(repo);
  const tasks = new TaskService(db);
  const approvals = new ApprovalService(db, tasks, { reminderMinutes: 10, reminderCount: 2 });
  const settings = new SettingsService(db);
  const team = new TeamService(db, settings);
  const comments = new CommentService(db);
  const calls: Call[] = [];
  const counts: Record<Role, number> = { planner: 0, builder: 0, tester: 0, red_team: 0 };
  const query: QueryFn = async function* ({ prompt, options }) {
    const sp = String(options.systemPrompt);
    const role: Role = sp.includes("planner agent") ? "planner" : sp.includes("tester agent") ? "tester" : sp.includes("red team agent") ? "red_team" : "builder";
    calls.push({ role, prompt, options });
    const n = ++counts[role];
    const taskId = Number(/Task (\d+)/.exec(prompt)?.[1]);
    const custom = behaviour[role]?.({ role, prompt, options }, n);
    if (role === "builder") writeFileSync(join(String(options.cwd), `hello-${n}.txt`), "hi\n");
    yield done(handoff(taskId, role, { open_items: role === "planner" ? ["שלב"] : [], ...(custom ?? {}) }));
  };
  const runner = new AgentRunner(db, tasks, query);
  const pipeline = new Pipeline({ db, tasks, approvals, runner, budget: new BudgetService(tasks, 1_000_000), git, settings, team, comments }, (l) => process.env.DBG && console.log(l));
  const task = tasks.create(1, "add hello", flagged);
  return { db, tasks, approvals, settings, team, comments, pipeline, calls, task };
}

const roles = (calls: Call[]) => calls.map((c) => c.role);

describe("review (M31)", () => {
  it("the tester checks every build and its verdict reaches the approval and the conversation", async () => {
    const t = await setup({ tester: () => ({ summary: "בדקתי, הכול עובד" }) });
    t.pipeline.start(t.task.id);
    await t.pipeline.idle();
    expect(roles(t.calls)).toEqual(["planner", "builder", "tester"]);
    const approval = t.approvals.pending()[0]!;
    expect(approval.request_text).toContain("הבודק: בדקתי, הכול עובד");
    expect(t.comments.list(t.task.id).map((c) => c.author)).toEqual(["planner", "builder", "tester"]);
    const tester = t.calls.find((c) => c.role === "tester")!;
    expect(tester.prompt).toContain("git diff");
    expect(tester.options.allowedTools).not.toContain("Edit");
    expect(tester.options.allowedTools).not.toContain("Bash");
  });

  it("sends real problems back to the builder once, then shows the owner the fixed work", async () => {
    const t = await setup({ tester: (_c, n) => (n === 1 ? { needs_approval: true, open_items: ["חסרה בדיקה לקלט ריק"] } : { summary: "עכשיו תקין" }) });
    t.pipeline.start(t.task.id);
    await t.pipeline.idle();
    expect(roles(t.calls)).toEqual(["planner", "builder", "tester", "builder", "tester"]);
    expect(t.calls[3]!.prompt).toContain("The tester checked your previous attempt");
    expect(t.calls[3]!.prompt).toContain("חסרה בדיקה לקלט ריק");
    expect(t.approvals.pending()[0]!.request_text).toContain("הבודק: עכשיו תקין");
    expect(t.db.prepare("SELECT COUNT(*) AS n FROM steps WHERE status = 'review_sent_back'").get()).toEqual({ n: 1 });
  });

  it("after the last round the problems go to the owner instead of looping", async () => {
    const t = await setup({ tester: () => ({ needs_approval: true, open_items: ["עדיין שבור"] }) });
    t.pipeline.start(t.task.id);
    await t.pipeline.idle();
    expect(roles(t.calls).filter((r) => r === "builder")).toHaveLength(2);
    expect(t.approvals.pending()[0]!.request_text).toContain("הבודק מצא בעיות שלא תוקנו:\n- עדיין שבור");
  });

  it("minor remarks do not send the work back", async () => {
    const t = await setup({ tester: () => ({ needs_approval: false, open_items: ["אפשר לשפר שם משתנה"] }) });
    t.pipeline.start(t.task.id);
    await t.pipeline.idle();
    expect(roles(t.calls)).toEqual(["planner", "builder", "tester"]);
    expect(t.approvals.pending()[0]!.request_text).toContain("הערות של הבודק:\n- אפשר לשפר שם משתנה");
  });

  it("can be turned off, and a paused tester is skipped instead of blocking the task", async () => {
    const off = await setup();
    off.settings.set("review.tester", "off");
    off.pipeline.start(off.task.id);
    await off.pipeline.idle();
    expect(roles(off.calls)).toEqual(["planner", "builder"]);

    const paused = await setup();
    paused.team.update("tester", { status: "paused" });
    paused.pipeline.start(paused.task.id);
    await paused.pipeline.idle();
    expect(roles(paused.calls)).toEqual(["planner", "builder"]);
    expect(paused.tasks.get(paused.task.id).status).toBe("awaiting_approval");
  });

  it("the red team looks at sensitive work only, unless told otherwise", async () => {
    const plain = await setup();
    plain.pipeline.start(plain.task.id);
    await plain.pipeline.idle();
    expect(roles(plain.calls)).not.toContain("red_team");

    const flagged = await setup({ red_team: () => ({ needs_approval: true, open_items: ["אין בדיקת הרשאה ב-routes.ts"] }) }, true);
    flagged.pipeline.start(flagged.task.id);
    await flagged.pipeline.idle();
    expect(roles(flagged.calls)).toContain("red_team");
    expect(flagged.approvals.pending()[0]!.request_text).toContain("הצוות האדום מצא בעיות אבטחה שכדאי לתקן לפני מיזוג:\n- אין בדיקת הרשאה ב-routes.ts");

    const always = await setup();
    always.settings.set("review.red_team", "always");
    always.pipeline.start(always.task.id);
    await always.pipeline.idle();
    expect(roles(always.calls)).toContain("red_team");

    const off = await setup({}, true);
    off.settings.set("review.red_team", "off");
    off.pipeline.start(off.task.id);
    await off.pipeline.idle();
    expect(roles(off.calls)).not.toContain("red_team");
  });

  it("the red team runs once, after the tester is satisfied", async () => {
    const t = await setup({ tester: (_c, n) => (n === 1 ? { needs_approval: true, open_items: ["באג"] } : {}) }, true);
    t.pipeline.start(t.task.id);
    await t.pipeline.idle();
    expect(roles(t.calls)).toEqual(["planner", "builder", "tester", "builder", "tester", "red_team"]);
  });

  it("knows which work is sensitive", () => {
    const task = { flagged: 0 } as Task;
    expect(isSensitive(task, null, ["src/ui/Button.tsx"])).toBe(false);
    expect(isSensitive(task, null, ["src/api/auth.ts"])).toBe(true);
    expect(isSensitive(task, null, ["db/migrations/004.sql"])).toBe(true);
    expect(isSensitive({ flagged: 1 } as Task, null, [])).toBe(true);
    expect(isSensitive(task, { needs_approval: true } as never, [])).toBe(true);
  });
});

describe("split proposals (M31)", () => {
  const subtasks = ["להוסיף טבלה", "להוסיף API", "להוסיף מסך"];

  it("asks the owner before splitting, and builds nothing meanwhile", async () => {
    const t = await setup({ planner: (_c, n) => (n === 1 ? { subtasks } : {}) });
    t.pipeline.start(t.task.id);
    await t.pipeline.idle();
    expect(roles(t.calls)).toEqual(["planner"]);
    const approval = t.approvals.pending()[0]!;
    expect(approval.kind).toBe("split");
    expect(approval.request_text).toContain("1. להוסיף טבלה");
    expect(t.tasks.get(t.task.id).status).toBe("awaiting_approval");
  });

  it("approving creates the subtasks and runs each of them; the parent rests", async () => {
    const t = await setup({ planner: (_c, n) => (n === 1 ? { subtasks } : {}) });
    t.pipeline.start(t.task.id);
    await t.pipeline.idle();
    await t.pipeline.resolveApproval(t.approvals.pending()[0]!.id, true);
    await t.pipeline.idle();
    const parent = t.tasks.get(t.task.id);
    expect(parent.status).toBe("stopped");
    expect(parent.pause_reason).toBe("split");
    const children = t.db.prepare("SELECT description, status FROM tasks WHERE split_parent_id = ? ORDER BY id").all(t.task.id) as { description: string; status: string }[];
    expect(children.map((c) => c.description)).toEqual(subtasks);
    expect(children.every((c) => c.status === "awaiting_approval")).toBe(true);
  });

  it("declining builds the task as one and does not ask again", async () => {
    const t = await setup({ planner: () => ({ subtasks }) });
    t.pipeline.start(t.task.id);
    await t.pipeline.idle();
    await t.pipeline.resolveApproval(t.approvals.pending()[0]!.id, false, "עדיף בבת אחת");
    await t.pipeline.idle();
    expect(roles(t.calls)).toEqual(["planner", "builder", "tester"]);
    expect(t.approvals.pending()[0]!.kind).toBe("work");
    expect(t.calls[1]!.prompt).toContain("עדיף בבת אחת");
  });

  it("a subtask never proposes a split of its own", async () => {
    const t = await setup({ planner: () => ({ subtasks }) });
    const child = t.tasks.createSubtask(t.task.id, "חלק");
    t.pipeline.start(child.id);
    await t.pipeline.idle();
    expect(t.approvals.pending().map((a) => a.kind)).toEqual(["work"]);
  });
});
