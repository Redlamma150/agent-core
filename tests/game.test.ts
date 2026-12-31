import { describe, expect, it } from "vitest";
import {
  GROUND_Y, NO_INPUT, START_LIVES, TIER_GAP, attackBox, bugCount, bugsLeft, makeLevel, portalOpen, step, supportUnder,
  type Input, type World,
} from "../app/src/game/engine.js";
import { HERO_ROLES, heroSvg, isHeroRole } from "../app/src/heroes.js";

const run = (w: World, input: Partial<Input>, seconds: number) => {
  for (let t = 0; t < seconds; t += 1 / 60) step(w, { ...NO_INPUT, ...input }, 1 / 60);
  return w;
};
/** A map with no bugs, for movement tests. */
const empty = (level = 1) => { const w = makeLevel(level); w.bugs = []; return w; };

describe("hero characters (M36)", () => {
  it("draws every role in every frame as one valid svg, with no duplicate attributes", () => {
    for (const r of HERO_ROLES) for (const f of ["idle", "walkA", "walkB", "jump", "attack"] as const) {
      const svg = heroSvg(r, f);
      expect(svg.startsWith("<svg")).toBe(true);
      expect(svg.endsWith("</svg>")).toBe(true);
      for (const tag of svg.match(/<[a-z]+ [^>]*>/g) ?? []) {
        const names = [...tag.matchAll(/ ([a-z-]+)="/g)].map((m) => m[1]);
        expect(new Set(names).size, tag).toBe(names.length);
      }
    }
  });
  it("knows which roles are heroes", () => {
    expect(isHeroRole("builder")).toBe(true);
    expect(isHeroRole("owner")).toBe(false);
    expect(heroSvg("tester", "idle", { bust: true })).toContain('viewBox="11 2 42 42"');
  });
});

describe("waiting-room game (M36)", () => {
  it("builds the same map for the same level, and bigger maps with more bugs later", () => {
    expect(JSON.stringify(makeLevel(2))).toBe(JSON.stringify(makeLevel(2)));
    const one = makeLevel(1), four = makeLevel(4);
    expect(one.bugs).toHaveLength(bugCount(1));
    expect(four.bugs.length).toBeGreaterThan(one.bugs.length);
    expect(four.width).toBeGreaterThan(one.width);
  });

  it("gives every floating platform a ladder down to the platform under it", () => {
    for (const level of [1, 3, 6]) {
      const w = makeLevel(level);
      for (const p of w.platforms.filter((q) => !q.ground)) {
        const l = w.ladders.find((x) => x.x >= p.x && x.x <= p.x + p.w && x.top === p.y - 6);
        expect(l, `platform at ${p.x},${p.y}`).toBeDefined();
        expect(supportUnder(w.platforms, l!.x, p.y + 1)?.y).toBe(l!.bottom);
      }
    }
  });

  it("puts the portal on the top tier and no bug near the start", () => {
    const w = makeLevel(5);
    expect(w.portal.y + w.portal.h).toBe(GROUND_Y - 3 * TIER_GAP);
    for (const b of w.bugs.filter((x) => x.y + x.h === GROUND_Y)) expect(b.x).toBeGreaterThanOrEqual(200);
  });

  it("stands on the ground, runs, and jumps high enough to reach the next tier", () => {
    const w = empty();
    run(w, {}, 0.5);
    expect(w.player.onGround).toBe(true);
    expect(w.player.y + w.player.h).toBe(GROUND_Y);
    const x0 = w.player.x;
    run(w, { right: true }, 0.5);
    expect(w.player.x).toBeGreaterThan(x0 + 100);
    let top = w.player.y;
    step(w, { ...NO_INPUT, jump: true }, 1 / 60);
    for (let i = 0; i < 60; i++) { step(w, { ...NO_INPUT, jump: true }, 1 / 60); top = Math.min(top, w.player.y); }
    expect(GROUND_Y - (top + w.player.h)).toBeGreaterThan(TIER_GAP);
  });

  it("lands on a floating platform from below, and drops through it with down and jump", () => {
    const w = empty();
    w.platforms.push({ x: 0, y: GROUND_Y - 90, w: 300 });
    w.player.x = 100;
    run(w, { jump: true }, 0.05);
    run(w, {}, 1);
    expect(w.player.y + w.player.h).toBe(GROUND_Y - 90);
    run(w, { down: true, jump: true }, 0.05);
    run(w, {}, 1);
    expect(w.player.y + w.player.h).toBe(GROUND_Y);
  });

  it("climbs a ladder up to the platform at its top", () => {
    const w = empty();
    const l = w.ladders.find((x) => x.bottom === GROUND_Y)!;
    w.player.x = l.x - w.player.w / 2;
    run(w, { up: true }, 2);
    expect(w.player.ladder).toBeNull();
    expect(w.player.onGround).toBe(true);
    expect(w.player.y + w.player.h).toBe(l.top + 6);
  });

  it("squashes a bug with one swing, drops a commit, and scores both", () => {
    const w = empty();
    w.bugs = [{ id: 1, x: 100, y: GROUND_Y - 20, w: 30, h: 20, dir: 1, speed: 0, minX: 0, maxX: 500, hp: 1, maxHp: 1, hitFor: 0, dead: false, big: false }];
    w.player.x = 70; w.player.facing = 1;
    step(w, { ...NO_INPUT, attack: true }, 1 / 60);
    expect(attackBox(w.player)).not.toBeNull();
    expect(w.bugs[0]!.dead).toBe(true);
    expect(w.score).toBe(10);
    expect(w.events).toContain("squash");
    run(w, {}, 1);
    run(w, { right: true }, 0.4);
    expect(w.coins[0]!.taken).toBe(true);
    expect(w.score).toBe(15);
  });

  it("needs three swings for a big bug, and one press is one swing", () => {
    const w = empty(3);
    w.bugs = [{ id: 1, x: 100, y: GROUND_Y - 30, w: 46, h: 30, dir: 1, speed: 0, minX: 100, maxX: 100, hp: 3, maxHp: 3, hitFor: 0, dead: false, big: true }];
    w.player.x = 70;
    run(w, { attack: true }, 1);
    expect(w.bugs[0]!.hp).toBe(2);
    for (let i = 0; i < 2; i++) { run(w, {}, 0.5); run(w, { attack: true }, 0.1); }
    expect(w.bugs[0]!.dead).toBe(true);
    expect(w.score).toBe(10 * 3 * 3);
  });

  it("loses a life when a bug touches the hero, is safe for a moment after, and ends at zero lives", () => {
    const w = empty();
    const bug = { id: 1, x: 60, y: GROUND_Y - 20, w: 30, h: 20, dir: 1 as const, speed: 0, minX: 60, maxX: 60, hp: 1, maxHp: 1, hitFor: 0, dead: false, big: false };
    w.bugs = [bug];
    step(w, NO_INPUT, 1 / 60);
    expect(w.lives).toBe(START_LIVES - 1);
    step(w, NO_INPUT, 1 / 60);
    expect(w.lives).toBe(START_LIVES - 1);
    for (let i = 0; i < 4 && w.phase === "play"; i++) { w.player.hurtFor = 0; w.player.x = 60; w.player.y = GROUND_Y - 40; step(w, NO_INPUT, 1 / 60); }
    expect(w.phase).toBe("over");
    expect(w.events).toContain("over");
  });

  it("opens the portal when the map is clean and moves to the next map with the score and a bonus life", () => {
    const w = makeLevel(1);
    w.bugs.forEach((b) => (b.dead = true));
    w.score = 40;
    expect(bugsLeft(w)).toBe(0);
    expect(portalOpen(w)).toBe(true);
    w.player.x = w.portal.x + 5; w.player.y = w.portal.y + 10; w.player.vy = 0;
    step(w, NO_INPUT, 1 / 60);
    expect(w.level).toBe(2);
    expect(w.score).toBe(90);
    expect(w.lives).toBe(START_LIVES + 1);
    expect(w.events).toContain("portal");
  });

  it("does not open the portal while bugs are left", () => {
    const w = makeLevel(1);
    w.player.x = w.portal.x + 5; w.player.y = w.portal.y + 10;
    step(w, NO_INPUT, 1 / 60);
    expect(w.level).toBe(1);
  });
});
