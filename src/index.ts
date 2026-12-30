import "dotenv/config";
import { startServers } from "./api/server.js";
import { EventBus } from "./api/events.js";
import { attachPush, createWebPushSender, PushService } from "./api/push.js";
import { NativePushService, Pairing } from "./api/mobile.js";
import { loadConfig } from "./config.js";
import { AgentRunner, protectedPathsFor } from "./agents/runner.js";
import { ActivityService } from "./core/activity.js";
import { systemLocalActions } from "./core/local.js";
import { InsightService } from "./core/insights.js";
import { ChatMediaService, MediaService } from "./core/media.js";
import { PreviewService } from "./core/preview.js";
import { QuotaService } from "./core/quota.js";
import { Scheduler } from "./core/scheduler.js";
import { RoutineService } from "./core/routines.js";
import { MonthlyBudgets } from "./core/budgets.js";
import { TranscribeService } from "./core/transcribe.js";
import { SettingsService } from "./core/settings.js";
import { TeamService } from "./core/team.js";
import { ApprovalService } from "./core/approvals.js";
import { BudgetService } from "./core/budget.js";
import { GitService } from "./core/git.js";
import { GoalService } from "./core/goals.js";
import { CommentService } from "./core/comments.js";
import { keepAwake } from "./core/awake.js";
import { OperatorService } from "./core/operator.js";
import { Pipeline } from "./core/pipeline.js";
import { playwrightLauncher, ScreenshotService } from "./core/screenshots.js";
import { dirname, join } from "node:path";
import { TaskService } from "./core/tasks.js";
import { openDb } from "./db/index.js";

const config = loadConfig();
if (config.KEEP_AWAKE === "true" && keepAwake()) console.log("keeping the computer awake while the core runs (KEEP_AWAKE=false to turn this off)");
const db = openDb(config.DB_PATH);
const bus = new EventBus();
const tasks = new TaskService(db, bus);
const activity = new ActivityService(db, bus);
const purged = tasks.purgeTrashed();
if (purged > 0) console.log(`removed ${purged} task(s) that sat in the trash for over 30 days`);
const approvals = new ApprovalService(db, tasks, { reminderMinutes: config.REMINDER_MINUTES, reminderCount: config.REMINDER_COUNT }, bus);

const push = new PushService(
  db,
  createWebPushSender({ subject: config.VAPID_SUBJECT, publicKey: config.VAPID_PUBLIC_KEY, privateKey: config.VAPID_PRIVATE_KEY }),
);
const nativePush = NativePushService.fromFile(db, config.FCM_SERVICE_ACCOUNT_FILE);
const pairing = new Pairing(config.APP_ACCESS_TOKEN, Date.now, config.API_BIND_HOSTS.filter((h) => h !== "127.0.0.1" && h !== "::1").map((h) => (h.includes(":") ? `[${h}]:${config.API_PORT}` : `${h}:${config.API_PORT}`)));
attachPush(bus, push, nativePush);

const settings = new SettingsService(db);
const insights = new InsightService(db, settings);
const team = new TeamService(db, settings, bus);
const goals = new GoalService(db, bus);
const comments = new CommentService(db, bus);
const quota = new QuotaService(db, settings);
const media = new MediaService(db, join(dirname(config.DB_PATH), "uploads"));
const chatMedia = new ChatMediaService(db, join(dirname(config.DB_PATH), "uploads"));
const budget = new BudgetService(tasks, config.TASK_TOKEN_CAP, bus);
const budgets = new MonthlyBudgets(db, settings, tasks, bus);
const runner = new AgentRunner(db, tasks, undefined, activity, protectedPathsFor(config.DB_PATH), quota);
const pipeline = new Pipeline({ db, tasks, approvals, runner, budget, git: new GitService(join(dirname(config.DB_PATH), "worktrees")), activity, media, settings, team, goals, comments, quota, budgets, screenshots: config.SCREENSHOTS === "true" ? new ScreenshotService(media, playwrightLauncher(config.BROWSER_PATH)) : undefined, timeoutMs: config.TASK_TIMEOUT_MINUTES * 60_000 });
const routines = new RoutineService(db, tasks, pipeline, bus);
const operator = new OperatorService({ db, tasks, driver: pipeline, runner, media, chatMedia, goals, comments, routines }, join(dirname(config.DB_PATH), "operator"));
const transcribe = config.TRANSCRIBE === "true" ? new TranscribeService({ command: config.WHISPER_COMMAND, model: config.WHISPER_MODEL, language: config.WHISPER_LANGUAGE }) : undefined;
void transcribe?.available().then((ok) => console.log(ok ? `voice transcription ready (whisper ${config.WHISPER_MODEL}, runs on this computer)` : "voice transcription is off: the whisper command was not found (TRANSCRIBE=false hides this)"));
const preview = config.PREVIEW === "true" ? new PreviewService({ hosts: config.API_BIND_HOSTS, idleMs: config.PREVIEW_IDLE_MINUTES * 60_000 }) : undefined;
const scheduler = new Scheduler(db, tasks, pipeline, routines);
const resumed = pipeline.resume();
if (resumed > 0) console.log(`resuming ${resumed} unfinished task(s)`);

const servers = await startServers({ db, accessToken: config.APP_ACCESS_TOKEN, tasks, approvals, driver: pipeline, activity, media, insights, settings, team, goals, comments, routines, budgets, nightHour: config.NIGHT_HOUR, transcribe, quota, preview, chatMedia, local: systemLocalActions, operator, push, pairing, nativePush, vapidPublicKey: config.VAPID_PUBLIC_KEY, staticDir: config.STATIC_DIR, bus, logger: true }, config.API_BIND_HOSTS, config.API_PORT);

// Reminders are published on the bus: SSE clients see them live and attachPush forwards them as Web Push.
const reminderTimer = setInterval(() => {
  approvals
    .sendDueReminders((a, n) => bus.publish({ type: "reminder", data: { approval_id: a.id, task_id: a.task_id, number: n } }))
    .catch((err: Error) => console.error(`reminder error: ${err.message}`));
}, 30_000);

const scheduleTimer = setInterval(() => {
  const started = scheduler.runDue();
  if (started > 0) console.log(`started ${started} scheduled task(s)`);
}, 30_000);

const shutdown = async () => {
  clearInterval(reminderTimer);
  clearInterval(scheduleTimer);
  await preview?.stopAll();
  await Promise.all(servers.map((s) => s.close()));
  db.close();
  process.exit(0);
};
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, shutdown);
