import { useState } from "react";
import { useApi, useConnected } from "../hooks";
import { api } from "../lib/api";
import { formatDate } from "../lib/format";
import { Icon, InnerBar, Segmented, Sheet, Switch } from "../ui";
import { useUndo } from "../undo";
import { errorText, State } from "./common";

interface Routine {
  id: number; project_id: number; project_name: string; description: string; schedule_text: string;
  cadence: "hourly" | "daily" | "weekly"; enabled: number; next_run_at: string; last_task_id: number | null;
}
interface Project { id: number; name: string }

const DAYS = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];

/** Recurring work (M32): each run opens an ordinary task, with the usual approval. */
export function RoutinesScreen() {
  const routines = useApi<Routine[]>("/routines");
  const connected = useConnected();
  const { notify } = useUndo();
  const [adding, setAdding] = useState(false);

  async function act(path: string, method: "PATCH" | "POST" | "DELETE", body?: unknown, done?: string) {
    try {
      await api(path, { method, body });
      if (done) notify(done);
      routines.reload();
    } catch (err) {
      notify(errorText(err));
    }
  }

  return (
    <>
      <InnerBar fallback="/more">
        <button type="button" className="btn pri sm" disabled={!connected} onClick={() => setAdding(true)}><Icon name="plus" size={16} width={2.4} />חדשה</button>
      </InnerBar>
      <div className="body has-nav">
        <h1 className="h1s">עבודה חוזרת</h1>
        <p className="muted">משימות שנפתחות לבד בזמן קבוע, לפי השעון של המחשב. כל ריצה היא משימה רגילה שמגיעה אליך לאישור. אם הקודמת עוד פתוחה, הריצה מדלגת.</p>
        <State q={routines}>
          {(all) => all.length === 0
            ? <div className="card center"><div className="ttl">אין עבודה חוזרת</div><div className="muted">למשל: כל יום ב־07:00 לבדוק את הלוגים ולסכם תקלות</div></div>
            : all.map((r) => (
              <div key={r.id} className="card">
                <div className="row between">
                  <div className="grow">
                    <div className="ttl clamp2">{r.description}</div>
                    <div className="muted"><bdi>{r.project_name}</bdi> · {r.schedule_text}</div>
                  </div>
                  <Switch checked={r.enabled === 1} label={r.enabled === 1 ? "פעילה. לכבות" : "כבויה. להפעיל"} disabled={!connected} onChange={() => act(`/routines/${r.id}`, "PATCH", { enabled: r.enabled !== 1 })} />
                </div>
                {r.enabled === 1 && <div className="muted">הריצה הבאה: {formatDate(r.next_run_at)}</div>}
                <div className="row">
                  <button type="button" className="btn sm grow" disabled={!connected} onClick={() => act(`/routines/${r.id}/run`, "POST", undefined, "נפתחה משימה")}>להריץ עכשיו</button>
                  {r.last_task_id && <a className="btn sm grow" href={`#/tasks/${r.last_task_id}`}>המשימה האחרונה</a>}
                  <button type="button" className="btn sm dan" disabled={!connected} onClick={() => act(`/routines/${r.id}`, "DELETE", undefined, "נמחקה")}>למחוק</button>
                </div>
              </div>
            ))}
        </State>
      </div>
      {adding && <AddRoutine onClose={() => setAdding(false)} onSaved={() => { setAdding(false); routines.reload(); }} />}
    </>
  );
}

function AddRoutine({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const projects = useApi<Project[]>("/projects");
  const connected = useConnected();
  const [description, setDescription] = useState("");
  const [project, setProject] = useState<number | null>(null);
  const [cadence, setCadence] = useState<"daily" | "weekly" | "hourly">("daily");
  const [time, setTime] = useState("07:00");
  const [weekday, setWeekday] = useState(0);
  const [hours, setHours] = useState(6);
  const [error, setError] = useState<string | null>(null);
  const projectId = project ?? projects.data?.[0]?.id ?? null;

  async function save() {
    setError(null);
    try {
      await api("/routines", { method: "POST", body: { project_id: projectId, description, cadence, at_time: cadence === "hourly" ? null : time, weekday: cadence === "weekly" ? weekday : null, every_hours: cadence === "hourly" ? hours : null } });
      onSaved();
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <Sheet title="עבודה חוזרת חדשה" onClose={onClose}>
      <label className="label" htmlFor="routine-text">מה לעשות</label>
      <textarea id="routine-text" className="field" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="לבדוק את הלוגים ולסכם תקלות" />
      <label className="label" htmlFor="routine-project">פרויקט</label>
      <select id="routine-project" className="field" value={projectId ?? ""} onChange={(e) => setProject(Number(e.target.value))}>
        {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
      <span className="label">מתי</span>
      <Segmented label="מתי" value={cadence} onChange={setCadence} options={[{ value: "daily", label: "כל יום" }, { value: "weekly", label: "כל שבוע" }, { value: "hourly", label: "כל כמה שעות" }]} />
      {cadence === "weekly" && (
        <select className="field" aria-label="יום בשבוע" value={weekday} onChange={(e) => setWeekday(Number(e.target.value))}>
          {DAYS.map((d, i) => <option key={d} value={i}>יום {d}</option>)}
        </select>
      )}
      {cadence !== "hourly"
        ? <input className="field" type="time" aria-label="שעה" value={time} onChange={(e) => setTime(e.target.value)} />
        : <select className="field" aria-label="כל כמה שעות" value={hours} onChange={(e) => setHours(Number(e.target.value))}>{[1, 2, 3, 4, 6, 8, 12, 24].map((h) => <option key={h} value={h}>{h === 1 ? "כל שעה" : `כל ${h} שעות`}</option>)}</select>}
      {error && <div className="err">{error}</div>}
      <button type="button" className="btn pri big" disabled={!connected || description.trim() === "" || projectId === null} onClick={save}>לשמור</button>
    </Sheet>
  );
}
