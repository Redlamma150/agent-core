import { useState } from "react";
import { useApi, useConnected } from "../hooks";
import { api } from "../lib/api";
import { formatNumber, relativeTime } from "../lib/format";
import { HERO_LOOKS, isHeroRole } from "../heroes";
import { AgentAvatar, Sheet, Toggle, TopBar } from "../ui";
import { coreMessage, errorText, State } from "./common";

type Role = "operator" | "planner" | "builder" | "tester" | "red_team";
export interface Member {
  role: Role;
  name: string;
  title: string;
  description: string;
  reports_to: Role | null;
  status: "active" | "paused" | "planned";
  model: string | null;
  default_model: string;
  configurable: boolean;
  working_on: { task_id: number; title: string | null } | null;
  tasks_7d: number;
  tokens_7d: number;
  last_active_at: string | null;
}

const MODELS = [
  { value: "haiku", label: "Haiku", sub: "חסכוני" },
  { value: "sonnet", label: "Sonnet", sub: "ברירת מחדל" },
  { value: "opus", label: "Opus", sub: "חזק, צורך יותר" },
] as const;

/** The member's state in one pill: working now, free, paused by the owner, or not built yet. */
function MemberPill({ m }: { m: Member }) {
  if (m.status === "planned") return <span className="pill p-queue">עוד לא בנוי</span>;
  if (m.status === "paused") return <span className="pill p-pause">מושהה</span>;
  if (m.working_on) return <span className="pill p-run">עובד עכשיו</span>;
  return <span className="pill p-done">פנוי</span>;
}

/** Children of a member in the org chart, in the order the core sent them. */
const reportsOf = (all: Member[], role: Role | null) => all.filter((m) => m.reports_to === role);

function MemberCard({ m, onOpen }: { m: Member; onOpen: () => void }) {
  return (
    <button type="button" className={`card member ${m.status === "planned" ? "soft" : ""}`} onClick={onOpen} aria-label={`${m.name}, ${m.title}. לפרטים ועריכה`}>
      <div className="row between">
        <div className="row">
          <AgentAvatar role={m.role} size="md" live={m.working_on !== null && m.status === "active"} idle={m.status === "paused"} />
          <div className="grow">
            <div className="ttl">{m.name}</div>
            <div className="muted">{m.title}</div>
          </div>
        </div>
        <MemberPill m={m} />
      </div>
      {m.working_on && (
        <a className="clamp2" href={`#/tasks/${m.working_on.task_id}`} onClick={(e) => e.stopPropagation()}>
          <span className="mono">#{m.working_on.task_id}</span> {m.working_on.title ?? ""}
        </a>
      )}
      {m.status !== "planned" && (
        <div className="muted" style={{ fontSize: 13 }}>
          השבוע: {formatNumber(m.tasks_7d)} משימות · {formatNumber(m.tokens_7d)} טוקנים
          {m.configurable && ` · ${MODELS.find((x) => x.value === (m.model ?? m.default_model))?.label ?? m.model}`}
          {m.last_active_at && ` · פעיל ${relativeTime(m.last_active_at)}`}
        </div>
      )}
    </button>
  );
}

/** One level of the org chart: the member's card, then everyone who reports to it, indented with a line. */
function Branch({ all, m, open, depth }: { all: Member[]; m: Member; open: (m: Member) => void; depth: number }) {
  const kids = reportsOf(all, m.role);
  return (
    <li>
      <MemberCard m={m} onOpen={() => open(m)} />
      {kids.length > 0 && depth < 6 && (
        <ul className="org">
          {kids.map((k) => <Branch key={k.role} all={all} m={k} open={open} depth={depth + 1} />)}
        </ul>
      )}
    </li>
  );
}

function EditMember({ m, all, onClose, onSaved }: { m: Member; all: Member[]; onClose: () => void; onSaved: () => void }) {
  const connected = useConnected();
  const [name, setName] = useState(m.name);
  const [title, setTitle] = useState(m.title);
  const [reportsTo, setReportsTo] = useState<Role | "">(m.reports_to ?? "");
  const [model, setModel] = useState(m.model ?? m.default_model);
  const [paused, setPaused] = useState(m.status === "paused");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    setError(null);
    const body: Record<string, unknown> = {};
    if (name.trim() !== m.name) body.name = name.trim();
    if (title.trim() !== m.title) body.title = title.trim();
    if ((reportsTo || null) !== m.reports_to) body.reports_to = reportsTo || null;
    if (m.configurable && model !== (m.model ?? m.default_model)) body.model = model;
    if (m.configurable && paused !== (m.status === "paused")) body.status = paused ? "paused" : "active";
    if (Object.keys(body).length === 0) return onClose();
    try {
      await api(`/team/${m.role}`, { method: "PATCH", body });
      onSaved();
      onClose();
    } catch (err) {
      setError(coreMessage(err) ?? errorText(err));
      setSaving(false);
    }
  }

  return (
    <Sheet title={m.name} onClose={onClose}>
      {isHeroRole(m.role) && (
        <div className="hero-intro">
          <AgentAvatar role={m.role} size="xl" live={m.working_on !== null && m.status === "active"} />
          <div><div className="ttl">{HERO_LOOKS[m.role].title}</div><div className="muted">{HERO_LOOKS[m.role].power}</div></div>
        </div>
      )}
      <p className="txt muted">{m.description}</p>
      <label className="label" htmlFor="tm-name">שם</label>
      <input id="tm-name" className="field" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
      <label className="label" htmlFor="tm-title">תפקיד</label>
      <input id="tm-title" className="field" value={title} maxLength={60} onChange={(e) => setTitle(e.target.value)} />
      <label className="label" htmlFor="tm-boss">מדווח ל</label>
      <select id="tm-boss" className="field" value={reportsTo} onChange={(e) => setReportsTo(e.target.value as Role | "")}>
        <option value="">אף אחד (בראש הצוות)</option>
        {all.filter((x) => x.role !== m.role).map((x) => <option key={x.role} value={x.role}>{x.name}, {x.title}</option>)}
      </select>
      {m.configurable ? (
        <>
          <span className="label">מודל</span>
          <div className="row wrap" role="radiogroup" aria-label="מודל">
            {MODELS.map((x) => (
              <button key={x.value} type="button" className="chip" role="radio" aria-checked={model === x.value} aria-pressed={model === x.value} onClick={() => setModel(x.value)}>
                {x.label} <span className="muted" style={{ fontSize: 12 }}>{x.sub}</span>
              </button>
            ))}
          </div>
          <span className="muted" style={{ fontSize: 13 }}>כשהסוכן נתקע הוא עדיין עובר למודל החזק, כמו היום.</span>
          <Toggle label="השהה את הסוכן" sub="הסוכן לא יקבל עבודה עד שתחזיר אותו" checked={paused} onChange={() => setPaused((p) => !p)} />
          {paused && <span className="muted" style={{ fontSize: 13 }}>משימה שמגיעה לסוכן מושהה נעצרת כחסומה, וממשיכים אותה אחרי שמחזירים אותו לעבודה.</span>}
        </>
      ) : (
        <span className="muted" style={{ fontSize: 13 }}>{m.status === "planned" ? "הסוכן הזה עוד לא בנוי. אפשר כבר לקבוע את המקום שלו בצוות." : "השהיה ובחירת מודל יגיעו לסוכן הזה בשלב הבא."}</span>
      )}
      {error && <span className="err" role="alert">{error}</span>}
      <div className="row">
        <button type="button" className="btn pri grow" disabled={!connected || saving || !name.trim()} onClick={() => void save()}>{saving ? "שומר…" : "שמור"}</button>
        <button type="button" className="btn ghost" onClick={onClose}>ביטול</button>
      </div>
    </Sheet>
  );
}

/** The org chart: who is on the team, who reports to whom, and who is working right now (Paperclip-style). */
export function TeamScreen() {
  const team = useApi<Member[]>("/team");
  const [open, setOpen] = useState<Member | null>(null);
  return (
    <>
      <TopBar title="הצוות" />
      <div className="body has-nav">
        <p className="muted">מי עובד אצלך, למי כל סוכן מדווח ומה הוא עושה עכשיו. לחיצה על סוכן פותחת עריכה.</p>
        <State q={team} skeletons={3}>
          {(all) => {
            const working = all.filter((m) => m.working_on).length;
            const roots = all.filter((m) => m.reports_to === null || !all.some((x) => x.role === m.reports_to));
            return (
              <>
                <div className="card">
                  <dl>
                    <dt>בצוות</dt><dd>{all.filter((m) => m.status !== "planned").length} סוכנים</dd>
                    <dt>עובדים עכשיו</dt><dd>{working}</dd>
                    <dt>טוקנים השבוע</dt><dd>{formatNumber(all.reduce((s, m) => s + m.tokens_7d, 0))}</dd>
                  </dl>
                </div>
                <ul className="org root">
                  {roots.map((m) => <Branch key={m.role} all={all} m={m} open={setOpen} depth={0} />)}
                </ul>
                {open && <EditMember m={open} all={all} onClose={() => setOpen(null)} onSaved={team.reload} />}
              </>
            );
          }}
        </State>
      </div>
    </>
  );
}
