import { readFileSync, existsSync, statSync } from "node:fs";
import { resolve, sep } from "node:path";
import { executeAgent } from "../agents/execute.js";
import type { Handoff } from "../agents/contract.js";
import type { AgentRunner } from "../agents/runner.js";
import { BUILDER_ALLOWED, BUILDER_TOOLS, loadTemplate, PLANNER_TOOLS, REVIEWER_ALLOWED, REVIEWER_TOOLS } from "../agents/templates.js";
import type { Db } from "../db/index.js";
import type { ActivityService } from "./activity.js";
import type { MediaService } from "./media.js";
import type { Approval, ApprovalService } from "./approvals.js";
import type { BudgetService } from "./budget.js";
import { MergeError, SecretFileError, type FileChange, type GitService } from "./git.js";
import type { GoalService } from "./goals.js";
import { RESUME_MARGIN_MS, type CeilingHit, type QuotaService } from "./quota.js";
import type { MonthlyBudgets } from "./budgets.js";
import type { ScreenshotService } from "./screenshots.js";
import type { SettingsService } from "./settings.js";
import type { TeamService } from "./team.js";
import { subtaskNote, type CommentService } from "./comments.js";
import { runTests } from "./verify.js";
import { InvalidActionError, type Task, type TaskService } from "./tasks.js";

interface ProjectRow {
  id: number;
  name: string;
  repo_path: string;
  context_file: string | null;
  test_command: string | null;
}

/** What the API needs from the pipeline. */
export interface TaskDriver {
  start(taskId: number): void;
  stop(taskId: number): Task;
  /** Resumes a blocked or stopped task, optionally with a note from the owner for the agents. */
  continueTask(taskId: number, note?: string): Task;
  /** Starts a new task with the same project and text. */
  duplicate(taskId: number): Task;
  /** Wakes a task that waits on the owner after a message in its conversation. True when it was woken. */
  wake?(taskId: number): boolean;
  /** `stash` (approve only): set the owner's unsaved changes aside for the merge. `warning` says when they could not be put back. */
  resolveApproval(approvalId: number, approve: boolean, note?: string, opts?: { stash?: boolean }): Promise<Approval & { warning?: string }>;
  /** Undoes the merge of a task with a revert commit; `unrevert` merges it back. The task stays `merged`. */
  revert(taskId: number): Promise<Task>;
  unrevert(taskId: number): Promise<Task>;
  /** Where the task's work is on this computer: its worktree while it exists, otherwise the project folder. */
  locate(taskId: number): { path: string; kind: "worktree" | "project"; exists: boolean };
}

const TERMINAL = new Set(["merged", "stopped"]);
export const MAX_PARALLEL = 3;
const SCREENSHOT_LIMIT_MS = 90_000;

/**
 * Runs a task end to end: planner (read-only) -> builder on branch `task-<id>` -> approval request.
 * Approve merges the branch, reject sends the notes back to the builder. Tasks run one at a time by default; up to
 * three can run in parallel (setting `run.parallel`), never two of the same project.
 */
export class Pipeline implements TaskDriver {
  private active = new Map<number, AbortController>();
  /** Tasks queued but not started yet, so a second start (double tap) cannot run the same task twice. */
  private waiting = new Set<number>();
  private pending: { taskId: number; notes?: string; force?: boolean }[] = [];
  /** Running tasks and their project. */
  private running = new Map<number, number>();
  private idlers: (() => void)[] = [];

  constructor(
    private d: { db: Db; tasks: TaskService; approvals: ApprovalService; runner: AgentRunner; budget: BudgetService; git: GitService; activity?: ActivityService; media?: MediaService; screenshots?: ScreenshotService; settings?: SettingsService; team?: TeamService; goals?: GoalService; comments?: CommentService; quota?: QuotaService; budgets?: MonthlyBudgets; timeoutMs?: number },
    private log: (line: string) => void = console.log,
  ) {}

  /** `force`: the owner asked for this run (continue), so the ceiling on the Claude plan does not hold it back. */
  start(taskId: number, notes?: string, opts: { force?: boolean } = {}): void {
    if (this.waiting.has(taskId)) return;
    this.waiting.add(taskId);
    this.pending.push({ taskId, notes, force: opts.force });
    this.pump();
  }

  /** How many tasks may run at once (setting `run.parallel`, 1 to 3). Tasks of one project always run one at a time. */
  private slots(): number {
    const n = Number(this.d.settings?.get("run.parallel") ?? 1);
    return Number.isInteger(n) && n >= 1 && n <= MAX_PARALLEL ? n : 1;
  }

  /** Starts queued tasks while slots are free, oldest first, skipping a task whose project already has one running. */
  private pump(): void {
    while (this.running.size < this.slots()) {
      const busy = new Set(this.running.values());
      const i = this.pending.findIndex((p) => !this.running.has(p.taskId) && !busy.has(this.projectOf(p.taskId)));
      if (i < 0) break;
      const [next] = this.pending.splice(i, 1);
      this.waiting.delete(next!.taskId);
      this.running.set(next!.taskId, this.projectOf(next!.taskId));
      void this.run(next!.taskId, next!.notes, next!.force).finally(() => {
        this.running.delete(next!.taskId);
        this.pump();
        if (this.running.size === 0 && this.pending.length === 0) for (const done of this.idlers.splice(0)) done();
      });
    }
  }

  private projectOf(taskId: number): number {
    try {
      return this.d.tasks.get(taskId).project_id;
    } catch {
      return -taskId; // a vanished task: let it run (and fail fast) without holding up a project
    }
  }

  private async run(taskId: number, notes?: string, force = false): Promise<void> {
    // The subscription refused work a moment ago: do not spend calls on it, wait with the others.
    const until = this.d.quota?.blockedUntil();
    const working = ["received", "planning", "in_progress"].includes(this.d.tasks.get(taskId).status);
    if (until && working) return void this.pauseForQuota(taskId, until);
    // The ceiling keeps room in the owner's Claude plan for their own Claude Code work: no new work above it.
    const hit = working && !force ? this.d.quota?.overCeiling() : null;
    if (hit) return void this.pauseForCeiling(taskId, hit);
    const abort = new AbortController();
    this.active.set(taskId, abort);
    let timer: NodeJS.Timeout | undefined;
    // After the time limit the task is blocked and the agent is told to stop. The queue moves on even if the agent
    // ignores that: one hung task must never hold up all the others.
    const timedOut = new Promise<void>((resolve) => {
      const limit = this.d.timeoutMs;
      if (!limit) return;
      timer = setTimeout(() => {
        this.timeOut(taskId, abort, limit);
        resolve();
      }, limit);
    });
    try {
      await Promise.race([this.drive(taskId, abort.signal, notes), timedOut]);
    } catch (err) {
      this.fail(taskId, err);
    } finally {
      clearTimeout(timer);
      this.active.delete(taskId);
    }
  }

  /**
   * A message from the owner (or the operator in the owner's name) wakes a task that waits on them: a blocked task, or
   * one the owner stopped, continues and reads the message. Returns true when the task was woken.
   */
  wake(taskId: number): boolean {
    if (this.d.settings?.get("wake.on_comment") === "off") return false;
    const task = this.d.tasks.get(taskId);
    if (task.deleted_at || task.archived_at) return false;
    const waits = task.status === "blocked" || (task.status === "stopped" && task.pause_reason !== "split");
    if (!waits) return false;
    this.continueTask(taskId);
    this.d.tasks.note(taskId, "woken", "הודעה בשיחה העירה את המשימה");
    return true;
  }

  /** The task ran longer than allowed: park it as blocked (the owner gets the "stuck" alert) and abort the agent. */
  private timeOut(taskId: number, abort: AbortController, limitMs: number): void {
    const minutes = Math.max(1, Math.round(limitMs / 60_000));
    this.log(`task ${taskId} exceeded the time limit (${minutes} min)`);
    try {
      const status = this.d.tasks.get(taskId).status;
      if (status === "received" || status === "planning" || status === "in_progress") {
        this.d.tasks.transition(taskId, "blocked", `המשימה רצה יותר מ${minutes === 1 ? "דקה" : `-${minutes} דקות`} ונעצרה. אפשר להמשיך אותה מאותו מקום.`, `חרגה ממגבלת הזמן (${minutes === 1 ? "דקה" : `${minutes} דקות`})`);
      }
    } catch {
      // the task vanished or changed under us: aborting below is still right
    }
    abort.abort();
  }

  /** Resolves when every queued task run has finished (used by tests and graceful shutdown). */
  idle(): Promise<void> {
    if (this.running.size === 0 && this.pending.length === 0) return Promise.resolve();
    return new Promise((done) => this.idlers.push(done));
  }

  /** Picks up tasks that were mid-flight when the core restarted. */
  resume(): number {
    const tasks = this.d.tasks.resumable();
    tasks.forEach((t) => this.start(t.id));
    return tasks.length;
  }

  stop(taskId: number): Task {
    const task = this.d.tasks.stop(taskId);
    this.active.get(taskId)?.abort();
    return task;
  }

  continueTask(taskId: number, note?: string): Task {
    const { tasks, budget, db } = this.d;
    const task = tasks.get(taskId);
    if (task.status !== "blocked" && task.status !== "stopped") throw new InvalidActionError(`cannot continue a task that is ${task.status}`);
    if (task.deleted_at) throw new InvalidActionError("restore the task from the trash first");
    if (budget.isExhausted(taskId)) budget.grantAllowance(taskId);
    tasks.resetFailures(taskId);
    db.prepare("UPDATE tasks SET escalations = 0 WHERE id = ?").run(taskId);
    this.d.quota?.clearBlock(); // the owner decided to try now; the runtime will say if the quota is really still gone
    const cleanNote = note?.trim() || undefined;
    if (cleanNote) tasks.note(taskId, "owner_note", cleanNote);
    const hasPlan = this.savedPlan(taskId) !== null;
    const resumed = tasks.transition(taskId, hasPlan ? "in_progress" : "planning", cleanNote ? "continued by owner with a note" : "continued by owner");
    this.start(taskId, cleanNote, { force: true });
    return resumed;
  }

  duplicate(taskId: number): Task {
    const { tasks } = this.d;
    const source = tasks.get(taskId);
    const copy = tasks.create(source.project_id, source.description, source.flagged === 1, null, source.review_plan === 1);
    if (source.goal_id !== null) tasks.setGoal(copy.id, source.goal_id);
    if (source.split_parent_id !== null) this.d.db.prepare("UPDATE tasks SET split_parent_id = ? WHERE id = ?").run(source.split_parent_id, copy.id);
    this.start(copy.id);
    return tasks.get(copy.id);
  }

  /** Approve merges the branch first: if the merge fails, the approval stays pending and the error reaches the owner. */
  async resolveApproval(approvalId: number, approve: boolean, note?: string, opts: { stash?: boolean } = {}): Promise<Approval & { warning?: string }> {
    const { tasks, approvals, git } = this.d;
    const approval = approvals.get(approvalId);
    const task = tasks.get(approval.task_id);
    // A plan: approving starts the build, sending it back (with a note) plans again. Nothing to merge.
    if (approval.kind === "plan") {
      const resolved = approvals.resolve(approvalId, approve, note);
      this.start(task.id, approve ? undefined : note);
      return resolved;
    }
    // A proposed split: approving creates the subtasks and starts them; declining builds the task as one.
    if (approval.kind === "split") {
      const resolved = approvals.resolve(approvalId, approve, note);
      if (approve) this.split(task.id);
      else this.start(task.id, note);
      return resolved;
    }
    let warning: string | undefined;
    if (approve && approval.status === "pending") {
      if (!task.base_branch) throw new Error(`task ${task.id} has no base branch recorded`);
      const stash = opts.stash ?? this.d.settings?.autoStash() ?? false;
      let outcome;
      try {
        outcome = await git.merge(this.project(task).repo_path, task.id, task.base_branch, { stash });
      } catch (err) {
        // Counted by the efficiency suggestions: the same block coming back is worth fixing for good.
        if (err instanceof MergeError && err.reason === "dirty") tasks.note(task.id, "merge_failed_dirty", err.message);
        throw err;
      }
      if (outcome.stashRestored === false) {
        warning = "המשימה מוזגה, אבל השינויים שלא שמרת התנגשו איתה ולא הוחזרו. הם שמורים ב-git stash בפרויקט (git stash pop).";
        tasks.note(task.id, "stash_kept", warning);
      }
    }
    const resolved = approvals.resolve(approvalId, approve, note);
    if (!approve) this.start(task.id, note);
    return warning ? { ...resolved, warning } : resolved;
  }

  async revert(taskId: number): Promise<Task> {
    const { tasks, git } = this.d;
    const task = tasks.get(taskId);
    if (task.status !== "merged") throw new InvalidActionError("only a merged task can be reverted");
    if (task.reverted_at) throw new InvalidActionError("this merge was already reverted");
    if (!task.base_branch) throw new Error(`task ${taskId} has no base branch recorded`);
    const repo = this.project(task).repo_path;
    const commit = await git.findMerge(repo, taskId);
    if (!commit) throw new MergeError("לא מצאתי את הקומיט של המיזוג בפרויקט, ולכן אי אפשר להחזיר אותו אוטומטית.", "missing");
    const revertCommit = await git.revert(repo, commit, task.base_branch);
    this.d.db.prepare("UPDATE tasks SET revert_commit = ? WHERE id = ?").run(revertCommit, taskId);
    return tasks.setReverted(taskId, true);
  }

  async unrevert(taskId: number): Promise<Task> {
    const { tasks, git, db } = this.d;
    const task = tasks.get(taskId);
    if (task.status !== "merged" || !task.reverted_at) throw new InvalidActionError("this merge was not reverted");
    const row = db.prepare("SELECT revert_commit FROM tasks WHERE id = ?").get(taskId) as { revert_commit: string | null };
    if (!row.revert_commit) throw new MergeError("לא מצאתי את קומיט ההחזרה, ולכן אי אפשר לבטל אותו אוטומטית.", "missing");
    await git.revert(this.project(task).repo_path, row.revert_commit, task.base_branch!);
    return tasks.setReverted(taskId, false);
  }

  locate(taskId: number): { path: string; kind: "worktree" | "project"; exists: boolean } {
    const project = this.project(this.d.tasks.get(taskId));
    const worktree = this.d.git.worktreePath(project.repo_path, taskId);
    if (existsSync(worktree)) return { path: worktree, kind: "worktree", exists: true };
    return { path: project.repo_path, kind: "project", exists: existsSync(project.repo_path) };
  }

  // ---- internals -------------------------------------------------------------------------------------------------

  private async drive(taskId: number, signal: AbortSignal, notes?: string): Promise<void> {
    const { tasks } = this.d;
    let task = tasks.get(taskId);
    if (TERMINAL.has(task.status) || task.status === "blocked" || task.status === "awaiting_approval") return;

    let plan: Handoff | null = null;
    if (task.status === "received") task = tasks.transition(taskId, "planning");
    if (task.status === "planning") {
      plan = await this.plan(task, signal, notes);
      if (!plan) return; // blocked or stopped; already recorded
      if (proposesSplit(task, plan) && !this.splitDeclined(taskId)) return void this.requestSplit(task, plan);
      if (task.review_plan === 1) return void this.requestPlanReview(task, plan); // the owner approves the plan first
      task = tasks.transition(taskId, "in_progress", "plan ready");
    }
    plan ??= this.savedPlan(taskId);
    await this.build(task, plan, notes ?? this.lastRejectionNote(taskId), signal);
  }

  private async plan(task: Task, signal: AbortSignal, notes?: string): Promise<Handoff | null> {
    const project = this.project(task);
    const out = await executeAgent(this.d, {
      taskId: task.id,
      role: "planner",
      systemPrompt: loadTemplate("planner"),
      prompt: `Task ${task.id}: ${task.description}\n\nThe project "${project.name}" is your current directory. Plan this task.${notes ? `\n\nA note from the owner: ${notes}` : ""}${projectContext(project)}${this.d.goals?.promptNote(task) ?? ""}${subtaskNote(this.d.db, task)}${this.d.comments?.promptNote(task.id) ?? ""}${this.followUpNote(task)}${this.attachmentsNote(task.id)}`,
      cwd: project.repo_path,
      extraDirs: this.attachmentDirs(task.id),
      tools: PLANNER_TOOLS,
      allowedTools: PLANNER_TOOLS,
      permissionMode: "dontAsk",
      maxTurns: 20,
      signal,
    });
    if (out.kind === "paused") this.pauseFor(task.id, out);
    if (out.kind !== "completed") return null;
    this.d.db
      .prepare("INSERT INTO steps (task_id, agent, status, summary, handoff) VALUES (?, 'planner', 'done', ?, ?)")
      .run(task.id, out.handoff.summary, JSON.stringify(out.handoff));
    this.d.comments?.add(task.id, "planner", planComment(out.handoff));
    return out.handoff;
  }

  private async build(task: Task, plan: Handoff | null, notes: string | undefined, signal: AbortSignal, round = 0, reviewNotes?: string): Promise<void> {
    const { tasks, approvals, git } = this.d;
    const project = this.project(task);
    const prepared = await git.prepare(project.repo_path, task.id, task.base_branch);
    tasks.setBranch(task.id, prepared.branch, prepared.base);

    const parts = [`Task ${task.id}: ${task.description}`];
    if (plan) parts.push(`Plan from the planner:\n${plan.summary}\nSteps:\n${plan.open_items.map((s, i) => `${i + 1}. ${s}`).join("\n")}`);
    if (notes) parts.push(`The owner rejected the previous attempt with these notes. Address all of them:\n${notes}`);
    if (reviewNotes) parts.push(`The tester checked your previous attempt and found these problems. Fix all of them, and nothing else:\n${reviewNotes}`);
    parts.push("Your current directory is the task's git worktree. Implement the task there.");
    const context = projectContext(project);
    if (context) parts.push(context.trim());
    const goal = this.d.goals?.promptNote(task).trim();
    if (goal) parts.push(goal);
    const sub = subtaskNote(this.d.db, task).trim();
    if (sub) parts.push(sub);
    const talk = this.d.comments?.promptNote(task.id).trim();
    if (talk) parts.push(talk);
    const followUp = this.followUpNote(task).trim();
    if (followUp) parts.push(followUp);
    const attached = this.attachmentsNote(task.id).trim();
    if (attached) parts.push(attached);
    // A continued task finds its earlier work still in the worktree; say so, or the agent starts over or gives up.
    const left = await git.pendingChanges(prepared.worktree).catch(() => []);
    if (left.length > 0) {
      parts.push(`Earlier runs of this task already left uncommitted changes in your worktree (${left.length} files): ${left.slice(0, 30).join(", ")}. Review them against the plan first, finish what is missing and do not redo what is done. If the plan is already fully implemented, report status "done".`);
    }

    const out = await executeAgent(this.d, {
      taskId: task.id,
      role: "builder",
      // If the builder says it is stuck but real changes exist, the owner gets them to judge instead of a dead end.
      salvage: async () => (await git.pendingChanges(prepared.worktree).catch(() => [])).length > 0 || (await git.changedFiles(project.repo_path, prepared.base, prepared.branch).catch(() => [])).length > 0,
      systemPrompt: loadTemplate("builder"),
      prompt: parts.join("\n\n"),
      cwd: prepared.worktree,
      extraDirs: this.attachmentDirs(task.id),
      tools: BUILDER_TOOLS,
      allowedTools: BUILDER_ALLOWED,
      permissionMode: "dontAsk",
      maxTurns: 40,
      signal,
    });
    if (out.kind === "paused") this.pauseFor(task.id, out);
    if (out.kind !== "completed") return;

    try {
      await git.commitAll(prepared.worktree, `task-${task.id}: ${task.description.split("\n")[0]?.slice(0, 60) ?? ""}`);
    } catch (err) {
      if (err instanceof SecretFileError) return void tasks.transition(task.id, "blocked", err.message, "נמצא קובץ שנראה כמו סוד (מפתח או סיסמה), ולכן לא נשמר");
      throw err;
    }
    const files = await git.changedFiles(project.repo_path, prepared.base, prepared.branch);
    if (files.length === 0) return void tasks.transition(task.id, "blocked", "הבונה סיים בלי לשנות שום קובץ", "הסוכן סיים בלי לשנות אף קובץ");

    this.d.comments?.add(task.id, "builder", out.handoff.summary || "סיימתי את העבודה.");
    this.recordChanges(task.id, await git.changeSummary(project.repo_path, prepared.base, prepared.branch).catch(() => []));
    const tests = project.test_command ? await this.verify(task.id, project.test_command, prepared.worktree) : null;

    const review = await this.review(task, plan, { worktree: prepared.worktree, base: prepared.base, files, tests, final: round >= this.reviewRounds() }, signal);
    if (!review) return; // paused, blocked or stopped while reviewing; already recorded
    if (review.sendBack) {
      tasks.note(task.id, "review_sent_back", `הבודק החזיר את העבודה לבונה (סבב ${round + 1})`);
      return this.build(tasks.get(task.id), plan, notes, signal, round + 1, review.sendBack);
    }

    const lines = [`הבונה סיים את משימה #${task.id} בענף ${prepared.branch}\u200F.`, out.handoff.summary, `קבצים ששונו (${files.length}):\n${files.join("\n")}`];
    if (out.handoff.open_items.length > 0) lines.push(`שים לב: ${out.handoff.open_items.join("; ")}`);
    if (tests) lines.push(tests);
    lines.push(...review.lines);
    const shots = await this.capture(task.id, { repo: project.repo_path, base: prepared.base, worktree: prepared.worktree, changedFiles: files });
    if (shots) lines.push(shots);
    if (plan?.needs_approval) lines.push("המתכנן סימן את המשימה כרגישה, כדאי לבדוק היטב לפני אישור.");
    approvals.request(task.id, lines.join("\n"));
  }

  private reviewRounds(): number {
    return this.d.settings?.reviewRounds() ?? 0;
  }

  /**
   * The tester checks every build (unless turned off); while rounds are left, problems it must see fixed go back to the
   * builder. On the final round the red team also looks at sensitive work. Their verdicts go into the approval request
   * and the task's conversation. Returns null when the task paused, blocked or stopped meanwhile.
   */
  private async review(task: Task, plan: Handoff | null, ctx: { worktree: string; base: string; files: string[]; tests: string | null; final: boolean }, signal: AbortSignal): Promise<{ lines: string[]; sendBack?: string } | null> {
    const { settings, team } = this.d;
    const lines: string[] = [];
    if (settings?.testerOn() && !team?.isPaused("tester")) {
      const out = await this.reviewer(task, "tester", plan, ctx, signal);
      if (!out) return null;
      const problems = out.needs_approval && out.open_items.length > 0;
      if (problems && !ctx.final) return { lines, sendBack: out.open_items.map((s, i) => `${i + 1}. ${s}`).join("\n") };
      lines.push(`הבודק: ${out.summary}`);
      if (out.open_items.length > 0) lines.push(`${problems ? "הבודק מצא בעיות שלא תוקנו" : "הערות של הבודק"}:\n${out.open_items.map((s) => `- ${s}`).join("\n")}`);
    }
    const mode = settings?.redTeamMode() ?? "off";
    if ((mode === "always" || (mode === "auto" && isSensitive(task, plan, ctx.files))) && !team?.isPaused("red_team")) {
      const out = await this.reviewer(task, "red_team", plan, ctx, signal);
      if (!out) return null;
      lines.push(`הצוות האדום: ${out.summary}`);
      if (out.open_items.length > 0) lines.push(`${out.needs_approval ? "הצוות האדום מצא בעיות אבטחה שכדאי לתקן לפני מיזוג" : "הערות של הצוות האדום"}:\n${out.open_items.map((s) => `- ${s}`).join("\n")}`);
    }
    return { lines };
  }

  private async reviewer(task: Task, role: "tester" | "red_team", plan: Handoff | null, ctx: { worktree: string; base: string; files: string[]; tests: string | null }, signal: AbortSignal): Promise<Handoff | null> {
    this.d.activity?.record(task.id, "system", role === "tester" ? "Review" : "Security review", null);
    const parts = [`Task ${task.id}: ${task.description}`, `The builder's work is committed on the current branch. The base branch is "${ctx.base}": run \`git diff ${ctx.base}...HEAD\` to see it.`, `Files changed (${ctx.files.length}):\n${ctx.files.slice(0, 80).join("\n")}`];
    if (plan) parts.push(`The planner's plan:\n${plan.summary}\n${plan.open_items.map((s, i) => `${i + 1}. ${s}`).join("\n")}`);
    if (ctx.tests) parts.push(`The project's own tests already ran: ${ctx.tests}`);
    const talk = this.d.comments?.promptNote(task.id).trim();
    if (talk) parts.push(talk);
    const out = await executeAgent(this.d, {
      taskId: task.id,
      role,
      systemPrompt: loadTemplate(role),
      prompt: parts.join("\n\n"),
      cwd: ctx.worktree,
      tools: REVIEWER_TOOLS,
      allowedTools: REVIEWER_ALLOWED,
      permissionMode: "dontAsk",
      maxTurns: 25,
      signal,
    });
    if (out.kind === "paused") this.pauseFor(task.id, out);
    if (out.kind !== "completed") return null;
    this.d.db.prepare("INSERT INTO steps (task_id, agent, status, summary, handoff) VALUES (?, ?, 'done', ?, ?)").run(task.id, role, out.handoff.summary, JSON.stringify(out.handoff));
    const items = out.handoff.open_items.length > 0 ? `\n\n${out.handoff.open_items.map((s) => `- ${s}`).join("\n")}` : "";
    this.d.comments?.add(task.id, role, `${out.handoff.summary}${items}`);
    return out.handoff;
  }

  /** Shows the owner the planner's proposed split and waits for a decision. */
  private requestSplit(task: Task, plan: Handoff): void {
    const subs = plan.subtasks ?? [];
    const lines = [`המתכנן מציע לפצל את משימה #${task.id} ל־${subs.length} משימות קטנות:`, subs.map((s, i) => `${i + 1}. ${s}`).join("\n"), `אם תאשר, כל חלק ייבנה ויגיע אליך לאישור בנפרד. אם לא, המשימה תיבנה כמשימה אחת לפי התוכנית:\n${plan.summary}`];
    this.d.approvals.request(task.id, lines.join("\n\n"), new Date(), "split");
  }

  private splitDeclined(taskId: number): boolean {
    return this.d.db.prepare("SELECT 1 FROM approvals WHERE task_id = ? AND kind = 'split' AND status = 'rejected' LIMIT 1").get(taskId) !== undefined;
  }

  /** Creates the approved subtasks and starts them. The parent rests as stopped with pause_reason 'split'. */
  private split(taskId: number): void {
    const plan = this.savedPlan(taskId);
    const subs = plan?.subtasks ?? [];
    this.d.db.prepare("UPDATE tasks SET pause_reason = 'split' WHERE id = ?").run(taskId);
    this.d.tasks.note(taskId, "split_done", `פוצלה ל־${subs.length} תתי משימות`);
    for (const description of subs) this.start(this.d.tasks.createSubtask(taskId, description).id);
  }

  /** Runs the project's tests and records the outcome; a failure does not block the task, the owner sees it in the approval. */
  private async verify(taskId: number, command: string, cwd: string): Promise<string> {
    this.d.activity?.record(taskId, "system", "Tests", null);
    const result = await runTests(command, cwd);
    this.d.tasks.note(taskId, result.passed ? "tests_passed" : "tests_failed", result.summary);
    return result.summary;
  }

  /**
   * The subscription quota is used up. By default the task waits where it is and the scheduler starts it again when the
   * quota is back; with auto resume off it is blocked instead, and the owner continues it.
   */
  private pauseFor(taskId: number, out: { until: Date; reason?: "quota" | "budget"; detail?: string }): void {
    if (out.reason !== "budget") return this.pauseForQuota(taskId, out.until);
    this.log(`task ${taskId}: monthly budget used up (${out.detail ?? "?"}), waiting until ${out.until.toISOString()}`);
    this.d.tasks.pauseUntil(taskId, out.until, `${out.detail ?? "הסוכן"} הגיע לתקציב החודשי. המשימה מחכה לחודש הבא, או שתגדיל את התקציב במסך הצריכה`, "budget");
  }

  /** The plan's window is over the owner's ceiling: wait for it to reset, then continue on our own. */
  private pauseForCeiling(taskId: number, hit: CeilingHit): void {
    const at = new Date(hit.resets_at.getTime() + RESUME_MARGIN_MS);
    const time = hit.resets_at.toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit", hour12: false });
    const window = hit.kind === "five_hour" ? "חלון 5 השעות" : "החלון השבועי";
    this.log(`task ${taskId}: ${hit.kind} at ${hit.percent}% (ceiling ${hit.ceiling}%), waiting until ${hit.resets_at.toISOString()}`);
    this.d.tasks.pauseUntil(taskId, at, `${window} של המנוי ב־${Math.round(hit.percent)}%, מעל התקרה של ${hit.ceiling}%. המשימה ממשיכה לבד אחרי ${time}`, "ceiling");
  }

  private pauseForQuota(taskId: number, until: Date): void {
    const at = new Date(until.getTime() + RESUME_MARGIN_MS);
    const time = until.toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit", hour12: false });
    this.log(`task ${taskId}: subscription quota used up, waiting until ${until.toISOString()}`);
    if (this.d.quota?.autoResume() === false) {
      this.d.tasks.transition(taskId, "blocked", `quota used up until ${until.toISOString()}`, `מכסת המנוי נגמרה, מתחדשת ב-${time}`);
      return;
    }
    this.d.tasks.pauseUntil(taskId, at, `מכסת המנוי נגמרה. המשימה מושהית ותמשיך לבד אחרי ${time}`);
  }

  /**
   * Takes before and after screenshots for the approval screen. Best effort: a missing browser or a broken page is
   * recorded in the task history and never blocks the approval.
   */
  private async capture(taskId: number, input: Parameters<ScreenshotService["capture"]>[1]): Promise<string | null> {
    const service = this.d.screenshots;
    if (!service) return null;
    this.d.activity?.record(taskId, "system", "Screenshots", null);
    let timer: NodeJS.Timeout | undefined;
    try {
      const result = await Promise.race([
        service.capture(taskId, input),
        new Promise<never>((_, fail) => (timer = setTimeout(() => fail(new Error("screenshots took too long")), SCREENSHOT_LIMIT_MS))),
      ]);
      if (result.saved.length > 0) this.d.tasks.note(taskId, "screenshots_taken", result.summary);
      return result.summary;
    } catch (err) {
      this.log(`task ${taskId}: screenshots failed: ${err instanceof Error ? err.message : String(err)}`);
      this.d.tasks.note(taskId, "screenshots_failed", "לא הצלחתי לצלם את התוצר");
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Keeps the per file summary with the task, so the approval screen can show it (also after the branch is gone). */
  private recordChanges(taskId: number, changes: FileChange[]): void {
    if (changes.length === 0) return;
    this.d.db.prepare("DELETE FROM steps WHERE task_id = ? AND status = 'files_changed'").run(taskId);
    this.d.db.prepare("INSERT INTO steps (task_id, agent, status, summary, handoff) VALUES (?, 'system', 'files_changed', ?, ?)").run(taskId, `${changes.length} קבצים`, JSON.stringify(changes));
  }

  /** Shows the owner the plan and waits: the task is parked in `awaiting_approval` until the plan is approved or sent back. */
  private requestPlanReview(task: Task, plan: Handoff): void {
    const lines = [`התוכנית של המתכנן למשימה #${task.id}:`, plan.summary];
    if (plan.open_items.length > 0) lines.push(`שלבי הביצוע:\n${plan.open_items.map((s, i) => `${i + 1}. ${s}`).join("\n")}`);
    if (plan.artifacts.length > 0) lines.push(`קבצים שצפויים להשתנות:\n${plan.artifacts.join("\n")}`);
    if (plan.needs_approval) lines.push("המתכנן סימן את המשימה כרגישה או מסוכנת, כדאי לקרוא את התוכנית היטב.");
    this.d.approvals.request(task.id, lines.join("\n\n"), new Date(), "plan");
  }

  /** For a follow-up: what the original task did, so the agents continue it instead of starting blind. */
  private followUpNote(task: Task): string {
    if (!task.parent_task_id) return "";
    const parent = this.d.tasks.get(task.parent_task_id);
    const approval = this.d.db.prepare("SELECT request_text FROM approvals WHERE task_id = ? ORDER BY id DESC LIMIT 1").get(parent.id) as { request_text: string } | undefined;
    const lines = [`\n\nThis task continues task ${parent.id}, which is already merged into the project (its changes are in your current directory). Task ${parent.id} was: ${parent.description}`];
    if (approval) lines.push(`What was done and which files changed, from its approval request:\n${approval.request_text.slice(0, 3000)}`);
    lines.push("The text of this task is the owner's follow-up: what is still wrong or missing. Change only what it asks for.");
    return lines.join("\n\n");
  }

  /** Lists the owner's attached files for the agent's prompt. Paths only; the agent opens them with Read. */
  private attachmentsNote(taskId: number): string {
    const files = this.d.media?.paths(taskId) ?? [];
    if (files.length === 0) return "";
    // Screenshots the owner drew on in the app are named annotated-*.png; the marks are the point of the picture.
    const marked = files.some((f) => f.name.startsWith("annotated-"));
    return `\n\nFiles attached by the owner (images, PDFs or text; open them with the Read tool and use them as reference, do not copy them into the repo unless the task asks for it):\n${files.map((f) => `- ${f.path} (${f.name})`).join("\n")}${marked ? "\nFiles named annotated-*.png are the owner's screenshots with coloured marks drawn on them: the marks show exactly what is wrong or what to change. Look at them first." : ""}`;
  }

  private attachmentDirs(taskId: number): string[] | undefined {
    return (this.d.media?.paths(taskId).length ?? 0) > 0 ? [this.d.media!.taskDir(taskId)] : undefined;
  }

  private project(task: Task): ProjectRow {
    const p = this.d.db.prepare("SELECT id, name, repo_path, context_file, test_command FROM projects WHERE id = ?").get(task.project_id) as ProjectRow | undefined;
    if (!p) throw new Error(`project ${task.project_id} not found`);
    return p;
  }

  private savedPlan(taskId: number): Handoff | null {
    const row = this.d.db.prepare("SELECT handoff FROM steps WHERE task_id = ? AND agent = 'planner' AND handoff IS NOT NULL ORDER BY id DESC LIMIT 1").get(taskId) as { handoff: string } | undefined;
    return row ? (JSON.parse(row.handoff) as Handoff) : null;
  }

  private lastRejectionNote(taskId: number): string | undefined {
    const row = this.d.db.prepare("SELECT notes FROM approvals WHERE task_id = ? AND status = 'rejected' AND kind = 'work' ORDER BY id DESC LIMIT 1").get(taskId) as { notes: string | null } | undefined;
    return row?.notes ?? undefined;
  }

  /** Any unexpected error parks the task as blocked with the reason, instead of leaving it half-done. */
  private fail(taskId: number, err: unknown): void {
    const message = err instanceof Error ? err.message : String(err);
    this.log(`task ${taskId} failed: ${message}`);
    try {
      const status = this.d.tasks.get(taskId).status;
      if (!TERMINAL.has(status) && status !== "blocked") this.d.tasks.transition(taskId, "blocked", `error: ${message}`, "שגיאה לא צפויה בליבה");
    } catch {
      // the task vanished or is already final: nothing more to record
    }
  }
}

const MAX_CONTEXT_CHARS = 20_000;

/**
 * The project's imported context file (decisions, rules for agents), read from the owner's checkout so it
 * reaches the agents even when the file is not committed yet. Must live inside the repository.
 */
export function projectContext(project: { repo_path: string; context_file: string | null }): string {
  if (!project.context_file) return "";
  const root = resolve(project.repo_path);
  const file = resolve(root, project.context_file);
  if (!file.startsWith(root + sep) || !existsSync(file) || !statSync(file).isFile()) return "";
  const text = readFileSync(file, "utf8").slice(0, MAX_CONTEXT_CHARS);
  return `\n\nProject context (${project.context_file}). Follow its rules:\n---\n${text}\n---`;
}

/** The planner's comment on the task: its summary and its steps, as the owner reads them in the conversation. */
export function planComment(plan: Handoff): string {
  const steps = plan.open_items.map((s, i) => `${i + 1}. ${s}`).join("\n");
  return steps ? `${plan.summary}\n\n${steps}` : plan.summary;
}

/** The planner proposed a split worth asking about: two parts or more, and the task is not a subtask itself. */
export function proposesSplit(task: Task, plan: Handoff): boolean {
  return (plan.subtasks?.length ?? 0) >= 2 && task.split_parent_id === null;
}

/** Paths that make a change worth a security look in "auto" mode. */
const SENSITIVE_PATH = /(auth|login|session|token|secret|passw|crypt|permission|acl|payment|billing|checkout|stripe|\.env|migration|schema\.sql|security|cors|firewall|docker|nginx|server\.(t|j)s)/i;

/** Work the red team looks at in "auto" mode: flagged by the owner, marked risky by the planner, or touching sensitive files. */
export function isSensitive(task: Task, plan: Handoff | null, files: string[]): boolean {
  return task.flagged === 1 || plan?.needs_approval === true || files.some((f) => SENSITIVE_PATH.test(f));
}
