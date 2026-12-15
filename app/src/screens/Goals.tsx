import { useState } from "react";
import { useApi, useConnected, useTick } from "../hooks";
import { api } from "../lib/api";
import { goalLine, goalPercent, type Goal, type TaskRow } from "../lib/format";
import { Icon, InnerBar, Segmented, Sheet } from "../ui";
import { coreMessage, errorText, State, TaskCard } from "./common";

const STATUS = [
  { value: "active", label: "פעיל" },
  { value: "achieved", label: "הושג" },
  { value: "archived", label: "ארכיון" },
] as const;

/** Merged tasks out of all the goal's tasks, as a bar and in words. */
function Progress({ g }: { g: Goal }) {
  const percent = goalPercent(g);
  return (
    <div className="bar" role="progressbar" aria-label="התקדמות היעד" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
      <span style={{ width: `${percent}%` }} />
    </div>
  );
}

function GoalCard({ g }: { g: Goal }) {
  return (
    <a className="card" href={`#/goals/${g.id}`}>
      <div className="row between">
        <span className="ttl clamp2"><bdi>{g.name}</bdi></span>
        {g.total > 0 && <span className="muted nowrap">{g.merged} מתוך {g.total}</span>}
      </div>
      <Progress g={g} />
      <div className="muted">{goalLine(g)}</div>
    </a>
  );
}

/** Creates a goal, or edits one when `goal` is given. Only here does a goal get closed. */
function GoalSheet({ goal, onClose, onSaved }: { goal?: Goal; onClose: () => void; onSaved: (g: Goal) => void }) {
  const connected = useConnected();
  const [name, setName] = useState(goal?.name ?? "");
  const [success, setSuccess] = useState(goal?.success ?? "");
  const [status, setStatus] = useState<Goal["status"]>(goal?.status ?? "active");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    setError(null);
    const body = { name: name.trim(), success: success.trim() };
    try {
      const saved = goal
        ? await api<Goal>(`/goals/${goal.id}`, { method: "PATCH", body: { ...body, status } })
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
      <label className="label" htmlFor="gl-name">שם היעד</label>
      <input id="gl-name" className="field" value={name} maxLength={80} placeholder="למשל: השקת גרסה 1.0" onChange={(e) => setName(e.target.value)} />
      <label className="label" htmlFor="gl-success">איך נראית הצלחה</label>
      <textarea id="gl-success" className="field" style={{ height: 90 }} value={success} maxLength={500} placeholder="למשל: אפשר להירשם ולשלם מהנייד" onChange={(e) => setSuccess(e.target.value)} />
      <span className="muted">המתכנן והבונה קוראים את זה בכל משימה של היעד.</span>
      {goal && (
        <>
          <span className="label">מצב</span>
          <Segmented label="מצב היעד" value={status} onChange={setStatus} options={[...STATUS]} />
          {status !== "active" && <span className="muted">אי אפשר לשייך משימות חדשות ליעד סגור. המשימות שכבר שייכות אליו נשארות.</span>}
        </>
      )}
      {error && <span className="err" role="alert">{error}</span>}
      <div className="row">
        <button type="button" className="btn pri grow" disabled={!connected || saving || !name.trim()} onClick={() => void save()}>{saving ? "שומר…" : "שמור"}</button>
        <button type="button" className="btn ghost" onClick={onClose}>ביטול</button>
      </div>
    </Sheet>
  );
}

/** Every goal with its progress: the active ones, then the closed ones folded away. */
export function GoalsScreen() {
  const goals = useApi<Goal[]>("/goals");
  const [creating, setCreating] = useState(false);
  const [showClosed, setShowClosed] = useState(false);
  return (
    <>
      <InnerBar fallback="/tasks" />
      <div className="body">
        <div className="row between">
          <h1 className="h1">יעדים</h1>
          <button type="button" className="btn pri sm" onClick={() => setCreating(true)}><Icon name="plus" size={16} color="#fff" width={2.4} />יעד חדש</button>
        </div>
        <p className="muted">יעד מאגד משימות, גם מכמה פרויקטים. הסוכנים מקבלים אותו בכל ריצה, כדי שיבינו למה המשימה חשובה.</p>
        <State q={goals} skeletons={3}>
          {(all) => {
            const active = all.filter((g) => g.status === "active");
            const closed = all.filter((g) => g.status !== "active");
            return (
              <>
                <div className="list">
                  {active.map((g) => <GoalCard key={g.id} g={g} />)}
                  {active.length === 0 && <div className="card"><div className="ttl">אין יעדים פעילים</div><div className="muted">פתח יעד ושייך אליו משימות.</div></div>}
                </div>
                {closed.length > 0 && (
                  <button type="button" className="btn ghost" aria-expanded={showClosed} onClick={() => setShowClosed((s) => !s)}>{showClosed ? "הסתר יעדים סגורים" : `יעדים סגורים (${closed.length})`}</button>
                )}
                {showClosed && <div className="list">{closed.map((g) => <GoalCard key={g.id} g={g} />)}</div>}
              </>
            );
          }}
        </State>
        {creating && <GoalSheet onClose={() => setCreating(false)} onSaved={(g) => { window.location.hash = `#/goals/${g.id}`; }} />}
      </div>
    </>
  );
}

/** One goal: what success looks like, how far it is, and its tasks from every project. */
export function GoalScreen({ id }: { id: number }) {
  const goal = useApi<Goal>(`/goals/${id}`);
  const tasks = useApi<TaskRow[]>(`/goals/${id}/tasks`);
  const now = useTick();
  const [editing, setEditing] = useState(false);
  return (
    <>
      <InnerBar fallback="/goals" />
      <div className="body">
        <State q={goal} skeletons={2}>
          {(g) => (
            <>
              <div className="group">
                <span className={`pill ${g.status === "active" ? "p-run" : g.status === "achieved" ? "p-done" : "p-queue"}`}>{STATUS.find((s) => s.value === g.status)?.label}</span>
                <h1 className="h1s"><bdi>{g.name}</bdi></h1>
              </div>
              <div className="card">
                <div className="row between">
                  <h2 className="h2">איך נראית הצלחה</h2>
                  <button type="button" className="btn ghost sm" onClick={() => setEditing(true)}>ערוך</button>
                </div>
                {g.success ? <p className="txt pre">{g.success}</p> : <p className="muted">עוד לא נכתב. משפט אחד עוזר לסוכנים להחליט נכון.</p>}
              </div>
              <div className="card">
                <div className="row between"><h2 className="h2">התקדמות</h2><span className="muted nowrap">{g.merged} מתוך {g.total}</span></div>
                <Progress g={g} />
                <div className="muted">{goalLine(g)}{g.status === "active" && g.total > 0 && g.merged === g.total ? ". אם היעד הושג, אפשר לסמן את זה בעריכה." : ""}</div>
              </div>
              {g.status === "active" && <a className="btn pri" href={`#/new?goal=${g.id}`}>משימה חדשה ביעד</a>}
              <h2 className="h2">משימות</h2>
              <State q={tasks} skeletons={2}>
                {(rows) => (
                  <div className="list">
                    {rows.map((t) => <TaskCard key={t.id} t={t} now={now} />)}
                    {rows.length === 0 && <div className="card"><div className="muted">עוד אין משימות ביעד. אפשר לשייך משימה קיימת מהמסך שלה.</div></div>}
                  </div>
                )}
              </State>
              {editing && <GoalSheet goal={g} onClose={() => setEditing(false)} onSaved={goal.reload} />}
            </>
          )}
        </State>
      </div>
    </>
  );
}

/** Pick one goal or none. */
export function GoalChips({ goals, value, onChange }: { goals: Goal[]; value: number | null; onChange: (id: number | null) => void }) {
  return (
    <div className="row wrap" role="group" aria-label="יעד">
      <button type="button" className="chip" aria-pressed={value === null} onClick={() => onChange(null)}>בלי יעד</button>
      {goals.map((g) => <button key={g.id} type="button" className="chip" aria-pressed={value === g.id} onClick={() => onChange(g.id)}><bdi>{g.name}</bdi></button>)}
    </div>
  );
}

/** Moves an existing task to another goal, or out of one. */
export function PickGoalSheet({ taskId, current, onClose, onSaved }: { taskId: number; current: number | null; onClose: () => void; onSaved: () => void }) {
  const goals = useApi<Goal[]>("/goals");
  const connected = useConnected();
  const [value, setValue] = useState(current);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function save() {
    if (value === current) return onClose();
    setSaving(true);
    setError(null);
    try {
      await api(`/tasks/${taskId}/goal`, { method: "PUT", body: { goal_id: value } });
      onSaved();
      onClose();
    } catch (err) {
      setError(coreMessage(err) ?? errorText(err));
      setSaving(false);
    }
  }

  return (
    <Sheet title="לאיזה יעד המשימה שייכת?" onClose={onClose}>
      <State q={goals} skeletons={1}>
        {(all) => {
          // The task's own goal stays in the list even when it is closed, so the current choice is always visible.
          const open = all.filter((g) => g.status === "active" || g.id === current);
          return open.length > 0
            ? <GoalChips goals={open} value={value} onChange={setValue} />
            : <p className="txt">אין יעדים פעילים. <a href="#/goals">פתח יעד</a></p>;
        }}
      </State>
      <span className="muted">הסוכנים יראו את השינוי מהריצה הבאה.</span>
      {error && <span className="err" role="alert">{error}</span>}
      <div className="row">
        <button type="button" className="btn pri grow" disabled={!connected || saving} onClick={() => void save()}>{saving ? "שומר…" : "שמור"}</button>
        <button type="button" className="btn ghost" onClick={onClose}>ביטול</button>
      </div>
    </Sheet>
  );
}
