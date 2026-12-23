import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_ORDER,
  PRIORITY,
  buildSegments,
  contextGauge,
  detectAppearance,
  detectColorDepth,
  fmtCountdown,
  fmtDuration,
  fmtTokens,
  fmtTps,
  iconsFor,
  normalizePath,
  paintChip,
  paintRole,
  paintText,
  pathBasename,
  renderSegments,
  renderSnapshot,
  sanitizeCycleMode,
  shortModel,
  stripControlChars,
  truncateToWidth,
  visibleWidth,
} from "../src/core/pure/index.ts";
import type { Segment, Snapshot } from "../src/core/pure/types.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const PURE_DIR = join(HERE, "../src/core/pure");

function makeSnapshot(overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    harness: "claude-code",
    nowMs: 1_700_000_000_000,
    terminalWidth: 120,
    model: { id: "anthropic/claude-opus-4-20250514", displayName: "Claude Opus 4", effort: "high" },
    mode: "plan",
    cwd: "/Users/dev/nerdline",
    git: {
      repo: true,
      branch: "main",
      oid7: "abc1234",
      ahead: 1,
      behind: 0,
      insertions: 12,
      deletions: 3,
    },
    context: {
      usedTokens: 50_000,
      effectiveLimit: 200_000,
      nominalLimit: 200_000,
      usedPercent: 25,
    },
    quotas: [],
    cacheHitRate: 0.85,
    tps: { value: 42.3, estimated: false },
    durationMs: 120_000,
    statuses: new Map(),
    ...overrides,
  };
}

test("import boundary: src/core/pure/ has zero node: imports", () => {
  const files = readdirSync(PURE_DIR).filter((name) => name.endsWith(".ts"));
  assert.ok(files.length >= 8, `expected pure modules, got ${files.join(", ")}`);
  const nodeImportRe = /(?:from\s+["']node:|import\s*\(\s*["']node:|require\s*\(\s*["']node:)/;
  for (const file of files) {
    const content = readFileSync(join(PURE_DIR, file), "utf8");
    assert.equal(nodeImportRe.test(content), false, `${file} must not import node: modules`);
  }
});

test("sanitize: stripControlChars, normalizePath, sanitizeCycleMode", () => {
  assert.equal(stripControlChars("a\x1b[31;1mb\x1b[0mc"), "abc");
  assert.equal(stripControlChars("hi\x1b]0;window title\x07!"), "hi!");
  assert.equal(stripControlChars("hi\x1b]8;;https://x\x1b\\link\x1b]8;;\x1b\\"), "hilink");
  assert.equal(stripControlChars("x\x9b32my\x9b0mz"), "xyz");
  assert.equal(stripControlChars("a\x00b\x07c\x7fd\x85e\u{F418}"), "abcde\u{F418}");

  assert.equal(normalizePath(""), "");
  assert.equal(normalizePath("/"), "/");
  assert.equal(normalizePath("///"), "/");
  assert.equal(normalizePath("C:\\"), "C:/");
  assert.equal(normalizePath("C:\\\\\\"), "C:/");
  assert.equal(normalizePath("C:/"), "C:/");
  assert.equal(normalizePath("C:\\Users\\dev\\repo\\\r"), "C:/Users/dev/repo");
  assert.equal(normalizePath("/Users/dev/repo///"), "/Users/dev/repo");

  assert.equal(sanitizeCycleMode("plan"), "plan");
  assert.equal(sanitizeCycleMode("accept-edits"), "accept-edits");
  assert.equal(sanitizeCycleMode("a" + "b0-".repeat(7) + "cd"), "a" + "b0-".repeat(7) + "cd");
  assert.equal(sanitizeCycleMode("a" + "b".repeat(24)), undefined);
  assert.equal(sanitizeCycleMode("PLAN"), undefined);
  assert.equal(sanitizeCycleMode("1plan"), undefined);
  assert.equal(sanitizeCycleMode("plan\x1b[31m"), undefined);
  assert.equal(sanitizeCycleMode(null), undefined);
  assert.equal(sanitizeCycleMode(42), undefined);
});

test("format: pathBasename, fmtTokens, fmtDuration, fmtCountdown, fmtTps, shortModel", () => {
  assert.equal(pathBasename(""), "");
  assert.equal(pathBasename("/"), "/");
  assert.equal(pathBasename("C:\\"), "C:/");
  assert.equal(pathBasename("C:\\Users\\dd\\nerdline\\"), "nerdline");
  assert.equal(pathBasename("/Users/dev/nerdline/"), "nerdline");
  assert.equal(pathBasename("nerdline"), "nerdline");

  assert.equal(fmtTokens(0), "0");
  assert.equal(fmtTokens(500), "500");
  assert.equal(fmtTokens(999), "999");
  assert.equal(fmtTokens(1_000), "1k");
  assert.equal(fmtTokens(512_000), "512k");
  assert.equal(fmtTokens(999_499), "999k");
  assert.equal(fmtTokens(999_500), "1M");
  assert.equal(fmtTokens(1_048_576), "1M");
  assert.equal(fmtTokens(2_097_152), "2M");
  assert.equal(fmtTokens(1_500_000), "1.5M");
  assert.equal(fmtTokens(-1), "?");
  assert.equal(fmtTokens(Number.NaN), "?");
  assert.equal(fmtTokens(Number.POSITIVE_INFINITY), "?");

  assert.equal(fmtDuration(0), "0m");
  assert.equal(fmtDuration(999), "0m");
  assert.equal(fmtDuration(1_000), "1s");
  assert.equal(fmtDuration(45_000), "45s");
  assert.equal(fmtDuration(60_000), "1m");
  assert.equal(fmtDuration(3_600_000), "1h");
  assert.equal(fmtDuration(3_900_000), "1h5m");
  assert.equal(fmtDuration(86_400_000), "1d");
  assert.equal(fmtDuration(90_000_000), "1d1h");

  assert.equal(fmtCountdown(0), "1m");
  assert.equal(fmtCountdown(59), "1m");
  assert.equal(fmtCountdown(120), "2m");
  assert.equal(fmtCountdown(3_599), "59m");
  assert.equal(fmtCountdown(3_600), "1h0m");
  assert.equal(fmtCountdown(5_400), "1h30m");
  assert.equal(fmtCountdown(86_400), "1d0h");
  assert.equal(fmtCountdown(90_000), "1d1h");

  assert.equal(fmtTps(null), null);
  assert.equal(fmtTps(0), null);
  assert.equal(fmtTps(9.44), "9.4t/s");
  assert.equal(fmtTps(42.0), "42t/s");
  assert.equal(fmtTps(128.7), "129t/s");

  assert.equal(shortModel("anthropic/claude-opus-4-20250514", "Claude Opus 4 (high)"), "Claude Opus 4");
  assert.equal(shortModel("claude-sonnet-4", "Sonnet 4 (medium)"), "Sonnet 4");
  assert.equal(shortModel("claude-sonnet-4", "Sonnet 4 (xhigh)"), "Sonnet 4");
  assert.equal(shortModel("claude-sonnet-4", "Sonnet 4 (minimal)"), "Sonnet 4");
  assert.equal(shortModel("claude-sonnet-4", "Sonnet 4 (max)"), "Sonnet 4");
  assert.equal(shortModel("claude-sonnet-4", "Sonnet 4 (low)"), "Sonnet 4");
  assert.equal(shortModel("anthropic/claude-opus-4-20250514", "null"), "claude-opus-4");
  assert.equal(shortModel("anthropic/claude-opus-4-20250514", ""), "claude-opus-4");
  assert.equal(shortModel(undefined, undefined), "");
});

test("icons: nerd, emoji, none and contextGauge thresholds", () => {
  const nerd = iconsFor("nerd");
  assert.equal(nerd.effort, "\u{F09D1}");
  assert.equal(nerd.git, "\u{F418}");
  assert.deepEqual(nerd.context, ["\u{F0873}", "\u{F0875}", "\u{F029A}", "\u{F0874}"]);
  assert.equal(nerd.quota5h, "\u{F0150}");
  assert.equal(nerd.quota7d, "\u{F00ED}");
  assert.equal(nerd.duration, "\u{F051B}");
  assert.equal(nerd.cache, "\u{F0E7}");
  assert.equal(nerd.tps, "\u{F04C5}");

  const emoji = iconsFor("emoji");
  assert.equal(emoji.effort, "🧠");
  assert.equal(emoji.git, "⎇");
  assert.deepEqual(emoji.context, ["○", "◔", "◑", "●"]);
  assert.equal(emoji.quota5h, "⏱");
  assert.equal(emoji.quota7d, "📅");
  assert.equal(emoji.duration, "⏳");
  assert.equal(emoji.cache, "⚡");
  assert.equal(emoji.tps, "⚡");

  const none = iconsFor("none");
  assert.equal(none.effort, "");
  assert.equal(none.git, "");
  assert.deepEqual(none.context, ["", "", "", ""]);

  assert.equal(contextGauge(0, "nerd"), "\u{F0873}");
  assert.equal(contextGauge(19.9, "nerd"), "\u{F0873}");
  assert.equal(contextGauge(20, "nerd"), "\u{F0875}");
  assert.equal(contextGauge(49.9, "nerd"), "\u{F0875}");
  assert.equal(contextGauge(50, "nerd"), "\u{F029A}");
  assert.equal(contextGauge(84.9, "nerd"), "\u{F029A}");
  assert.equal(contextGauge(85, "nerd"), "\u{F0874}");
});

test("palette: detection and ANSI painting for dark/light/chips/256/16/none", () => {
  assert.equal(detectColorDepth(), "truecolor");
  assert.equal(detectColorDepth({ NO_COLOR: "1", COLORTERM: "truecolor" }), "none");
  assert.equal(detectColorDepth({ COLORTERM: "truecolor" }), "truecolor");
  assert.equal(detectColorDepth({ COLORTERM: "24bit" }), "truecolor");
  assert.equal(detectColorDepth({ TERM: "xterm-256color" }), "256");
  assert.equal(detectColorDepth({ TERM: "dumb" }), "16");
  assert.equal(detectColorDepth({ TERM: "xterm" }), "16");

  assert.equal(detectAppearance(), "dark");
  assert.equal(detectAppearance({ NERDLINE_APPEARANCE: "light" }), "light");
  assert.equal(detectAppearance({ NERDLINE_APPEARANCE: "dark", COLORFGBG: "0;15" }), "dark");
  assert.equal(detectAppearance({ COLORFGBG: "0;15" }), "light");
  assert.equal(detectAppearance({ COLORFGBG: "15;0" }), "dark");

  const tcDark = paintText([{ text: "hi", role: "accent" }], "dark", "truecolor");
  assert.equal(tcDark, "\x1b[38;2;131;165;152mhi\x1b[0m");
  const tcLight = paintText([{ text: "hi", role: "accent" }], "light", "truecolor");
  assert.equal(tcLight, "\x1b[38;2;69;133;136mhi\x1b[0m");

  const chipDark = paintChip([{ text: "main", role: "vcs" }], "dark", "truecolor");
  assert.match(chipDark, /^\x1b\[48;2;177;98;134m\x1b\[38;2;251;241;199mmain\x1b\[0m$/);
  const chipLight = paintChip([{ text: "main", role: "vcs" }], "light", "truecolor");
  assert.match(chipLight, /^\x1b\[48;2;143;63;113m\x1b\[38;2;251;241;199mmain\x1b\[0m$/);

  assert.match(paintText([{ text: "x", role: "error" }], "dark", "256"), /^\x1b\[38;5;\d+mx\x1b\[0m$/);
  assert.match(paintChip([{ text: "x", role: "error" }], "dark", "256"), /^\x1b\[48;5;\d+m\x1b\[38;5;\d+mx\x1b\[0m$/);

  assert.match(paintText([{ text: "x", role: "error" }], "dark", "16"), /^\x1b\[(?:3|9)\dmx\x1b\[0m$/);
  assert.match(paintChip([{ text: "x", role: "error" }], "dark", "16"), /^\x1b\[(?:4|10)\d+m\x1b\[(?:3|9)\dmx\x1b\[0m$/);

  assert.equal(paintText([{ text: "plain", role: "accent" }], "dark", "none"), "plain");
  assert.equal(paintChip([{ text: "plain", role: "accent" }], "dark", "none"), "plain");
  assert.equal(paintRole("ok", "success", "dark", "none"), "ok");
});

test("width: ASCII, ANSI, Nerd Font PUA, CJK, Emoji, and truncateToWidth", () => {
  assert.equal(visibleWidth(""), 0);
  assert.equal(visibleWidth("hello"), 5);
  assert.equal(visibleWidth("\x1b[38;2;131;165;152mhello\x1b[0m"), 5);
  assert.equal(visibleWidth("\x1b]0;title\x07abc"), 3);
  assert.equal(visibleWidth("\u{F09D1} high"), 6);
  assert.equal(visibleWidth("\u{F418} main"), 6);
  assert.equal(visibleWidth("\u{F0E7} 40%"), 5);
  assert.equal(visibleWidth("你好"), 4);
  assert.equal(visibleWidth("🧠"), 2);
  assert.equal(visibleWidth("⚡"), 2);
  assert.equal(visibleWidth("e\u0301"), 1);

  assert.equal(truncateToWidth("abcdef", 0), "");
  assert.equal(truncateToWidth("abcdef", 1), "…");
  assert.equal(truncateToWidth("abcdef", 6), "abcdef");
  assert.equal(truncateToWidth("abcdef", 4), "abc…");
  assert.equal(truncateToWidth("\x1b[31mabcdef\x1b[0m", 4), "\x1b[31mabc…\x1b[0m");
  assert.equal(truncateToWidth("你好世界", 4), "你…");
  assert.ok(visibleWidth(truncateToWidth("你好世界", 4)) <= 4);
});

test("segments: priority ladder, context thresholds, cache <50%, effort, quota, joinWithPrev", () => {
  assert.ok(PRIORITY.statuses < PRIORITY.duration);
  assert.ok(PRIORITY.duration < PRIORITY.tps);
  assert.ok(PRIORITY.tps < PRIORITY.diff);
  assert.ok(PRIORITY.diff < PRIORITY.effort);
  assert.ok(PRIORITY.effort < PRIORITY.mode);
  assert.ok(PRIORITY.mode < PRIORITY.dir);
  assert.ok(PRIORITY.dir < PRIORITY.quota);
  assert.ok(PRIORITY.quota < PRIORITY.git);
  assert.ok(PRIORITY.git < PRIORITY.cache);
  assert.ok(PRIORITY.cache < PRIORITY.model);
  assert.ok(PRIORITY.model < PRIORITY.context);
  assert.equal(DEFAULT_ORDER.length, 12);

  // Remaining-token context thresholds on 1M window:
  // red < max(80k, 15k) = 80k, yellow < max(150k, 30k) = 150k
  const ctxOk = buildSegments(makeSnapshot({ context: { usedTokens: 800_000, effectiveLimit: 1_000_000, nominalLimit: 1_000_000, usedPercent: 80 } }));
  assert.equal(ctxOk.find((s) => s.id === "context")?.parts.at(-1)?.role, "dim");

  const ctxWarn = buildSegments(makeSnapshot({ context: { usedTokens: 860_000, effectiveLimit: 1_000_000, nominalLimit: 1_000_000, usedPercent: 86 } }));
  assert.equal(ctxWarn.find((s) => s.id === "context")?.parts.at(-1)?.role, "warning");

  const ctxErr = buildSegments(makeSnapshot({ context: { usedTokens: 930_000, effectiveLimit: 1_000_000, nominalLimit: 1_000_000, usedPercent: 93 } }));
  assert.equal(ctxErr.find((s) => s.id === "context")?.parts.at(-1)?.role, "error");

  // Small 100k window: min floor 30k (warn) and 15k (red)
  const smallWarn = buildSegments(makeSnapshot({ context: { usedTokens: 75_000, effectiveLimit: 100_000, nominalLimit: 100_000, usedPercent: 75 } }));
  assert.equal(smallWarn.find((s) => s.id === "context")?.parts.at(-1)?.role, "warning");
  const smallErr = buildSegments(makeSnapshot({ context: { usedTokens: 86_000, effectiveLimit: 100_000, nominalLimit: 100_000, usedPercent: 86 } }));
  assert.equal(smallErr.find((s) => s.id === "context")?.parts.at(-1)?.role, "error");

  // Percent-only fallback
  const pctOnly = buildSegments(makeSnapshot({ context: { usedTokens: null, effectiveLimit: null, nominalLimit: null, usedPercent: 91 } }));
  assert.equal(pctOnly.find((s) => s.id === "context")?.parts.at(-1)?.role, "error");

  // Cache only shown when < 0.5
  assert.equal(buildSegments(makeSnapshot({ cacheHitRate: 0.5 })).find((s) => s.id === "cache"), undefined);
  assert.equal(buildSegments(makeSnapshot({ cacheHitRate: null })).find((s) => s.id === "cache"), undefined);
  const lowCache = buildSegments(makeSnapshot({ cacheHitRate: 0.42 })).find((s) => s.id === "cache");
  assert.ok(lowCache);
  assert.equal(lowCache.parts.at(-1)?.text, "42%");
  assert.equal(lowCache.parts.at(-1)?.role, "warning");

  // Effort normalization
  assert.equal(buildSegments(makeSnapshot({ model: { id: "m", effort: "minimal" } })).find((s) => s.id === "effort")?.parts.at(-1)?.text, "min");
  assert.equal(buildSegments(makeSnapshot({ model: { id: "m", effort: "medium" } })).find((s) => s.id === "effort")?.parts.at(-1)?.text, "med");
  assert.equal(buildSegments(makeSnapshot({ model: { id: "m", effort: "off" } })).find((s) => s.id === "effort"), undefined);

  // diff joins with previous git segment via space and uses Unicode minus
  const full = buildSegments(makeSnapshot());
  const diffSeg = full.find((s) => s.id === "diff");
  assert.ok(diffSeg);
  assert.equal(diffSeg.joinWithPrev, "space");
  assert.equal(diffSeg.parts.map((p) => p.text).join(" "), "+12 −3");

  // diff without git does not set joinWithPrev
  const noGit = buildSegments(makeSnapshot(), { segments: ["dir", "diff"] });
  assert.equal(noGit.find((s) => s.id === "diff")?.joinWithPrev, undefined);

  // Quota formatting + compactParts drops countdowns
  const withQuota = buildSegments(
    makeSnapshot({
      quotas: [
        { kind: "5h", usedPercent: 45, resetInSec: 7200 },
        { kind: "7d", usedPercent: 92, resetInSec: 90000 },
      ],
    }),
    { icons: "none" },
  );
  const qSeg = withQuota.find((s) => s.id === "quota");
  assert.ok(qSeg);
  assert.equal(qSeg.parts.map((p) => p.text).join(""), "45% 2h0m 92% 1d1h");
  assert.equal(qSeg.parts[0]?.role, "dim");
  assert.equal(qSeg.parts[1]?.role, "error");
  assert.equal(renderSegments([qSeg], { width: null, colorDepth: "none" }), "45% 2h0m  92% 1d1h");
  assert.equal(qSeg.compactParts?.map((p) => p.text).join(""), "45% 92%");
  const sameRoleQuota = buildSegments(
    makeSnapshot({
      quotas: [
        { kind: "5h", usedPercent: 20, resetInSec: 3600 },
        { kind: "7d", usedPercent: 30, resetInSec: 86400 },
      ],
    }),
    { icons: "none", segments: ["quota"] },
  );
  assert.equal(renderSegments(sameRoleQuota, { width: null, colorDepth: "none" }), "20% 1h0m  30% 1d0h");

  // Missing data hides segments silently
  const bare = buildSegments(
    makeSnapshot({
      model: {},
      mode: undefined,
      cwd: undefined,
      git: { repo: false, branch: null, oid7: null, ahead: 0, behind: 0, insertions: 0, deletions: 0 },
      context: { usedTokens: null, effectiveLimit: null, nominalLimit: null, usedPercent: null },
      quotas: [],
      cacheHitRate: null,
      tps: { value: null, estimated: false },
      durationMs: null,
      statuses: new Map(),
    }),
  );
  assert.equal(bare.length, 0);
});

test("render: 4-stage width fitter, joinWithPrev, null width, and cliLineGuard", () => {
  const snap = makeSnapshot({
    quotas: [{ kind: "5h", usedPercent: 30, resetInSec: 3600 }],
    statuses: new Map([["s1", "syncing"]]),
  });

  // joinWithPrev renders single space between git and diff in text style
  const textLine = renderSnapshot(snap, { icons: "nerd" }, { width: null, style: "text", colorDepth: "none" });
  assert.ok(textLine.includes("\u{F418} main ↑1 +12 −3"), `got: ${textLine}`);

  // cliLineGuard wraps non-empty line in \x1b[0m...\x1b[0m
  const guarded = renderSnapshot(snap, { icons: "none" }, { width: null, colorDepth: "none", cliLineGuard: true });
  assert.ok(guarded.startsWith("\x1b[0m") && guarded.endsWith("\x1b[0m"));

  // Stage 1: compactParts kicks in before dropping optional segments
  const segs: Segment[] = [
    {
      id: "model",
      parts: [{ text: "claude-opus-4", role: "accent" }],
      optional: false,
      priority: 80,
      minWidth: 12,
    },
    {
      id: "git",
      parts: [{ text: "main-branch ↑3", role: "vcs" }],
      compactParts: [{ text: "main-branch", role: "vcs" }],
      optional: true,
      priority: 70,
      minWidth: 10,
    },
    {
      id: "duration",
      parts: [{ text: "12m", role: "dim" }],
      optional: true,
      priority: 10,
    },
    {
      id: "context",
      parts: [{ text: "40%/200k", role: "dim" }],
      optional: false,
      priority: 90,
    },
  ];
  const s1 = renderSegments(segs, { width: 45, colorDepth: "none", separator: " · " });
  assert.ok(s1.includes("main-branch") && !s1.includes("↑3"), `stage 1 failed: ${s1}`);
  assert.ok(s1.includes("12m"), `should keep duration after compacting git: ${s1}`);

  // Stage 2: drop optional without minWidth (duration)
  const s2 = renderSegments(segs, { width: 41, colorDepth: "none", separator: " · " });
  assert.ok(!s2.includes("12m"), `stage 2 should drop duration: ${s2}`);
  assert.ok(s2.includes("claude-opus-4"), `stage 2 keeps model: ${s2}`);

  // git with both ahead and behind renders single spaces throughout
  const aheadBehindLine = renderSnapshot(
    makeSnapshot({
      git: { repo: true, branch: "main", oid7: "abc1234", ahead: 2, behind: 1, insertions: 5, deletions: 2 },
    }),
    { icons: "nerd", segments: ["git", "diff"] },
    { width: null, style: "text", colorDepth: "none" },
  );
  assert.equal(aheadBehindLine, "\u{F418} main ↑2 ↓1 +5 −2");

  // Stage 3: squeeze minWidth segments (git 11->10 fits at 37)
  const s3 = renderSegments(segs, { width: 37, colorDepth: "none", separator: " · " });
  assert.ok(visibleWidth(s3) <= 37, `stage 3 exceeded width: ${visibleWidth(s3)} (${s3})`);
  assert.ok(s3.includes("…"), `stage 3 should truncate with ellipsis: ${s3}`);
  assert.ok(s3.includes("40%/200k"), `stage 3 keeps context: ${s3}`);

  // Stage 4: drop git and re-expand model (width 35 < squeezed min 36), then hard truncate at extreme width
  const s4 = renderSegments(segs, { width: 35, colorDepth: "none", separator: " · " });
  assert.ok(visibleWidth(s4) <= 35, `stage 4 exceeded width: ${visibleWidth(s4)} (${s4})`);
  assert.ok(!s4.includes("main-branch"), `stage 4 should drop git: ${s4}`);
  assert.ok(s4.includes("claude-opus-4"), `stage 4 should expand model back: ${s4}`);
  assert.ok(s4.includes("40%/200k"), `stage 4 keeps context: ${s4}`);

  const sExtreme = renderSegments(segs, { width: 5, colorDepth: "none", separator: " · " });
  assert.ok(visibleWidth(sExtreme) <= 5, `extreme truncation failed: ${visibleWidth(sExtreme)} (${sExtreme})`);
});
