import { useEffect, useState } from "react";
import { ConnectedContext, LiveContext, useApi, useRoute } from "./hooks";
import { api, consumeTokenFromHash, setUnauthorizedHandler, streamEvents, tokenStore } from "./lib/api";
import { ApprovalDetailScreen, ApprovalsScreen } from "./screens/Approvals";
import { ChatScreen } from "./screens/Chat";
import { ClaudeUsageScreen } from "./screens/ClaudeUsage";
import { HomeScreen } from "./screens/Home";
import { MoreScreen } from "./screens/More";
import { PlayScreen } from "./screens/Play";
import { RoutinesScreen } from "./screens/Routines";
import { GoalScreen, GoalsScreen } from "./screens/Goals";
import { InsightsScreen } from "./screens/Insights";
import { LoginScreen } from "./screens/Login";
import { NewTaskScreen } from "./screens/NewTask";
import { ProjectsScreen } from "./screens/Projects";
import { SettingsScreen } from "./screens/Settings";
import { TaskScreen } from "./screens/Task";
import { TeamScreen } from "./screens/Team";
import { ListScreen, TasksScreen } from "./screens/Tasks";
import { Icon, type IconName } from "./ui";
import { applyTheme } from "./lib/theme";
import { demoStore, isNative } from "./lib/server";
import { registerNativePush } from "./lib/native";
import { UndoProvider, useUndo } from "./undo";

/** M34: four tabs and "עוד", Paperclip-style. Approvals live on the home screen and in "עוד". */
const TABS: { path: string; label: string; icon: IconName }[] = [
  { path: "/home", label: "בית", icon: "home" },
  { path: "/tasks", label: "משימות", icon: "tasks" },
  { path: "/team", label: "צוות", icon: "team" },
  { path: "/goals", label: "יעדים", icon: "goal" },
  { path: "/more", label: "עוד", icon: "more" },
];

/** Screens that show the bottom bar. Every other screen is an inner one: back button on top, no bar. */
const MAIN = new Set([...TABS.map((t) => t.path), "/", "/approvals", "/chat", "/projects", "/insights", "/usage", "/routines"]);
/** The tab a screen belongs to, so the bar shows where you are. */
const TAB_OF: Record<string, string> = { "/": "/home", "/approvals": "/more", "/chat": "/more", "/projects": "/more", "/insights": "/more", "/usage": "/more", "/routines": "/more" };

const pathOf = (route: string) => route.split("?")[0] ?? route;

export function App() {
  useEffect(applyTheme, []);
  const [authed, setAuthed] = useState(() => {
    consumeTokenFromHash();
    return tokenStore.get() !== null || demoStore.on();
  });
  // The store app asks the phone for notifications again on each start, so a new token reaches the core.
  useEffect(() => {
    if (isNative() && tokenStore.get() && !demoStore.on()) void registerNativePush().catch(() => undefined);
  }, []);
  useEffect(() => setUnauthorizedHandler(() => {
    tokenStore.clear();
    setAuthed(false);
  }), []);

  if (!authed) return <LoginScreen onDone={() => setAuthed(true)} />;
  return <Shell onLogout={() => { tokenStore.clear(); demoStore.set(false); setAuthed(false); }} />;
}

function Shell({ onLogout }: { onLogout: () => void }) {
  const route = useRoute();
  const [live, setLive] = useState(0);
  const [connected, setConnected] = useState(true);

  useEffect(() => {
    const abort = new AbortController();
    void streamEvents(() => setLive((n) => n + 1), abort.signal, setConnected);
    return () => abort.abort();
  }, []);

  const main = MAIN.has(pathOf(route));
  return (
    <LiveContext.Provider value={live}>
      <ConnectedContext.Provider value={connected}>
      <UndoProvider low={!main} onSettled={() => setLive((n) => n + 1)}>
        {demoStore.on() && <div className="banner" role="status">מצב הדגמה: נתונים לדוגמה, שום דבר לא נשמר. להתחבר באמת: עוד, הגדרות, התנתק.</div>}
        {!connected && <div className="banner" role="status">אין חיבור לליבה. מנסה להתחבר מחדש…</div>}
        <div className="screen">{screen(route, onLogout)}</div>
        {main && <BottomNav route={TAB_OF[pathOf(route)] ?? pathOf(route)} />}
      </UndoProvider>
      </ConnectedContext.Provider>
    </LiveContext.Provider>
  );
}

function BottomNav({ route }: { route: string }) {
  const approvals = useApi<{ id: number }[]>("/approvals");
  const { approvalHidden } = useUndo();
  const pending = (approvals.data ?? []).filter((a) => !approvalHidden(a.id)).length;
  return (
    <nav className="nav" aria-label="ניווט ראשי">
      {TABS.map((t) => (
        <a key={t.path} href={`#${t.path}`} aria-current={route === t.path ? "page" : undefined}>
          {t.path === "/home" && pending > 0 && <span className="badge" aria-label={`${pending} מחכים לך`}>{pending}</span>}
          <Icon name={t.icon} size={22} />
          {t.label}
        </a>
      ))}
    </nav>
  );
}

function screen(route: string, onLogout: () => void) {
  const path = pathOf(route);
  const query = new URLSearchParams(route.split("?")[1] ?? "");
  if (path === "/new") {
    const project = Number(query.get("project"));
    const goal = Number(query.get("goal"));
    return <NewTaskScreen projectId={project > 0 ? project : undefined} goalId={goal > 0 ? goal : undefined} />;
  }
  if (path === "/list/archived") return <ListScreen view="archived" />;
  if (path === "/list/trash") return <ListScreen view="trash" />;
  const task = /^\/tasks\/(\d+)$/.exec(path);
  if (task?.[1]) return <TaskScreen id={Number(task[1])} />;
  const approval = /^\/approvals\/(\d+)$/.exec(path);
  if (approval?.[1]) return <ApprovalDetailScreen id={Number(approval[1])} />;
  if (path === "/approvals") return <ApprovalsScreen />;
  if (path === "/projects") return <ProjectsScreen />;
  const goal = /^\/goals\/(\d+)$/.exec(path);
  if (goal?.[1]) return <GoalScreen id={Number(goal[1])} />;
  if (path === "/goals") return <GoalsScreen />;
  if (path === "/team") return <TeamScreen />;
  if (path === "/insights") return <InsightsScreen />;
  if (path === "/usage") return <ClaudeUsageScreen />;
  if (path === "/chat") return <ChatScreen ask={query.get("q") ?? undefined} />;
  if (path === "/settings") return <SettingsScreen onLogout={onLogout} />;
  if (path === "/tasks") return <TasksScreen />;
  if (path === "/more") return <MoreScreen />;
  if (path === "/routines") return <RoutinesScreen />;
  if (path === "/play") return <PlayScreen />;
  return <HomeScreen />;
}

// Re-exported so screens share one place for the request helper.
export { api };
