import { useApi } from "../hooks";
import { Icon, TopBar, type IconName } from "../ui";
import { useUndo } from "../undo";

const ITEMS: { href: string; icon: IconName; title: string; sub: string }[] = [
  { href: "#/approvals", icon: "approvals", title: "אישורים", sub: "כל מה שמחכה לאישור שלך" },
  { href: "#/chat", icon: "chat", title: "המתפעל", sub: "שיחה חופשית עם מנהל הצוות" },
  { href: "#/usage", icon: "gauge", title: "צריכה", sub: "כמה מהמנוי של Claude המערכת לוקחת, תקרה ותקציבים" },
  { href: "#/routines", icon: "repeat", title: "עבודה חוזרת", sub: "משימות שנפתחות לבד בזמן קבוע" },
  { href: "#/projects", icon: "projects", title: "פרויקטים", sub: "הפרויקטים שהצוות עובד עליהם" },
  { href: "#/insights", icon: "insights", title: "תובנות", sub: "הצעות לחסוך ולעבוד מהר יותר" },
  { href: "#/play", icon: "game", title: "הפסקה", sub: "משחק קצר בזמן שהצוות עובד. עוצר לבד כשמשהו מחכה לך" },
  { href: "#/settings", icon: "settings", title: "הגדרות", sub: "התראות, בדיקות, ריצה במקביל ומראה" },
];

/** Everything that is not one of the four main tabs. */
export function MoreScreen() {
  const approvals = useApi<{ id: number }[]>("/approvals");
  const { approvalHidden } = useUndo();
  const pending = (approvals.data ?? []).filter((a) => !approvalHidden(a.id)).length;
  return (
    <>
      <TopBar title="עוד" />
      <div className="body has-nav more">
        {ITEMS.map((i) => (
          <a key={i.href} className="card" href={i.href}>
            <span className="iconbtn" aria-hidden="true"><Icon name={i.icon} /></span>
            <span className="grow"><span className="ttl" style={{ display: "block" }}>{i.title}</span><span className="muted">{i.sub}</span></span>
            {i.href === "#/approvals" && pending > 0 && <span className="pill p-wait">{pending}</span>}
          </a>
        ))}
      </div>
    </>
  );
}
