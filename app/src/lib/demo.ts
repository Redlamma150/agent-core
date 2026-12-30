/**
 * M35: sample data for demo mode. Everything here is made up; writes succeed and change nothing. It lets the store's
 * reviewers, and anyone without a core yet, see every screen.
 */
const now = Date.now();
const ago = (min: number) => new Date(now - min * 60_000).toISOString().slice(0, 19).replace("T", " ");
const ahead = (min: number) => new Date(now + min * 60_000).toISOString();

const task = (id: number, title: string, status: string, extra: Record<string, unknown> = {}) => ({
  id, project_id: 1, project_name: "אתר הבית", title, description: title, status, branch: `task-${id}`, tokens_used: 42_000, flagged: 0, reason: null,
  archived_at: null, deleted_at: null, reverted_at: null, ai: "sonnet", scheduled_for: null, pause_reason: null, parent_task_id: null,
  goal_id: 1, goal_name: "השקה בינואר", split_parent_id: null, subtasks_total: 0, subtasks_merged: 0, assignee: null, created_at: ago(300), updated_at: ago(20), ...extra,
});

const TASKS = [
  task(41, "כפתור שיתוף בווטסאפ בדף הבית", "awaiting_approval", { assignee: "owner" }),
  task(42, "תיקון התחברות בטלפון", "in_progress", { assignee: "builder" }),
  task(45, "דוח שבועי למשתמשים", "planning", { assignee: "planner" }),
  task(39, "חיבור לסביבת הבדיקה", "blocked", { reason: "חסר מפתח של סביבת הבדיקה", assignee: "owner" }),
  task(37, "מסך הגדרות חדש", "merged"),
];

const member = (role: string, name: string, title: string, reports_to: string | null, working: number | null) => ({
  role, name, title, description: "", reports_to, status: "active", model: null, default_model: "sonnet", configurable: role !== "operator",
  working_on: working ? { task_id: working, title: TASKS.find((t) => t.id === working)?.title ?? null } : null, tasks_7d: 6, tokens_7d: 380_000, last_active_at: ago(5),
});

const DATA: Record<string, unknown> = {
  "/tasks": TASKS,
  "/approvals": [{ id: 7, task_id: 41, kind: "work", request_text: "הבונה סיים: כפתור חדש שפותח את ווטסאפ עם הקישור.\nהבודק: 42 בדיקות עברו, באייפון ובאנדרואיד.", reminders_sent: 0, created_at: new Date(now - 30 * 60_000).toISOString() }],
  "/team": [
    member("operator", "מתפעל", "מנהל הצוות", null, null),
    member("planner", "מתכנן", "ראש פיתוח", "operator", 45),
    member("builder", "בונה", "מפתח", "planner", 42),
    member("tester", "בודק", "בקרת איכות", "planner", null),
    member("red_team", "צוות אדום", "אבטחה", "operator", null),
  ],
  "/goals": [
    { id: 1, name: "השקה בינואר", success: "האתר החדש באוויר", status: "active", total: 11, merged: 7, needs: 1, active: 3 },
    { id: 2, name: "אפליקציה לחנויות", success: "", status: "active", total: 6, merged: 0, needs: 0, active: 0 },
  ],
  "/projects": [{ id: 1, name: "אתר הבית", repo_path: "~/code/site", test_command: "npm test" }],
  "/routines": [{ id: 1, project_id: 1, project_name: "אתר הבית", description: "לבדוק את הלוגים ולסכם תקלות", schedule_text: "כל יום ב־07:00", cadence: "daily", enabled: 1, next_run_at: ago(-600), last_task_id: 37 }],
  "/settings": { auto_stash: false, auto_resume: true, review_tester: true, review_red_team: "auto", review_rounds: 1, run_parallel: 1, wake_on_comment: true, ceiling_five_hour: 70, ceiling_seven_day: 85 },
  "/usage/claude": {
    windows: { five_hour: { percent: 48, resets_at: ahead(150), updated_at: new Date(now - 5 * 60_000).toISOString(), ceiling: 70 }, seven_day: { percent: 61, resets_at: ahead(4000), updated_at: new Date(now - 5 * 60_000).toISOString(), ceiling: 85 }, blocked_until: null },
    over_ceiling: null,
    week_by_agent: { builder: 1_120_000, planner: 460_000, tester: 230_000 },
    budgets: [
      { scope: "agent", key: "operator", name: "מתפעל", used: 40_000, budget: null },
      { scope: "agent", key: "planner", name: "מתכנן", used: 900_000, budget: null },
      { scope: "agent", key: "builder", name: "בונה", used: 2_100_000, budget: 5_000_000 },
      { scope: "agent", key: "tester", name: "בודק", used: 410_000, budget: null },
      { scope: "agent", key: "red_team", name: "צוות אדום", used: 0, budget: null },
    ],
    waiting: {},
  },
  "/usage": { calls: 120, input_tokens: 2_400_000, output_tokens: 180_000, quota: null, last_5h: { calls: 8, input_tokens: 120_000, output_tokens: 9_000 }, last_24h: { calls: 30, input_tokens: 500_000, output_tokens: 40_000 }, last_7d: { calls: 120, input_tokens: 2_400_000, output_tokens: 180_000 }, top_tasks: [] },
  "/insights": [],
};

/** The sample answer for a GET path, or a harmless empty one. Writes always succeed. */
export function demoAnswer(path: string, method = "GET"): unknown {
  if (method !== "GET") return {};
  const p = path.split("?")[0]!;
  if (p in DATA) return DATA[p];
  const one = /^\/tasks\/(\d+)$/.exec(p);
  if (one) return TASKS.find((t) => t.id === Number(one[1])) ?? TASKS[0];
  if (/^\/tasks\/\d+\/comments$/.test(p)) return [
    { id: 1, task_id: 41, author: "planner", body: "אוסיף כפתור ששולח את הקישור בווטסאפ. במחשב הוא יעתיק כמו היום.", created_at: ago(90) },
    { id: 2, task_id: 41, author: "owner", body: "גם באייפון, לא רק באנדרואיד", created_at: ago(80) },
    { id: 3, task_id: 41, author: "builder", body: "קיבלתי. הכפתור עובד בשניהם.", created_at: ago(40) },
  ];
  if (/^\/goals\/\d+$/.test(p)) return (DATA["/goals"] as unknown[])[0];
  return [];
}
