/**
 * M36: hero characters for the agents. One original chibi hero per role, drawn as SVG so the same
 * art serves the avatars (inline) and the waiting-room game (as canvas images).
 * Every string here is our own constant markup; nothing from the core or the user goes into it.
 */

export type HeroRole = "operator" | "planner" | "builder" | "tester" | "red_team";
export type HeroFrame = "idle" | "walkA" | "walkB" | "jump" | "attack";

export const HERO_ROLES: HeroRole[] = ["operator", "planner", "builder", "tester", "red_team"];
export const isHeroRole = (r: string): r is HeroRole => (HERO_ROLES as string[]).includes(r);

interface Look {
  /** Class name the owner sees in the game's hero picker. */
  title: string;
  /** What this hero does in the team, in a few words. */
  power: string;
  main: string;
  shade: string;
  accent: string;
  hair: string;
}

export const HERO_LOOKS: Record<HeroRole, Look> = {
  operator: { title: "המפקדת", power: "מחלקת את העבודה לצוות", main: "#7A5CFF", shade: "#4B36C9", accent: "#F5C451", hair: "#2B2350" },
  planner: { title: "הקוסם", power: "רואה את כל הדרך מראש", main: "#E8458F", shade: "#A3307A", accent: "#F59E3B", hair: "#F08A3C" },
  builder: { title: "האביר", power: "בונה כל דבר עם הפטיש", main: "#3B6CF0", shade: "#2747B0", accent: "#4FD1C5", hair: "#5A3B2A" },
  tester: { title: "הסיירת", power: "מוצאת כל באג עם הזכוכית", main: "#3FB866", shade: "#1F8A63", accent: "#E8E45A", hair: "#7A4A26" },
  red_team: { title: "הנינג'ה", power: "תוקף מכל כיוון, כדי שלא יפרצו", main: "#E2413B", shade: "#8E2450", accent: "#F7A14A", hair: "#241C2E" },
};

const INK = "#1B1320";

/** Colour helpers for the shading: mix two hex colours, or lighten / darken one. */
function mix(a: string, b: string, t: number): string {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16));
  const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
  return `#${pa.map((v, i) => Math.round(v + ((pb[i] ?? 0) - v) * t).toString(16).padStart(2, "0")).join("")}`;
}
const lighten = (c: string, t: number) => mix(c, "#FFFFFF", t);
const darken = (c: string, t: number) => mix(c, "#000000", t);

/** Outline: a soft dark line, so the shading carries the shape and small sizes stay readable. */
const ol = (w = 1.6) => `stroke="${INK}" stroke-opacity=".6" stroke-width="${w}" stroke-linejoin="round" stroke-linecap="round"`;
const O = ol();

/**
 * Materials for one hero: gradients that give each part volume (light from the top left), a soft blur
 * for highlights and contact shadows, and a fine grain for cloth. `P` keeps ids unique on a page.
 */
function defs(P: string, role: HeroRole, look: Look): string {
  const lin = (id: string, stops: [number, string][], x2 = 0.75, y2 = 1) =>
    `<linearGradient id="${P}${id}" x1="0" y1="0" x2="${x2}" y2="${y2}">${stops.map(([o, c]) => `<stop offset="${o}" stop-color="${c}"/>`).join("")}</linearGradient>`;
  const rad = (id: string, stops: [number, string][], cx = 0.36, cy = 0.3, r = 0.8) =>
    `<radialGradient id="${P}${id}" cx="${cx}" cy="${cy}" r="${r}" fx="${cx - 0.04}" fy="${cy - 0.04}">${stops.map(([o, c]) => `<stop offset="${o}" stop-color="${c}"/>`).join("")}</radialGradient>`;
  return (
    `<defs>` +
    rad("skin", [[0, "#FFE6CC"], [0.5, "#F6CDA4"], [0.85, "#E3A47B"], [1, "#C98563"]]) +
    lin("cloth", [[0, lighten(look.main, 0.32)], [0.45, look.main], [1, darken(look.main, 0.32)]]) +
    lin("shade", [[0, lighten(look.shade, 0.2)], [0.5, look.shade], [1, darken(look.shade, 0.38)]]) +
    rad("hair", [[0, lighten(look.hair, 0.35)], [0.55, look.hair], [1, darken(look.hair, 0.45)]], 0.38, 0.25, 0.85) +
    lin("metal", [[0, "#F7F9FC"], [0.3, "#CDD3DD"], [0.55, "#8E96A6"], [0.8, "#E4E8EF"], [1, "#9AA2B2"]], 0.2, 1) +
    lin("gold", [[0, "#FFF4C4"], [0.4, "#F5C451"], [0.75, "#C3841A"], [1, "#F8DA82"]], 0.3, 1) +
    lin("wood", [[0, "#C08A55"], [0.5, "#8A5A2B"], [1, "#5E3A1B"]], 1, 0.2) +
    lin("boot", [[0, "#6A5058"], [1, "#22181C"]], 0.3, 1) +
    rad("gem", [[0, "#FFFFFF"], [0.35, lighten(role === "operator" ? "#B57CFF" : look.accent, 0.2)], [1, darken(role === "operator" ? "#7A3CF0" : look.accent, 0.35)]], 0.35, 0.3, 0.75) +
    lin("accent", [[0, lighten(look.accent, 0.35)], [0.5, look.accent], [1, darken(look.accent, 0.3)]]) +
    lin("iris", [[0, "#140E1C"], [0.55, "#2E2340"], [1, lighten(look.main, 0.15)]], 0, 1) +
    lin("glass", [[0, "rgba(220,248,255,.85)"], [0.5, "rgba(150,215,235,.45)"], [1, "rgba(90,170,200,.6)"]], 0.6, 1) +
    `<radialGradient id="${P}gloss" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#fff" stop-opacity=".95"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>` +
    `<filter id="${P}soft" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="1.1"/></filter>` +
    `<filter id="${P}blur3" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="2.2"/></filter>` +
    `<filter id="${P}grain" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB">` +
    `<feTurbulence type="fractalNoise" baseFrequency="2.1" numOctaves="2" seed="4" result="n"/>` +
    `<feColorMatrix in="n" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0.42 0 0 0 -0.17" result="a"/>` +
    `<feComposite in="a" in2="SourceAlpha" operator="in" result="g"/>` +
    `<feMerge><feMergeNode in="SourceGraphic"/><feMergeNode in="g"/></feMerge></filter>` +
    `</defs>`
  );
}

/** Legs and boots for one frame. The hero faces right; the game flips it to face left. */
function legs(P: string, frame: HeroFrame): string {
  const leg = (x: number, y: number, h: number, r = 0) =>
    `<g transform="rotate(${r} ${x + 3.5} ${y})"><rect x="${x}" y="${y}" width="7" height="${h}" rx="3.2" fill="url(#${P}shade)" ${O}/>` +
    `<rect x="${x - 0.8}" y="${y + h - 5.5}" width="9" height="6" rx="2.8" fill="url(#${P}boot)" ${O}/>` +
    `<rect x="${x + 0.6}" y="${y + h - 4.8}" width="3.4" height="1.4" rx=".7" fill="#fff" opacity=".28"/></g>`;
  switch (frame) {
    case "walkA":
      return leg(23, 58, 12, 22) + leg(34, 58, 12, -18);
    case "walkB":
      return leg(23, 58, 12, -18) + leg(34, 58, 12, 22);
    case "jump":
      return leg(22, 57, 10, 30) + leg(35, 57, 10, -12);
    default:
      return leg(24, 58, 12) + leg(33, 58, 12);
  }
}

/** Something worn behind the body: a cape, a scarf or a quiver. */
function back(P: string, role: HeroRole, look: Look): string {
  switch (role) {
    case "operator":
      return `<path d="M21 46 Q32 42 43 46 L49 70 Q32 76 15 70 Z" fill="url(#${P}shade)" ${O} filter="url(#${P}grain)"/><path d="M24 50 Q22 62 20 69" fill="none" stroke="${darken(look.shade, 0.35)}" stroke-width="1.4" opacity=".6"/><path d="M40 50 Q42 62 44 69" fill="none" stroke="${darken(look.shade, 0.35)}" stroke-width="1.4" opacity=".6"/>`;
    case "red_team":
      return `<path d="M17 22 Q8 24 4 32 Q10 30 13 31 Q8 36 7 42 Q14 36 19 27 Z" fill="url(#${P}cloth)" ${O} filter="url(#${P}grain)"/>`;
    case "tester":
      return `<rect x="14" y="40" width="7" height="20" rx="3" transform="rotate(-18 17 50)" fill="url(#${P}wood)" ${O}/><path d="M13 38 l3 -6 l3 6 M17 37 l3 -6 l3 6" fill="none" stroke="url(#${P}accent)" stroke-width="2.4" stroke-linecap="round"/>`;
    default:
      return "";
  }
}

function body(P: string, role: HeroRole, look: Look): string {
  const tunic = `<path d="M21 50 Q21 44 27 44 H37 Q43 44 43 50 L45.5 62 Q45.5 64.5 43 64.5 H21 Q18.5 64.5 18.5 62 Z" fill="url(#${P}cloth)" ${O} filter="url(#${P}grain)"/>`;
  const seam = `<path d="M21.5 62.6 H42.5" fill="none" stroke="${lighten(look.main, 0.45)}" stroke-width=".9" stroke-dasharray="1.6 1.4" opacity=".7"/>`;
  const hl = `<path d="M23 47 Q24 45.5 27 45.5 H30 Q25 50 24 60 L22 60 Z" fill="#fff" opacity=".22" filter="url(#${P}soft)"/>`;
  const belt = `<rect x="19.5" y="55" width="25" height="3.6" rx="1.4" fill="${role === "builder" ? `url(#${P}metal)` : `url(#${P}boot)`}"/><rect x="29.5" y="54.3" width="5" height="5" rx="1.2" fill="url(#${P}gold)" ${ol(1.2)}/><rect x="30.4" y="55" width="1.6" height="1.6" rx=".5" fill="#fff" opacity=".7"/>`;
  const extra =
    role === "builder"
      ? `<path d="M24 44.5 Q32 49 40 44.5 L40 50 Q32 53 24 50 Z" fill="url(#${P}metal)" ${ol(1.3)}/><path d="M26 46.5 Q30 48.6 33 48.4" fill="none" stroke="#fff" stroke-width="1.1" opacity=".75"/>`
      : role === "operator"
        ? `<path d="M27 44.5 L32 51 L37 44.5" fill="none" stroke="url(#${P}gold)" stroke-width="2.4"/>`
        : role === "planner"
          ? `<path d="M22 60 Q32 63 42 60" fill="none" stroke="url(#${P}accent)" stroke-width="1.8"/><circle cx="26" cy="50" r="1.3" fill="${look.accent}"/><circle cx="37" cy="52" r="1.1" fill="${look.accent}"/><circle cx="33" cy="47.5" r=".8" fill="#fff" opacity=".8"/>`
          : "";
  return tunic + hl + seam + extra + belt;
}

/** What the hero holds in the front hand. Swings while the agent works. */
function weapon(P: string, role: HeroRole): string {
  const shine = (x: number, y: number, w: number, h: number) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${Math.min(w, h) / 2}" fill="#fff" opacity=".55"/>`;
  switch (role) {
    case "operator":
      return `<rect x="44" y="30" width="3.4" height="30" rx="1.6" fill="url(#${P}wood)" ${ol(1.3)}/><circle cx="45.7" cy="28" r="5.2" fill="url(#${P}gold)" ${O}/><circle cx="45.7" cy="28" r="2.8" fill="url(#${P}gem)"/><circle cx="44.6" cy="26.8" r="1" fill="#fff"/>`;
    case "planner":
      return `<rect x="44.2" y="34" width="3" height="26" rx="1.4" fill="url(#${P}wood)" ${ol(1.3)}/><path d="M45.7 22 l2.6 5.4 l5.9 .8 l-4.3 4.1 l1 5.8 l-5.2 -2.8 l-5.2 2.8 l1 -5.8 l-4.3 -4.1 l5.9 -.8 z" fill="url(#${P}accent)" ${ol(1.3)}/><circle cx="44.4" cy="27.6" r="1.4" fill="#fff" opacity=".8"/><circle cx="45.7" cy="29.5" r="9" fill="url(#${P}gloss)" opacity=".35"/>`;
    case "builder":
      return `<rect x="44.3" y="32" width="3.4" height="28" rx="1.6" fill="url(#${P}wood)" ${ol(1.3)}/><rect x="37" y="24" width="18" height="11" rx="2.5" fill="url(#${P}metal)" ${O}/>${shine(38.6, 25.2, 10, 1.6)}<rect x="37.5" y="31" width="17" height="3" rx="1.5" fill="#6E7584" opacity=".7"/>`;
    case "tester":
      return `<rect x="44.3" y="40" width="3.4" height="18" rx="1.6" fill="url(#${P}wood)" ${ol(1.3)}/><circle cx="46" cy="33" r="8" fill="url(#${P}glass)" stroke="url(#${P}gold)" stroke-width="2.6"/><circle cx="46" cy="33" r="9.3" fill="none" ${ol(1)}/><path d="M42 30.5 Q43.5 27.6 46.8 27.4" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" opacity=".9"/>`;
    case "red_team":
      return `<rect x="43.6" y="50" width="4.6" height="8" rx="1.5" fill="url(#${P}boot)" ${ol(1.3)}/><rect x="41" y="48.5" width="10" height="3" rx="1.5" fill="url(#${P}gold)" ${ol(1.2)}/><path d="M44 48.5 L46 28 Q50 36 49 48.5 Z" fill="url(#${P}metal)" ${ol(1.3)}/><path d="M45.6 46 L46.4 33" stroke="#fff" stroke-width="1.1" opacity=".8" stroke-linecap="round"/>`;
  }
}

function face(P: string, role: HeroRole): string {
  const eye = (cx: number) =>
    `<ellipse cx="${cx}" cy="31.5" rx="2.9" ry="3.7" fill="url(#${P}iris)"/><circle cx="${cx + 0.9}" cy="30" r="1.35" fill="#fff"/><circle cx="${cx - 0.9}" cy="33.2" r=".6" fill="#fff" opacity=".85"/>`;
  const blush = `<ellipse cx="21.5" cy="36.5" rx="3.2" ry="2" fill="#F27D92" opacity=".55" filter="url(#${P}soft)"/><ellipse cx="42.5" cy="36.5" rx="3.2" ry="2" fill="#F27D92" opacity=".55" filter="url(#${P}soft)"/>`;
  const mouth = role === "red_team" ? "" : `<path d="M30 37.5 Q32 39.8 34 37.5" fill="none" stroke="#8A3B3B" stroke-width="1.5" stroke-linecap="round"/>`;
  return eye(25.5) + eye(38.5) + blush + mouth;
}

/** Hair, hat or helmet: drawn over the head, each with a highlight where the light hits it. */
function top(P: string, role: HeroRole, look: Look): string {
  const gloss = (cx: number, cy: number, rx: number, ry: number, rot = -18, op = 0.6) =>
    `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" transform="rotate(${rot} ${cx} ${cy})" fill="url(#${P}gloss)" opacity="${op}"/>`;
  switch (role) {
    case "operator":
      return (
        `<path d="M15 30 Q13 12 32 10 Q51 12 49 30 Q46 22 40 21 Q34 25 26 22 Q19 23 15 30 Z" fill="url(#${P}hair)" ${O}/>` +
        gloss(24, 16, 6, 2.6, -14, 0.5) +
        `<path d="M20 17 L22 9 L27 14 L32 6 L37 14 L42 9 L44 17 Q32 13 20 17 Z" fill="url(#${P}gold)" ${O}/>` +
        `<circle cx="32" cy="12.5" r="2.2" fill="url(#${P}gem)"/><circle cx="31.3" cy="11.8" r=".7" fill="#fff"/>` +
        `<path d="M23 15.5 Q27 14.5 30 14.6" stroke="#fff" stroke-width="1" opacity=".7" fill="none"/>`
      );
    case "planner":
      return (
        `<path d="M15 31 Q14 20 22 20 L42 20 Q50 20 49 31 Q45 25 40 25 Q34 28 28 25 Q20 25 15 31 Z" fill="url(#${P}hair)" ${O}/>` +
        `<ellipse cx="32" cy="20" rx="23" ry="5" fill="url(#${P}cloth)" ${O} filter="url(#${P}grain)"/>` +
        `<path d="M19 19 Q23 6 34 0 Q45 -4 52 2 Q44 3 42 9 Q44 14 45 19 Q32 22 19 19 Z" fill="url(#${P}cloth)" ${O} filter="url(#${P}grain)"/>` +
        gloss(27, 9, 5, 2.4, -50, 0.45) +
        `<path d="M21 17.5 Q32 20 44 17.5" fill="none" stroke="url(#${P}accent)" stroke-width="2.6"/>` +
        `<path d="M33 9 l1.2 2.4 l2.6 .4 l-1.9 1.8 l.5 2.6 l-2.4 -1.3 l-2.4 1.3 l.5 -2.6 l-1.9 -1.8 l2.6 -.4 z" fill="url(#${P}gold)"/>`
      );
    case "builder":
      return (
        `<path d="M14 31 Q13 10 32 9 Q51 10 50 31 L46 31 Q46 22 32 22 Q18 22 18 31 Z" fill="url(#${P}metal)" ${O}/>` +
        gloss(23, 15, 7, 2.8, -24, 0.85) +
        `<path d="M18 24 Q32 19 46 24" fill="none" stroke="#7D8494" stroke-width="2.4"/>` +
        `<path d="M30 9 Q32 -2 42 2 Q36 4 35 9 Z" fill="url(#${P}accent)" ${O} filter="url(#${P}grain)"/>` +
        `<circle cx="16.5" cy="29" r="1.7" fill="url(#${P}metal)" ${ol(.8)}/><circle cx="47.5" cy="29" r="1.7" fill="url(#${P}metal)" ${ol(.8)}/>`
      );
    case "tester":
      return (
        `<path d="M12 40 Q8 12 32 9 Q56 12 52 40 Q49 30 47 26 Q40 21 32 22 Q24 21 17 26 Q15 30 12 40 Z" fill="url(#${P}cloth)" ${O} filter="url(#${P}grain)"/>` +
        gloss(22, 17, 6, 2.4, -30, 0.45) +
        `<path d="M19 27 Q24 22 32 23 Q38 22 43 25 Q38 24 33 26 Q26 25 19 27 Z" fill="url(#${P}hair)"/>` +
        `<path d="M14.5 34 Q16 28 19 26" fill="none" stroke="${lighten(look.main, 0.4)}" stroke-width=".9" stroke-dasharray="1.6 1.4" opacity=".8"/>` +
        `<path d="M32 9 Q38 4 44 6 Q40 8 39 11 Z" fill="url(#${P}shade)" ${ol(1.3)}/>`
      );
    case "red_team":
      return (
        `<path d="M15 28 L13 16 L19 20 L20 10 L26 16 L30 6 L34 15 L40 8 L42 17 L49 14 L48 27 Q40 21 32 22 Q22 21 15 28 Z" fill="url(#${P}hair)" ${O}/>` +
        gloss(27, 13, 5, 2, -30, 0.35) +
        `<rect x="14.5" y="21" width="35" height="6" rx="2.6" fill="url(#${P}cloth)" ${O} filter="url(#${P}grain)"/>` +
        `<rect x="28.5" y="21.6" width="7" height="4.8" rx="1.4" fill="url(#${P}metal)"/><rect x="29.4" y="22.2" width="3" height="1" rx=".5" fill="#fff" opacity=".8"/>` +
        `<path d="M17 36 Q32 42 47 36 L46.5 41 Q32 48 17.5 41 Z" fill="url(#${P}shade)" ${ol(1.3)} filter="url(#${P}grain)"/>`
      );
  }
}

/**
 * The full hero as an SVG string, in a 3D toy look: every part shaded from the top left, glossy
 * highlights, soft contact shadows and fine cloth grain. `frame` changes the legs and the weapon:
 * idle stands, walkA/walkB step, jump tucks, attack swings. The weapon group has class "wpn" so CSS
 * can swing it. `uid` keeps gradient ids unique when several heroes share a page.
 */
export function heroSvg(role: HeroRole, frame: HeroFrame = "idle", opts: { bust?: boolean; wide?: boolean; title?: string; uid?: string } = {}): string {
  const look = HERO_LOOKS[role];
  const P = `h${(opts.uid ?? `${role}${frame}`).replace(/[^a-zA-Z0-9]/g, "")}-`;
  const swing = frame === "attack" ? ` transform="rotate(64 45.5 55)"` : frame === "jump" ? ` transform="rotate(-18 45.5 55)"` : "";
  const hand = (x: number, y: number) => `<circle cx="${x}" cy="${y}" r="4" fill="url(#${P}skin)" ${ol(1.4)}/>`;
  const viewBox = opts.bust ? "11 2 42 42" : opts.wide ? "-8 -6 88 86" : "0 -6 64 86";
  const shadow = opts.bust ? "" : `<ellipse class="sh" cx="32" cy="76" rx="15" ry="3.4" fill="#000" opacity=".4" filter="url(#${P}blur3)"/>`;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="100%" height="100%"${opts.title ? ` role="img" aria-label="${opts.title}"` : ` aria-hidden="true"`}>` +
    defs(P, role, look) +
    shadow +
    `<g class="hero-body">` +
    back(P, role, look) +
    legs(P, frame) +
    hand(19.5, 54) +
    body(P, role, look) +
    `<ellipse cx="32" cy="46" rx="11" ry="3" fill="#000" opacity=".35" filter="url(#${P}soft)"/>` +
    `<circle cx="32" cy="29" r="17.5" fill="url(#${P}skin)" ${O}/>` +
    `<path d="M46 22 Q50 30 46 39" fill="none" stroke="#fff" stroke-width="1.6" opacity=".25" stroke-linecap="round"/>` +
    `<ellipse cx="22.5" cy="31" rx="3.2" ry="2" transform="rotate(-30 22.5 31)" fill="url(#${P}gloss)" opacity=".55"/>` +
    face(P, role) +
    top(P, role, look) +
    `<g class="wpn"${swing}>${weapon(P, role)}${hand(45.5, 55)}</g>` +
    `</g></svg>`
  );
}

/** A data URL of a hero frame for the game's canvas: a wider box, so a swing is never cut off. */
export const heroDataUrl = (role: HeroRole, frame: HeroFrame): string =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(heroSvg(role, frame, { wide: true }))}`;

/** The game draws frames in this box: 88 x 86 units, with the hero's feet at y 76 of the -6..80 range. */
export const HERO_FRAME_BOX = { w: 88, h: 86, footY: 82, centerX: 40 } as const;
