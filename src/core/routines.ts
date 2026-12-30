import type { EventBus } from "../api/events.js";
import type { Db } from "../db/index.js";
import type { TaskDriver } from "./pipeline.js";
import { InvalidActionError, NotFoundError, sqliteTime, type TaskService } from "./tasks.js";

export const CADENCES = ["hourly", "daily", "weekly"] as const;
export type Cadence = (typeof CADENCES)[number];

export interface Schedule {
  cadence: Cadence;
  /** "HH:MM" in the computer's local time, for daily and weekly. */
  at_time?: string | null;
  /** 0 = Sunday ... 6 = Saturday, for weekly. */
  weekday?: number | null;
  /** For hourly: every N hours (1 to 24). */
  every_hours?: number | null;
}

export interface Routine extends Required<Schedule> {
  id: number;
  project_id: number;
  description: string;
  goal_id: number | null;
  flagged: number;
  enabled: number;
  next_run_at: string;
  last_run_at: string | null;
  last_task_id: number | null;
  created_at: string;
  updated_at: string;
}

export class RoutineError extends Error {}

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const ACTIVE = ["received", "planning", "in_progress", "awaiting_approval"];
const fromSqlite = (s: string) => new Date(s.replace(" ", "T") + "Z");

/** Checks a schedule and returns it normalised, or throws a RoutineError the owner can read. */
export function checkSchedule(s: Schedule): Required<Schedule> {
  if (s.cadence === "hourly") {
    const n = s.every_hours ?? 1;
    if (!Number.isInteger(n) || n < 1 || n > 24) throw new RoutineError("אפשר לחזור כל שעה עד כל 24 שעות.");
    return { cadence: "hourly", at_time: null, weekday: null, every_hours: n };
  }
  if (!s.at_time || !TIME.test(s.at_time)) throw new RoutineError("צריך שעה בפורמט 07:00.");
  if (s.cadence === "daily") return { cadence: "daily", at_time: s.at_time, weekday: null, every_hours: null };
  const d = s.weekday;
  if (d === null || d === undefined || !Number.isInteger(d) || d < 0 || d > 6) throw new RoutineError("צריך לבחור יום בשבוע.");
  return { cadence: "weekly", at_time: s.at_time, weekday: d, every_hours: null };
}

/** The first run strictly after `from`, in the computer's local time. */
export function nextRun(s: Required<Schedule>, from: Date): Date {
  if (s.cadence === "hourly") {
    // On the hours that divide by N (every 6 hours: 00:00, 06:00, 12:00, 18:00), so the times stay predictable.
    const at = new Date(from);
    at.setMinutes(0, 0, 0);
    do at.setHours(at.getHours() + 1);
    while (at.getHours() % (s.every_hours ?? 1) !== 0);
    return at;
  }
  const [h, m] = s.at_time!.split(":").map(Number) as [number, number];
  const at = new Date(from);
  at.setHours(h, m, 0, 0);
  if (s.cadence === "daily") {
    if (at.getTime() <= from.getTime()) at.setDate(at.getDate() + 1);
    return at;
  }
  let add = (s.weekday! - at.getDay() + 7) % 7;
  if (add === 0 && at.getTime() <= from.getTime()) add = 7;
  at.setDate(at.getDate() + add);
  return at;
}

const DAYS = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];

/** The schedule in the owner's words, like "כל יום ב־07:00". */
export function describeSchedule(s: Schedule): string {
  if (s.cadence === "hourly") return (s.every_hours ?? 1) === 1 ? "כל שעה" : `כל ${s.every_hours} שעות`;
  if (s.cadence === "daily") return `כל יום ב־${s.at_time}`;
  return `כל יום ${DAYS[s.weekday ?? 0]} ב־${s.at_time}`;
}

/**
 * Recurring work: on schedule each routine opens an ordinary task (same project, goal and flag) and starts it. A run is
 * skipped while the routine's previous task is still open, so work never piles up while the owner is away.
 */
export class RoutineService {
  constructor(private db: Db, private tasks: TaskService, private driver: TaskDriver, private bus?: EventBus) {}

  list(): (Routine & { schedule_text: string; project_name: string })[] {
    const rows = this.db.prepare("SELECT r.*, p.name AS project_name FROM routines r JOIN projects p ON p.id = r.project_id ORDER BY r.id").all() as (Routine & { project_name: string })[];
    return rows.map((r) => ({ ...r, schedule_text: describeSchedule(r) }));
  }

  get(id: number): Routine {
    const r = this.db.prepare("SELECT * FROM routines WHERE id = ?").get(id) as Routine | undefined;
    if (!r) throw new NotFoundError(`Routine ${id} not found`);
    return r;
  }

  create(input: { project_id: number; description: string; goal_id?: number | null; flagged?: boolean } & Schedule, now = new Date()): Routine {
    const s = checkSchedule(input);
    const description = input.description.trim();
    if (!description) throw new RoutineError("צריך לכתוב מה לעשות.");
    if (!this.db.prepare("SELECT 1 FROM projects WHERE id = ?").get(input.project_id)) throw new RoutineError("הפרויקט לא נמצא.");
    if (input.goal_id && !this.db.prepare("SELECT 1 FROM goals WHERE id = ? AND status = 'active'").get(input.goal_id)) throw new RoutineError("היעד לא פעיל.");
    const info = this.db
      .prepare("INSERT INTO routines (project_id, description, cadence, at_time, weekday, every_hours, goal_id, flagged, next_run_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(input.project_id, description, s.cadence, s.at_time, s.weekday, s.every_hours, input.goal_id ?? null, input.flagged ? 1 : 0, sqliteTime(nextRun(s, now)));
    return this.changed(Number(info.lastInsertRowid));
  }

  update(id: number, patch: Partial<Schedule> & { description?: string; enabled?: boolean; goal_id?: number | null }, now = new Date()): Routine {
    const r = this.get(id);
    const s = checkSchedule({ cadence: patch.cadence ?? r.cadence, at_time: patch.at_time === undefined ? r.at_time : patch.at_time, weekday: patch.weekday === undefined ? r.weekday : patch.weekday, every_hours: patch.every_hours === undefined ? r.every_hours : patch.every_hours });
    const description = patch.description?.trim() ?? r.description;
    if (!description) throw new RoutineError("צריך לכתוב מה לעשות.");
    const enabled = patch.enabled === undefined ? r.enabled === 1 : patch.enabled;
    // A new schedule, or switching it back on, counts from now: no burst of missed runs.
    const reschedule = patch.cadence !== undefined || patch.at_time !== undefined || patch.weekday !== undefined || patch.every_hours !== undefined || (enabled && r.enabled === 0);
    this.db
      .prepare("UPDATE routines SET description = ?, cadence = ?, at_time = ?, weekday = ?, every_hours = ?, goal_id = ?, enabled = ?, next_run_at = ?, updated_at = datetime('now') WHERE id = ?")
      .run(description, s.cadence, s.at_time, s.weekday, s.every_hours, patch.goal_id === undefined ? r.goal_id : patch.goal_id, enabled ? 1 : 0, reschedule ? sqliteTime(nextRun(s, now)) : r.next_run_at, id);
    return this.changed(id);
  }

  remove(id: number): void {
    this.get(id);
    this.db.prepare("DELETE FROM routines WHERE id = ?").run(id);
    this.bus?.publish({ type: "routine", data: { id, removed: true } });
  }

  /** Opens the routine's task now, whatever the schedule says. Refused while the previous one is still open. */
  runNow(id: number, now = new Date()): number {
    const r = this.get(id);
    if (this.stillOpen(r)) throw new InvalidActionError(`המשימה הקודמת של העבודה החוזרת (#${r.last_task_id}) עוד פתוחה.`);
    return this.fire(r, now, false);
  }

  /** Called by the scheduler. Opens a task for every enabled routine that is due; returns how many were opened. */
  runDue(now = new Date()): number {
    const due = this.db.prepare("SELECT * FROM routines WHERE enabled = 1 AND next_run_at <= ? ORDER BY next_run_at, id").all(sqliteTime(now)) as Routine[];
    let opened = 0;
    for (const r of due) {
      if (this.stillOpen(r)) {
        this.db.prepare("UPDATE routines SET next_run_at = ? WHERE id = ?").run(sqliteTime(nextRun(r, now)), r.id);
        this.tasks.note(r.last_task_id!, "routine_skipped", "העבודה החוזרת דילגה על ריצה כי המשימה הזאת עוד פתוחה");
        continue;
      }
      this.fire(r, now, true);
      opened++;
    }
    return opened;
  }

  private stillOpen(r: Routine): boolean {
    if (r.last_task_id === null) return false;
    const t = this.db.prepare("SELECT status, deleted_at FROM tasks WHERE id = ?").get(r.last_task_id) as { status: string; deleted_at: string | null } | undefined;
    return t !== undefined && t.deleted_at === null && ACTIVE.includes(t.status);
  }

  private fire(r: Routine, now: Date, scheduled: boolean): number {
    const task = this.tasks.create(r.project_id, r.description, r.flagged === 1);
    if (r.goal_id !== null) this.tasks.setGoal(task.id, r.goal_id);
    this.tasks.note(task.id, "routine", `נפתחה מעבודה חוזרת: ${describeSchedule(r)}`);
    const next = scheduled ? nextRun(r, now) : fromSqlite(r.next_run_at);
    this.db.prepare("UPDATE routines SET last_run_at = ?, last_task_id = ?, next_run_at = ?, updated_at = datetime('now') WHERE id = ?").run(sqliteTime(now), task.id, sqliteTime(next), r.id);
    this.driver.start(task.id);
    this.changed(r.id);
    return task.id;
  }

  private changed(id: number): Routine {
    const r = this.get(id);
    this.bus?.publish({ type: "routine", data: { id } });
    return r;
  }
}
