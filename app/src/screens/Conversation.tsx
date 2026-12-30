import { useState } from "react";
import { useApi, useConnected } from "../hooks";
import { api } from "../lib/api";
import { relativeTime, statusLabel, taskTitle, type TaskRow } from "../lib/format";
import { Icon, Sheet, StatusPill, AgentAvatar } from "../ui";
import { coreMessage, errorText, State } from "./common";

interface Comment { id: number; task_id: number; author: string; body: string; created_at: string }
interface Member { role: string; name: string }

/** Fallback names for authors that are not on the team list (or before it loads). */
const AUTHOR_NAMES: Record<string, string> = { owner: "אתה", operator: "מתפעל", planner: "מתכנן", builder: "בונה", tester: "בודק", red_team: "צוות אדום", system: "המערכת" };

/** Team names by role, so a renamed agent shows under its new name. */
function useNames(): (role: string) => string {
  const team = useApi<Member[]>("/team");
  return (role) => (role === "owner" ? "אתה" : team.data?.find((m) => m.role === role)?.name ?? AUTHOR_NAMES[role] ?? role);
}

/** Who has the ball on a task right now, by its stage. Null when nobody does (merged). */
export function AssigneeLine({ assignee }: { assignee: string | null | undefined }) {
  const name = useNames();
  if (!assignee) return null;
  if (assignee === "owner") return <span className="row muted" style={{ gap: 8 }}><span className="ring half" style={{ ["--c" as string]: "var(--wait)" }} aria-hidden="true" />מחכה לך</span>;
  return <span className="row muted" style={{ gap: 8 }}><AgentAvatar role={assignee} size="xs" live />ה{name(assignee)} עובד על זה</span>;
}

/**
 * The conversation on a task: the owner's comments on one side, the planner's plan and the builder's result on the
 * other. The agents read the owner's comments on their next run of the task.
 */
export function Conversation({ taskId, closed }: { taskId: number; closed: boolean }) {
  const list = useApi<Comment[]>(`/tasks/${taskId}/comments`);
  const name = useNames();
  const connected = useConnected();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send() {
    if (!text.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/tasks/${taskId}/comments`, { method: "POST", body: { body: text.trim() } });
      setText("");
      list.reload();
    } catch (err) {
      setError(coreMessage(err) ?? errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card">
      <h2 className="h2">שיחה</h2>
      <State q={list}>
        {(rows) => rows.length === 0
          ? <span className="muted">עוד אין הודעות. מה שתכתוב כאן יגיע למתכנן ולבונה בריצה הבאה שלהם על המשימה.</span>
          : (
            <div className="thread">
              {rows.map((c) => (
                <div key={c.id} className={`bubble ${c.author === "owner" || c.author === "operator" ? "mine" : ""}`}>
                  <div className="row between"><span className="row" style={{ gap: 8 }}>{c.author !== "owner" && c.author !== "operator" && <AgentAvatar role={c.author} size="xs" />}<b>{name(c.author)}{c.author === "operator" ? " (בשמך)" : ""}</b></span><span className="muted">{relativeTime(c.created_at)}</span></div>
                  <p className="txt pre">{c.body}</p>
                </div>
              ))}
            </div>
          )}
      </State>
      {!closed && (
        <>
          <textarea className="field" style={{ height: 80 }} aria-label="הודעה לסוכנים" placeholder="למשל: בנייד הכפתור צריך להיות בתחתית" maxLength={5000} value={text} onChange={(e) => setText(e.target.value)} />
          <div className="row between wrap">
            <span className="muted" style={{ fontSize: 13 }}>הסוכנים קוראים את זה בריצה הבאה. משימה תקועה ממשיכים בכפתור "המשך".</span>
            <button type="button" className="btn pri sm" disabled={!connected || busy || !text.trim()} onClick={() => void send()}><Icon name="send" size={16} />{busy ? "שולח…" : "שלח"}</button>
          </div>
        </>
      )}
      {error && <span className="err" role="alert">{error}</span>}
    </div>
  );
}

/** A parent's subtasks with their progress, and a button to add one. A subtask shows a link to its parent instead. */
export function Subtasks({ t }: { t: TaskRow }) {
  const connected = useConnected();
  const isChild = t.split_parent_id !== null;
  const list = useApi<TaskRow[]>(isChild ? `/tasks/${t.split_parent_id}/subtasks` : `/tasks/${t.id}/subtasks`);
  const [adding, setAdding] = useState(false);
  if (isChild) {
    const siblings = (list.data ?? []).filter((s) => s.id !== t.id);
    return (
      <div className="card">
        <h2 className="h2">חלק ממשימה גדולה יותר</h2>
        <a href={`#/tasks/${t.split_parent_id}`}>תת משימה של <span className="mono">#{t.split_parent_id}</span></a>
        {siblings.length > 0 && <span className="muted">עוד {siblings.length} תתי משימות באותה משימה. הסוכנים עושים רק את החלק של המשימה הזאת.</span>}
      </div>
    );
  }
  const total = t.subtasks_total ?? 0;
  const merged = t.subtasks_merged ?? 0;
  return (
    <div className="card">
      <div className="row between">
        <h2 className="h2">תתי משימות</h2>
        {t.deleted_at === null && <button type="button" className="btn ghost sm" disabled={!connected} onClick={() => setAdding(true)}><Icon name="plus" size={16} color="var(--accent)" />תת משימה</button>}
      </div>
      {total === 0
        ? <span className="muted">אפשר לפצל עבודה גדולה לחלקים. כל תת משימה רצה בנפרד, עם אישור משלה, באותו פרויקט ויעד.</span>
        : (
          <>
            <div className="bar" role="img" aria-label={`${merged} מתוך ${total} תתי משימות מוזגו`}><span style={{ width: `${Math.round((merged / total) * 100)}%` }} /></div>
            <span className="muted">{merged} מתוך {total} מוזגו</span>
            {(list.data ?? []).map((s) => (
              <a key={s.id} className="row between tap" style={{ minHeight: 44 }} href={`#/tasks/${s.id}`}>
                <span className="grow clamp2"><span className="mono">#{s.id}</span> {taskTitle(s)}</span>
                <StatusPill status={s.status} label={statusLabel(s.status)} reverted={!!s.reverted_at} />
              </a>
            ))}
          </>
        )}
      {adding && <AddSubtask parentId={t.id} onClose={() => setAdding(false)} onDone={() => list.reload()} />}
    </div>
  );
}

function AddSubtask({ parentId, onClose, onDone }: { parentId: number; onClose: () => void; onDone: () => void }) {
  const connected = useConnected();
  const [text, setText] = useState("");
  const [later, setLater] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save() {
    setBusy(true);
    setError(null);
    try {
      const child = await api<TaskRow>(`/tasks/${parentId}/subtasks`, { method: "POST", body: { description: text.trim(), hold: later } });
      onDone();
      onClose();
      window.location.hash = `#/tasks/${child.id}`;
    } catch (err) {
      setError(coreMessage(err) ?? errorText(err));
      setBusy(false);
    }
  }
  return (
    <Sheet title="תת משימה חדשה" onClose={onClose}>
      <label className="label" htmlFor="sub-text">מה החלק הזה צריך לעשות</label>
      <textarea id="sub-text" className="field" style={{ height: 110 }} maxLength={5000} placeholder="השורה הראשונה תהיה הכותרת" value={text} onChange={(e) => setText(e.target.value)} />
      <label className="row"><input type="checkbox" checked={later} onChange={(e) => setLater(e.target.checked)} /> <span>אל תתחיל עדיין</span></label>
      {error && <span className="err" role="alert">{error}</span>}
      <div className="row">
        <button type="button" className="btn pri grow" disabled={!connected || busy || !text.trim()} onClick={() => void save()}>{busy ? "יוצר…" : later ? "צור" : "צור והתחל"}</button>
        <button type="button" className="btn ghost" onClick={onClose}>ביטול</button>
      </div>
    </Sheet>
  );
}
