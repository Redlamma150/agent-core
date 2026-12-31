/**
 * M36: the waiting-room game's rules, with no drawing and no DOM, so it can be tested.
 * An original side-scrolling platformer: the hero climbs ladders and jumps between floating
 * platforms, squashes the bugs on the map, picks up the commits they drop, and walks into the
 * portal once every bug is gone. Each map has more bugs than the last.
 */

export interface Input { left: boolean; right: boolean; up: boolean; down: boolean; jump: boolean; attack: boolean }
export const NO_INPUT: Input = { left: false, right: false, up: false, down: false, jump: false, attack: false };

export interface Platform { x: number; y: number; w: number; ground?: boolean }
export interface Ladder { x: number; top: number; bottom: number }
export interface Bug { id: number; x: number; y: number; w: number; h: number; dir: 1 | -1; speed: number; minX: number; maxX: number; hp: number; maxHp: number; hitFor: number; dead: boolean; big: boolean }
export interface Coin { id: number; x: number; y: number; vy: number; taken: boolean; resting: boolean }
export interface Player { x: number; y: number; w: number; h: number; vx: number; vy: number; onGround: boolean; ladder: Ladder | null; facing: 1 | -1; attackFor: number; attackCooldown: number; hurtFor: number; dropFor: number; jumpHeld: boolean; attackHeld: boolean; hitIds: number[] }
export type Phase = "play" | "over";
export interface World {
  level: number; width: number; height: number;
  platforms: Platform[]; ladders: Ladder[]; bugs: Bug[]; coins: Coin[];
  portal: { x: number; y: number; w: number; h: number };
  player: Player; score: number; lives: number; time: number; phase: Phase;
  /** Things that just happened, for sounds and messages; the game clears it after each frame. */
  events: GameEvent[];
}
export type GameEvent = "squash" | "hit" | "coin" | "hurt" | "portal" | "over" | "jump";

export const WORLD_H = 540;
export const GROUND_Y = 480;
export const TIER_GAP = 100;
export const GRAVITY = 1900;
export const RUN = 230;
export const JUMP_V = 640;
export const CLIMB = 170;
export const MAX_FALL = 900;
export const ATTACK_TIME = 0.28;
export const ATTACK_COOLDOWN = 0.12;
export const HURT_TIME = 1.3;
export const START_LIVES = 3;
export const SQUASH_POINTS = 10;
export const COIN_POINTS = 5;
export const PORTAL_POINTS = 50;

/** Small seeded random numbers, so a level is the same every time it is built. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const bugCount = (level: number) => Math.min(4 + level * 2, 24);

/** Builds map `level` (1 and up): ground, three tiers of floating platforms with ladders, bugs and a portal. */
export function makeLevel(level: number, seed = level * 7919, carry?: { score: number; lives: number }): World {
  const r = rng(seed);
  const width = Math.min(1500 + level * 220, 3600);
  const platforms: Platform[] = [{ x: 0, y: GROUND_Y, w: width, ground: true }];
  const ladders: Ladder[] = [];
  for (let tier = 1; tier <= 3; tier++) {
    const y = GROUND_Y - tier * TIER_GAP;
    let x = 60 + r() * 120;
    while (x < width - 200) {
      const w = 180 + r() * 220;
      const right = Math.min(x + w, width - 40);
      platforms.push({ x, y, w: right - x });
      x = right + 90 + r() * 170;
    }
  }
  // Every floating platform gets a ladder down to the platform under it, so all of the map can be reached.
  for (const p of platforms) {
    if (p.ground) continue;
    const lx = p.x + 24 + r() * Math.max(1, p.w - 48);
    const below = supportUnder(platforms, lx, p.y + 1);
    if (below) ladders.push({ x: lx, top: p.y - 6, bottom: below.y });
  }
  const floating = platforms.filter((p) => !p.ground);
  const top = floating.filter((p) => p.y === GROUND_Y - 3 * TIER_GAP).sort((a, b) => b.x - a.x)[0] ?? platforms[0]!;
  const portal = { x: top.x + top.w - 70, y: top.y - 64, w: 46, h: 64 };

  const bugs: Bug[] = [];
  const n = bugCount(level);
  for (let i = 0; i < n; i++) {
    const p = platforms[i % 5 === 0 ? 0 : 1 + Math.floor(r() * (platforms.length - 1))]!;
    const big = level >= 3 && r() < 0.18 + level * 0.02;
    const w = big ? 46 : 30;
    const h = big ? 30 : 20;
    const minX = p.x + 4;
    const maxX = p.x + p.w - w - 4;
    // Keep bugs off the starting spot so the hero is never hit in the first second.
    let x = minX + r() * Math.max(1, maxX - minX);
    if (p.ground && x < 260) x = Math.min(maxX, 260 + r() * 400);
    bugs.push({ id: i + 1, x, y: p.y - h, w, h, dir: r() < 0.5 ? 1 : -1, speed: 40 + r() * 30 + level * 6, minX, maxX, hp: big ? 3 : 1, maxHp: big ? 3 : 1, hitFor: 0, dead: false, big });
  }
  return {
    level, width, height: WORLD_H, platforms, ladders, bugs, coins: [], portal,
    player: { x: 60, y: GROUND_Y - 40, w: 26, h: 40, vx: 0, vy: 0, onGround: true, ladder: null, facing: 1, attackFor: 0, attackCooldown: 0, hurtFor: 0, dropFor: 0, jumpHeld: false, attackHeld: false, hitIds: [] },
    score: carry?.score ?? 0, lives: carry?.lives ?? START_LIVES, time: 0, phase: "play", events: [],
  };
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const overlap = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

/** The highest platform at or below `y` under the point x. */
export function supportUnder(platforms: Platform[], x: number, y: number): Platform | null {
  let best: Platform | null = null;
  for (const p of platforms) if (x >= p.x && x <= p.x + p.w && p.y >= y && (!best || p.y < best.y)) best = p;
  return best;
}

export const bugsLeft = (w: World) => w.bugs.filter((b) => !b.dead).length;
export const portalOpen = (w: World) => bugsLeft(w) === 0;

/** The area the hero's swing reaches this frame, or null when not swinging. */
export function attackBox(p: Player): { x: number; y: number; w: number; h: number } | null {
  if (p.attackFor <= 0) return null;
  const reach = 44;
  return { x: p.facing === 1 ? p.x + p.w - 4 : p.x - reach + 4, y: p.y + 4, w: reach, h: p.h - 4 };
}

function ladderAt(w: World, p: Player): Ladder | null {
  const cx = p.x + p.w / 2;
  return w.ladders.find((l) => Math.abs(l.x - cx) < 16 && p.y + p.h >= l.top - 2 && p.y + p.h <= l.bottom + 2) ?? null;
}

/** Advances the world by `dt` seconds with the given input. Mutates and returns `w`. */
export function step(w: World, input: Input, dt: number): World {
  if (w.phase !== "play") return w;
  dt = Math.min(dt, 1 / 30);
  w.time += dt;
  const p = w.player;
  p.attackFor = Math.max(0, p.attackFor - dt);
  p.attackCooldown = Math.max(0, p.attackCooldown - dt);
  p.hurtFor = Math.max(0, p.hurtFor - dt);
  p.dropFor = Math.max(0, p.dropFor - dt);

  // Swing: one press, one swing.
  if (input.attack && !p.attackHeld && p.attackFor <= 0 && p.attackCooldown <= 0 && !p.ladder) {
    p.attackFor = ATTACK_TIME;
    p.attackCooldown = ATTACK_TIME + ATTACK_COOLDOWN;
    p.hitIds = [];
  }
  p.attackHeld = input.attack;
  const jumpPressed = input.jump && !p.jumpHeld;
  p.jumpHeld = input.jump;

  // Ladders: up or down grabs one; jumping sideways lets go.
  if (!p.ladder && (input.up || (input.down && p.onGround))) {
    const l = ladderAt(w, p);
    const canGrab = l && (input.up ? p.y + p.h > l.top + 10 : p.y + p.h <= l.top + 8);
    if (l && canGrab) {
      p.ladder = l;
      p.x = l.x - p.w / 2;
      p.vx = 0;
      p.vy = 0;
      p.onGround = false;
    }
  }
  if (p.ladder) {
    const l = p.ladder;
    const dir = (input.down ? 1 : 0) - (input.up ? 1 : 0);
    p.y += dir * CLIMB * dt;
    if (p.y + p.h <= l.top) {
      p.y = l.top - p.h + 6; // stepped off the top onto the platform
      p.ladder = null;
      p.onGround = true;
    } else if (p.y + p.h >= l.bottom) {
      p.y = l.bottom - p.h;
      p.ladder = null;
      p.onGround = true;
    } else if (jumpPressed && (input.left || input.right)) {
      p.ladder = null;
      p.vy = -JUMP_V * 0.6;
      p.vx = (input.right ? 1 : -1) * RUN;
      p.facing = input.right ? 1 : -1;
    }
  }

  if (!p.ladder) {
    const move = (input.right ? 1 : 0) - (input.left ? 1 : 0);
    if (move !== 0) p.facing = move as 1 | -1;
    p.vx = move * RUN * (p.attackFor > 0 && p.onGround ? 0.35 : 1);
    if (jumpPressed && p.onGround) {
      if (input.down && !onGroundPlatform(w, p)) {
        p.dropFor = 0.25; // drop down through a floating platform
        p.onGround = false;
      } else {
        p.vy = -JUMP_V;
        p.onGround = false;
        w.events.push("jump");
      }
    }
    p.vy = Math.min(p.vy + GRAVITY * dt, MAX_FALL);
    const prevBottom = p.y + p.h;
    p.x = clamp(p.x + p.vx * dt, 0, w.width - p.w);
    p.y += p.vy * dt;
    p.onGround = false;
    if (p.vy >= 0) {
      for (const pl of w.platforms) {
        if (p.dropFor > 0 && !pl.ground) continue;
        const within = p.x + p.w > pl.x + 2 && p.x < pl.x + pl.w - 2;
        if (within && prevBottom <= pl.y + 1 && p.y + p.h >= pl.y) {
          p.y = pl.y - p.h;
          p.vy = 0;
          p.onGround = true;
          break;
        }
      }
    }
    if (p.y > w.height + 200) {
      // Fell off the map somehow: back to the start, with a hit.
      p.x = 60; p.y = GROUND_Y - p.h; p.vy = 0;
      hurt(w, 0);
    }
  }

  // Bugs walk to the end of their platform and turn round.
  const box = attackBox(p);
  for (const b of w.bugs) {
    if (b.dead) continue;
    b.hitFor = Math.max(0, b.hitFor - dt);
    if (b.hitFor <= 0) {
      b.x += b.dir * b.speed * dt;
      if (b.x <= b.minX) { b.x = b.minX; b.dir = 1; }
      if (b.x >= b.maxX) { b.x = b.maxX; b.dir = -1; }
    }
    if (box && !p.hitIds.includes(b.id) && overlap(box, b)) {
      p.hitIds.push(b.id);
      b.hp -= 1;
      b.hitFor = 0.25;
      b.x = clamp(b.x + p.facing * 14, b.minX, b.maxX);
      if (b.hp <= 0) {
        b.dead = true;
        w.score += SQUASH_POINTS * w.level * (b.big ? 3 : 1);
        w.events.push("squash");
        const drops = b.big ? 3 : 1;
        for (let i = 0; i < drops; i++) w.coins.push({ id: w.coins.length + 1, x: b.x + b.w / 2 - 8 + (i - (drops - 1) / 2) * 18, y: b.y - 10, vy: -260 - i * 40, taken: false, resting: false });
      } else w.events.push("hit");
      continue;
    }
    if (p.hurtFor <= 0 && overlap(p, { x: b.x + 4, y: b.y + 4, w: b.w - 8, h: b.h - 4 })) hurt(w, b.x + b.w / 2 < p.x + p.w / 2 ? 1 : -1);
  }

  // Commits pop out, fall onto the platform below and wait to be picked up.
  for (const c of w.coins) {
    if (c.taken) continue;
    if (!c.resting) {
      const prev = c.y + 16;
      c.vy = Math.min(c.vy + GRAVITY * dt, MAX_FALL);
      c.y += c.vy * dt;
      if (c.vy > 0) {
        const pl = w.platforms.find((q) => c.x + 8 >= q.x && c.x + 8 <= q.x + q.w && prev <= q.y + 1 && c.y + 16 >= q.y);
        if (pl) { c.y = pl.y - 16; c.vy = 0; c.resting = true; }
      }
    }
    if (overlap(p, { x: c.x, y: c.y, w: 16, h: 16 })) {
      c.taken = true;
      w.score += COIN_POINTS;
      w.events.push("coin");
    }
  }

  // Portal: opens when the map is clean, takes the hero to the next map.
  if (portalOpen(w) && overlap(p, w.portal)) {
    w.events.push("portal");
    const next = makeLevel(w.level + 1, undefined, { score: w.score + PORTAL_POINTS * w.level, lives: Math.min(w.lives + 1, 5) });
    next.events = w.events;
    Object.assign(w, next);
  }
  return w;
}

function onGroundPlatform(w: World, p: Player): boolean {
  return w.platforms.some((pl) => pl.ground && Math.abs(p.y + p.h - pl.y) < 2);
}

function hurt(w: World, from: number) {
  const p = w.player;
  w.lives -= 1;
  p.hurtFor = HURT_TIME;
  p.vy = -320;
  p.vx = from * 180;
  p.x = clamp(p.x + from * 24, 0, w.width - p.w);
  p.ladder = null;
  p.onGround = false;
  w.events.push("hurt");
  if (w.lives <= 0) {
    w.phase = "over";
    w.events.push("over");
  }
}
