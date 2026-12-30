import { useState } from "react";
import { useApi, useConnected } from "../hooks";
import { api } from "../lib/api";
import { clockTime, formatNumber, type QuotaWindow } from "../lib/format";
import { AgentAvatar, InnerBar, Sheet } from "../ui";
import { useUndo } from "../undo";
import { errorText, State } from "./common";

interface BudgetLine { scope: "agent" | "goal"; key: string; name: string; used: number; budget: number | null }
interface ClaudeUsage {
  windows: { five_hour: QuotaWindow | null; seven_day: QuotaWindow | null; blocked_until: string | null } | null;
  over_ceiling: { kind: string; percent: number; ceiling: number; resets_at: string } | null;
  week_by_agent: Record<string, number>;
  budgets: BudgetLine[];
  waiting: Record<string, number>;
}

const DAY = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];
function resetText(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return `מתאפס ב־${clockTime(iso)}`;
  return `מתאפס ביום ${DAY[d.getDay()]} ב־${clockTime(iso)}`;
}

function WindowCard({ title, w }: { title: string; w: QuotaWindow | null }) {
  if (!w) return <div className="card"><div className="ttl">{title}</div><div className="muted">עוד אין נתון. המנוי מדווח רק כשסוכן רץ.</div></div>;
  const over = w.ceiling !== undefined && w.percent >= w.ceiling;
  return (
    <div className="card">
      <div className="row between"><div className="ttl">{title}</div><div className="big-num" style={{ fontSize: 28 }}>{Math.round(w.percent)}%</div></div>
      <div className="bar" role="img" aria-label={`${Math.round(w.percent)} אחוז, התקרה ${w.ceiling ?? 100} אחוז`}>
        <span style={{ width: `${Math.min(100, w.percent)}%`, background: over ? "var(--wait)" : "var(--run)" }} />
        {w.ceiling !== undefined && w.ceiling < 100 && <em style={{ insetInlineStart: `${w.ceiling}%` }} />}
      </div>
      <div className="muted">{w.ceiling !== undefined && w.ceiling < 100 ? `התקרה של המערכת: ${w.ceiling}%. ` : ""}{resetText(w.resets_at)}.</div>
    </div>
  );
}

const ROLE_ORDER = ["builder", "planner", "tester", "red_team", "operator"];

/**
 * How much of the owner's Claude plan the system uses (M33/M34). The same plan serves their own Claude Code, so the
 * white line is the ceiling: above it the system waits and leaves room for them.
 */
export function ClaudeUsageScreen() {
  const usage = useApi<ClaudeUsage>("/usage/claude");
  const [editing, setEditing] = useState<BudgetLine | null>(null);
  return (
    <>
      <InnerBar fallback="/more" />
      <div className="body has-nav">
        <h1 className="h1s">צריכה</h1>
        <State q={usage}>
          {(u) => {
            const asOf = u.windows?.five_hour?.updated_at ?? u.windows?.seven_day?.updated_at;
            const week = ROLE_ORDER.map((r) => ({ role: r, tokens: u.week_by_agent[r] ?? 0, name: u.budgets.find((b) => b.scope === "agent" && b.key === r)?.name ?? r }));
            const most = Math.max(1, ...week.map((w) => w.tokens));
            const waiting = (u.waiting.ceiling ?? 0) + (u.waiting.budget ?? 0) + (u.waiting.quota ?? 0);
            return (
              <>
                <p className="muted">מהמנוי של Claude{asOf ? `, נכון ל־${clockTime(asOf)}` : ""}. זה אותו מנוי שאתה עובד איתו ב־Claude Code.</p>
                {u.over_ceiling && <div className="card wait"><div className="ttl">המערכת מחכה</div><div className="txt">המנוי ב־{Math.round(u.over_ceiling.percent)}%, מעל התקרה של {u.over_ceiling.ceiling}%. משימות חדשות יתחילו לבד ב־{clockTime(u.over_ceiling.resets_at)}.</div></div>}
                {!u.over_ceiling && waiting > 0 && <div className="soft">{waiting === 1 ? "משימה אחת מחכה" : `${waiting} משימות מחכות`} למנוי או לתקציב.</div>}
                <WindowCard title="5 השעות האחרונות" w={u.windows?.five_hour ?? null} />
                <WindowCard title="השבוע" w={u.windows?.seven_day ?? null} />

                <h2 className="h2">מי לקח השבוע</h2>
                <div className="card" style={{ gap: 12 }}>
                  {week.map((w) => (
                    <div key={w.role} className="row">
                      <AgentAvatar role={w.role} size="xs" />
                      <span style={{ width: 84 }}>{w.name}</span>
                      <div className="bar grow"><span style={{ width: `${(w.tokens / most) * 100}%` }} /></div>
                      <span className="muted" style={{ minWidth: 64, textAlign: "left" }}><bdi>{formatNumber(w.tokens)}</bdi></span>
                    </div>
                  ))}
                </div>

                <h2 className="h2">תקציב חודשי</h2>
                <p className="muted">לא חובה. כשסוכן או יעד מגיע ל־80% תקבל התראה, וב־100% העבודה שלו מחכה לחודש הבא.</p>
                <div className="rows">
                  {u.budgets.map((b) => (
                    <a key={`${b.scope}${b.key}`} href="#/usage" onClick={(e) => { e.preventDefault(); setEditing(b); }}>
                      {b.scope === "agent" ? <AgentAvatar role={b.key} size="xs" /> : <span className="ring" style={{ ["--c" as string]: "var(--wait)" }} aria-hidden="true" />}
                      <span className="ti">{b.name}</span>
                      <span className="who"><bdi>{formatNumber(b.used)}</bdi>{b.budget ? <> / <bdi>{formatNumber(b.budget)}</bdi></> : " · בלי תקציב"}</span>
                    </a>
                  ))}
                </div>
                {editing && <BudgetSheet line={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); usage.reload(); }} />}
              </>
            );
          }}
        </State>
      </div>
    </>
  );
}

function BudgetSheet({ line, onClose, onSaved }: { line: BudgetLine; onClose: () => void; onSaved: () => void }) {
  const connected = useConnected();
  const { notify } = useUndo();
  const [value, setValue] = useState(line.budget ? String(line.budget) : "");
  const [error, setError] = useState<string | null>(null);
  async function save(tokens: number | null) {
    setError(null);
    try {
      await api("/budgets", { method: "PUT", body: { scope: line.scope, key: line.key, tokens } });
      notify(tokens === null ? "התקציב הוסר" : "התקציב נשמר");
      onSaved();
    } catch (err) {
      setError(errorText(err));
    }
  }
  const n = Number(value.replace(/[,\s]/g, ""));
  return (
    <Sheet title={`תקציב חודשי: ${line.name}`} onClose={onClose}>
      <p className="muted">החודש: {formatNumber(line.used)} טוקנים.</p>
      <label className="label" htmlFor="budget-tokens">טוקנים לחודש</label>
      <input id="budget-tokens" className="field" inputMode="numeric" value={value} onChange={(e) => setValue(e.target.value)} placeholder="למשל 2000000" />
      {error && <div className="err">{error}</div>}
      <button type="button" className="btn pri big" disabled={!connected || !Number.isInteger(n) || n < 1000} onClick={() => save(n)}>לשמור</button>
      {line.budget !== null && <button type="button" className="btn" disabled={!connected} onClick={() => save(null)}>בלי תקציב</button>}
    </Sheet>
  );
}
