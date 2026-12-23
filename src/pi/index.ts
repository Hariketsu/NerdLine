/**
 * NerdLine pi TUI extension.
 *
 * Replaces pi's footer with one compact status line built on NerdLine's shared
 * `core/pure` pipeline and `core/node` git reader. All rendering is synchronous
 * with zero IO; git data refreshes in the background and triggers a redraw only
 * when it changes.
 */

import { readGitInfo } from "../core/node/index.ts";
import {
  buildSegments,
  paintChip,
  paintText,
  renderSegments,
  truncateToWidth as pureTruncateToWidth,
  visibleWidth as pureVisibleWidth,
} from "../core/pure/index.ts";
import { TpsMeter, classifyStreamDelta } from "../core/pure/tps.ts";
import type {
  Appearance,
  ColorDepth,
  GitInfo,
  GitReadOptions,
  Part,
  Role,
  Snapshot,
} from "../core/pure/types.ts";
import { DEFAULTS, type StatuslineConfig, loadConfig } from "./config.ts";
import { ContextCache, type ContextUsage } from "./context.ts";
import { SessionUsageCache, sessionStartMs } from "./usage.ts";

/** Structural views of pi's APIs so no runtime or compile-time import of `@earendil-works/*` is needed. */
export interface ThemeLike {
  fg(color: string, text: string): string;
  bold(text: string): string;
  appearance?: string;
  getColorMode?(): string;
}

export interface FooterDataLike {
  getGitBranch(): string | null;
  getExtensionStatuses(): ReadonlyMap<string, string>;
  onBranchChange(callback: () => void): () => void;
}

export interface TuiLike {
  requestRender(): void;
}

export interface FooterComponentLike {
  render(width: number): string[];
  invalidate(): void;
  dispose(): void;
}

export type FooterFactory = (
  tui: TuiLike,
  theme: ThemeLike,
  footerData: FooterDataLike,
) => FooterComponentLike;

export interface ExtensionContextLike {
  cwd: string;
  mode?: string;
  hasUI?: boolean;
  model?: {
    provider?: string;
    id?: string;
    name?: string;
    contextWindow?: number;
  };
  thinkingLevel?: string;
  getContextUsage(): ContextUsage | undefined;
  sessionManager: {
    getSessionId(): string;
    getLeafId(): string | null;
    getEntries(): unknown[];
    getBranch(): unknown[];
  };
  ui: {
    setFooter(factory: FooterFactory | undefined): void;
    notify(message: string, type?: "info" | "warning" | "error"): void;
  };
}

export interface ExtensionAPILike {
  getSettings?: () => unknown;
  on(event: string, handler: (event: Record<string, unknown>, ctx: ExtensionContextLike) => unknown): void;
  registerCommand(
    name: string,
    command: {
      description: string;
      handler: (args: string, ctx: ExtensionContextLike) => Promise<void> | void;
    },
  ): void;
}

/** Width helpers come from `@earendil-works/pi-tui` when available, else `core/pure/width.ts`. */
export interface WidthTools {
  visibleWidth(text: string): number;
  truncateToWidth(text: string, width: number, ellipsis?: string): string;
}

export interface StatuslineOptions {
  /** Injected width helpers, for tests; the real host lazily imports `@earendil-works/pi-tui`. */
  width?: WidthTools;
  /** Injected git reader seam, for tests; defaults to `readGitInfo` from `core/node`. */
  readGit?: (options: GitReadOptions) => Promise<GitInfo>;
}

/** Streaming redraws are cheap but not free; 4 per second is plenty. */
const TPS_REDRAW_MS = 250;
const GIT_TIMEOUT_MS = 4000;

const FALLBACK_WIDTH: WidthTools = {
  visibleWidth: pureVisibleWidth,
  truncateToWidth: pureTruncateToWidth,
};

/** Pi themes only define interface tokens; identity roles map to the closest one. */
const THEME_TOKENS: Record<Role, string> = {
  accent: "accent",
  path: "success",
  vcs: "accent",
  speed: "warning",
  text: "text",
  muted: "muted",
  dim: "dim",
  success: "success",
  error: "error",
  warning: "warning",
};

function resolveColorDepth(mode?: string): ColorDepth {
  if (!mode) return "truecolor";
  const normalized = mode.toLowerCase();
  if (normalized === "none") return "none";
  if (normalized.includes("256")) return "256";
  if (normalized.includes("16") || normalized === "basic" || normalized === "ansi") return "16";
  if (normalized === "truecolor" || normalized === "24bit") return "truecolor";
  return "truecolor";
}

function sameGitInfo(a: GitInfo | null, b: GitInfo): boolean {
  if (!a) return false;
  return (
    a.repo === b.repo &&
    a.branch === b.branch &&
    a.oid7 === b.oid7 &&
    a.ahead === b.ahead &&
    a.behind === b.behind &&
    a.insertions === b.insertions &&
    a.deletions === b.deletions &&
    a.dirty === b.dirty
  );
}

function paintTheme(parts: Part[], theme: ThemeLike): string {
  return parts
    .map((part) => {
      const token = THEME_TOKENS[part.role] ?? "text";
      const text = theme.fg(token, part.text);
      return part.bold ? theme.bold(text) : text;
    })
    .join("");
}

export default function piStatusline(pi: ExtensionAPILike, options: StatuslineOptions = {}): void {
  const readGit = options.readGit ?? readGitInfo;
  let width: WidthTools | null = options.width ?? null;
  let widthLoadAttempted = options.width !== undefined;

  async function ensureWidth(): Promise<WidthTools> {
    if (width) return width;
    if (widthLoadAttempted) return FALLBACK_WIDTH;
    widthLoadAttempted = true;
    try {
      const specifier = "@earendil-works/pi-tui";
      const mod = (await import(specifier)) as Partial<WidthTools>;
      if (typeof mod.visibleWidth === "function" && typeof mod.truncateToWidth === "function") {
        width = { visibleWidth: mod.visibleWidth, truncateToWidth: mod.truncateToWidth };
        return width;
      }
    } catch {
      // Fall back cleanly to core/pure width helpers when pi-tui is unavailable.
    }
    width = FALLBACK_WIDTH;
    return width;
  }

  // Pi binds getSettings() after calling extension factories. Resolve user settings
  // once at the first session_start so repeated session_start events keep manual
  // /statusline toggles while /reload still creates a fresh factory instance.
  let configLoaded = false;
  let config: StatuslineConfig = DEFAULTS;
  const contextCache = new ContextCache();
  const usageCache = new SessionUsageCache();
  const tps = new TpsMeter();

  let ctx: ExtensionContextLike | null = null;
  let redraw: (() => void) | null = null;
  let ticker: ReturnType<typeof setInterval> | null = null;
  let enabled = config.enabled;
  let sessionKey: string | null = null;
  let startMs: number | null = null;
  let lastTpsRedraw = 0;
  let footerStatuses: () => ReadonlyMap<string, string> = () => new Map();

  let cachedGit: { cwd: string; info: GitInfo } | null = null;
  let gitFetchedAt = 0;
  let gitInFlight: { cwd: string; promise: Promise<void> } | null = null;

  function ensureConfig(): void {
    if (configLoaded) return;
    configLoaded = true;
    config = loadConfig(pi);
    enabled = config.enabled;
  }

  function stopTicker(): void {
    if (ticker) clearInterval(ticker);
    ticker = null;
  }

  function isGitStale(cwd: string): boolean {
    return !cachedGit || cachedGit.cwd !== cwd || Date.now() - gitFetchedAt >= config.gitTtlMs;
  }

  function invalidateGit(): void {
    gitFetchedAt = 0;
  }

  /** Background git refresh with single-flight deduplication; redraws only when state changes. */
  function refreshGit(): void {
    const current = ctx;
    if (!current) return;
    const cwd = current.cwd;
    if (gitInFlight && gitInFlight.cwd === cwd) return;

    const promise = readGit({
      cwd,
      ttlMs: config.gitTtlMs,
      timeoutMs: GIT_TIMEOUT_MS,
      includeDiff: true,
    })
      .then((info) => {
        if (ctx?.cwd !== cwd) return;
        const prev = cachedGit?.cwd === cwd ? cachedGit.info : null;
        cachedGit = { cwd, info };
        gitFetchedAt = Date.now();
        if (!sameGitInfo(prev, info)) redraw?.();
      })
      .catch(() => {
        // Keep last cached git state on transient errors.
      })
      .finally(() => {
        if (gitInFlight?.promise === promise) gitInFlight = null;
      });

    gitInFlight = { cwd, promise };
  }

  function buildLine(columns: number, theme: ThemeLike, footerData: FooterDataLike): string {
    const current = ctx;
    if (!current) return "";
    const tools = width ?? FALLBACK_WIDTH;

    const key = `${current.sessionManager.getSessionId()}:${current.cwd}`;
    if (key !== sessionKey) {
      sessionKey = key;
      startMs = null;
      contextCache.reset();
      usageCache.reset();
    }
    startMs ??= sessionStartMs(current.sessionManager.getEntries());

    const branch = footerData.getGitBranch();
    const cached = cachedGit && cachedGit.cwd === current.cwd ? cachedGit.info : null;
    const git: GitInfo = cached
      ? {
          ...cached,
          // pi's branch watcher only reports inside a repo and updates immediately on checkout.
          branch: branch ?? cached.branch,
          repo: cached.repo || branch !== null,
        }
      : {
          repo: branch !== null,
          branch,
          oid7: null,
          ahead: 0,
          behind: 0,
          insertions: 0,
          deletions: 0,
        };

    const context = contextCache.get(current);
    const effectiveLimit = context?.contextWindow ?? current.model?.contextWindow ?? null;
    const usage = usageCache.get(current);
    const tpsReading = tps.get();
    const appearance: Appearance = theme.appearance === "light" ? "light" : "dark";
    const colorDepth = resolveColorDepth(theme.getColorMode?.());

    const snapshot: Snapshot = {
      harness: "pi",
      nowMs: Date.now(),
      terminalWidth: columns,
      model: {
        id: current.model?.id,
        displayName: current.model?.name,
        effort: current.thinkingLevel,
      },
      cwd: current.cwd,
      git,
      context: {
        usedTokens: context?.tokens ?? null,
        effectiveLimit,
        nominalLimit: effectiveLimit,
        usedPercent: context?.percent ?? null,
      },
      quotas: [],
      // SessionUsage.cacheHitRate is 0..100; Snapshot.cacheHitRate is 0..1.
      cacheHitRate: usage.cacheHitRate === null ? null : usage.cacheHitRate / 100,
      tps: {
        value: tpsReading.tps,
        estimated: tpsReading.estimated,
      },
      durationMs: startMs === null ? null : Date.now() - startMs,
      statuses: config.showStatuses ? footerData.getExtensionStatuses() : new Map(),
    };

    const segments = buildSegments(snapshot, {
      icons: config.icons,
      contextBar: config.contextBar,
      modelNames: config.modelNames,
      segments: config.segments,
    });

    const paint =
      config.style === "theme"
        ? (parts: Part[]) => paintTheme(parts, theme)
        : (parts: Part[], chip: boolean) =>
            config.style === "chips" && chip
              ? paintChip(parts, appearance, colorDepth)
              : paintText(parts, appearance, colorDepth);

    return renderSegments(segments, {
      width: columns,
      separator: config.separator,
      style: config.style,
      appearance,
      colorDepth,
      paint,
      visibleWidth: tools.visibleWidth,
      truncate: (text, limit) => tools.truncateToWidth(text, limit, "…"),
    });
  }

  function install(current: ExtensionContextLike): void {
    ctx = current;
    if (!enabled || current.mode !== "tui" || !current.hasUI) return;

    current.ui.setFooter((tui, theme, footerData) => {
      footerStatuses = () => footerData.getExtensionStatuses();
      redraw = () => tui.requestRender();
      stopTicker();
      ticker = setInterval(() => {
        if (ctx && isGitStale(ctx.cwd)) refreshGit();
        tui.requestRender();
      }, config.tickMs);
      // Never keep a host (or a test runner) alive just for the clock.
      (ticker as { unref?: () => void }).unref?.();

      const offBranch = footerData.onBranchChange(() => {
        invalidateGit();
        refreshGit();
        tui.requestRender();
      });

      return {
        dispose() {
          offBranch();
          stopTicker();
          redraw = null;
        },
        invalidate() {},
        render(columns: number): string[] {
          return [buildLine(columns, theme, footerData)];
        },
      };
    });
  }

  pi.on("session_start", async (_event, current) => {
    ensureConfig();
    await ensureWidth();
    install(current);
    refreshGit();
  });

  // Throughput comes from content-bearing stream deltas (`*_delta` only):
  // lifecycle markers (`*_start`/`*_end`) are ignored, and silent server-side
  // reasoning or sub-300ms bursts fall back to an estimated turn window (`~`).
  pi.on("message_start", (event) => {
    const message = event.message as { role?: string } | undefined;
    if (message?.role === "assistant") tps.start();
  });

  pi.on("message_update", (event) => {
    const delta = classifyStreamDelta(event.assistantMessageEvent);
    if (!delta) return;
    const now = Date.now();
    tps.delta(now, delta);
    if (now - lastTpsRedraw < TPS_REDRAW_MS) return;
    lastTpsRedraw = now;
    redraw?.();
  });

  pi.on("message_end", (event) => {
    const message = event.message as
      | {
          role?: string;
          stopReason?: string;
          durationMs?: number;
          usage?: { output?: number; reasoning?: number };
        }
      | undefined;
    if (message?.role !== "assistant") return;
    contextCache.reset();
    const output = message.usage?.output;
    const failedEmpty =
      (message.stopReason === "error" || message.stopReason === "aborted") &&
      !(typeof output === "number" && output > 0);
    if (failedEmpty) {
      tps.cancel();
    } else {
      tps.finish(typeof output === "number" ? output : null, Date.now(), {
        reasoningTokens: typeof message.usage?.reasoning === "number" ? message.usage.reasoning : null,
        durationMs: typeof message.durationMs === "number" ? message.durationMs : null,
      });
    }
    redraw?.();
  });

  const onTurnOrSettle = () => {
    refreshGit();
    redraw?.();
  };
  pi.on("turn_end", onTurnOrSettle);
  pi.on("agent_settled", onTurnOrSettle);

  const onSelectionChange = (_event: Record<string, unknown>, current: ExtensionContextLike) => {
    ctx = current;
    contextCache.reset();
    redraw?.();
  };
  pi.on("model_select", onSelectionChange);
  pi.on("thinking_level_select", onSelectionChange);

  const onContextChange = (_event: Record<string, unknown>, current: ExtensionContextLike) => {
    ctx = current;
    contextCache.reset();
    usageCache.reset();
    redraw?.();
  };
  pi.on("session_compact", onContextChange);
  pi.on("session_tree", onContextChange);

  function debugText(current: ExtensionContextLike): string {
    const reading = tps.snapshot();
    const usage = usageCache.get(current);
    const context = contextCache.get(current);
    const stats = cachedGit?.cwd === current.cwd ? cachedGit.info : null;
    const tpsText = reading.tps === null ? "none" : `${reading.tps.toFixed(1)}t/s`;
    const parts = [
      `style=${config.style}`,
      `icons=${config.icons}`,
      `tps=${tpsText} (${reading.source ?? "none"}, deltas=${reading.deltas})`,
      `cache=${usage.cacheHitRate === null ? "none" : `${Math.round(usage.cacheHitRate)}%`}`,
      `context=${context?.percent ?? "?"}%/${context?.contextWindow ?? "?"}`,
      `git=${stats?.repo ? `${stats.insertions}+/${stats.deletions}-` : "none"}`,
      `statuses=${footerStatuses().size}`,
    ];
    return parts.join(" | ");
  }

  pi.registerCommand("statusline", {
    description: "Toggle the status line footer, or show its raw numbers with 'debug'",
    handler: async (args, current) => {
      if (args.trim() === "debug") {
        current.ui.notify(debugText(current), "info");
        return;
      }
      enabled = !enabled;
      if (!enabled) {
        stopTicker();
        redraw = null;
        current.ui.setFooter(undefined);
        current.ui.notify("statusline off: built-in footer restored", "info");
        return;
      }
      install(current);
      current.ui.notify("statusline on", "info");
    },
  });
}
