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
const SKIN = "#F6CFA8";
const SKIN_SHADE = "#E3A97F";
/** Outline attributes; `w` is the stroke width. */
const ol = (w = 2) => `stroke="${INK}" stroke-width="${w}" stroke-linejoin="round" stroke-linecap="round"`;
const O = ol();

/** Legs and boots for one frame. The hero faces right; the game flips it to face left. */
function legs(frame: HeroFrame, look: Look): string {
  const leg = (x: number, y: number, h: number, r = 0) =>
    `<g transform="rotate(${r} ${x + 3.5} ${y})"><rect x="${x}" y="${y}" width="7" height="${h}" rx="3" fill="${look.shade}" ${O}/><rect x="${x - 0.5}" y="${y + h - 5}" width="8.5" height="5.5" rx="2.5" fill="#3A2A30" ${O}/></g>`;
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
function back(role: HeroRole, look: Look): string {
  switch (role) {
    case "operator":
      return `<path d="M21 46 Q32 42 43 46 L49 70 Q32 76 15 70 Z" fill="${look.shade}" ${O}/>`;
    case "red_team":
      return `<path d="M17 22 Q8 24 4 32 Q10 30 13 31 Q8 36 7 42 Q14 36 19 27 Z" fill="${look.main}" ${O}/>`;
    case "tester":
      return `<rect x="14" y="40" width="7" height="20" rx="3" transform="rotate(-18 17 50)" fill="#7A4A26" ${O}/><path d="M13 38 l3 -6 l3 6 M17 37 l3 -6 l3 6" fill="none" stroke="${look.accent}" stroke-width="2.4" stroke-linecap="round"/>`;
    default:
      return "";
  }
}

function body(role: HeroRole, look: Look): string {
  const tunic = `<path d="M21 50 Q21 44 27 44 H37 Q43 44 43 50 L45.5 62 Q45.5 64.5 43 64.5 H21 Q18.5 64.5 18.5 62 Z" fill="${look.main}" ${O}/>`;
  const shade = `<path d="M33 45 H37 Q42.5 45 42.5 50 L44.5 62 Q44.5 63.5 43 63.5 H34 Z" fill="${look.shade}" opacity=".55"/>`;
  const belt = `<rect x="19.5" y="55" width="25" height="3.6" rx="1.4" fill="${role === "builder" ? "#C9CED8" : "#3A2A30"}"/><rect x="29.5" y="54.3" width="5" height="5" rx="1.2" fill="${look.accent}" ${ol(1.4)}/>`;
  const extra =
    role === "builder"
      ? `<path d="M24 44.5 Q32 49 40 44.5 L40 50 Q32 53 24 50 Z" fill="#C9CED8" ${ol(1.6)}/>`
      : role === "operator"
        ? `<path d="M27 44.5 L32 51 L37 44.5" fill="none" stroke="${look.accent}" stroke-width="2.2"/>`
        : role === "planner"
          ? `<path d="M22 60 Q32 63 42 60" fill="none" stroke="${look.accent}" stroke-width="1.8"/><circle cx="26" cy="50" r="1.3" fill="${look.accent}"/><circle cx="37" cy="52" r="1.1" fill="${look.accent}"/>`
          : "";
  return tunic + shade + extra + belt;
}

/** What the hero holds in the front hand. Swings while the agent works. */
function weapon(role: HeroRole, look: Look): string {
  switch (role) {
    case "operator":
      return `<rect x="44" y="30" width="3.4" height="30" rx="1.6" fill="#8A5A2B" ${ol(1.6)}/><circle cx="45.7" cy="28" r="5" fill="${look.accent}" ${O}/><circle cx="45.7" cy="28" r="2.4" fill="#C08CFF"/>`;
    case "planner":
      return `<rect x="44.2" y="34" width="3" height="26" rx="1.4" fill="#5A3B2A" ${ol(1.6)}/><path d="M45.7 22 l2.6 5.4 l5.9 .8 l-4.3 4.1 l1 5.8 l-5.2 -2.8 l-5.2 2.8 l1 -5.8 l-4.3 -4.1 l5.9 -.8 z" fill="${look.accent}" ${ol(1.6)}/>`;
    case "builder":
      return `<rect x="44.3" y="32" width="3.4" height="28" rx="1.6" fill="#8A5A2B" ${ol(1.6)}/><rect x="37" y="24" width="18" height="11" rx="2.5" fill="#C9CED8" ${O}/><rect x="37.5" y="31" width="17" height="3" rx="1.5" fill="#8C93A3"/>`;
    case "tester":
      return `<rect x="44.3" y="40" width="3.4" height="18" rx="1.6" fill="#7A4A26" ${ol(1.6)}/><circle cx="46" cy="33" r="8" fill="#BFEFFF" fill-opacity=".55" ${ol(2.4)}/><path d="M42.5 30 Q44 28 46.5 28" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/>`;
    case "red_team":
      return `<rect x="43.6" y="50" width="4.6" height="8" rx="1.5" fill="#3A2A30" ${ol(1.6)}/><rect x="41" y="48.5" width="10" height="3" rx="1.5" fill="${look.accent}" ${ol(1.4)}/><path d="M44 48.5 L46 28 Q50 36 49 48.5 Z" fill="#E6E9F0" ${ol(1.6)}/>`;
  }
}

function face(role: HeroRole): string {
  const eyes = `<ellipse cx="25.5" cy="31.5" rx="2.7" ry="3.5" fill="${INK}"/><ellipse cx="38.5" cy="31.5" rx="2.7" ry="3.5" fill="${INK}"/><circle cx="26.5" cy="30.2" r="1.1" fill="#fff"/><circle cx="39.5" cy="30.2" r="1.1" fill="#fff"/>`;
  const blush = `<ellipse cx="21.5" cy="36.5" rx="3" ry="1.8" fill="#F48FA0" opacity=".5"/><ellipse cx="42.5" cy="36.5" rx="3" ry="1.8" fill="#F48FA0" opacity=".5"/>`;
  const mouth = role === "red_team" ? "" : `<path d="M30 37.5 Q32 39.6 34 37.5" fill="none" stroke="${INK}" stroke-width="1.6" stroke-linecap="round"/>`;
  return eyes + blush + mouth;
}

/** Hair, hat or helmet: drawn over the head. */
function top(role: HeroRole, look: Look): string {
  switch (role) {
    case "operator":
      return (
        `<path d="M15 30 Q13 12 32 10 Q51 12 49 30 Q46 22 40 21 Q34 25 26 22 Q19 23 15 30 Z" fill="${look.hair}" ${O}/>` +
        `<path d="M20 17 L22 9 L27 14 L32 6 L37 14 L42 9 L44 17 Q32 13 20 17 Z" fill="${look.accent}" ${O}/><circle cx="32" cy="12.5" r="2" fill="#C08CFF"/>`
      );
    case "planner":
      return (
        `<path d="M15 31 Q14 20 22 20 L42 20 Q50 20 49 31 Q45 25 40 25 Q34 28 28 25 Q20 25 15 31 Z" fill="${look.hair}" ${O}/>` +
        `<ellipse cx="32" cy="20" rx="23" ry="5" fill="${look.main}" ${O}/>` +
        `<path d="M19 19 Q23 6 34 0 Q45 -4 52 2 Q44 3 42 9 Q44 14 45 19 Q32 22 19 19 Z" fill="${look.main}" ${O}/>` +
        `<path d="M21 17.5 Q32 20 44 17.5" fill="none" stroke="${look.accent}" stroke-width="2.6"/>` +
        `<path d="M33 9 l1.2 2.4 l2.6 .4 l-1.9 1.8 l.5 2.6 l-2.4 -1.3 l-2.4 1.3 l.5 -2.6 l-1.9 -1.8 l2.6 -.4 z" fill="${look.accent}"/>`
      );
    case "builder":
      return (
        `<path d="M14 31 Q13 10 32 9 Q51 10 50 31 L46 31 Q46 22 32 22 Q18 22 18 31 Z" fill="#C9CED8" ${O}/>` +
        `<path d="M18 24 Q32 19 46 24" fill="none" stroke="#8C93A3" stroke-width="2.4"/>` +
        `<path d="M30 9 Q32 -2 42 2 Q36 4 35 9 Z" fill="${look.accent}" ${O}/>` +
        `<circle cx="16.5" cy="29" r="1.6" fill="#8C93A3"/><circle cx="47.5" cy="29" r="1.6" fill="#8C93A3"/>`
      );
    case "tester":
      return (
        `<path d="M12 40 Q8 12 32 9 Q56 12 52 40 Q49 30 47 26 Q40 21 32 22 Q24 21 17 26 Q15 30 12 40 Z" fill="${look.main}" ${O}/>` +
        `<path d="M19 27 Q24 22 32 23 Q38 22 43 25 Q38 24 33 26 Q26 25 19 27 Z" fill="${look.hair}"/>` +
        `<path d="M32 9 Q38 4 44 6 Q40 8 39 11 Z" fill="${look.shade}" ${ol(1.6)}/>`
      );
    case "red_team":
      return (
        `<path d="M15 28 L13 16 L19 20 L20 10 L26 16 L30 6 L34 15 L40 8 L42 17 L49 14 L48 27 Q40 21 32 22 Q22 21 15 28 Z" fill="${look.hair}" ${O}/>` +
        `<rect x="14.5" y="21" width="35" height="6" rx="2.6" fill="${look.main}" ${O}/><rect x="28.5" y="21.6" width="7" height="4.8" rx="1.4" fill="#C9CED8"/>` +
        `<path d="M17 36 Q32 42 47 36 L46.5 41 Q32 48 17.5 41 Z" fill="${look.shade}" ${ol(1.6)}/>`
      );
  }
}

/**
 * The full hero as an SVG string. `frame` changes the legs and the weapon: idle stands, walkA/walkB
 * step, jump tucks, attack swings the weapon forward. The weapon group has class "wpn" so CSS can swing it.
 */
export function heroSvg(role: HeroRole, frame: HeroFrame = "idle", opts: { bust?: boolean; wide?: boolean; title?: string } = {}): string {
  const look = HERO_LOOKS[role];
  const swing = frame === "attack" ? ` transform="rotate(64 45.5 55)"` : frame === "jump" ? ` transform="rotate(-18 45.5 55)"` : "";
  const hand = (x: number, y: number) => `<circle cx="${x}" cy="${y}" r="4" fill="${SKIN}" ${ol(1.8)}/>`;
  const viewBox = opts.bust ? "11 2 42 42" : opts.wide ? "-8 -6 88 86" : "0 -6 64 86";
  const shadow = opts.bust ? "" : `<ellipse class="sh" cx="32" cy="76" rx="14" ry="3" fill="#000" opacity=".28"/>`;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="100%" height="100%"${opts.title ? ` role="img" aria-label="${opts.title}"` : ` aria-hidden="true"`}>` +
    shadow +
    `<g class="hero-body">` +
    back(role, look) +
    legs(frame, look) +
    hand(19.5, 54) +
    body(role, look) +
    `<circle cx="32" cy="29" r="17.5" fill="${SKIN}" ${O}/>` +
    `<path d="M20 38 Q32 48 44 38 Q40 45 32 46 Q24 45 20 38 Z" fill="${SKIN_SHADE}" opacity=".5"/>` +
    face(role) +
    top(role, look) +
    `<g class="wpn"${swing}>${weapon(role, look)}${hand(45.5, 55)}</g>` +
    `</g></svg>`
  );
}

/** A data URL of a hero frame for the game's canvas: a wider box, so a swing is never cut off. */
export const heroDataUrl = (role: HeroRole, frame: HeroFrame): string =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(heroSvg(role, frame, { wide: true }))}`;

/** The game draws frames in this box: 88 x 86 units, with the hero's feet at y 76 of the -6..80 range. */
export const HERO_FRAME_BOX = { w: 88, h: 86, footY: 82, centerX: 40 } as const;
