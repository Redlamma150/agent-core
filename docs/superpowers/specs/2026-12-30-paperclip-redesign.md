# M34: the new design (phase 6)

Approved by Rafael on 2026-12-30: the dark, warm Paperclip-style sketches in the artifact "agent-core עיצוב ותוכנית" (his first light sketches were rejected).

- Tokens in `app/src/styles.css`: dark by default (`--bg #141413`, cream `--ink #F4ECDC`, primary action `--cta`), light via `data-theme="light"` (`app/src/lib/theme.ts`, a per-device setting). Status colours `--wait`, `--run`, `--ok`, `--bad`. Base text 16px, buttons 48px.
- `AgentAvatar` (gradient shape per role, `live` glows) and `StatusRing` in `app/src/ui.tsx`.
- Navigation: home, tasks, team, goals, more. `TAB_OF` maps inner main screens to their tab.
- New screens: `Home.tsx` (waits for you, working now, recent tasks, the "מה לעשות?" composer that opens the operator chat with the text), `More.tsx`, `ClaudeUsage.tsx` (plan windows with ceiling, week by agent, budgets editor), `Routines.tsx` (list, toggle, run now, delete, add sheet).
- Settings: look, tester, red team mode, parallel runs, wake on comment, ceilings.
- Status words in people's language; waiting covers quota, ceiling and budget.
