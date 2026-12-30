import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Db } from "../db/index.js";
import { AlreadyResolvedError, type ApprovalService } from "../core/approvals.js";
import { MergeError } from "../core/git.js";
import { MAX_PARALLEL, type TaskDriver } from "../core/pipeline.js";
import type { ActivityService } from "../core/activity.js";
import { createReadStream, existsSync } from "node:fs";
import { basename, dirname, join, posix } from "node:path";
import { LocalActionError, isLocalRequest, type LocalActions } from "../core/local.js";
import { ALLOWED_MIME, MAX_FILE_BYTES, MediaError, type ChatMediaService, type MediaService } from "../core/media.js";
import { OperatorBusyError, OperatorFailedError, MAX_HISTORY, MAX_TEXT, type OperatorService } from "../core/operator.js";
import { AUDIO_MIME, MAX_AUDIO_BYTES, looksLikeAudio, TranscribeError, type TranscribeService } from "../core/transcribe.js";
import { UnknownInsightError, type InsightService } from "../core/insights.js";
import { PreviewError, type PreviewInfo, type PreviewService } from "../core/preview.js";
import { GOAL_STATUSES, GoalError, type GoalService } from "../core/goals.js";
import { CADENCES, RoutineError, type RoutineService } from "../core/routines.js";
import type { MonthlyBudgets } from "../core/budgets.js";
import { MAX_COMMENT, type CommentService } from "../core/comments.js";
import { findEntry } from "../core/screenshots.js";
import { RESUME_MARGIN_MS, type QuotaService } from "../core/quota.js";
import { nextNight } from "../core/scheduler.js";
import { registerProject } from "../core/projects.js";
import type { SettingsService } from "../core/settings.js";
import { MEMBER_MODELS, TeamError, type TeamService } from "../core/team.js";
import { AGENT_ROLES, type AgentRole } from "../agents/contract.js";
import { InvalidActionError, InvalidTransitionError, NotFoundError, type TaskService } from "../core/tasks.js";

const notImplemented = (reply: FastifyReply, milestone: string) =>
  reply.code(501).send({ error: "not_implemented", milestone });

const TASK_COLUMNS =
  "t.id, t.project_id, p.name AS project_name, t.title, t.description, t.status, t.branch, t.tokens_used, t.token_extra, t.flagged, t.archived_at, t.deleted_at, t.reverted_at, t.scheduled_for, t.pause_reason, t.parent_task_id, t.review_plan, t.goal_id, g.name AS goal_name, t.split_parent_id, " +
  "(SELECT COUNT(*) FROM tasks s WHERE s.split_parent_id = t.id AND s.deleted_at IS NULL) AS subtasks_total, " +
  "(SELECT COUNT(*) FROM tasks s WHERE s.split_parent_id = t.id AND s.deleted_at IS NULL AND s.status = 'merged' AND s.reverted_at IS NULL) AS subtasks_merged, " +
  // Who has the ball (Paperclip's single assignee), from the stage: the planner, the builder, or the owner.
  "CASE WHEN t.status IN ('received','planning') THEN 'planner' WHEN t.status = 'in_progress' THEN 'builder' WHEN t.status IN ('awaiting_approval','blocked','stopped') THEN 'owner' END AS assignee, " +
  "t.created_at, t.updated_at";
const TASK_FROM = "FROM tasks t JOIN projects p ON p.id = t.project_id LEFT JOIN goals g ON g.id = t.goal_id";
/** Why a blocked or stopped task stopped: the summary of the step that moved it there. */
/** The model that did the task's work: the builder's latest call, otherwise any latest call. Always a Claude model for now. */
const AI = "(SELECT model FROM llm_calls WHERE task_id = t.id ORDER BY (agent = 'builder') DESC, id DESC LIMIT 1) AS ai";
const REASON = "(SELECT summary FROM steps WHERE task_id = t.id AND to_status IN ('blocked','stopped') ORDER BY id DESC LIMIT 1) AS reason";
const VIEWS: Record<string, string> = {
  active: "t.deleted_at IS NULL AND t.archived_at IS NULL",
  archived: "t.deleted_at IS NULL AND t.archived_at IS NOT NULL",
  trash: "t.deleted_at IS NOT NULL",
};

const createTaskBody = z.object({ project_id: z.number().int().positive(), description: z.string().trim().min(1).max(5000), flagged: z.boolean().optional(), hold: z.boolean().optional(), review_plan: z.boolean().optional(), when: z.enum(["now", "night", "quota"]).optional(), goal_id: z.number().int().positive().nullable().optional() });
const editTaskBody = z.object({ title: z.string().trim().min(1).max(80).optional(), description: z.string().trim().min(1).max(5000).optional() }).refine((b) => b.title !== undefined || b.description !== undefined, "nothing to change");
const followUpBody = z.object({ note: z.string().trim().min(1).max(5000), hold: z.boolean().optional() });
const continueBody = z.object({ note: z.string().trim().max(5000).optional() });
const memberBody = z.object({
  name: z.string().trim().min(1).max(40).optional(),
  title: z.string().trim().max(60).optional(),
  reports_to: z.enum(AGENT_ROLES).nullable().optional(),
  status: z.enum(["active", "paused"]).optional(),
  model: z.enum(MEMBER_MODELS).nullable().optional(),
}).refine((b) => Object.keys(b).length > 0, "nothing to change");
const scheduleFields = { cadence: z.enum(CADENCES), at_time: z.string().nullish(), weekday: z.number().int().nullish(), every_hours: z.number().int().nullish() };
const routineBody = z.object({ project_id: z.number().int().positive(), description: z.string().trim().min(1).max(5000), goal_id: z.number().int().positive().nullish(), flagged: z.boolean().optional(), ...scheduleFields });
const routinePatchBody = z.object({ description: z.string().trim().min(1).max(5000).optional(), enabled: z.boolean().optional(), goal_id: z.number().int().positive().nullable().optional(), ...scheduleFields, cadence: z.enum(CADENCES).optional() }).refine((b) => Object.keys(b).length > 0, "nothing to change");
const goalBody = z.object({ name: z.string().trim().min(1).max(80), success: z.string().trim().max(500).optional() });
const goalPatchBody = goalBody.partial().extend({ status: z.enum(GOAL_STATUSES).optional() }).refine((b) => Object.keys(b).length > 0, "nothing to change");
const commentBody = z.object({ body: z.string().trim().min(1).max(MAX_COMMENT) });
const subtaskBody = z.object({ description: z.string().trim().min(1).max(5000), hold: z.boolean().optional() });
const taskGoalBody = z.object({ goal_id: z.number().int().positive().nullable() });
const decisionBody = z.object({ decision: z.enum(["approve", "reject"]), note: z.string().max(5000).optional(), stash: z.boolean().optional() });

export interface Services {
  tasks: TaskService;
  /** Local hour a "tonight" task starts. */
  nightHour?: number;
  approvals: ApprovalService;
  driver: TaskDriver;
  activity?: ActivityService;
  media?: MediaService;
  local?: LocalActions;
  operator?: OperatorService;
  insights?: InsightService;
  settings?: SettingsService;
  transcribe?: TranscribeService;
  quota?: QuotaService;
  preview?: PreviewService;
  chatMedia?: ChatMediaService;
  team?: TeamService;
  goals?: GoalService;
  comments?: CommentService;
  routines?: RoutineService;
  budgets?: MonthlyBudgets;
}

export function registerRoutes(app: FastifyInstance, db: Db, { tasks, driver, activity, media, local, operator, insights, settings, nightHour = 2, transcribe, quota, preview, chatMedia, team, goals, comments, routines, budgets }: Services): void {
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof NotFoundError) return reply.code(404).send({ error: "not_found" });
    if (err instanceof MergeError) return reply.code(409).send({ error: "merge_failed", message: err.message, reason: err.reason });
    if (err instanceof InvalidActionError || err instanceof InvalidTransitionError || err instanceof AlreadyResolvedError) return reply.code(409).send({ error: "conflict", message: err.message });
    if (err instanceof OperatorBusyError) return reply.code(429).send({ error: "busy", message: "המתפעל עונה כרגע להודעה אחרת. נסה שוב בעוד רגע." });
    if (err instanceof OperatorFailedError) {
      _req.log.error({ err: err.message.slice(0, 200) }, "operator failed");
      return reply.code(502).send({ error: "operator_failed", message: "המתפעל לא הצליח לענות. נסה שוב." });
    }
    if (err instanceof PreviewError) return reply.code(422).send({ error: "preview_failed", message: err.message });
    if (err instanceof TranscribeError) return reply.code(422).send({ error: "transcribe_failed", message: err.message });
    if (err instanceof UnknownInsightError) return reply.code(404).send({ error: "not_found" });
    if (err instanceof TeamError || err instanceof GoalError || err instanceof RoutineError) return reply.code(409).send({ error: "conflict", message: err.message });
    if (err instanceof MediaError) return reply.code(400).send({ error: "media", message: err.message });
    if (err instanceof LocalActionError) return reply.code(501).send({ error: "local_unavailable", message: err.message });
    if (err instanceof Error && "statusCode" in err && err.statusCode === 413) return reply.code(413).send({ error: "media", message: "הקובץ גדול מדי (עד 15MB)." });
    if (err instanceof z.ZodError) return reply.code(400).send({ error: "invalid_body", issues: err.issues.map((i) => i.message) });
    if (err instanceof Error && "statusCode" in err && typeof err.statusCode === "number" && err.statusCode < 500) {
      return reply.code(err.statusCode).send({ error: "bad_request" });
    }
    _req.log.error({ err: err instanceof Error ? err.message : "unknown" }, "unhandled error");
    return reply.code(500).send({ error: "internal" });
  });

  const taskId = (raw: string): number | null => (/^\d+$/.test(raw) ? Number(raw) : null);
  const oneTask = (id: number) => db.prepare(`SELECT ${TASK_COLUMNS}, ${REASON}, ${AI} ${TASK_FROM} WHERE t.id = ?`).get(id);

  app.get<{ Querystring: { view?: string } }>("/tasks", async (req, reply) => {
    const where = VIEWS[req.query.view ?? "active"];
    if (!where) return reply.code(400).send({ error: "invalid_view" });
    return db.prepare(`SELECT ${TASK_COLUMNS}, ${REASON}, ${AI} ${TASK_FROM} WHERE ${where} ORDER BY t.id DESC LIMIT 200`).all();
  });
  app.get("/projects", async () => db.prepare("SELECT id, name, repo_path, dev_command FROM projects ORDER BY name").all());

  // ---- things that only work from this computer itself (not from the phone) ----------------------------------------
  const localOnly = (req: FastifyRequest, reply: FastifyReply): boolean => {
    if (local && isLocalRequest(req)) return true;
    reply.code(403).send({ error: "local_only", message: "הפעולה זמינה רק מהמחשב עצמו, לא מהנייד." });
    return false;
  };
  const openBody = z.object({ target: z.enum(["folder", "editor"]) });

  app.get<{ Params: { id: string } }>("/tasks/:id/location", async (req, reply) => {
    const id = taskId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid_id" });
    tasks.get(id);
    return driver.locate(id);
  });
  app.post<{ Params: { id: string } }>("/tasks/:id/open", async (req, reply) => {
    const id = taskId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid_id" });
    if (!localOnly(req, reply)) return;
    const where = (tasks.get(id), driver.locate(id));
    if (!where.exists) return reply.code(404).send({ error: "not_found", message: "התיקייה כבר לא קיימת." });
    await local!.open(where.path, openBody.parse(req.body).target);
    return reply.code(204).send();
  });
  app.post<{ Params: { id: string } }>("/projects/:id/open", async (req, reply) => {
    const id = taskId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid_id" });
    if (!localOnly(req, reply)) return;
    const row = db.prepare("SELECT repo_path FROM projects WHERE id = ?").get(id) as { repo_path: string } | undefined;
    if (!row) return reply.code(404).send({ error: "not_found" });
    if (!existsSync(row.repo_path)) return reply.code(404).send({ error: "not_found", message: "התיקייה כבר לא קיימת." });
    await local!.open(row.repo_path, openBody.parse(req.body).target);
    return reply.code(204).send();
  });
  /** Opens the native folder dialog on the computer and returns the chosen path (null if cancelled). */
  app.post("/projects/pick", async (req, reply) => {
    if (!localOnly(req, reply)) return;
    return { path: await local!.pickFolder() };
  });
  /** The command that starts the project for a test environment. Runs in a shell, so only the computer itself may set it. */
  app.patch<{ Params: { id: string } }>("/projects/:id", async (req, reply) => {
    const id = taskId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid_id" });
    if (!localOnly(req, reply)) return;
    const body = z.object({ dev_command: z.string().trim().max(300).nullable() }).parse(req.body);
    const res = db.prepare("UPDATE projects SET dev_command = ? WHERE id = ?").run(body.dev_command || null, id);
    if (res.changes === 0) return reply.code(404).send({ error: "not_found" });
    return db.prepare("SELECT id, name, repo_path, dev_command FROM projects WHERE id = ?").get(id);
  });
  app.post("/projects", async (req, reply) => {
    if (!localOnly(req, reply)) return;
    const body = z.object({ path: z.string().trim().min(1), name: z.string().trim().min(1).max(60).optional(), test_command: z.string().trim().max(200).optional() }).parse(req.body);
    try {
      const { id, warnings } = await registerProject(db, { name: body.name ?? (basename(body.path) || body.path), repoPath: body.path, testCommand: body.test_command });
      return reply.code(201).send({ id, warnings });
    } catch (err) {
      return reply.code(400).send({ error: "invalid_project", message: (err as Error).message });
    }
  });

  // ---- attachments -------------------------------------------------------------------------------------------------
  // Raw bytes in the body, the file name in ?name=. One request per file.
  app.addContentTypeParser([...ALLOWED_MIME], { parseAs: "buffer", bodyLimit: MAX_FILE_BYTES }, (_req, body, done) => done(null, body));
  // ---- test environment: the task's unmerged work, opened on its own port --------------------------------------------
  const previewJson = (p: PreviewInfo | null) => (p
    ? { running: true, kind: p.kind, urls: p.hosts.map((h) => `http://${h}:${p.port}${p.path}?t=${p.token}`), expires_at: p.expiresAt.toISOString() }
    : { running: false });
  app.get<{ Params: { id: string } }>("/tasks/:id/preview", async (req, reply) => {
    const id = taskId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid_id" });
    tasks.get(id);
    return previewJson(preview?.get(id) ?? null);
  });
  app.post<{ Params: { id: string } }>("/tasks/:id/preview", async (req, reply) => {
    const id = taskId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid_id" });
    if (!preview) return reply.code(501).send({ error: "not_implemented" });
    tasks.get(id);
    const where = driver.locate(id);
    if (where.kind !== "worktree" || !where.exists) throw new PreviewError("אין עותק עבודה של המשימה (היא עדיין לא נבנתה, או שכבר מוזגה), ולכן אין מה להריץ.");
    const project = db.prepare("SELECT p.dev_command FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.id = ?").get(id) as { dev_command: string | null };
    if (project.dev_command) return previewJson(await preview.start(id, { root: where.path, devCommand: project.dev_command }));
    const row = db.prepare("SELECT handoff FROM steps WHERE task_id = ? AND status = 'files_changed' ORDER BY id DESC LIMIT 1").get(id) as { handoff: string } | undefined;
    const changed = row ? (JSON.parse(row.handoff) as { path: string }[]).map((c) => c.path) : [];
    const entry = findEntry(where.path, changed);
    if (!entry) throw new PreviewError("אין עמוד HTML להצגה בפרויקט, ולא הוגדרה לו פקודת הרצה. אפשר להגדיר אותה במסך הפרויקטים (מהמחשב).");
    const page = posix.basename(entry);
    return previewJson(await preview.start(id, { root: join(where.path, dirname(entry)), path: page === "index.html" ? "/" : `/${page}` }));
  });
  app.delete<{ Params: { id: string } }>("/tasks/:id/preview", async (req, reply) => {
    const id = taskId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid_id" });
    await preview?.stop(id);
    return reply.code(204).send();
  });
  app.get<{ Params: { id: string } }>("/tasks/:id/changes", async (req, reply) => {
    const id = taskId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid_id" });
    tasks.get(id);
    const row = db.prepare("SELECT handoff FROM steps WHERE task_id = ? AND status = 'files_changed' ORDER BY id DESC LIMIT 1").get(id) as { handoff: string } | undefined;
    return row ? JSON.parse(row.handoff) : [];
  });
  app.get<{ Params: { id: string } }>("/tasks/:id/media", async (req, reply) => {
    const id = taskId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid_id" });
    tasks.get(id);
    return media?.list(id) ?? [];
  });
  app.post<{ Params: { id: string }; Querystring: { name?: string } }>("/tasks/:id/media", async (req, reply) => {
    const id = taskId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid_id" });
    if (!media) return reply.code(501).send({ error: "not_implemented" });
    const mime = (req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
    if (!Buffer.isBuffer(req.body)) throw new MediaError("סוג הקובץ לא נתמך. אפשר תמונות, PDF וקבצי טקסט.");
    return reply.code(201).send(media.save(id, req.query.name ?? "file", mime, req.body));
  });
  app.get<{ Params: { id: string; mid: string } }>("/tasks/:id/media/:mid", async (req, reply) => {
    const id = taskId(req.params.id);
    const mid = taskId(req.params.mid);
    if (id === null || mid === null) return reply.code(400).send({ error: "invalid_id" });
    if (!media) return reply.code(501).send({ error: "not_implemented" });
    const f = media.file(id, mid);
    if (!existsSync(f.path)) return reply.code(404).send({ error: "not_found" });
    return reply
      .header("content-type", f.mime)
      .header("x-content-type-options", "nosniff")
      .header("content-security-policy", "sandbox")
      .header("content-disposition", `inline; filename*=UTF-8''${encodeURIComponent(f.name)}`)
      .send(createReadStream(f.path));
  });
  app.delete<{ Params: { id: string; mid: string } }>("/tasks/:id/media/:mid", async (req, reply) => {
    const id = taskId(req.params.id);
    const mid = taskId(req.params.mid);
    if (id === null || mid === null) return reply.code(400).send({ error: "invalid_id" });
    media?.remove(id, mid);
    return reply.code(204).send();
  });
  app.post("/tasks", async (req, reply) => {
    const body = createTaskBody.parse(req.body);
    if (!db.prepare("SELECT 1 FROM projects WHERE id = ?").get(body.project_id)) return reply.code(404).send({ error: "project_not_found" });
    if (body.goal_id) {
      if (!goals) return notImplemented(reply, "M29");
      goals.requireActive(body.goal_id); // checked before the task exists, so a closed goal leaves nothing behind
    }
    // "When the quota comes back" waits for the next reset of the 5 hour window; when none is known there is nothing to wait for.
    const reset = body.when === "quota" ? quota?.nextReset() ?? null : null;
    const night = body.when === "night" || reset !== null;
    const task = tasks.create(body.project_id, body.description, body.flagged, body.when === "night" ? nextNight(new Date(), nightHour) : reset ? new Date(reset.getTime() + RESUME_MARGIN_MS) : null, body.review_plan === true);
    if (reset) tasks.markQuotaWait(task.id);
    if (body.goal_id) tasks.setGoal(task.id, body.goal_id);
    // `hold`: the app attaches files first and then starts the task, so the agent sees them from its first step.
    // A night task is never started here: the scheduler starts it when its time comes.
    if (!body.hold && !night) driver.start(task.id);
    return reply.code(201).send(tasks.get(task.id));
  });
  app.post<{ Params: { id: string } }>("/tasks/:id/start", async (req, reply) => {
    const id = taskId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid_id" });
    const task = tasks.get(id);
    // A task waiting out its schedule or the quota can also be in planning or in progress; anything else is not startable.
    if (task.status !== "received" && !(task.scheduled_for && (task.status === "planning" || task.status === "in_progress"))) throw new InvalidActionError(`task is already ${task.status}`);
    quota?.clearBlock();
    tasks.clearSchedule(id); // starting by hand skips the wait
    driver.start(id);
    return oneTask(id);
  });

  app.get<{ Params: { id: string } }>("/tasks/:id", async (req, reply) => {
    const id = taskId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid_id" });
    return oneTask(id) ?? reply.code(404).send({ error: "not_found" });
  });
  app.get<{ Params: { id: string }; Querystring: { after?: string } }>("/tasks/:id/activity", async (req, reply) => {
    const id = taskId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid_id" });
    tasks.get(id);
    return activity?.list(id, Number(req.query.after) || 0) ?? [];
  });
  app.get<{ Params: { id: string } }>("/tasks/:id/steps", async (req, reply) => {
    const id = taskId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid_id" });
    tasks.get(id);
    return db.prepare("SELECT id, agent, status, from_status, to_status, summary, created_at FROM steps WHERE task_id = ? ORDER BY id").all(id);
  });
  app.patch<{ Params: { id: string } }>("/tasks/:id", async (req, reply) => {
    const id = taskId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid_id" });
    tasks.update(id, editTaskBody.parse(req.body));
    return oneTask(id);
  });
  app.post<{ Params: { id: string } }>("/tasks/:id/continue", async (req, reply) => {
    const id = taskId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid_id" });
    driver.continueTask(id, continueBody.parse(req.body ?? {}).note);
    return oneTask(id);
  });
  for (const [path, run] of [["revert", (id: number) => driver.revert(id)], ["unrevert", (id: number) => driver.unrevert(id)]] as const) {
    app.post<{ Params: { id: string } }>(`/tasks/:id/${path}`, async (req, reply) => {
      const id = taskId(req.params.id);
      if (id === null) return reply.code(400).send({ error: "invalid_id" });
      await run(id);
      return oneTask(id);
    });
  }
  // A merged task that is not quite right: a new task that continues it, with what to fix.
  app.post<{ Params: { id: string } }>("/tasks/:id/followup", async (req, reply) => {
    const id = taskId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid_id" });
    const body = followUpBody.parse(req.body);
    const task = tasks.createFollowUp(id, body.note);
    if (!body.hold) driver.start(task.id); // `hold`: the app attaches annotated screenshots first, then starts it
    return reply.code(201).send(oneTask(task.id));
  });
  app.post<{ Params: { id: string } }>("/tasks/:id/duplicate", async (req, reply) => {
    const id = taskId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid_id" });
    return reply.code(201).send(oneTask(driver.duplicate(id).id));
  });
  for (const [path, run] of [
    ["archive", (id: number) => tasks.archive(id, true)],
    ["unarchive", (id: number) => tasks.archive(id, false)],
    ["restore", (id: number) => tasks.restore(id)],
  ] as const) {
    app.post<{ Params: { id: string } }>(`/tasks/:id/${path}`, async (req, reply) => {
      const id = taskId(req.params.id);
      if (id === null) return reply.code(400).send({ error: "invalid_id" });
      run(id);
      return oneTask(id);
    });
  }
  /** Moves the task to the trash; it is removed for good after 30 days. */
  app.delete<{ Params: { id: string } }>("/tasks/:id", async (req, reply) => {
    const id = taskId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid_id" });
    tasks.trash(id);
    return oneTask(id);
  });
  app.post<{ Params: { id: string } }>("/tasks/:id/stop", async (req, reply) => {
    if (!/^\d+$/.test(req.params.id)) return reply.code(400).send({ error: "invalid_id" });
    return driver.stop(Number(req.params.id));
  });

  app.get("/approvals", async () =>
    db.prepare("SELECT id, task_id, kind, request_text, status, reminders_sent, created_at FROM approvals WHERE status = 'pending' ORDER BY id").all(),
  );
  app.post<{ Params: { id: string } }>("/approvals/:id", async (req, reply) => {
    if (!/^\d+$/.test(req.params.id)) return reply.code(400).send({ error: "invalid_id" });
    const body = decisionBody.parse(req.body);
    const resolved = await driver.resolveApproval(Number(req.params.id), body.decision === "approve", body.note, { stash: body.stash });
    if (body.decision === "approve") await preview?.stop(resolved.task_id); // the work is merged and its worktree is gone
    return resolved;
  });

  app.get("/projects/active", async (_req, reply) => notImplemented(reply, "M6"));
  app.post("/projects/active", async (_req, reply) => notImplemented(reply, "M6"));

  app.get("/team", async () => team?.list() ?? []);
  app.patch<{ Params: { role: string } }>("/team/:role", async (req, reply) => {
    if (!team) return notImplemented(reply, "M28");
    const role = z.enum(AGENT_ROLES).safeParse(req.params.role);
    if (!role.success) return reply.code(404).send({ error: "not_found" });
    return team.update(role.data, memberBody.parse(req.body));
  });

  app.get<{ Params: { id: string } }>("/tasks/:id/comments", async (req, reply) => {
    const id = taskId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid_id" });
    return comments?.list(id) ?? [];
  });
  app.post<{ Params: { id: string } }>("/tasks/:id/comments", async (req, reply) => {
    const id = taskId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid_id" });
    if (!comments) return notImplemented(reply, "M30");
    const comment = comments.add(id, "owner", commentBody.parse(req.body).body);
    // A message wakes a task that waits on the owner (blocked or stopped): it continues and reads it.
    const woke = driver.wake?.(id) ?? false;
    return reply.code(201).send({ ...comment, woke });
  });
  app.get<{ Params: { id: string } }>("/tasks/:id/subtasks", async (req, reply) => {
    const id = taskId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid_id" });
    tasks.get(id);
    return db.prepare(`SELECT ${TASK_COLUMNS}, ${REASON}, ${AI} ${TASK_FROM} WHERE t.split_parent_id = ? AND t.deleted_at IS NULL ORDER BY t.id`).all(id);
  });
  app.post<{ Params: { id: string } }>("/tasks/:id/subtasks", async (req, reply) => {
    const id = taskId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid_id" });
    const body = subtaskBody.parse(req.body);
    const child = tasks.createSubtask(id, body.description);
    if (!body.hold) driver.start(child.id);
    return reply.code(201).send(oneTask(child.id));
  });

  // M32: routines, recurring work that opens a task on schedule.
  app.get("/routines", async () => routines?.list() ?? []);
  app.post("/routines", async (req, reply) => {
    if (!routines) return notImplemented(reply, "M32");
    return reply.code(201).send(routines.create(routineBody.parse(req.body)));
  });
  app.patch<{ Params: { id: string } }>("/routines/:id", async (req, reply) => {
    const id = taskId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid_id" });
    if (!routines) return notImplemented(reply, "M32");
    return routines.update(id, routinePatchBody.parse(req.body));
  });
  app.delete<{ Params: { id: string } }>("/routines/:id", async (req, reply) => {
    const id = taskId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid_id" });
    if (!routines) return notImplemented(reply, "M32");
    routines.remove(id);
    return reply.code(204).send();
  });
  app.post<{ Params: { id: string } }>("/routines/:id/run", async (req, reply) => {
    const id = taskId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid_id" });
    if (!routines) return notImplemented(reply, "M32");
    return reply.code(201).send({ task_id: routines.runNow(id) });
  });

  app.get("/goals", async () => goals?.list() ?? []);
  app.post("/goals", async (req, reply) => {
    if (!goals) return notImplemented(reply, "M29");
    return reply.code(201).send(goals.create(goalBody.parse(req.body)));
  });
  app.get<{ Params: { id: string } }>("/goals/:id", async (req, reply) => {
    const id = taskId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid_id" });
    if (!goals) return notImplemented(reply, "M29");
    return goals.get(id);
  });
  app.patch<{ Params: { id: string } }>("/goals/:id", async (req, reply) => {
    const id = taskId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid_id" });
    if (!goals) return notImplemented(reply, "M29");
    return goals.update(id, goalPatchBody.parse(req.body));
  });
  /** All the goal's tasks, archived ones too, so the list matches the progress count. */
  app.get<{ Params: { id: string } }>("/goals/:id/tasks", async (req, reply) => {
    const id = taskId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid_id" });
    goals?.get(id);
    return db.prepare(`SELECT ${TASK_COLUMNS}, ${REASON}, ${AI} ${TASK_FROM} WHERE t.goal_id = ? AND t.deleted_at IS NULL ORDER BY t.id DESC`).all(id);
  });
  app.put<{ Params: { id: string } }>("/tasks/:id/goal", async (req, reply) => {
    const id = taskId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid_id" });
    if (!goals) return notImplemented(reply, "M29");
    const { goal_id } = taskGoalBody.parse(req.body);
    if (goal_id !== null) goals.requireActive(goal_id);
    tasks.setGoal(id, goal_id);
    return oneTask(id);
  });

  app.get("/insights", async () => insights?.list() ?? []);
  for (const path of ["apply", "unapply"] as const) {
    app.post<{ Params: { id: string } }>(`/insights/:id/${path}`, async (req, reply) => {
      if (!insights) return reply.code(501).send({ error: "not_implemented" });
      if (path === "apply") insights.apply(req.params.id);
      else insights.unapply(req.params.id);
      return insights.list();
    });
  }
  const review = () => ({
    review_tester: settings?.testerOn() ?? false,
    review_red_team: settings?.redTeamMode() ?? "off",
    review_rounds: settings?.reviewRounds() ?? 0,
    run_parallel: Number(settings?.get("run.parallel") ?? 1),
    wake_on_comment: settings?.get("wake.on_comment") !== "off",
    ceiling_five_hour: quota?.ceiling("five_hour") ?? 100,
    ceiling_seven_day: quota?.ceiling("seven_day") ?? 100,
  });
  app.get("/settings", async () => ({ auto_stash: settings?.autoStash() ?? false, auto_resume: quota?.autoResume() ?? true, night_hour: nightHour, transcribe: (await transcribe?.available()) ?? false, ...review() }));
  // A recording in, its text out. The audio is never stored.
  app.addContentTypeParser([...AUDIO_MIME], { parseAs: "buffer", bodyLimit: MAX_AUDIO_BYTES }, (_req, body, done) => done(null, body));
  app.post("/transcribe", async (req, reply) => {
    if (!transcribe || !(await transcribe.available())) return reply.code(501).send({ error: "local_unavailable", message: "התמלול לא מותקן במחשב. צריך את Whisper ו-ffmpeg." });
    const mime = (req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
    if (!Buffer.isBuffer(req.body) || !looksLikeAudio(mime, req.body)) throw new TranscribeError("זה לא קובץ הקלטה שאני מכיר.");
    if (req.body.length < 1000) throw new TranscribeError("ההקלטה קצרה מדי.");
    return { text: await transcribe.transcribe(req.body, mime) };
  });
  app.put("/settings", async (req, reply) => {
    if (!settings) return reply.code(501).send({ error: "not_implemented" });
    const body = z.object({
      auto_stash: z.boolean().optional(),
      auto_resume: z.boolean().optional(),
      review_tester: z.boolean().optional(),
      review_red_team: z.enum(["auto", "always", "off"]).optional(),
      review_rounds: z.number().int().min(0).max(3).optional(),
      run_parallel: z.number().int().min(1).max(MAX_PARALLEL).optional(),
      wake_on_comment: z.boolean().optional(),
      ceiling_five_hour: z.number().int().min(10).max(100).optional(),
      ceiling_seven_day: z.number().int().min(10).max(100).optional(),
    }).parse(req.body);
    if (body.ceiling_five_hour !== undefined) quota?.setCeiling("five_hour", body.ceiling_five_hour);
    if (body.ceiling_seven_day !== undefined) quota?.setCeiling("seven_day", body.ceiling_seven_day);
    if (body.run_parallel !== undefined) settings.set("run.parallel", body.run_parallel === 1 ? null : String(body.run_parallel));
    if (body.wake_on_comment !== undefined) settings.set("wake.on_comment", body.wake_on_comment ? null : "off");
    if (body.auto_stash !== undefined) settings.setAutoStash(body.auto_stash);
    if (body.auto_resume !== undefined) quota?.setAutoResume(body.auto_resume);
    if (body.review_tester !== undefined) settings.set("review.tester", body.review_tester ? null : "off");
    if (body.review_red_team !== undefined) settings.set("review.red_team", body.review_red_team === "auto" ? null : body.review_red_team);
    if (body.review_rounds !== undefined) settings.set("review.rounds", String(body.review_rounds));
    return { auto_stash: settings.autoStash(), auto_resume: quota?.autoResume() ?? true, ...review() };
  });

  app.get("/usage", async () => {
    const sum = "COUNT(*) AS calls, COALESCE(SUM(input_tokens),0) AS input_tokens, COALESCE(SUM(output_tokens),0) AS output_tokens";
    const since = (modifier: string) => db.prepare(`SELECT ${sum} FROM llm_calls WHERE created_at >= datetime('now', ?)`).get(modifier);
    return {
      ...(db.prepare(`SELECT ${sum} FROM llm_calls`).get() as object),
      // Windows for the quota meter: the Claude plan limits usage in rolling windows, so recent usage is what matters.
      // The subscription's own numbers when the runtime has reported them (null until an agent has run since the last reset).
      quota: quota?.snapshot() ?? null,
      last_5h: since("-5 hours"),
      last_24h: since("-24 hours"),
      last_7d: since("-7 days"),
      top_tasks: db
        .prepare(
          `SELECT t.id, t.title, SUM(c.input_tokens + c.output_tokens) AS tokens FROM llm_calls c JOIN tasks t ON t.id = c.task_id
           WHERE c.created_at >= datetime('now', '-7 days') GROUP BY t.id ORDER BY tokens DESC LIMIT 5`,
        )
        .all(),
    };
  });

  /**
   * M33: how much of the owner's Claude plan the system uses. The windows come from the runtime's own reports (as fresh
   * as the last agent run, `updated_at`), with the ceiling above which no new work starts; then each agent and goal
   * this month, with its budget.
   */
  app.get("/usage/claude", async () => {
    const week = db.prepare("SELECT agent, COALESCE(SUM(input_tokens + output_tokens), 0) AS tokens FROM llm_calls WHERE created_at >= datetime('now', '-7 days') GROUP BY agent").all() as { agent: string; tokens: number }[];
    const waiting = db.prepare("SELECT pause_reason AS reason, COUNT(*) AS n FROM tasks WHERE pause_reason IN ('quota','ceiling','budget') AND deleted_at IS NULL AND status IN ('received','planning','in_progress') GROUP BY pause_reason").all() as { reason: string; n: number }[];
    return {
      windows: quota?.snapshot() ?? null,
      over_ceiling: quota?.overCeiling() ?? null,
      week_by_agent: Object.fromEntries(week.map((w) => [w.agent, w.tokens])),
      budgets: budgets?.lines() ?? [],
      waiting: Object.fromEntries(waiting.map((w) => [w.reason, w.n])),
    };
  });
  const budgetBody = z.object({ scope: z.enum(["agent", "goal"]), key: z.string().min(1).max(40), tokens: z.number().int().min(1000).max(1_000_000_000).nullable() });
  app.put("/budgets", async (req, reply) => {
    if (!budgets) return notImplemented(reply, "M33");
    const b = budgetBody.parse(req.body);
    if (b.scope === "agent") {
      if (!(AGENT_ROLES as readonly string[]).includes(b.key)) return reply.code(400).send({ error: "invalid_agent" });
      budgets.set({ kind: "agent", role: b.key as AgentRole }, b.tokens);
    } else {
      const id = Number(b.key);
      if (!Number.isInteger(id) || !db.prepare("SELECT 1 FROM goals WHERE id = ?").get(id)) return reply.code(400).send({ error: "invalid_goal" });
      budgets.set({ kind: "goal", id }, b.tokens);
    }
    return budgets.lines();
  });

  const chatBody = z.object({
    text: z.string().trim().min(1).max(MAX_TEXT),
    history: z.array(z.object({ from: z.enum(["me", "system"]), text: z.string().max(MAX_TEXT) })).max(MAX_HISTORY).optional(),
    media: z.array(z.number().int().positive()).max(5).optional(),
  });
  /** Free text to the operator agent: answers questions about the system and can start, stop or continue tasks. */
  app.post("/chat", async (req, reply) => {
    if (!operator) return notImplemented(reply, "M11");
    const body = chatBody.parse(req.body);
    chatMedia?.purge(); // old chat files go as the chat is used
    return operator.chat(body.text, body.history, body.media);
  });
  /** A file for the operator's chat (a photo, a screenshot, a PDF). Sent first; the chat message then refers to it by id. */
  app.post<{ Querystring: { name?: string } }>("/chat/media", async (req, reply) => {
    if (!chatMedia) return reply.code(501).send({ error: "not_implemented" });
    const mime = (req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
    if (!Buffer.isBuffer(req.body)) throw new MediaError("סוג הקובץ לא נתמך. אפשר תמונות, PDF וקבצי טקסט.");
    return reply.code(201).send(chatMedia.save(req.query.name ?? "file", mime, req.body));
  });
}
