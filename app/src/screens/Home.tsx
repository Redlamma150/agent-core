import { useState, type FormEvent } from "react";
import { useApi, useConnected, useTick } from "../hooks";
import { taskTitle, waitsForQuota, type TaskRow } from "../lib/format";
import { AgentAvatar, Icon, StatusRing, TopBar } from "../ui";
import { useUndo } from "../undo";
import { useApprove, type ApprovalRow } from "./Approvals";
import { State, taskReason } from "./common";
import type { Member } from "./Team";

const ROLE_OF_STATUS: Record<string, string> = { planning: "planner", in_progress: "builder" };

/** "בוקר טוב" by the clock on the phone. */
function greeting(now = new Date()): string {
  const h = now.getHours();
  if (h < 5) return "לילה טוב";
  if (h < 12) return "בוקר טוב";
  if (h < 17) return "צהריים טובים";
  if (h < 21) return "ערב טוב";
  return "לילה טוב";
}

const count = (n: number) => (n === 1 ? "דבר אחד מחכה לך" : n === 2 ? "שני דברים מחכים לך" : `${n} דברים מחכים לך`);

/**
 * The home screen answers two questions only: what waits for me, and who is working now. Asking for anything is one line
 * at the bottom; the operator works out whether it is a task or a question (Paperclip-style, M34).
 */
export function HomeScreen() {
  const approvals = useApi<ApprovalRow[]>("/approvals");
  const tasks = useApi<TaskRow[]>("/tasks?view=active");
  const team = useApi<Member[]>("/team");
  const { approvalHidden, applyTask } = useUndo();
  const approve = useApprove();
  const connected = useConnected();
  useTick();
  const [text, setText] = useState("");

  function ask(e: FormEvent) {
    e.preventDefault();
    const q = text.trim();
    if (!q) return;
    window.location.hash = `#/chat?q=${encodeURIComponent(q)}`;
  }

  return (
    <>
      <TopBar title="בית">
        <a className="iconbtn" href="#/settings" aria-label="הגדרות"><Icon name="settings" /></a>
      </TopBar>
      <div className="body has-compose">
        <State q={tasks} skeletons={3}>
          {(all) => {
            const rows = all.map(applyTask).filter((t) => t.deleted_at === null);
            const pending = (approvals.data ?? []).filter((a) => !approvalHidden(a.id));
            const stuck = rows.filter((t) => t.status === "blocked");
            const waiting = pending.length + stuck.length;
            const recent = rows.filter((t) => !pending.some((a) => a.task_id === t.id) && t.status !== "blocked").slice(0, 6);
            const members = (team.data ?? []).filter((m) => m.status !== "planned");
            return (
              <>
                <div className="hello">
                  <span className="muted">{greeting()}</span>
                  <p className="h1">{waiting === 0 ? "שום דבר לא מחכה לך" : count(waiting)}</p>
                </div>

                {pending.map((a) => {
                  const t = rows.find((x) => x.id === a.task_id);
                  return (
                    <div key={`a${a.id}`} className="card wait">
                      <div className="row">
                        <AgentAvatar role={a.kind === "work" ? "builder" : "planner"} size="md" />
                        <div className="grow">
                          <div className="ttl clamp2">{t ? taskTitle(t) : `משימה #${a.task_id}`}</div>
                          <div className="muted">{a.kind === "split" ? "המתכנן מציע לפצל לחלקים קטנים" : a.kind === "plan" ? "התוכנית מוכנה, הבונה מחכה לאישור" : "העבודה מוכנה לאישור"}</div>
                        </div>
                      </div>
                      <div className="row">
                        <a className="btn grow" href={`#/approvals/${a.id}`}>{a.kind === "work" ? "לראות" : "לקרוא"}</a>
                        <button type="button" className="btn pri grow" disabled={!connected} onClick={() => approve(a)}>{a.kind === "split" ? "לפצל" : a.kind === "plan" ? "להתחיל" : "לאשר"}</button>
                      </div>
                    </div>
                  );
                })}
                {stuck.map((t) => (
                  <a key={`s${t.id}`} className="card wait" href={`#/tasks/${t.id}`}>
                    <div className="row">
                      <StatusRing status="blocked" />
                      <div className="grow">
                        <div className="ttl clamp2">{taskTitle(t)}</div>
                        <div className="muted clamp2">נתקעה: {taskReason(t)}</div>
                      </div>
                    </div>
                  </a>
                ))}

                {members.length > 0 && (
                  <>
                    <h2 className="h2">עובדים עכשיו</h2>
                    <div className="team-row">
                      {members.map((m) => (
                        <a key={m.role} href="#/team">
                          <AgentAvatar role={m.role} size="lg" live={m.working_on !== null} idle={m.working_on === null} />
                          {m.name}
                          <small>{m.status === "paused" ? "מושהה" : m.working_on ? `#${m.working_on.task_id}` : "פנוי"}</small>
                        </a>
                      ))}
                    </div>
                  </>
                )}

                {waiting === 0 && members.some((m) => m.working_on !== null && m.status === "active") && (
                  <a className="card play-card" href="#/play">
                    <AgentAvatar role="builder" size="md" live />
                    <span className="grow"><span className="ttl" style={{ display: "block" }}>הצוות עובד. הפסקה קטנה?</span><span className="muted">משחק קצר שעוצר לבד כשמשהו מחכה לך</span></span>
                    <Icon name="game" />
                  </a>
                )}

                {recent.length > 0 && (
                  <>
                    <div className="row between"><h2 className="h2">משימות</h2><a href="#/tasks" className="muted">הכול</a></div>
                    <div className="rows">
                      {recent.map((t) => {
                        const role = waitsForQuota(t) ? null : ROLE_OF_STATUS[t.status];
                        return (
                          <a key={t.id} href={`#/tasks/${t.id}`}>
                            <StatusRing status={t.status} />
                            <span className="ti">{taskTitle(t)}</span>
                            <span className="who">{role && <AgentAvatar role={role} size="xs" />}{waitsForQuota(t) ? "מחכה" : t.status === "merged" ? "מוזגה" : t.status === "received" ? "בתור" : t.status === "stopped" ? "עצורה" : role === "planner" ? "בתכנון" : "בעבודה"}</span>
                          </a>
                        );
                      })}
                    </div>
                  </>
                )}
                {rows.length === 0 && pending.length === 0 && <div className="card center"><div className="ttl">עוד אין משימות</div><div className="muted">כתוב למטה מה לעשות, והצוות יתחיל</div></div>}
              </>
            );
          }}
        </State>
      </div>
      <div className="compose">
        <form onSubmit={ask}>
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="מה לעשות?" aria-label="מה לעשות? כתוב בקשה או שאלה" enterKeyHint="send" />
          <button type="submit" className="iconbtn pri" aria-label="שלח" disabled={!connected || text.trim() === ""}><span style={{ display: "inline-flex", transform: "scaleX(-1)" }}><Icon name="send" size={18} width={2.2} /></span></button>
        </form>
      </div>
    </>
  );
}
