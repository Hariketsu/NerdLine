/** Control-character, ANSI escape, path, and cycle-mode sanitization. */

const OSC_RE = /(?:\x1b\]|\x9d)[^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c)/g;
const CSI_RE = /(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g;
const ESC_2_RE = /\x1b[@-Z\\-_]/g;
const CTRL_RE = /[\x00-\x1f\x7f-\x9f]/g;

/** Strip ANSI CSI/OSC/ESC sequences and C0/C1/DEL control characters. */
export function stripControlChars(input: string): string {
  return input
    .replace(OSC_RE, "")
    .replace(CSI_RE, "")
    .replace(ESC_2_RE, "")
    .replace(CTRL_RE, "");
}

/**
 * Normalize a filesystem path: strip CR, convert backslashes to forward slashes,
 * and trim trailing slashes except for `/` and drive roots like `C:/`.
 */
export function normalizePath(input: string): string {
  const cleaned = input.replace(/\r/g, "").replace(/\\/g, "/");
  if (!cleaned) return "";
  if (/^\/+$/.test(cleaned)) return "/";
  const driveRoot = /^([A-Za-z]:)\/+$/.exec(cleaned);
  if (driveRoot?.[1]) return `${driveRoot[1]}/`;
  return cleaned.replace(/\/+$/, "");
}

const CYCLE_MODE_RE = /^[a-z][a-z0-9-]{0,23}$/;

/** Return a safe lowercase cycle mode identifier, or undefined if invalid. */
export function sanitizeCycleMode(input: unknown): string | undefined {
  return typeof input === "string" && CYCLE_MODE_RE.test(input) ? input : undefined;
}
