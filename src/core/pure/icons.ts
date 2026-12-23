/** Icon sets and context gauge helper. Five-digit codepoints use `\u{...}`. */

import type { IconSet } from "./types.ts";

export type Icons = {
  effort: string;
  git: string;
  context: readonly [string, string, string, string];
  quota5h: string;
  quota7d: string;
  duration: string;
  cache: string;
  tps: string;
};

const NERD: Icons = {
  effort: "\u{F09D1}", // nf-md-brain
  git: "\u{F418}", // nf-oct-git_branch
  context: ["\u{F0873}", "\u{F0875}", "\u{F029A}", "\u{F0874}"], // empty, low, mid, full
  quota5h: "\u{F0150}", // nf-md-clock_outline
  quota7d: "\u{F00ED}", // nf-md-calendar
  duration: "\u{F051B}", // nf-md-timer
  cache: "\u{F0E7}", // nf-fa-bolt
  tps: "\u{F04C5}", // nf-md-speedometer
};

const EMOJI: Icons = {
  effort: "🧠",
  git: "⎇",
  context: ["○", "◔", "◑", "●"],
  quota5h: "⏱",
  quota7d: "📅",
  duration: "⏳",
  cache: "⚡",
  tps: "⚡",
};

const NONE: Icons = {
  effort: "",
  git: "",
  context: ["", "", "", ""],
  quota5h: "",
  quota7d: "",
  duration: "",
  cache: "",
  tps: "",
};

/** Return the glyph table for `"nerd"` (default), `"emoji"`, or `"none"`. */
export function iconsFor(set: IconSet = "nerd"): Icons {
  if (set === "emoji") return EMOJI;
  if (set === "none") return NONE;
  return NERD;
}

/** Pick the context gauge glyph for a percentage: `<20`, `<50`, `<85`, `>=85`. */
export function contextGauge(pct: number, set: IconSet = "nerd"): string {
  const { context } = iconsFor(set);
  if (pct >= 85) return context[3];
  if (pct >= 50) return context[2];
  if (pct >= 20) return context[1];
  return context[0];
}
