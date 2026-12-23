/** Builds status line segments from a normalized Snapshot. Pure: no Node imports. */

import { fmtCountdown, fmtDuration, fmtTokens, fmtTps, pathBasename, shortModel } from "./format.ts";
import { contextGauge, iconsFor } from "./icons.ts";
import { sanitizeCycleMode, stripControlChars } from "./sanitize.ts";
import type {
  BuildSegmentsOptions,
  IconSet,
  Part,
  Role,
  Segment,
  SegmentId,
  Snapshot,
} from "./types.ts";

export const DEFAULT_ORDER: readonly SegmentId[] = [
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

/** Unified drop priority ladder: lower numbers are compacted/dropped first. */
export const PRIORITY: Record<SegmentId, number> = {
  statuses: 0,
  duration: 10,
  tps: 20,
  diff: 30,
  effort: 40,
  mode: 45,
  dir: 50,
  quota: 65,
  git: 70,
  cache: 75,
  model: 80,
  context: 90,
};

/** Convert a Snapshot into ordered Segment descriptors ready for rendering. */
export function buildSegments(snapshot: Snapshot, options: BuildSegmentsOptions = {}): Segment[] {
  const order = options.segments?.length ? options.segments : DEFAULT_ORDER;
  const iconSet: IconSet = options.icons ?? "nerd";
  const icons = iconsFor(iconSet);
  const segments: Segment[] = [];

  const push = (
    id: SegmentId,
    parts: Part[],
    opts: {
      optional?: boolean;
      chip?: boolean;
      compactParts?: Part[];
      joinWithPrev?: "space";
    } = {},
  ) => {
    const filtered = parts.filter((part) => part.text.length > 0);
    if (!filtered.some((part) => part.text.trim().length > 0)) return;
    const compact = opts.compactParts?.filter((part) => part.text.length > 0);
    segments.push({
      id,
      parts: filtered,
      optional: opts.optional ?? false,
      chip: opts.chip ?? true,
      compactParts: compact && compact.length > 0 ? compact : undefined,
      priority: PRIORITY[id],
      minWidth: id === "model" ? 12 : id === "git" ? 10 : undefined,
      joinWithPrev: opts.joinWithPrev,
    });
  };

  for (const id of order) {
    switch (id) {
      case "model": {
        const mapped = lookupModelName(snapshot.model.id, options.modelNames);
        const label = mapped ?? shortModel(snapshot.model.id, snapshot.model.displayName);
        if (!label) break;
        push("model", [{ text: label, role: "accent" }], { optional: false, chip: true });
        break;
      }
      case "effort": {
        const effort = normalizeEffort(snapshot.model.effort);
        if (!effort) break;
        push("effort", withIcon(icons.effort, { text: effort, role: "dim" }), {
          optional: true,
          chip: false,
        });
        break;
      }
      case "mode": {
        const mode = sanitizeCycleMode(snapshot.mode);
        if (!mode) break;
        push("mode", [{ text: mode, role: "muted" }], { optional: true, chip: false });
        break;
      }
      case "dir": {
        if (!snapshot.cwd) break;
        const base = pathBasename(stripControlChars(snapshot.cwd));
        if (!base) break;
        push("dir", [{ text: base, role: "path" }], { optional: true, chip: true });
        break;
      }
      case "git": {
        if (!snapshot.git.repo) break;
        const rawLabel = snapshot.git.branch ?? snapshot.git.oid7 ?? "";
        const label = stripControlChars(rawLabel).trim();
        if (!label) break;
        const base = withIcon(icons.git, { text: label, role: "vcs" });
        const parts = [...base];
        if (snapshot.git.ahead > 0) parts.push({ text: `↑${snapshot.git.ahead}`, role: "dim" });
        if (snapshot.git.behind > 0) {
          parts.push({
            text: `${snapshot.git.ahead > 0 ? " " : ""}↓${snapshot.git.behind}`,
            role: "dim",
          });
        }
        const hasAheadBehind = snapshot.git.ahead > 0 || snapshot.git.behind > 0;
        push("git", parts, {
          optional: true,
          chip: true,
          compactParts: hasAheadBehind ? base : undefined,
        });
        break;
      }
      case "diff": {
        if (!snapshot.git.repo) break;
        const { insertions, deletions } = snapshot.git;
        if (insertions === 0 && deletions === 0) break;
        const parts: Part[] = [];
        if (insertions > 0) parts.push({ text: `+${insertions}`, role: "success" });
        if (deletions > 0) parts.push({ text: `−${deletions}`, role: "error" });
        const hasPrevGit = segments.at(-1)?.id === "git";
        push("diff", parts, {
          optional: true,
          chip: true,
          joinWithPrev: hasPrevGit ? "space" : undefined,
        });
        break;
      }
      case "context": {
        const ctx = snapshot.context;
        const hasLimit = ctx.effectiveLimit !== null && Number.isFinite(ctx.effectiveLimit) && ctx.effectiveLimit > 0;
        let pct: number | null = null;
        if (ctx.usedPercent !== null && Number.isFinite(ctx.usedPercent)) {
          pct = ctx.usedPercent;
        } else if (hasLimit && ctx.usedTokens !== null && Number.isFinite(ctx.usedTokens)) {
          pct = (ctx.usedTokens / ctx.effectiveLimit!) * 100;
        }
        if (pct === null) break;
        const role = contextRole(pct, ctx.usedTokens, hasLimit ? ctx.effectiveLimit : null);
        const pctLabel = `${Math.round(pct)}%`;
        const numbers = hasLimit ? `${pctLabel}/${fmtTokens(ctx.effectiveLimit!)}` : pctLabel;
        const gauge = contextGauge(pct, iconSet);
        const text = options.contextBar ? `${contextBarCells(pct)} ${numbers}` : numbers;
        push("context", withIcon(gauge, { text, role }), {
          optional: false,
          chip: true,
          compactParts: options.contextBar ? withIcon(gauge, { text: numbers, role }) : undefined,
        });
        break;
      }
      case "cache": {
        const rate = snapshot.cacheHitRate;
        if (rate === null || !Number.isFinite(rate) || rate < 0 || rate >= 0.5) break;
        push("cache", withIcon(icons.cache, { text: `${Math.round(rate * 100)}%`, role: "warning" }), {
          optional: false,
          chip: false,
        });
        break;
      }
      case "quota": {
        const valid = snapshot.quotas.filter((q) => Number.isFinite(q.usedPercent));
        if (valid.length === 0) break;
        const fullParts: Part[] = [];
        const compactParts: Part[] = [];
        let hasCountdown = false;
        valid.forEach((q, idx) => {
          const icon = q.kind === "5h" ? icons.quota5h : icons.quota7d;
          const role = quotaRole(q.usedPercent);
          const pctText = `${Math.round(q.usedPercent)}%`;
          const prefix = icon ? `${icon} ` : "";
          const next = valid[idx + 1];
          const sameRoleAsNext = next !== undefined && quotaRole(next.usedPercent) === role;
          // groupRuns inserts one space between different-role runs; double-space same-role windows directly.
          const suffix = next !== undefined ? (sameRoleAsNext ? "  " : " ") : "";
          const hasReset = q.resetInSec !== null && Number.isFinite(q.resetInSec);
          if (hasReset) hasCountdown = true;
          const fullText = hasReset
            ? `${prefix}${pctText} ${fmtCountdown(q.resetInSec!)}${suffix}`
            : `${prefix}${pctText}${suffix}`;
          fullParts.push({ text: fullText, role });
          compactParts.push({ text: `${prefix}${pctText}${suffix}`, role });
        });
        push("quota", fullParts, {
          optional: true,
          chip: false,
          compactParts: hasCountdown ? compactParts : undefined,
        });
        break;
      }
      case "tps": {
        const formatted = fmtTps(snapshot.tps.value);
        if (!formatted) break;
        const text = `${snapshot.tps.estimated ? "~" : ""}${formatted}`;
        push("tps", withIcon(icons.tps, { text, role: "dim" }), {
          optional: true,
          chip: false,
        });
        break;
      }
      case "duration": {
        if (snapshot.durationMs === null || !Number.isFinite(snapshot.durationMs) || snapshot.durationMs < 0) {
          break;
        }
        push("duration", withIcon(icons.duration, { text: fmtDuration(snapshot.durationMs), role: "dim" }), {
          optional: true,
          chip: false,
        });
        break;
      }
      case "statuses": {
        if (snapshot.statuses.size === 0) break;
        const text = [...snapshot.statuses.values()]
          .map((value) => stripControlChars(value).trim())
          .filter(Boolean)
          .join(" · ");
        if (!text) break;
        push("statuses", [{ text, role: "dim" }], { optional: true, chip: false });
        break;
      }
    }
  }

  return segments;
}

function normalizeEffort(raw: string | undefined): string | null {
  if (!raw) return null;
  const cleaned = stripControlChars(raw).trim().toLowerCase();
  if (!cleaned || cleaned === "off") return null;
  if (cleaned === "minimal") return "min";
  if (cleaned === "medium") return "med";
  return cleaned;
}

function contextBarCells(percent: number): string {
  const filled = Math.min(10, Math.max(0, Math.round(percent / 10)));
  return `${"█".repeat(filled)}${"░".repeat(10 - filled)}`;
}

function withIcon(icon: string, part: Part): Part[] {
  if (!icon) return [{ ...part }];
  return [{ text: icon, role: part.role }, { text: " ", role: part.role }, { ...part }];
}

function contextRole(pct: number, usedTokens: number | null, effectiveLimit: number | null): Role {
  if (effectiveLimit !== null && effectiveLimit > 0 && usedTokens !== null && Number.isFinite(usedTokens)) {
    const remaining = effectiveLimit - usedTokens;
    if (remaining < Math.max(effectiveLimit * 0.08, 15_000)) return "error";
    if (remaining < Math.max(effectiveLimit * 0.15, 30_000)) return "warning";
    return "dim";
  }
  if (pct > 90) return "error";
  if (pct > 70) return "warning";
  return "dim";
}

function quotaRole(usedPercent: number): Role {
  if (usedPercent >= 90) return "error";
  if (usedPercent >= 70) return "warning";
  return "dim";
}

function lookupModelName(id: string | undefined, names?: Record<string, string>): string | null {
  if (!id || !names) return null;
  if (names[id]) return stripControlChars(names[id]!).trim() || null;
  const tail = id.split("/").pop();
  if (tail && names[tail]) return stripControlChars(names[tail]!).trim() || null;
  return null;
}
