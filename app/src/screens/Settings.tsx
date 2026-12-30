import { useEffect, useState } from "react";
import { disablePush, enablePush, pushEnabled, pushSupported } from "../lib/push";
import { useApi } from "../hooks";
import { api } from "../lib/api";
import { themeStore } from "../lib/theme";
import { registerNativePush } from "../lib/native";
import { demoStore, isNative } from "../lib/server";
import { clockTime } from "../lib/format";
import { errorText } from "./common";
import { InnerBar, Segmented, Toggle } from "../ui";

interface CoreSettings {
  auto_stash: boolean;
  auto_resume: boolean;
  review_tester: boolean;
  review_red_team: "auto" | "always" | "off";
  run_parallel: number;
  wake_on_comment: boolean;
  ceiling_five_hour: number;
  ceiling_seven_day: number;
}
import { useUndo } from "../undo";

/** Gemini is off and hidden by default, and stays out of every other screen. It has no switch here until the core supports it. */
export function SettingsScreen({ onLogout }: { onLogout: () => void }) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const { notify } = useUndo();
  const core = useApi<CoreSettings>("/settings");
  const [theme, setTheme] = useState(themeStore.get());
  const put = (body: Partial<CoreSettings>) => api("/settings", { method: "PUT", body }).then(core.reload, () => notify("לא הצלחתי לעדכן את ההגדרה."));
  const c = core.data;

  useEffect(() => {
    void pushEnabled().then(setEnabled, () => setEnabled(false));
  }, []);

  async function toggle() {
    try {
      if (enabled) await disablePush();
      else await enablePush();
      setEnabled(await pushEnabled());
    } catch (err) {
      notify((err as Error).message === "denied" ? "ההרשאה להתראות נדחתה. אפשר לשנות אותה בהגדרות המכשיר." : "לא הצלחתי לעדכן את ההתראות.");
    }
  }

  return (
    <>
      <InnerBar fallback="/more" />
      <div className="body">
        <h1 className="h1s">הגדרות</h1>

        <h2 className="h2">ספקי AI</h2>
        <div className="card" style={{ gap: 12 }}>
          <div className="row between"><div><div className="ttl">Claude</div><div className="muted">מחובר דרך המנוי במחשב</div></div><span className="pill p-done">מחובר</span></div>
          <div className="row between"><div><div className="ttl">GPT</div><div className="muted">לחוות דעת שנייה על קוד</div></div><span className="soon-tag">בקרוב</span></div>
        </div>

        <h2 className="h2">התראות ואוטומציה</h2>
        <div className="card" style={{ gap: 14 }}>
          {isNative()
            ? <div className="row between"><div className="toggle-text"><b>התראות בטלפון</b><span className="muted">בקשת אישור חדשה, משימה שנתקעה, נעצרה או מוזגה</span></div><button type="button" className="btn sm" onClick={() => void registerNativePush().then((r) => notify(r === "granted" ? "ההתראות פעילות" : "ההרשאה להתראות נדחתה. אפשר לשנות אותה בהגדרות הטלפון."), () => notify("לא הצלחתי להפעיל התראות."))}>להפעיל</button></div>
            : pushSupported()
            ? <Toggle label="התראות במכשיר הזה" sub="בקשת אישור חדשה, משימה שנתקעה, נעצרה או מוזגה" checked={enabled === true} onChange={enabled === null ? undefined : toggle} />
            : <div className="muted">המכשיר לא תומך בהתראות. באייפון צריך קודם להוסיף את האפליקציה למסך הבית.</div>}
          <Toggle label="סיכום יומי" sub="הודעה אחת בסוף היום" checked={false} soon />
          <Toggle
            label="המשך אוטומטי אחרי מכסה"
            sub="כשמכסת המנוי נגמרת, המשימה מחכה וממשיכה לבד. כבוי: היא נחסמת ואתה ממשיך אותה"
            checked={core.data?.auto_resume !== false}
            onChange={c ? () => put({ auto_resume: c.auto_resume === false }) : undefined}
          />
          <Toggle
            label="שמור שינויים בצד לפני מיזוג"
            sub="שינויים שלא נשמרו בפרויקט לא יעצרו מיזוג. הם חוזרים אחריו"
            checked={core.data?.auto_stash === true}
            onChange={c ? () => put({ auto_stash: !c.auto_stash }) : undefined}
          />
          <Toggle label="עצור משימה שתקועה 45 דקות" sub="כבר פעיל תמיד. ניתן להגדרה בקובץ ההגדרות של הליבה" checked={true} soon />
        </div>

        <h2 className="h2">מראה</h2>
        <div className="card">
          <Segmented label="מראה" value={theme} onChange={(t) => { themeStore.set(t); setTheme(t); }} options={[{ value: "dark", label: "כהה" }, { value: "light", label: "בהיר" }]} />
          <span className="muted">נשמר במכשיר הזה.</span>
        </div>

        <h2 className="h2">בדיקה לפני שזה מגיע אליך</h2>
        <div className="card" style={{ gap: 14 }}>
          <Toggle label="הבודק בודק כל עבודה" sub="מריץ בדיקות וקורא את השינוי. בעיה שחייבת תיקון חוזרת לבונה לפני שאתה רואה" checked={c?.review_tester !== false} onChange={c ? () => put({ review_tester: !c.review_tester }) : undefined} />
          <span className="label">צוות אדום</span>
          <Segmented label="מתי הצוות האדום רץ" value={c?.review_red_team ?? "auto"} onChange={(v) => put({ review_red_team: v })} options={[{ value: "auto", label: "רק ברגיש" }, { value: "always", label: "תמיד" }, { value: "off", label: "אף פעם" }]} />
        </div>

        <h2 className="h2">איך הצוות עובד</h2>
        <div className="card" style={{ gap: 14 }}>
          <span className="label">כמה משימות במקביל</span>
          <Segmented label="כמה משימות במקביל" value={String(c?.run_parallel ?? 1) as "1" | "2" | "3"} onChange={(v) => put({ run_parallel: Number(v) })} options={[{ value: "1", label: "אחת" }, { value: "2", label: "שתיים" }, { value: "3", label: "שלוש" }]} />
          <span className="muted">משימות של אותו פרויקט תמיד רצות אחת אחרי השנייה.</span>
          <Toggle label="הודעה מעירה משימה" sub="כשאתה כותב בשיחה של משימה תקועה או עצורה, היא ממשיכה וקוראת את ההודעה" checked={c?.wake_on_comment !== false} onChange={c ? () => put({ wake_on_comment: !c.wake_on_comment }) : undefined} />
        </div>

        <h2 className="h2">תקרה על המנוי של Claude</h2>
        <div className="card" style={{ gap: 14 }}>
          <span className="muted">מעל התקרה המערכת לא מתחילה עבודה חדשה, כדי שיישאר לך מקום לעבוד בעצמך ב־Claude Code.</span>
          <span className="label">5 השעות האחרונות</span>
          <Segmented label="תקרה על 5 השעות" value={String(c?.ceiling_five_hour ?? 70) as string} onChange={(v) => put({ ceiling_five_hour: Number(v) })} options={["50", "70", "85", "100"].map((v) => ({ value: v, label: v === "100" ? "בלי" : `${v}%` }))} />
          <span className="label">השבוע</span>
          <Segmented label="תקרה על השבוע" value={String(c?.ceiling_seven_day ?? 85) as string} onChange={(v) => put({ ceiling_seven_day: Number(v) })} options={["70", "85", "95", "100"].map((v) => ({ value: v, label: v === "100" ? "בלי" : `${v}%` }))} />
          <a className="btn" href="#/usage">לראות צריכה ותקציבים</a>
        </div>

        {!isNative() && <PairPhone />}

        <button type="button" className="btn dan" onClick={onLogout}>{demoStore.on() ? "לצאת ממצב הדגמה" : "התנתק ומחק טוקן מהמכשיר"}</button>
      </div>
    </>
  );
}

/** M35: from the computer, a 6-digit code (10 minutes) and the address for the store app on the phone. */
function PairPhone() {
  const [pair, setPair] = useState<{ code: string; expires_at: string; addresses: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function start() {
    setError(null);
    try {
      setPair(await api("/pair/start", { method: "POST" }));
    } catch (err) {
      setError(errorText(err));
    }
  }
  return (
    <>
      <h2 className="h2">לחבר טלפון</h2>
      <div className="card" style={{ gap: 12 }}>
        <span className="muted">לאפליקציה מהחנות. עובד רק מהמחשב עצמו. בטלפון צריך את Tailscale פתוח.</span>
        {pair ? (
          <>
            <div className="label">כתובת השרת</div>
            {pair.addresses.length > 0 ? pair.addresses.map((a) => <div key={a} className="mono" style={{ fontSize: 18 }}>{a}</div>) : <div className="muted">הליבה לא מאזינה לכתובת Tailscale. הוסף אותה ל־API_BIND_HOSTS.</div>}
            <div className="label">קוד חיבור</div>
            <div className="big-num ltr" style={{ letterSpacing: ".25em" }}>{pair.code}</div>
            <span className="muted">בתוקף עד {clockTime(pair.expires_at)}, לשימוש אחד.</span>
          </>
        ) : <button type="button" className="btn pri" onClick={start}>ליצור קוד חיבור</button>}
        {error && <div className="err">{error}</div>}
      </div>
    </>
  );
}
