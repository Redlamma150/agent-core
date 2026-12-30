import type { AgentRole } from "../agents/contract.js";
import { DEFAULT_MODEL } from "../agents/router.js";
import type { EventBus } from "../api/events.js";
import type { Db } from "../db/index.js";
import type { SettingsService } from "./settings.js";

export type AgentStatus = "active" | "paused" | "planned";

/** Models the owner may give a member. Escalation still goes to the strong model whatever is chosen here. */
export const MEMBER_MODELS = ["haiku", "sonnet", "opus"] as const;
export type MemberModel = (typeof MEMBER_MODELS)[number];

/** Roles the pipeline runs today, so they can be paused or moved to another model. The rest join in later milestones. */
export const RUNNING_ROLES: readonly AgentRole[] = ["planner", "builder", "tester", "red_team"];

export interface TeamMember {
  role: AgentRole;
  name: string;
  title: string;
  description: string;
  reports_to: AgentRole | null;
  status: AgentStatus;
  /** The model the owner chose, or null for the routing table's default. */
  model: string | null;
  default_model: string;
  /** Whether the owner can pause it or change its model now. */
  configurable: boolean;
  working_on: { task_id: number; title: string | null } | null;
  tasks_7d: number;
  tokens_7d: number;
  last_active_at: string | null;
}

interface Seed {
  role: AgentRole;
  name: string;
  title: string;
  description: string;
  reports_to: AgentRole | null;
  status: AgentStatus;
}

/** The starting org chart. The operator heads the team, like the CEO in Paperclip. */
export const DEFAULT_TEAM: readonly Seed[] = [
  { role: "operator", name: "מתפעל", title: "מנהל הצוות", description: "מקבל ממך הודעות בצ'אט, פותח משימות, עוצר וממשיך אותן.", reports_to: null, status: "active" },
  { role: "planner", name: "מתכנן", title: "ראש פיתוח", description: "קורא את הפרויקט בלי לשנות כלום ומחזיר תוכנית עבודה.", reports_to: "operator", status: "active" },
  { role: "builder", name: "בונה", title: "מפתח", description: "מבצע את התוכנית בענף נפרד ומריץ את הבדיקות של הפרויקט.", reports_to: "planner", status: "active" },
  { role: "tester", name: "בודק", title: "בקרת איכות", description: "בודק כל עבודה של הבונה לפני שהיא מגיעה אליך, ומחזיר לו בעיות לתיקון.", reports_to: "planner", status: "active" },
  { role: "red_team", name: "צוות אדום", title: "אבטחה", description: "מחפש בעיות אבטחה בשינויים רגישים לפני שהם מגיעים אליך.", reports_to: "operator", status: "active" },
];

export class TeamError extends Error {}

const WORKING_STATUS: Partial<Record<AgentRole, string>> = { planner: "planning", builder: "in_progress" };

export interface MemberPatch {
  name?: string;
  title?: string;
  reports_to?: AgentRole | null;
  status?: "active" | "paused";
  model?: MemberModel | null;
}

export class TeamService {
  constructor(private db: Db, private settings?: SettingsService, private bus?: EventBus) {
    this.seed();
  }

  /** Adds any default member that is missing. Owner edits are never overwritten. */
  seed(): void {
    const insert = this.db.prepare("INSERT OR IGNORE INTO agents (role, name, title, description, reports_to, status) VALUES (?, ?, ?, ?, ?, ?)");
    // Heads first, so reports_to always points at an existing row.
    for (const m of DEFAULT_TEAM) insert.run(m.role, m.name, m.title, m.description, m.reports_to, m.status);
    // M31: the tester and the red team were placeholders until now; they work from this version on.
    const wake = this.db.prepare("UPDATE agents SET status = 'active', description = ? WHERE role = ? AND status = 'planned'");
    for (const m of DEFAULT_TEAM) if (m.role === "tester" || m.role === "red_team") wake.run(m.description, m.role);
  }

  list(): TeamMember[] {
    const rows = this.db.prepare("SELECT role, name, title, description, reports_to, status FROM agents").all() as Seed[];
    const order = DEFAULT_TEAM.map((m) => m.role);
    return rows.sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role)).map((r) => this.withStats(r));
  }

  get(role: AgentRole): TeamMember {
    const row = this.db.prepare("SELECT role, name, title, description, reports_to, status FROM agents WHERE role = ?").get(role) as Seed | undefined;
    if (!row) throw new TeamError(`unknown member ${role}`);
    return this.withStats(row);
  }

  isPaused(role: AgentRole): boolean {
    const row = this.db.prepare("SELECT status FROM agents WHERE role = ?").get(role) as { status: AgentStatus } | undefined;
    return row?.status === "paused";
  }

  update(role: AgentRole, patch: MemberPatch): TeamMember {
    const current = this.get(role);
    const configurable = RUNNING_ROLES.includes(role);
    if ((patch.status !== undefined || patch.model !== undefined) && !configurable) {
      throw new TeamError("אפשר להשהות או להחליף מודל רק לסוכנים שעובדים על משימות: מתכנן, בונה, בודק וצוות אדום.");
    }
    if (patch.reports_to !== undefined && patch.reports_to !== null) {
      if (patch.reports_to === role) throw new TeamError("סוכן לא יכול לדווח לעצמו.");
      // Walk up from the new manager; reaching this member again would close a loop.
      let up: AgentRole | null = patch.reports_to;
      const seen = new Set<AgentRole>();
      while (up && !seen.has(up)) {
        if (up === role) throw new TeamError("השינוי יוצר לולאה בעץ הארגוני.");
        seen.add(up);
        up = this.get(up).reports_to;
      }
    }
    const next = {
      name: patch.name ?? current.name,
      title: patch.title ?? current.title,
      reports_to: patch.reports_to === undefined ? current.reports_to : patch.reports_to,
      status: patch.status ?? current.status,
    };
    this.db.prepare("UPDATE agents SET name = ?, title = ?, reports_to = ?, status = ?, updated_at = datetime('now') WHERE role = ?")
      .run(next.name, next.title, next.reports_to, next.status, role);
    if (patch.model !== undefined) this.settings?.setRoleModel(role, patch.model === DEFAULT_MODEL ? null : patch.model);
    const member = this.get(role);
    this.bus?.publish({ type: "team.updated", data: { role } });
    return member;
  }

  private withStats(r: Seed): TeamMember {
    const stats = this.db.prepare(
      "SELECT COUNT(DISTINCT task_id) AS tasks, COALESCE(SUM(input_tokens + output_tokens), 0) AS tokens FROM llm_calls WHERE agent = ? AND created_at >= datetime('now', '-7 days')",
    ).get(r.role) as { tasks: number; tokens: number };
    const last = this.db.prepare("SELECT MAX(created_at) AS at FROM llm_calls WHERE agent = ?").get(r.role) as { at: string | null };
    const status = WORKING_STATUS[r.role];
    const working = status
      ? (this.db.prepare("SELECT id AS task_id, title FROM tasks WHERE status = ? AND deleted_at IS NULL AND pause_reason IS NULL ORDER BY updated_at DESC LIMIT 1").get(status) as { task_id: number; title: string | null } | undefined)
      : undefined;
    return {
      ...r,
      model: this.settings?.roleModel(r.role) ?? null,
      default_model: DEFAULT_MODEL,
      configurable: RUNNING_ROLES.includes(r.role),
      working_on: working ?? null,
      tasks_7d: stats.tasks,
      tokens_7d: stats.tokens,
      last_active_at: last.at,
    };
  }
}
