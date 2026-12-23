/** Pure number, duration, countdown, path, TPS, and model-name formatting. */

import { normalizePath, stripControlChars } from "./sanitize.ts";

const EFFORT_SUFFIX_RE = /\s*\((?:low|med(?:ium)?|high|xhigh|max|min(?:imal)?)\)\s*$/i;
const SNAPSHOT_DATE_RE = /-\d{8}$/;
const DRIVE_ROOT_RE = /^[A-Za-z]:\/$/;

/** Last path component, preserving `/` and drive roots like `C:/`. */
export function pathBasename(input: string): string {
  const normalized = normalizePath(input);
  if (!normalized || normalized === "/" || DRIVE_ROOT_RE.test(normalized)) return normalized;
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

/**
 * Compact token count: `<1000` raw integer, `1_000..999_499` rounded `Nk`,
 * `>=999_500` promoted to `M` (exact multiples of `1_048_576` -> `NM`,
 * otherwise 1 decimal stripping `.0`). Returns `"?"` for non-finite or `<0`.
 */
export function fmtTokens(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "?";
  if (n >= 999_500) {
    if (n >= 1_048_576 && n % 1_048_576 === 0) return `${n / 1_048_576}M`;
    return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (n >= 999.5) return `${Math.round(n / 1000)}k`;
  return String(Math.round(n));
}

/**
 * Format duration in ms. Returns `"0m"` for `<1000ms` (Claude Code parity),
 * `Ns` under a minute, `Nm` under an hour, `Hh`/`HhMm` under a day, else `Dd`/`DdHh`.
 */
export function fmtDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 1000) return "0m";
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const minutes = Math.floor(totalSec / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remMin = minutes % 60;
  if (hours < 24) return remMin ? `${hours}h${remMin}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours ? `${days}d${remHours}h` : `${days}d`;
}

/**
 * Format a countdown in seconds: `<3600` -> `max(1, floor(s/60))m`,
 * `<86400` -> `HhMm` (keeps `0m`), else `DdHh` (keeps `0h`).
 */
export function fmtCountdown(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "1m";
  if (sec < 3600) return `${Math.max(1, Math.floor(sec / 60))}m`;
  if (sec < 86400) {
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    return `${h}h${m}m`;
  }
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  return `${d}d${h}h`;
}

/** One decimal below 100, integer above: `9.4t/s`, `42t/s`, `128t/s`. */
export function fmtTps(tps: number | null): string | null {
  if (tps === null || !Number.isFinite(tps) || tps <= 0) return null;
  const value = tps >= 100 ? String(Math.round(tps)) : tps.toFixed(1);
  return `${value.replace(/\.0$/, "")}t/s`;
}

/**
 * Preferred short model label. Uses `displayName` when non-empty and not `"null"`,
 * otherwise falls back to `id` (dropping provider prefix and `-YYYYMMDD` date).
 * Always strips a trailing `(effort)` suffix.
 */
export function shortModel(id?: string, displayName?: string): string {
  const cleanDisplay = typeof displayName === "string" ? stripControlChars(displayName).trim() : "";
  if (cleanDisplay && cleanDisplay.toLowerCase() !== "null") {
    return cleanDisplay.replace(EFFORT_SUFFIX_RE, "").trim();
  }
  const cleanId = typeof id === "string" ? stripControlChars(id).trim() : "";
  if (!cleanId || cleanId.toLowerCase() === "null") return "";
  const tail = cleanId.split("/").filter(Boolean).pop() ?? cleanId;
  return tail.replace(SNAPSHOT_DATE_RE, "").replace(EFFORT_SUFFIX_RE, "").trim();
}
