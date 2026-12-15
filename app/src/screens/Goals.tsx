import { useState } from "react";
import { useApi, useConnected } from "../hooks";
import { api } from "../lib/api";
import { formatDate, relativeTime, statusLabel, taskTitle } from "../lib/format";
import { Icon, InnerBar, Sheet, StatusPill } from "../ui";
import { coreMessage, errorText, State } from "./common";

export interface Goal {
  id: number;
  title: string;
  description: string;
  parent_id: number | null;
  status: "active" | "done" | "archived";
  done_at: string | null;
  created_at: string;
  updated_at: string;
  tasks_total: number;
  tasks_merged: number;
  tasks_open: number;
  tasks_blocked: number;
}
interface GoalTask { id: number; title: string | null; description: string; status: string; project_name: string; updated_at: string }

const pct = (g: Goal) => (g.tasks_total === 0 ? 0 : Math.round((g.tasks_merged / g.tasks_total) * 100));

/** Merged tasks out of all tasks, as a bar with the numbers beside it. */
function Progress({ g }: { g: Goal }) {
  return (
    <>
      <div className="bar" role="img" aria-label={`${g.tasks_merged} מתוך ${g.tasks_total} משימות מוזגו`}><span style={{ width: `${pct(g)}%` }} /></div>
      <div className="row between wrap">
        <span className="muted">{g.tasks_total === 0 ? "עוד אין משימות ליעד" : `${g.tasks_merged} מתוך ${g.tasks_total} משימות מוזגו`}</span>
        <span className="muted">{g.tasks_open > 0 ? `${g.tasks_open} בדרך` : ""}{g.tasks_blocked > 0 ? `${g.tasks_open > 0 ? " · " : ""}${g.tasks_blocked} תקועות` : ""}</span>
      </div>
    </>
  );
}

function GoalCard({ g, parent }: { g: Goal; parent?: Goal }) {
  return (
    <a className={`card ${g.status === "done" ? "soft" : ""}`} href={`#/goals/${g.id}`}>
      <div className="row between">
        <div className="ttl clamp2 grow">{g.title}</div>
        {g.status === "done" && <span className="pill p-done">הושג</span>}
      </div>
      {parent && <span className="muted" style={{ fontSize: 13 }}>חלק מ: {parent.title}</span>}
      <Progress g={g} />
    </a>
  );
}

/** Create or edit a goal: title, what it means, and the goal above it. */
function GoalSheet({ goal, all, onClose, onSaved }: { goal?: Goal; all: Goal[]; onClose: () => void; onSaved: (g: Goal) => void }) {
  const connected = useConnected();
  const [title, setTitle] = useState(goal?.title ?? "");
  const [description, setDescription] = useState(goal?.description ?? "");
  const [parent, setParent] = useState(goal?.parent_id ? String(goal.parent_id) : "");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    setError(null);
    const body = { title: title.trim(), description: description.trim(), parent_id: parent ? Number(parent) : null };
    try {
      const saved = goal
        ? await api<Goal>(`/goals/${goal.id}`, { method: "PATCH", body })
        : await api<Goal>("/goals", { method: "POST", body });
      onSaved(saved);
      onClose();
    } catch (err) {
      setError(coreMessage(err) ?? errorText(err));
      setSaving(false);
    }
  }

  return (
    <Sheet title={goal ? "עריכת יעד" : "יעד חדש"} onClose={onClose}>
      <label className="label" htmlFor="g-title">מה רוצים להשיג</label>
      <input id="g-title" className="field" maxLength={120} placeholder="למשל: להשיק את גרסה 1.0" value={title} onChange={(e) => setTitle(e.target.value)} />
      <label className="label" htmlFor="g-desc">מה זה אומר בפועל</label>
      <textarea id="g-desc" className="field" style={{ height: 96 }} maxLength={2000} placeholder="הסוכנים יקבלו את הטקסט הזה בכל משימה ששייכת ליעד" value={description} onChange={(e) => setDescription(e.target.value)} />
      <label className="label" htmlFor="g-parent">חלק מיעד גדול יותר</label>
      <select id="g-parent" className="field" value={parent} onChange={(e) => setParent(e.target.value)}>
        <option value="">לא, יעד ראשי</option>
        {all.filter((x) => x.id !== goal?.id && x.status === "active").map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}
      </select>
      {error && <span className="err" role="alert">{error}</span>}
      <div className="row">
        <button type="button" className="btn pri grow" disabled={!connected || saving || !title.trim()} onClick={() => void save()}>{saving ? "שומר…" : "שמור"}</button>
        <button type="button" className="btn ghost" onClick={onClose}>ביטול</button>
      </div>
    </Sheet>
  );
}

/** All goals: active ones with their progress, then the ones already reached. */
export function GoalsScreen() {
  const goals = useApi<Goal[]>("/goals");
  const [adding, setAdding] = useState(false);
  return (
    <>
      <InnerBar fallback="/tasks"><button type="button" className="btn ghost" onClick={() => setAdding(true)}><Icon name="plus" color="var(--accent)" />יעד חדש</button></InnerBar>
      <div className="body">
        <h1 className="h1">יעדים</h1>
        <p className="muted">כל משימה יכולה לשרת יעד. הסוכנים מקבלים את היעד בכל ריצה, ואתה רואה כמה ממנו כבר הושג.</p>
        <State q={goals} skeletons={3}>
          {(all) => {
            const active = all.filter((g) => g.status === "active");
            const done = all.filter((g) => g.status === "done");
            const byId = new Map(all.map((g) => [g.id, g]));
            return (
              <>
                {active.length === 0 && (
                  <div className="card center">
                    <div className="ttl">עוד אין יעדים</div>
                    <div className="muted">הוסף יעד אחד, ואז שייך אליו משימות חדשות או קיימות.</div>
                    <button type="button" className="btn pri" onClick={() => setAdding(true)}>יעד חדש</button>
                  </div>
                )}
                {active.map((g) => <GoalCard key={g.id} g={g} parent={g.parent_id ? byId.get(g.parent_id) : undefined} />)}
                {done.length > 0 && <h2 className="h2">הושגו</h2>}
                {done.map((g) => <GoalCard key={g.id} g={g} />)}
                {adding && <GoalSheet all={all} onClose={() => setAdding(false)} onSaved={(g) => { goals.reload(); window.location.hash = `#/goals/${g.id}`; }} />}
              </>
            );
          }}
        </State>
      </div>
    </>
  );
}

/** One goal: what it means, its progress, its tasks, and the owner's controls. */
export function GoalScreen({ id }: { id: number }) {
  const goal = useApi<Goal & { tasks: GoalTask[] }>(`/goals/${id}`);
  const all = useApi<Goal[]>("/goals?archived=1");
  const connected = useConnected();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function setStatus(status: Goal["status"]) {
    setError(null);
    try {
      await api(`/goals/${id}`, { method: "PATCH", body: { status } });
      goal.reload();
    } catch (err) {
      setError(coreMessage(err) ?? errorText(err));
    }
  }

  return (
    <>
      <InnerBar fallback="/goals" />
      <div className="body">
        <State q={goal} skeletons={3}>
          {(g) => {
            const parent = all.data?.find((x) => x.id === g.parent_id);
            const children = (all.data ?? []).filter((x) => x.parent_id === g.id && x.status !== "archived");
            return (
              <>
                <div className="group">
                  {g.status === "done" && <span className="pill p-done">הושג {g.done_at ? formatDate(g.done_at) : ""}</span>}
                  {g.status === "archived" && <span className="pill p-queue">בארכיון</span>}
                  <h1 className="h1s">{g.title}</h1>
                  {parent && <a href={`#/goals/${parent.id}`}>חלק מ: {parent.title}</a>}
                </div>
                {g.description && <div className="card"><p className="txt">{g.description}</p><span className="muted" style={{ fontSize: 13 }}>הסוכנים מקבלים את הטקסט הזה בכל משימה של היעד.</span></div>}
                <div className="card"><Progress g={g} /></div>
                <div className="row wrap">
                  {g.status === "active" && <a className="btn pri" href={`#/new?goal=${g.id}`}><Icon name="plus" />משימה ליעד</a>}
                  <button type="button" className="btn" disabled={!connected} onClick={() => setEditing(true)}>ערוך</button>
                  {g.status === "active" && <button type="button" className="btn" disabled={!connected} onClick={() => void setStatus("done")}>סמן כהושג</button>}
                  {g.status !== "active" && <button type="button" className="btn" disabled={!connected} onClick={() => void setStatus("active")}>פתח מחדש</button>}
                  {g.status !== "archived" && <button type="button" className="btn ghost" disabled={!connected} onClick={() => void setStatus("archived")}>לארכיון</button>}
                </div>
                {error && <span className="err" role="alert">{error}</span>}
                {children.length > 0 && (
                  <>
                    <h2 className="h2">תתי יעדים</h2>
                    {children.map((c) => <GoalCard key={c.id} g={c} />)}
                  </>
                )}
                <h2 className="h2">משימות</h2>
                {g.tasks.length === 0
                  ? <div className="card"><span className="muted">אין עדיין משימות ביעד. אפשר לפתוח משימה חדשה מכאן, או לשייך משימה קיימת מהמסך שלה.</span></div>
                  : g.tasks.map((t) => (
                    <a key={t.id} className="card" href={`#/tasks/${t.id}`}>
                      <div className="row between"><StatusPill status={t.status} label={statusLabel(t.status)} /><span className="muted">{relativeTime(t.updated_at)}</span></div>
                      <div className="ttl clamp2">{taskTitle(t)}</div>
                      <span className="muted"><bdi>{t.project_name}</bdi> · <span className="mono">#{t.id}</span></span>
                    </a>
                  ))}
                {editing && <GoalSheet goal={g} all={all.data ?? []} onClose={() => setEditing(false)} onSaved={() => { goal.reload(); all.reload(); }} />}
              </>
            );
          }}
        </State>
      </div>
    </>
  );
}

/** The goal line on a task: shows the goal and lets the owner move the task to another active goal or out of it. */
export function TaskGoal({ taskId, goalId, goalTitle, onChanged }: { taskId: number; goalId: number | null; goalTitle: string | null; onChanged: () => void }) {
  const goals = useApi<Goal[]>("/goals");
  const connected = useConnected();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function pick(next: number | null) {
    setError(null);
    try {
      await api(`/tasks/${taskId}/goal`, { method: "PUT", body: { goal_id: next } });
      setOpen(false);
      onChanged();
    } catch (err) {
      setError(coreMessage(err) ?? errorText(err));
    }
  }
  const active = (goals.data ?? []).filter((g) => g.status === "active");
  return (
    <div className="row wrap">
      <span className="muted">יעד:</span>
      {goalId ? <a href={`#/goals/${goalId}`}>{goalTitle}</a> : <span className="muted">בלי יעד</span>}
      <button type="button" className="btn ghost sm" disabled={!connected} onClick={() => setOpen(true)}>{goalId ? "שנה" : "שייך ליעד"}</button>
      {open && (
        <Sheet title="שיוך ליעד" onClose={() => setOpen(false)}>
          <div className="row wrap">
            <button type="button" className="chip" aria-pressed={goalId === null} onClick={() => void pick(null)}>בלי יעד</button>
            {active.map((g) => <button key={g.id} type="button" className="chip" aria-pressed={goalId === g.id} onClick={() => void pick(g.id)}>{g.title}</button>)}
          </div>
          {active.length === 0 && <span className="muted">אין יעדים פעילים. אפשר להוסיף יעד במסך היעדים.</span>}
          {error && <span className="err" role="alert">{error}</span>}
        </Sheet>
      )}
    </div>
  );
}
