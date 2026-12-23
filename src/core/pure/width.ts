/** ANSI-aware grapheme display width measurement and truncation. */

const ANSI_RE = /(?:\x1b\]|\x9d)[^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c)|(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]|\x1b[@-Z\\-_]/g;
const PRINTABLE_ASCII_RE = /^[\x20-\x7e]*$/;
const ZERO_WIDTH_RE = /^[\p{M}\p{Cf}\x00-\x1f\x7f-\x9f\u200B-\u200F\uFE00-\uFE0F\u{E0100}-\u{E01EF}]$/u;
const EMOJI_PRES_RE = /\p{Emoji_Presentation}/u;
const REGIONAL_INDICATOR_RE = /[\u{1F1E6}-\u{1F1FF}]{2}/u;
const SEGMENTER = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function isPrivateUse(cp: number): boolean {
  return (
    (cp >= 0xe000 && cp <= 0xf8ff) ||
    (cp >= 0xf0000 && cp <= 0xffffd) ||
    (cp >= 0x100000 && cp <= 0x10fffd)
  );
}

function isWideCodePoint(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    cp === 0x2329 ||
    cp === 0x232a ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3040 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1f64f) ||
    (cp >= 0x1f680 && cp <= 0x1f6ff) ||
    (cp >= 0x1f900 && cp <= 0x1f9ff) ||
    (cp >= 0x1fa00 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x2fffd) ||
    (cp >= 0x30000 && cp <= 0x3fffd)
  );
}

function graphemeWidth(segment: string): number {
  const cp = segment.codePointAt(0);
  if (cp === undefined) return 0;
  // Fast ASCII printable check
  if (segment.length === 1 && cp >= 0x20 && cp <= 0x7e) return 1;
  // Nerd Font / Private Use Area glyphs occupy 1 terminal column
  if (isPrivateUse(cp)) return 1;
  // All-zero-width cluster (combining marks, controls, format chars, variation selectors)
  if ([...segment].every((ch) => ZERO_WIDTH_RE.test(ch))) return 0;
  // Explicit text vs emoji presentation selectors
  if (segment.includes("\uFE0E")) return 1;
  if (segment.includes("\uFE0F")) return 2;
  if (REGIONAL_INDICATOR_RE.test(segment)) return 2;
  if (EMOJI_PRES_RE.test(segment)) return 2;
  if (isWideCodePoint(cp)) return 2;
  return 1;
}

/** Measure visible terminal columns, ignoring ANSI CSI/OSC escape sequences. */
export function visibleWidth(text: string): number {
  if (PRINTABLE_ASCII_RE.test(text)) return text.length;
  const plain = text.replace(ANSI_RE, "");
  if (PRINTABLE_ASCII_RE.test(plain)) return plain.length;
  let width = 0;
  for (const { segment } of SEGMENTER.segment(plain)) {
    width += graphemeWidth(segment);
  }
  return width;
}

/** Check whether an escape sequence opens/updates SGR styling or resets it. */
function updateSgrState(esc: string, active: boolean): boolean {
  if (!esc.startsWith("\x1b[") || !esc.endsWith("m")) return active;
  const params = esc.slice(2, -1);
  if (params === "" || params === "0") return false;
  return true;
}

/**
 * Truncate `text` to at most `width` visible columns, preserving ANSI sequences.
 * Appends `"…"` when cut (if `width >= 1`) and closes active SGR styling with `\x1b[0m`.
 */
export function truncateToWidth(text: string, width: number): string {
  if (width <= 0) return "";
  if (visibleWidth(text) <= width) return text;
  if (width === 1) return "…";

  const budget = width - 1;
  let out = "";
  let used = 0;
  let activeStyle = false;
  let lastIndex = 0;
  ANSI_RE.lastIndex = 0;

  while (true) {
    const match = ANSI_RE.exec(text);
    const chunkEnd = match ? match.index : text.length;
    if (chunkEnd > lastIndex) {
      const chunk = text.slice(lastIndex, chunkEnd);
      for (const { segment } of SEGMENTER.segment(chunk)) {
        const w = graphemeWidth(segment);
        if (used + w > budget) {
          return `${out}…${activeStyle ? "\x1b[0m" : ""}`;
        }
        out += segment;
        used += w;
      }
    }
    if (!match) break;
    const esc = match[0];
    out += esc;
    activeStyle = updateSgrState(esc, activeStyle);
    lastIndex = match.index + esc.length;
  }

  return `${out}…${activeStyle ? "\x1b[0m" : ""}`;
}
