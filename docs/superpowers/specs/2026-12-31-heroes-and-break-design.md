# M36: hero characters and the waiting-room game

Rafael on 2026-12-31: "hero characters in the system itself, and maybe a place to pass the time, a game like MapleStory, while people wait for updates on their tasks". Built before the handover to Yuval.

- `app/src/heroes.ts`: one original chibi hero per role as SVG (operator commander, planner mage, builder knight, tester ranger, red team ninja). Frames idle, walkA, walkB, jump, attack. `AgentAvatar` draws them; xs shows the head only; `.live` bobs and swings the tool (CSS, respects reduced motion).
- The game is original: no names, characters, art, music or maps from any existing game. Same genre only (side-scrolling platforms, ladders, enemies, portal).
- `app/src/game/engine.ts`: pure rules (seeded maps, physics, one-way platforms, ladders, swing hitbox, bugs, commits, lives, portal). `draw.ts`: canvas drawing. `screens/Play.tsx`: hero picker, loop, keyboard, touch pad, HUD, best score in localStorage.
- Ties to the work: header shows working agents and what waits; a new approval pauses the game with a button to approvals; the team finishing shows a toast. Pauses when the app is hidden.
- No server change. Tests: `tests/game.test.ts` (13).
