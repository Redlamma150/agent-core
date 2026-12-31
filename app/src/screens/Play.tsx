/**
 * M36: "הפסקה" — a short original platformer for the minutes when the team is working and nothing
 * waits for the owner. It watches the core the whole time: when something new waits for the owner,
 * the game pauses and says so.
 */
import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type MutableRefObject, type PointerEvent as ReactPointerEvent } from "react";
import { cameraX, draw, type Effect } from "../game/draw";
import { NO_INPUT, bugsLeft, makeLevel, step, type Input, type World } from "../game/engine";
import { HERO_LOOKS, HERO_ROLES, heroDataUrl, type HeroFrame, type HeroRole } from "../heroes";
import { useApi } from "../hooks";
import { formatNumber } from "../lib/format";
import { AgentAvatar, Icon } from "../ui";
import { useUndo } from "../undo";
import type { Member } from "./Team";

const BEST_KEY = "agentcore.play.best";
const HERO_KEY = "agentcore.play.hero";
const FRAMES: HeroFrame[] = ["idle", "walkA", "walkB", "jump", "attack"];

type Phase = "pick" | "play" | "paused" | "over";

const readBest = () => Number(localStorage.getItem(BEST_KEY) ?? 0) || 0;
const readHero = (): HeroRole => {
  const h = localStorage.getItem(HERO_KEY);
  return (HERO_ROLES as string[]).includes(h ?? "") ? (h as HeroRole) : "builder";
};

/** Keys: arrows or WASD to move and climb, space to jump, X / J / Ctrl to swing, Escape or P to pause. */
const KEYS: Record<string, keyof Input> = {
  ArrowLeft: "left", KeyA: "left", ArrowRight: "right", KeyD: "right", ArrowUp: "up", KeyW: "up", ArrowDown: "down", KeyS: "down",
  Space: "jump", KeyK: "jump", KeyX: "attack", KeyJ: "attack", ControlLeft: "attack", ControlRight: "attack",
};

export function PlayScreen() {
  const [phase, setPhase] = useState<Phase>("pick");
  const [role, setRole] = useState<HeroRole>(readHero);
  const [best, setBest] = useState(readBest);
  const [hud, setHud] = useState({ score: 0, level: 1, lives: 3, bugs: 0 });
  const [notice, setNotice] = useState<{ text: string; href: string; action: string } | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const world = useRef<World | null>(null);
  const input = useRef<Input>({ ...NO_INPUT });
  const effects = useRef<Effect[]>([]);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;

  // What the team is doing, from the core, for the bar at the top and the "something waits" notice.
  const approvals = useApi<{ id: number }[]>("/approvals");
  const team = useApi<Member[]>("/team");
  const { approvalHidden } = useUndo();
  const pending = (approvals.data ?? []).filter((a) => !approvalHidden(a.id)).length;
  const working = (team.data ?? []).filter((m) => m.working_on !== null && m.status === "active");
  const seen = useRef<{ pending: number; working: number } | null>(null);
  useEffect(() => {
    if (approvals.data === null || team.data === null) return;
    const prev = seen.current;
    seen.current = { pending, working: working.length };
    if (!prev) return;
    if (pending > prev.pending) {
      setNotice({ text: pending === 1 ? "משהו חדש מחכה לאישור שלך" : `${pending} דברים מחכים לאישור שלך`, href: "#/approvals", action: "לאישורים" });
      if (phaseRef.current === "play") setPhase("paused");
    } else if (working.length === 0 && prev.working > 0) {
      setNotice({ text: "הצוות סיים לעבוד כרגע", href: "#/home", action: "לבית" });
    }
  }, [pending, working.length, approvals.data, team.data]);

  const start = useCallback(() => {
    world.current = makeLevel(1);
    effects.current = [];
    input.current = { ...NO_INPUT };
    localStorage.setItem(HERO_KEY, role);
    setNotice(null);
    setPhase("play");
  }, [role]);

  // The game loop: runs only while playing; the canvas keeps the last frame when paused.
  useEffect(() => {
    if (phase !== "play" && phase !== "paused") return;
    const el = canvas.current;
    if (!el) return;
    const ctx = el.getContext("2d");
    if (!ctx) return;
    const frames: Partial<Record<HeroFrame, HTMLImageElement>> = {};
    for (const f of FRAMES) {
      const img = new Image();
      img.src = heroDataUrl(role, f);
      frames[f] = img;
    }
    let raf = 0;
    let last = performance.now();
    let cam = 0;
    const fit = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const r = el.getBoundingClientRect();
      el.width = Math.round(r.width * dpr);
      el.height = Math.round(r.height * dpr);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    const frame = (now: number) => {
      const w = world.current;
      if (!w) return;
      const dt = Math.min((now - last) / 1000, 1 / 30);
      last = now;
      if (phaseRef.current === "play") {
        const alive = new Map(w.bugs.filter((b) => !b.dead).map((b) => [b.id, b]));
        const level = w.level;
        const coinsBefore = w.coins.filter((c) => c.taken).length;
        step(w, input.current, dt);
        if (w.level === level) {
          for (const b of w.bugs) if (b.dead && alive.has(b.id)) effects.current.push({ x: b.x + b.w / 2, y: b.y - 4, text: `+${10 * w.level * (b.big ? 3 : 1)}`, color: "#F5C451", born: w.time });
          if (w.coins.filter((c) => c.taken).length > coinsBefore) effects.current.push({ x: w.player.x + w.player.w / 2, y: w.player.y - 6, text: "+5", color: "#7BE08F", born: w.time });
        } else {
          effects.current = [{ x: w.player.x + 40, y: w.player.y - 20, text: `מפה ${w.level}`, color: "#C08CFF", born: w.time }];
        }
        effects.current = effects.current.filter((e) => w.time - e.born < 1);
        w.events = [];
        setHud((h) => (h.score === w.score && h.level === w.level && h.lives === w.lives && h.bugs === bugsLeft(w) ? h : { score: w.score, level: w.level, lives: w.lives, bugs: bugsLeft(w) }));
        if (w.phase === "over") {
          setBest((b) => {
            const nb = Math.max(b, w.score);
            localStorage.setItem(BEST_KEY, String(nb));
            return nb;
          });
          setPhase("over");
        }
      }
      const scale = el.height / w.height;
      const viewW = el.width / scale;
      cam = cameraX(w, viewW, cam || Math.max(0, w.player.x - viewW / 3));
      draw(ctx, w, { scale, camX: cam, width: el.width, height: el.height, time: w.time }, frames, effects.current);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [phase, role]);

  // Keyboard, and pausing when the app goes to the background.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if ((e.code === "Escape" || e.code === "KeyP") && (phaseRef.current === "play" || phaseRef.current === "paused")) {
        setPhase((p) => (p === "play" ? "paused" : "play"));
        return;
      }
      const k = KEYS[e.code];
      if (!k || phaseRef.current !== "play") return;
      e.preventDefault();
      input.current = { ...input.current, [k]: true };
    };
    const up = (e: KeyboardEvent) => {
      const k = KEYS[e.code];
      if (k) input.current = { ...input.current, [k]: false };
    };
    const hidden = () => document.hidden && phaseRef.current === "play" && setPhase("paused");
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, []);

  const close = () => {
    if (window.history.length > 1) window.history.back();
    else window.location.hash = "#/home";
  };

  return (
    <div className="game" role="region" aria-label="הפסקה: משחק">
      <header className="game-top">
        <button type="button" className="iconbtn" onClick={close} aria-label="לסגור את המשחק"><Icon name="close" /></button>
        {phase === "pick" ? (
          <b className="game-title">הפסקה קטנה</b>
        ) : (
          <div className="game-hud" aria-live="off">
            <span className="hud-chip" aria-label={`מפה ${hud.level}`}>מפה {hud.level}</span>
            <span className="hud-chip hearts" aria-label={`${hud.lives} לבבות`}>{Array.from({ length: Math.max(0, hud.lives) }, (_, i) => <Heart key={i} />)}</span>
            <span className="hud-chip" aria-label={`${hud.bugs} באגים נשארו`}><BugIcon /> {hud.bugs}</span>
            <span className="hud-chip score" aria-label={`ניקוד ${hud.score}`}>{formatNumber(hud.score)}</span>
          </div>
        )}
        {(phase === "play" || phase === "paused") && (
          <button type="button" className="iconbtn" onClick={() => setPhase(phase === "play" ? "paused" : "play")} aria-label={phase === "play" ? "השהיה" : "להמשיך"}>
            {phase === "play" ? <PauseIcon /> : <Icon name="play" />}
          </button>
        )}
      </header>

      <a className={`game-team ${pending > 0 ? "wait" : ""}`} href={pending > 0 ? "#/approvals" : "#/home"}>
        {working.slice(0, 4).map((m) => <AgentAvatar key={m.role} role={m.role} size="xs" live />)}
        <span>
          {pending > 0 ? (pending === 1 ? "משהו אחד מחכה לך" : `${pending} מחכים לך`) : working.length > 0 ? `${working.length === 1 ? "סוכן אחד עובד" : `${working.length} סוכנים עובדים`} בשבילך` : "אף אחד לא עובד כרגע"}
        </span>
      </a>

      {phase === "pick" ? (
        <div className="game-pick">
          <p className="muted">בזמן שהצוות עובד, תעזרו להם לנקות באגים. בוחרים גיבור:</p>
          <div className="hero-grid" role="radiogroup" aria-label="בחירת גיבור">
            {HERO_ROLES.map((r) => (
              <button key={r} type="button" role="radio" aria-checked={role === r} className={`hero-pick ${role === r ? "on" : ""}`} onClick={() => setRole(r)}>
                <AgentAvatar role={r} size="lg" live={role === r} />
                <b>{HERO_LOOKS[r].title}</b>
                <small>{HERO_LOOKS[r].power}</small>
              </button>
            ))}
          </div>
          <ul className="game-how">
            <li>חיצים או מקשי המגע כדי לזוז ולטפס בסולמות.</li>
            <li>קפיצה ברווח, מכה ב־X. למטה וקפיצה יורדים מתחת לפלטפורמה.</li>
            <li>מנקים את כל הבאגים, והשער לסוף המפה נפתח.</li>
          </ul>
          {best > 0 && <p className="muted">השיא שלך: {formatNumber(best)}</p>}
          <button type="button" className="btn pri big" onClick={start}>לשחק</button>
        </div>
      ) : (
        <div className="game-stage">
          <canvas ref={canvas} className="game-canvas" aria-label="המשחק" />
          {phase === "paused" && (
            <div className="game-overlay">
              <b className="h2">מושהה</b>
              {notice && <a className="btn big" href={notice.href}>{notice.action}</a>}
              <button type="button" className="btn pri big" onClick={() => { setNotice(null); setPhase("play"); }}>להמשיך לשחק</button>
            </div>
          )}
          {phase === "over" && (
            <div className="game-overlay">
              <b className="h2">נגמרו הלבבות</b>
              <p className="game-score">{formatNumber(hud.score)}</p>
              <p className="muted">{hud.score >= best && hud.score > 0 ? "שיא חדש!" : `השיא שלך: ${formatNumber(best)}`}</p>
              <button type="button" className="btn pri big" onClick={start}>עוד סיבוב</button>
              <button type="button" className="btn big" onClick={() => setPhase("pick")}>להחליף גיבור</button>
            </div>
          )}
          {notice && phase === "play" && (
            <div className="game-toast" role="status">
              <span>{notice.text}</span>
              <a className="btn sm" href={notice.href}>{notice.action}</a>
              <button type="button" className="btn sm ghost" onClick={() => setNotice(null)} aria-label="לסגור את ההודעה"><Icon name="close" size={18} /></button>
            </div>
          )}
          {notice && phase === "paused" && <div className="game-toast top" role="status"><span>{notice.text}</span></div>}
          {(phase === "play" || phase === "paused") && <TouchPad input={input} />}
        </div>
      )}
    </div>
  );
}

/** On-screen buttons for phones: a pad on the left, jump and swing on the right. */
function TouchPad({ input }: { input: MutableRefObject<Input> }) {
  const hold = (k: keyof Input) => ({
    onPointerDown: (e: ReactPointerEvent<HTMLButtonElement>) => {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      input.current = { ...input.current, [k]: true };
    },
    onPointerUp: () => (input.current = { ...input.current, [k]: false }),
    onPointerCancel: () => (input.current = { ...input.current, [k]: false }),
    onLostPointerCapture: () => (input.current = { ...input.current, [k]: false }),
    onContextMenu: (e: ReactMouseEvent) => e.preventDefault(),
  });
  return (
    <div className="pad" dir="ltr">
      <div className="pad-move">
        <button type="button" className="pk up" aria-label="למעלה בסולם" {...hold("up")}>▲</button>
        <button type="button" className="pk left" aria-label="שמאלה" {...hold("left")}>◀</button>
        <button type="button" className="pk right" aria-label="ימינה" {...hold("right")}>▶</button>
        <button type="button" className="pk down" aria-label="למטה בסולם" {...hold("down")}>▼</button>
      </div>
      <div className="pad-act">
        <button type="button" className="pk hit" aria-label="מכה" {...hold("attack")}>מכה</button>
        <button type="button" className="pk jump" aria-label="קפיצה" {...hold("jump")}>קפיצה</button>
      </div>
    </div>
  );
}

const Heart = () => (
  <svg width="16" height="15" viewBox="0 0 16 15" aria-hidden="true"><path d="M8 14 1.6 7.6a3.9 3.9 0 0 1 5.6-5.5L8 3l.8-.9a3.9 3.9 0 0 1 5.6 5.5z" fill="#E8458F" stroke="#1B1320" strokeWidth="1.4" /></svg>
);
const BugIcon = () => (
  <svg width="16" height="14" viewBox="0 0 16 14" aria-hidden="true"><ellipse cx="7" cy="8" rx="6" ry="4.6" fill="#E2413B" stroke="#1B1320" strokeWidth="1.4" /><circle cx="13" cy="7" r="2.6" fill="#2B1F33" stroke="#1B1320" strokeWidth="1.2" /></svg>
);
const PauseIcon = () => (
  <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><rect x="5" y="4" width="3.4" height="12" rx="1.2" fill="currentColor" /><rect x="11.6" y="4" width="3.4" height="12" rx="1.2" fill="currentColor" /></svg>
);
