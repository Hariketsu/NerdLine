/** 4-stage responsive status line renderer. Pure: no Node imports. */

import { paintChip, paintText } from "./palette.ts";
import { buildSegments } from "./segments.ts";
import type { BuildSegmentsOptions, Part, RenderOptions, Segment, Snapshot } from "./types.ts";
import { truncateToWidth, visibleWidth } from "./width.ts";

/** Consecutive parts with the same role form one painted run. */
export function groupRuns(parts: Part[]): Part[][] {
  const runs: Part[][] = [];
  for (const part of parts) {
    if (!part.text) continue;
    const current = runs.at(-1);
    if (current?.[0]?.role === part.role) current.push(part);
    else runs.push([part]);
  }
  return runs;
}

interface Candidate {
  segment: Segment;
  text: string;
  /** Unshortened text, captured before minWidth labels are truncated. */
  full: string;
}

/**
 * Render segments within `options.width` using the 4-stage fitter:
 * 1. `compactParts`
 * 2. drop optional segments without `minWidth`
 * 3. squeeze segments with `minWidth`
 * 4. drop remaining low-priority segments (re-expanding survivors), then hard truncate.
 *
 * When `options.width === null`, renders the full line without truncation.
 */
export function renderSegments(segments: Segment[], options: RenderOptions): string {
  if (segments.length === 0) return "";
  const width = options.width;
  if (width !== null && width <= 0) return "";

  const style = options.style ?? "text";
  const appearance = options.appearance ?? "dark";
  const colorDepth = options.colorDepth ?? "truecolor";
  const separator = options.separator ?? (style === "chips" ? " " : " · ");
  const vis = options.visibleWidth ?? visibleWidth;
  const trunc = options.truncate ?? truncateToWidth;
  const paint =
    options.paint ??
    ((parts: Part[], chip: boolean): string =>
      style === "chips" && chip
        ? paintChip(parts, appearance, colorDepth)
        : paintText(parts, appearance, colorDepth));

  const draw = (segment: Segment, parts = segment.parts): string =>
    groupRuns(parts)
      .map((run) => paint(run, segment.chip !== false))
      .join(" ");

  const kept: Candidate[] = segments.map((segment) => ({
    segment,
    text: draw(segment),
    full: "",
  }));

  const pad = paint([{ text: separator, role: "dim" }], false);
  const priority = (segment: Segment): number => segment.priority ?? (segment.optional ? 0 : 100);
  const low = [...kept].reverse().sort((a, b) => priority(a.segment) - priority(b.segment));
  const high = [...low].reverse();

  const joiner = (prev: Candidate, curr: Candidate): string => {
    if (curr.segment.joinWithPrev === "space" && style !== "chips") return " ";
    // Also preserve direct space-joining only when there is a previous kept segment (checked by caller).
    void prev;
    return pad;
  };

  const size = (): number => {
    let total = 0;
    for (let i = 0; i < kept.length; i++) {
      if (i > 0) total += vis(joiner(kept[i - 1]!, kept[i]!));
      total += vis(kept[i]!.text);
    }
    return total;
  };

  const output = (): string => {
    let out = "";
    for (let i = 0; i < kept.length; i++) {
      if (i > 0) out += joiner(kept[i - 1]!, kept[i]!);
      out += kept[i]!.text;
    }
    return out;
  };

  const finalize = (line: string): string => {
    if (options.cliLineGuard && line.length > 0) return `\x1b[0m${line}\x1b[0m`;
    return line;
  };

  if (width === null) return finalize(output());

  const remove = (item: Candidate): void => {
    const index = kept.indexOf(item);
    if (index >= 0) kept.splice(index, 1);
  };

  const squeeze = (): void => {
    for (const item of low) {
      const minimum = item.segment.minWidth;
      if (minimum === undefined) continue;
      const current = vis(item.text);
      const target = Math.max(minimum, current - (size() - width));
      if (target < current) item.text = trunc(item.text, target);
      if (size() <= width) return;
    }
  };

  const expand = (): void => {
    for (const item of high) {
      if (!kept.includes(item) || item.segment.minWidth === undefined) continue;
      const spare = width - size();
      if (spare <= 0) return;
      const target = vis(item.text) + spare;
      item.text = target >= vis(item.full) ? item.full : trunc(item.full, target);
    }
  };

  if (size() <= width) return finalize(output());

  // Stage 1: compactParts
  for (const item of low) {
    if (!item.segment.compactParts) continue;
    const compact = draw(item.segment, item.segment.compactParts);
    if (vis(compact) < vis(item.text)) item.text = compact;
    if (size() <= width) return finalize(output());
  }

  // Stage 2: drop optional segments without minWidth
  for (const item of low) {
    if (kept.length <= 1) break;
    if (!item.segment.optional || item.segment.minWidth !== undefined) continue;
    remove(item);
    if (size() <= width) return finalize(output());
  }

  // Stage 3: squeeze segments with minWidth
  for (const item of kept) item.full = item.text;
  squeeze();
  if (size() <= width) return finalize(output());

  // Stage 4: drop remaining low-priority segments, expanding survivors if space opens
  for (const item of low) {
    if (kept.length <= 1) break;
    remove(item);
    if (size() <= width) {
      expand();
      return finalize(output());
    }
  }

  return finalize(trunc(output(), width));
}

/** Build and render a Snapshot in one step. */
export function renderSnapshot(
  snapshot: Snapshot,
  buildOpts?: BuildSegmentsOptions,
  renderOpts?: RenderOptions,
): string {
  const segments = buildSegments(snapshot, buildOpts);
  return renderSegments(segments, renderOpts ?? { width: snapshot.terminalWidth });
}
