/**
 * M36: drawing the waiting-room game on a canvas. Pure drawing: reads the world, changes nothing.
 * All art is drawn here or comes from heroes.ts; no image files.
 */
import { HERO_FRAME_BOX, type HeroFrame } from "../heroes";
import { GROUND_Y, attackBox, bugsLeft, portalOpen, type Bug, type Coin, type World } from "./engine";

export interface Effect { x: number; y: number; text: string; color: string; born: number }
export interface View { scale: number; camX: number; width: number; height: number; time: number }

/** Hero draw size in world units: the body is about 62 units tall, feet on the hitbox bottom. */
const HERO_BODY = 62;
const K = HERO_BODY / (HERO_FRAME_BOX.footY);

export function heroFrame(w: World): HeroFrame {
  const p = w.player;
  if (p.attackFor > 0) return "attack";
  if (p.ladder) return Math.floor(p.y / 14) % 2 ? "walkA" : "walkB";
  if (!p.onGround) return "jump";
  if (Math.abs(p.vx) > 1) return Math.floor(w.time / 0.14) % 2 ? "walkA" : "walkB";
  return "idle";
}

/** The camera follows the hero, a little ahead in the direction it faces, and stops at the map's ends. */
export function cameraX(w: World, viewW: number, prev: number): number {
  const p = w.player;
  const target = p.x + p.w / 2 - viewW / 2 + p.facing * viewW * 0.12;
  const next = prev + (target - prev) * 0.12;
  return Math.max(0, Math.min(w.width - viewW, next));
}

export function draw(ctx: CanvasRenderingContext2D, w: World, v: View, frames: Partial<Record<HeroFrame, HTMLImageElement>>, effects: Effect[]) {
  const { scale, camX, width, height, time } = v;
  const viewW = width / scale;
  ctx.save();
  ctx.clearRect(0, 0, width, height);
  background(ctx, w, v, viewW);
  ctx.scale(scale, scale);
  ctx.translate(-camX, 0);

  for (const l of w.ladders) ladder(ctx, l.x, l.top, l.bottom);
  for (const p of w.platforms) if (p.x + p.w > camX - 20 && p.x < camX + viewW + 20) platform(ctx, p.x, p.y, p.w, !!p.ground, w.width);
  portal(ctx, w, time);
  for (const c of w.coins) if (!c.taken) coin(ctx, c, time);
  for (const b of w.bugs) if (!b.dead && b.x + b.w > camX - 40 && b.x < camX + viewW + 40) bug(ctx, b, time);
  hero(ctx, w, frames, time);
  for (const e of effects) {
    const age = time - e.born;
    if (age > 0.9) continue;
    ctx.globalAlpha = 1 - age / 0.9;
    ctx.fillStyle = e.color;
    ctx.font = "800 18px Inter, Heebo, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.lineWidth = 4;
    ctx.strokeStyle = "rgba(20,16,26,.85)";
    ctx.strokeText(e.text, e.x, e.y - age * 46);
    ctx.fillText(e.text, e.x, e.y - age * 46);
    ctx.globalAlpha = 1;
  }
  ctx.restore();
}

function background(ctx: CanvasRenderingContext2D, w: World, v: View, viewW: number) {
  const { width, height, scale, camX, time } = v;
  const g = ctx.createLinearGradient(0, 0, 0, height);
  g.addColorStop(0, "#2A2140");
  g.addColorStop(0.55, "#1D1828");
  g.addColorStop(1, "#141413");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, width, height);
  // A warm planet that stays put, with a soft glow.
  const px = width * 0.78, py = height * 0.2, pr = Math.min(width, height) * 0.09;
  const glow = ctx.createRadialGradient(px, py, pr * 0.6, px, py, pr * 3);
  glow.addColorStop(0, "rgba(245,166,90,.28)");
  glow.addColorStop(1, "rgba(245,166,90,0)");
  ctx.fillStyle = glow;
  ctx.fillRect(px - pr * 3, py - pr * 3, pr * 6, pr * 6);
  const pg = ctx.createLinearGradient(px - pr, py - pr, px + pr, py + pr);
  pg.addColorStop(0, "#F7B26A");
  pg.addColorStop(1, "#E8458F");
  ctx.fillStyle = pg;
  ctx.beginPath(); ctx.arc(px, py, pr, 0, Math.PI * 2); ctx.fill();
  // Stars, slowly drifting with the camera.
  for (let i = 0; i < 70; i++) {
    const sx = (((i * 977) % 1000) / 1000) * width * 1.4 - ((camX * 0.05 * scale) % (width * 1.4));
    const x = sx < 0 ? sx + width * 1.4 : sx;
    const y = (((i * 563) % 1000) / 1000) * height * 0.6;
    const tw = 0.4 + 0.6 * Math.abs(Math.sin(time * 1.3 + i));
    ctx.fillStyle = `rgba(244,236,220,${0.25 * tw + 0.1})`;
    ctx.fillRect(x, y, i % 9 === 0 ? 2 : 1.2, i % 9 === 0 ? 2 : 1.2);
  }
  // Far hills, then a row of server towers with blinking lights, each layer moving slower than the map.
  layer(ctx, v, viewW, 0.25, "#2B2342", (x) => 0.62 + 0.08 * Math.sin(x / 140) + 0.05 * Math.sin(x / 57));
  towers(ctx, v, w);
}

function layer(ctx: CanvasRenderingContext2D, v: View, _viewW: number, speed: number, color: string, shape: (x: number) => number) {
  const { width, height, scale, camX } = v;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, height);
  for (let sx = 0; sx <= width + 8; sx += 8) ctx.lineTo(sx, height * shape(sx / scale + camX * speed));
  ctx.lineTo(width, height);
  ctx.closePath();
  ctx.fill();
}

function towers(ctx: CanvasRenderingContext2D, v: View, w: World) {
  const { height, scale, camX, time, width } = v;
  const speed = 0.5;
  const base = (GROUND_Y - 30) * scale;
  const spacing = 150;
  const first = Math.floor((camX * speed) / spacing) - 1;
  for (let i = first; i < first + Math.ceil(width / scale / spacing) + 3; i++) {
    const seed = Math.abs(Math.sin(i * 91.7));
    const tw = (46 + seed * 30) * scale;
    const th = (120 + seed * 160) * scale;
    const x = (i * spacing - camX * speed) * scale;
    ctx.fillStyle = "#221D2E";
    roundRect(ctx, x, base - th, tw, th + height, 6 * scale);
    ctx.fill();
    for (let row = 0; row < Math.floor(th / (18 * scale)) - 1; row++) {
      const on = Math.sin(time * (1 + seed) + row * 1.7 + i) > 0.2;
      ctx.fillStyle = on ? (row % 3 === 0 ? "rgba(79,209,197,.75)" : "rgba(77,124,255,.6)") : "rgba(244,236,220,.08)";
      ctx.fillRect(x + 8 * scale, base - th + (12 + row * 18) * scale, 6 * scale, 3 * scale);
      ctx.fillStyle = "rgba(244,236,220,.06)";
      ctx.fillRect(x + 18 * scale, base - th + (12 + row * 18) * scale, tw - 26 * scale, 3 * scale);
    }
  }
  void w;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function platform(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, ground: boolean, mapW: number) {
  if (ground) {
    const g = ctx.createLinearGradient(0, y, 0, y + 80);
    g.addColorStop(0, "#3A322E");
    g.addColorStop(1, "#1C1917");
    ctx.fillStyle = g;
    ctx.fillRect(x, y, mapW, 120);
    ctx.fillStyle = "#3FB866";
    ctx.fillRect(x, y, mapW, 6);
    ctx.fillStyle = "#7BE08F";
    ctx.fillRect(x, y, mapW, 2);
    ctx.fillStyle = "rgba(0,0,0,.18)";
    for (let i = 0; i < mapW; i += 46) ctx.fillRect(i + ((i / 46) % 2) * 20, y + 26 + ((i / 46) % 3) * 14, 18, 6);
    return;
  }
  ctx.fillStyle = "rgba(0,0,0,.28)";
  roundRect(ctx, x + 4, y + 8, w, 18, 8);
  ctx.fill();
  const g = ctx.createLinearGradient(0, y, 0, y + 18);
  g.addColorStop(0, "#4A403B");
  g.addColorStop(1, "#2E2724");
  ctx.fillStyle = g;
  roundRect(ctx, x, y, w, 18, 8);
  ctx.fill();
  ctx.fillStyle = "#3FB866";
  roundRect(ctx, x, y - 1, w, 7, 4);
  ctx.fill();
  ctx.fillStyle = "#7BE08F";
  ctx.fillRect(x + 6, y - 1, w - 12, 2);
  ctx.fillStyle = "rgba(244,236,220,.22)";
  for (let i = x + 16; i < x + w - 10; i += 34) { ctx.beginPath(); ctx.arc(i, y + 12, 1.8, 0, Math.PI * 2); ctx.fill(); }
}

function ladder(ctx: CanvasRenderingContext2D, x: number, top: number, bottom: number) {
  ctx.strokeStyle = "#8A5A2B";
  ctx.lineWidth = 3.5;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(x - 9, top); ctx.lineTo(x - 9, bottom);
  ctx.moveTo(x + 9, top); ctx.lineTo(x + 9, bottom);
  ctx.stroke();
  ctx.strokeStyle = "#C08A55";
  ctx.lineWidth = 3;
  ctx.beginPath();
  for (let y = top + 8; y < bottom - 2; y += 14) { ctx.moveTo(x - 9, y); ctx.lineTo(x + 9, y); }
  ctx.stroke();
}

function bug(ctx: CanvasRenderingContext2D, b: Bug, time: number) {
  const cx = b.x + b.w / 2;
  const by = b.y + b.h;
  const s = b.big ? 1.6 : 1.15;
  const walk = Math.sin(time * 14 + b.id) * 2.5;
  ctx.save();
  ctx.translate(cx, by);
  ctx.scale(b.dir * s, s);
  // Shadow, legs, shell, head, eyes, feelers.
  ctx.fillStyle = "rgba(0,0,0,.3)";
  ctx.beginPath(); ctx.ellipse(0, 0, 14, 3, 0, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = "#1B1320";
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (let i = -1; i <= 1; i++) {
    const off = (i % 2 === 0 ? walk : -walk) * 0.8;
    ctx.moveTo(i * 6, -6); ctx.lineTo(i * 7 + off - 3, 0);
  }
  ctx.stroke();
  // Shell with volume: lit from the top left, a glossy highlight, darker underneath.
  const [lite, mid, deep] = b.big ? ["#D24C9A", "#8E2450", "#4A0F2C"] : ["#FF8A72", "#E2413B", "#8E1C1A"];
  const sg = ctx.createRadialGradient(-7, -15, 1, -2, -10, 15);
  sg.addColorStop(0, lite); sg.addColorStop(0.55, mid); sg.addColorStop(1, deep);
  ctx.fillStyle = b.hitFor > 0 ? "#FFFFFF" : sg;
  ctx.beginPath(); ctx.ellipse(-2, -10, 13, 9, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  ctx.fillStyle = "rgba(255,255,255,.55)";
  ctx.beginPath(); ctx.ellipse(-7, -15, 4.5, 2, -0.4, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = "rgba(27,19,32,.7)";
  ctx.beginPath(); ctx.moveTo(-2, -19); ctx.lineTo(-2, -2); ctx.stroke();
  ctx.fillStyle = "rgba(27,19,32,.55)";
  for (const [dx, dy] of [[-8, -12], [3, -9], [-6, -6], [5, -14]] as const) { ctx.beginPath(); ctx.arc(dx, dy, 1.8, 0, Math.PI * 2); ctx.fill(); }
  const hg = ctx.createRadialGradient(9, -12, 0.5, 11, -9, 7);
  hg.addColorStop(0, "#5A4868"); hg.addColorStop(1, "#1E1626");
  ctx.fillStyle = b.hitFor > 0 ? "#FFFFFF" : hg;
  ctx.strokeStyle = "#1B1320";
  ctx.beginPath(); ctx.arc(11, -9, 6, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  ctx.fillStyle = "#FFFFFF";
  ctx.beginPath(); ctx.arc(12.5, -11, 2.4, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "#1B1320";
  ctx.beginPath(); ctx.arc(13.3, -11, 1.1, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = "#1B1320";
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(13, -14); ctx.quadraticCurveTo(16, -22 + walk * 0.4, 20, -21);
  ctx.moveTo(10, -14); ctx.quadraticCurveTo(10, -23, 14, -24 - walk * 0.4);
  ctx.stroke();
  ctx.restore();
  if (b.maxHp > 1) {
    ctx.fillStyle = "rgba(20,16,26,.8)";
    roundRect(ctx, cx - 18, b.y - 22, 36, 6, 3); ctx.fill();
    ctx.fillStyle = "#F5A524";
    roundRect(ctx, cx - 17, b.y - 21, (34 * b.hp) / b.maxHp, 4, 2); ctx.fill();
  }
}

function coin(ctx: CanvasRenderingContext2D, c: Coin, time: number) {
  const bob = c.resting ? Math.sin(time * 4 + c.id) * 2 : 0;
  const x = c.x + 8, y = c.y + 8 + bob;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(Math.abs(Math.cos(time * 3 + c.id)) * 0.4 + 0.6, 1);
  ctx.beginPath();
  for (let i = 0; i < 6; i++) { const a = Math.PI / 6 + (i * Math.PI) / 3; ctx.lineTo(Math.cos(a) * 9, Math.sin(a) * 9); }
  ctx.closePath();
  ctx.fillStyle = "#F5C451"; ctx.fill();
  ctx.strokeStyle = "#B7791F"; ctx.lineWidth = 2; ctx.stroke();
  ctx.strokeStyle = "#FFFFFF"; ctx.lineWidth = 2.2; ctx.lineCap = "round"; ctx.lineJoin = "round";
  ctx.beginPath(); ctx.moveTo(-4, 0); ctx.lineTo(-1, 3); ctx.lineTo(4, -3); ctx.stroke();
  ctx.restore();
}

function portal(ctx: CanvasRenderingContext2D, w: World, time: number) {
  const { x, y, w: pw, h } = w.portal;
  const cx = x + pw / 2, cy = y + h / 2;
  const open = portalOpen(w);
  ctx.save();
  if (open) {
    const glow = ctx.createRadialGradient(cx, cy, 6, cx, cy, 70);
    glow.addColorStop(0, "rgba(122,92,255,.55)");
    glow.addColorStop(1, "rgba(122,92,255,0)");
    ctx.fillStyle = glow;
    ctx.fillRect(cx - 70, cy - 70, 140, 140);
  }
  ctx.translate(cx, cy);
  ctx.fillStyle = open ? "#1B1530" : "#26222C";
  ctx.beginPath(); ctx.ellipse(0, 0, pw / 2, h / 2, 0, 0, Math.PI * 2); ctx.fill();
  ctx.lineWidth = 4;
  for (let i = 0; i < 3; i++) {
    ctx.strokeStyle = open ? ["#C08CFF", "#4D7CFF", "#E8458F"][i]! : "rgba(244,236,220,.25)";
    ctx.beginPath();
    const r = 1 - i * 0.22;
    const a = open ? time * (2 + i) : 0;
    ctx.ellipse(0, 0, (pw / 2) * r, (h / 2) * r, 0, a, a + Math.PI * 1.3);
    ctx.stroke();
  }
  if (!open) {
    ctx.fillStyle = "rgba(244,236,220,.85)";
    ctx.font = "800 16px Inter, Heebo, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(bugsLeft(w)), 0, 1);
  }
  ctx.restore();
}

function hero(ctx: CanvasRenderingContext2D, w: World, frames: Partial<Record<HeroFrame, HTMLImageElement>>, time: number) {
  const p = w.player;
  if (p.hurtFor > 0 && Math.floor(p.hurtFor * 10) % 2 === 0) return;
  const box = attackBox(p);
  if (box) {
    // The swing: a bright arc in front of the hero.
    const t = 1 - p.attackFor / 0.28;
    ctx.save();
    ctx.strokeStyle = `rgba(244,236,220,${0.75 * (1 - t)})`;
    ctx.lineWidth = 5;
    ctx.lineCap = "round";
    const cx = p.x + p.w / 2, cy = p.y + p.h / 2;
    ctx.beginPath();
    const start = -Math.PI / 2.2, end = Math.PI / 3;
    if (p.facing === 1) ctx.arc(cx + 6, cy, 34, start, start + (end - start) * Math.min(1, t * 1.6));
    else ctx.arc(cx - 6, cy, 34, Math.PI - start - (end - start) * Math.min(1, t * 1.6), Math.PI - start);
    ctx.stroke();
    ctx.restore();
  }
  const img = frames[heroFrame(w)] ?? frames.idle;
  if (!img || !img.complete) return;
  const bob = p.onGround && Math.abs(p.vx) < 1 && p.attackFor <= 0 ? Math.sin(time * 3) * 0.8 : 0;
  const dw = HERO_FRAME_BOX.w * K, dh = HERO_FRAME_BOX.h * K;
  const footX = p.x + p.w / 2;
  const top = p.y + p.h - HERO_FRAME_BOX.footY * K + bob;
  ctx.save();
  ctx.translate(footX, 0);
  ctx.scale(p.facing, 1);
  ctx.drawImage(img, -HERO_FRAME_BOX.centerX * K, top, dw, dh);
  ctx.restore();
}
