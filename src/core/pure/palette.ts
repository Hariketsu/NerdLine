/** Gruvbox dark/light palettes, color depth/appearance detection, and ANSI painting. */

import type { Appearance, ColorDepth, Part, Role } from "./types.ts";

export type Rgb = readonly [number, number, number];

export interface ChipColor {
  bg: Rgb;
  fg: Rgb;
}

const CHIP_INK: Rgb = [251, 241, 199];

export const CHIPS_DARK: Record<Role, ChipColor> = {
  accent: { bg: [69, 133, 136], fg: CHIP_INK },
  path: { bg: [104, 157, 106], fg: [29, 32, 33] },
  vcs: { bg: [177, 98, 134], fg: CHIP_INK },
  speed: { bg: [175, 58, 3], fg: CHIP_INK },
  text: { bg: [80, 73, 69], fg: CHIP_INK },
  muted: { bg: [60, 56, 54], fg: [213, 196, 161] },
  dim: { bg: [50, 48, 47], fg: [168, 153, 132] },
  success: { bg: [152, 151, 26], fg: [29, 32, 33] },
  error: { bg: [204, 36, 29], fg: CHIP_INK },
  warning: { bg: [215, 153, 33], fg: [29, 32, 33] },
};

export const CHIPS_LIGHT: Record<Role, ChipColor> = {
  accent: { bg: [7, 102, 120], fg: CHIP_INK },
  path: { bg: [66, 123, 88], fg: CHIP_INK },
  vcs: { bg: [143, 63, 113], fg: CHIP_INK },
  speed: { bg: [175, 58, 3], fg: CHIP_INK },
  text: { bg: [213, 196, 161], fg: [60, 56, 54] },
  muted: { bg: [235, 219, 178], fg: [124, 111, 100] },
  dim: { bg: [242, 229, 188], fg: [146, 131, 116] },
  success: { bg: [121, 116, 14], fg: CHIP_INK },
  error: { bg: [157, 0, 6], fg: CHIP_INK },
  warning: { bg: [181, 118, 20], fg: CHIP_INK },
};

export const TEXT_DARK: Record<Role, Rgb> = {
  accent: [131, 165, 152],
  path: [142, 192, 124],
  vcs: [211, 134, 155],
  speed: [254, 128, 25],
  text: [235, 219, 178],
  muted: [168, 153, 132],
  dim: [146, 131, 116],
  success: [184, 187, 38],
  error: [251, 73, 52],
  warning: [250, 189, 47],
};

export const TEXT_LIGHT: Record<Role, Rgb> = {
  accent: [69, 133, 136], // #458588
  path: [104, 157, 106], // #689D6A
  vcs: [177, 98, 134], // #B16286
  speed: [175, 58, 3], // #AF3A03
  text: [60, 56, 54], // #3C3836
  muted: [107, 107, 107], // #6B6B6B
  dim: [138, 138, 138], // #8A8A8A
  success: [152, 151, 26], // #98971A
  error: [204, 36, 29], // #CC241D
  warning: [215, 153, 33], // #D79921
};

const BASIC_TERM_RE = /^(?:dumb|xterm|xterm-color|screen|tmux|vt\d+|ansi|linux|cons25|cygwin)$/;

/** Detect terminal color depth from an env map (defaults to `"truecolor"`). */
export function detectColorDepth(env?: Record<string, string | undefined>): ColorDepth {
  if (!env) return "truecolor";
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return "none";
  const colorTerm = (env.COLORTERM ?? "").toLowerCase();
  if (colorTerm === "truecolor" || colorTerm === "24bit") return "truecolor";
  const term = (env.TERM ?? "").toLowerCase();
  if (term === "dumb") return "16";
  if (term.includes("256color")) return "256";
  if (BASIC_TERM_RE.test(term)) return "16";
  return "truecolor";
}

/** Detect dark vs light appearance from `NERDLINE_APPEARANCE` or `COLORFGBG`. */
export function detectAppearance(env?: Record<string, string | undefined>): Appearance {
  const explicit = env?.NERDLINE_APPEARANCE?.toLowerCase();
  if (explicit === "light" || explicit === "dark") return explicit;
  const cfg = env?.COLORFGBG;
  if (cfg) {
    const last = cfg.split(";").pop();
    const bg = last !== undefined && last !== "" ? Number.parseInt(last, 10) : Number.NaN;
    if (Number.isFinite(bg) && bg >= 7 && bg <= 15) return "light";
  }
  return "dark";
}

function rgbTo256(rgb: Rgb): number {
  const [r, g, b] = rgb;
  if (r === g && g === b) {
    if (r < 8) return 16;
    if (r > 248) return 231;
    return Math.round(((r - 8) / 247) * 24) + 232;
  }
  const ri = Math.round((r / 255) * 5);
  const gi = Math.round((g / 255) * 5);
  const bi = Math.round((b / 255) * 5);
  return 16 + 36 * ri + 6 * gi + bi;
}

const ANSI_16: readonly { code: number; rgb: Rgb }[] = [
  { code: 30, rgb: [0, 0, 0] },
  { code: 31, rgb: [170, 0, 0] },
  { code: 32, rgb: [0, 170, 0] },
  { code: 33, rgb: [170, 85, 0] },
  { code: 34, rgb: [0, 0, 170] },
  { code: 35, rgb: [170, 0, 170] },
  { code: 36, rgb: [0, 170, 170] },
  { code: 37, rgb: [170, 170, 170] },
  { code: 90, rgb: [85, 85, 85] },
  { code: 91, rgb: [255, 85, 85] },
  { code: 92, rgb: [85, 255, 85] },
  { code: 93, rgb: [255, 255, 85] },
  { code: 94, rgb: [85, 85, 255] },
  { code: 95, rgb: [255, 85, 255] },
  { code: 96, rgb: [85, 255, 255] },
  { code: 97, rgb: [255, 255, 255] },
];

function rgbTo16Fg(rgb: Rgb): number {
  let bestCode = 37;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const entry of ANSI_16) {
    const dr = rgb[0] - entry.rgb[0];
    const dg = rgb[1] - entry.rgb[1];
    const db = rgb[2] - entry.rgb[2];
    const dist = dr * dr + dg * dg + db * db;
    if (dist < bestDist) {
      bestDist = dist;
      bestCode = entry.code;
    }
  }
  return bestCode;
}

function fgSgr(rgb: Rgb, depth: ColorDepth): string {
  if (depth === "truecolor") return `38;2;${rgb[0]};${rgb[1]};${rgb[2]}`;
  if (depth === "256") return `38;5;${rgbTo256(rgb)}`;
  return `${rgbTo16Fg(rgb)}`;
}

function bgSgr(rgb: Rgb, depth: ColorDepth): string {
  if (depth === "truecolor") return `48;2;${rgb[0]};${rgb[1]};${rgb[2]}`;
  if (depth === "256") return `48;5;${rgbTo256(rgb)}`;
  return `${rgbTo16Fg(rgb) + 10}`;
}

/** Paint foreground-only parts, grouping adjacent parts with the same role and weight. */
export function paintText(parts: Part[], appearance: Appearance, depth: ColorDepth): string {
  const nonEmpty = parts.filter((part) => part.text.length > 0);
  if (nonEmpty.length === 0) return "";
  if (depth === "none") return nonEmpty.map((part) => part.text).join("");
  const palette = appearance === "light" ? TEXT_LIGHT : TEXT_DARK;

  const out: string[] = [];
  let i = 0;
  while (i < nonEmpty.length) {
    const first = nonEmpty[i]!;
    const bold = Boolean(first.bold);
    let text = first.text;
    i += 1;
    while (i < nonEmpty.length) {
      const next = nonEmpty[i]!;
      if (next.role === first.role && Boolean(next.bold) === bold) {
        text += next.text;
        i += 1;
      } else {
        break;
      }
    }
    const rgb = palette[first.role];
    out.push(`\x1b[${bold ? "1;" : ""}${fgSgr(rgb, depth)}m${text}\x1b[0m`);
  }
  return out.join("");
}

/** Paint one chip run with a closed background/foreground SGR sequence. */
export function paintChip(parts: Part[], appearance: Appearance, depth: ColorDepth): string {
  const nonEmpty = parts.filter((part) => part.text.length > 0);
  if (nonEmpty.length === 0) return "";
  if (depth === "none") return nonEmpty.map((part) => part.text).join("");
  const role = nonEmpty[0]!.role;
  const chip = (appearance === "light" ? CHIPS_LIGHT : CHIPS_DARK)[role];
  const fg = fgSgr(chip.fg, depth);
  const bg = bgSgr(chip.bg, depth);
  const body = nonEmpty
    .map((part) => `${part.bold ? "\x1b[1m" : ""}\x1b[${fg}m${part.text}`)
    .join("");
  return `\x1b[${bg}m${body}\x1b[0m`;
}

/** Paint a single text string using a semantic role. */
export function paintRole(
  text: string,
  role: Role,
  appearance: Appearance = "dark",
  depth: ColorDepth = "truecolor",
): string {
  if (!text) return "";
  return paintText([{ text, role }], appearance, depth);
}
