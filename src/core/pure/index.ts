export * from "./types.ts";
export { normalizePath, sanitizeCycleMode, stripControlChars } from "./sanitize.ts";
export { fmtCountdown, fmtDuration, fmtTokens, fmtTps, pathBasename, shortModel } from "./format.ts";
export { contextGauge, iconsFor } from "./icons.ts";
export type { Icons } from "./icons.ts";
export {
  CHIPS_DARK,
  CHIPS_LIGHT,
  TEXT_DARK,
  TEXT_LIGHT,
  detectAppearance,
  detectColorDepth,
  paintChip,
  paintRole,
  paintText,
} from "./palette.ts";
export type { ChipColor, Rgb } from "./palette.ts";
export { truncateToWidth, visibleWidth } from "./width.ts";
export { DEFAULT_ORDER, PRIORITY, buildSegments } from "./segments.ts";
export { groupRuns, renderSegments, renderSnapshot } from "./render.ts";
export * from "./tps.ts";
