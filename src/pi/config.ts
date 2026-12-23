/**
 * Configuration for the pi status line extension.
 *
 * Reads from pi's settings under the `statusline` key, falling back to the
 * `nerdline` alias (`statusline` takes precedence when both exist):
 *
 *   { "statusline": { "segments": ["model", "git", "context"], "icons": "emoji" } }
 *
 * Legacy segment ID `"thinking"` is mapped to `"effort"`.
 * Unknown keys and wrong types are ignored rather than failing the extension.
 */

import type { IconSet, SegmentId, StyleMode } from "../core/pure/types.ts";

export interface StatuslineConfig {
  enabled: boolean;
  segments: SegmentId[];
  separator: string;
  modelNames: Record<string, string>;
  showStatuses: boolean;
  icons: IconSet;
  style: StyleMode;
  /** Draw context usage as a ten-cell bar. */
  contextBar: boolean;
  /** How often the elapsed-time segment redraws. */
  tickMs: number;
  /** How long a git snapshot stays fresh. */
  gitTtlMs: number;
}

export const KNOWN_SEGMENTS: readonly SegmentId[] = [
  "model",
  "effort",
  "mode",
  "dir",
  "git",
  "diff",
  "context",
  "cache",
  "quota",
  "tps",
  "duration",
  "statuses",
];

const DEFAULT_SEGMENTS: readonly SegmentId[] = [
  "model",
  "effort",
  "dir",
  "git",
  "diff",
  "context",
  "cache",
  "tps",
  "duration",
  "statuses",
];

const LEGACY_SEGMENT_ALIASES: Record<string, SegmentId> = {
  thinking: "effort",
};

export function defaultSeparator(style: StyleMode): string {
  return style === "chips" ? " " : " · ";
}

export const DEFAULTS: StatuslineConfig = {
  enabled: true,
  segments: [...DEFAULT_SEGMENTS],
  separator: defaultSeparator("text"),
  modelNames: {},
  showStatuses: true,
  icons: "nerd",
  style: "text",
  contextBar: false,
  tickMs: 1000,
  gitTtlMs: 5000,
};

export function loadConfig(pi: { getSettings?: () => unknown }): StatuslineConfig {
  const settings = safeCall(pi);
  const raw = isRecord(settings?.statusline)
    ? settings.statusline
    : isRecord(settings?.nerdline)
      ? settings.nerdline
      : null;
  if (!raw) {
    return {
      ...DEFAULTS,
      segments: [...DEFAULT_SEGMENTS],
      modelNames: {},
      separator: defaultSeparator(DEFAULTS.style),
    };
  }

  const style = parseStyle(raw.style);
  return {
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : DEFAULTS.enabled,
    segments: parseSegments(raw.segments) ?? [...DEFAULT_SEGMENTS],
    separator: typeof raw.separator === "string" ? raw.separator : defaultSeparator(style),
    modelNames: parseModelNames(raw.modelNames),
    showStatuses: typeof raw.showStatuses === "boolean" ? raw.showStatuses : DEFAULTS.showStatuses,
    icons: parseIcons(raw.icons),
    style,
    contextBar: typeof raw.contextBar === "boolean" ? raw.contextBar : DEFAULTS.contextBar,
    tickMs: clampMs(raw.tickMs, DEFAULTS.tickMs, 250, 10_000),
    gitTtlMs: clampMs(raw.gitTtlMs, DEFAULTS.gitTtlMs, 500, 60_000),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function safeCall(pi: { getSettings?: () => unknown }): Record<string, unknown> | null {
  try {
    const settings = pi.getSettings?.();
    return isRecord(settings) ? settings : null;
  } catch {
    return null;
  }
}

function parseSegments(value: unknown): SegmentId[] | null {
  if (!Array.isArray(value)) return null;
  const seen = new Set<SegmentId>();
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const mapped = LEGACY_SEGMENT_ALIASES[entry] ?? entry;
    if ((KNOWN_SEGMENTS as readonly string[]).includes(mapped)) {
      seen.add(mapped as SegmentId);
    }
  }
  return seen.size > 0 ? [...seen] : null;
}

function parseModelNames(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, name] of Object.entries(value)) {
    if (typeof name === "string" && name) out[key] = name;
  }
  return out;
}

function parseIcons(value: unknown): IconSet {
  return value === "emoji" || value === "none" || value === "nerd" ? value : DEFAULTS.icons;
}

function parseStyle(value: unknown): StyleMode {
  return value === "chips" || value === "text" || value === "theme" ? value : DEFAULTS.style;
}

function clampMs(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}
