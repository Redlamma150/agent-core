import { useState, type FormEvent } from "react";
import { api, ApiError, claimPairing, tokenStore } from "../lib/api";
import { registerNativePush } from "../lib/native";
import { demoStore, isNative, normaliseServer, serverStore } from "../lib/server";
import { AgentAvatar } from "../ui";

/**
 * First screen. In the browser: the access token (or a link from the launcher). In the store app (M35): the core's
 * address and the 6-digit code the computer shows, or demo mode with sample data.
 */
export function LoginScreen({ onDone }: { onDone: () => void }) {
  const native = isNative();
  const [mode, setMode] = useState<"pair" | "token">(native ? "pair" : "token");
  const [server, setServer] = useState(serverStore.get()?.replace(/^https?:\/\//, "") ?? "");
  const [code, setCode] = useState("");
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (native) serverStore.set(server);
      const value = mode === "pair" ? await claimPairing(normaliseServer(server), code.trim()) : token.trim();
      await api("/usage", { token: value }); // any authenticated route proves the token is right
      tokenStore.set(value);
      demoStore.set(false);
      if (native) void registerNativePush().catch(() => undefined);
      onDone();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) setError(mode === "pair" ? "הקוד שגוי או שפג תוקפו. צור קוד חדש במחשב." : "הטוקן שגוי.");
      else setError(native ? "אין חיבור למחשב. בדוק ש־Tailscale פתוח בטלפון ושהכתובת נכונה." : "אין חיבור לליבה.");
    } finally {
      setBusy(false);
    }
  }

  function demo() {
    demoStore.set(true);
    onDone();
  }

  return (
    <main className="login">
      <div className="row" style={{ gap: 6 }} aria-hidden="true">
        {["operator", "planner", "builder", "tester"].map((r) => <AgentAvatar key={r} role={r} size="md" />)}
      </div>
      <h1 className="h1">מתחברים לצוות שלך</h1>
      <form onSubmit={submit}>
        {native && (
          <>
            <p className="muted">פתח את Tailscale בטלפון. במחשב, בהגדרות של האפליקציה, לחץ "לחבר טלפון" והעתק לכאן את הכתובת והקוד.</p>
            <label className="label" htmlFor="server">כתובת השרת</label>
            <input id="server" className="field" inputMode="url" autoComplete="off" autoCapitalize="off" dir="ltr" placeholder="100.84.12.7:8787" value={server} onChange={(e) => setServer(e.target.value)} required />
          </>
        )}
        {mode === "pair" ? (
          <>
            <label className="label" htmlFor="code">קוד חיבור</label>
            <input id="code" className="field" inputMode="numeric" autoComplete="one-time-code" dir="ltr" placeholder="482913" value={code} onChange={(e) => setCode(e.target.value)} required style={{ letterSpacing: ".3em", fontSize: 22 }} />
          </>
        ) : (
          <>
            <label className="label" htmlFor="token">טוקן גישה</label>
            <input id="token" className="field" type="password" autoComplete="off" dir="ltr" value={token} onChange={(e) => setToken(e.target.value)} required />
          </>
        )}
        {error && <p className="err" role="alert">{error}</p>}
        <button className="btn pri big" disabled={busy || (mode === "pair" ? code.trim().length < 6 : token.trim() === "")}>{busy ? "מתחבר…" : "להתחבר"}</button>
        {native && <button type="button" className="btn ghost" onClick={() => setMode(mode === "pair" ? "token" : "pair")}>{mode === "pair" ? "יש לי טוקן גישה" : "יש לי קוד חיבור"}</button>}
        <button type="button" className="btn ghost" onClick={demo}>לנסות במצב הדגמה</button>
        <p className="muted">{native ? "הקוד נשמר בטלפון בלבד. השרת לא נפתח לאינטרנט." : "הטוקן נשמר במכשיר הזה בלבד."}</p>
      </form>
    </main>
  );
}
