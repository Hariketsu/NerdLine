import assert from "node:assert/strict";
import { test } from "node:test";
import { TpsMeter, classifyStreamDelta, fmtTps } from "../src/core/pure/tps.ts";
import type { GitInfo, GitReadOptions } from "../src/core/pure/types.ts";
import { visibleWidth } from "../src/core/pure/width.ts";
import { DEFAULTS, defaultSeparator, loadConfig } from "../src/pi/config.ts";
import { ContextCache, type ContextSource } from "../src/pi/context.ts";
import piStatusline, {
  type ExtensionAPILike,
  type ExtensionContextLike,
  type FooterComponentLike,
  type FooterDataLike,
  type ThemeLike,
} from "../src/pi/index.ts";
import { SessionUsageCache, collectUsage, sessionStartMs } from "../src/pi/usage.ts";

// ---------------------------------------------------------------------------
// classifyStreamDelta & TpsMeter
// ---------------------------------------------------------------------------

test("classifyStreamDelta accepts only non-empty content deltas", () => {
  assert.deepEqual(classifyStreamDelta({ type: "text_delta", delta: "hi" }), {
    kind: "text",
    chars: 2,
  });
  assert.deepEqual(classifyStreamDelta({ type: "thinking_delta", delta: "hmm" }), {
    kind: "thinking",
    chars: 3,
  });
  assert.deepEqual(classifyStreamDelta({ type: "toolcall_delta", delta: "{}" }), {
    kind: "toolcall",
    chars: 2,
  });

  assert.equal(classifyStreamDelta({ type: "text_delta", delta: "" }), null);
  assert.equal(classifyStreamDelta({ type: "text_start", delta: "x" }), null);
  assert.equal(classifyStreamDelta({ type: "text_end", delta: "x" }), null);
  assert.equal(classifyStreamDelta({ type: "thinking_start" }), null);
  assert.equal(classifyStreamDelta(null), null);
  assert.equal(classifyStreamDelta("oops"), null);
});

test("TpsMeter: live estimate, sustained stream finish, and teardown exclusion", () => {
  const meter = new TpsMeter();
  meter.start(1000);

  // Too few deltas / too short window -> no live TPS yet, but TTFT tracked.
  const d1 = meter.delta(1200, { kind: "text", chars: 20 });
  assert.equal(d1.tps, null);
  assert.equal(d1.ttftMs, 200);

  const d2 = meter.delta(1500, { kind: "text", chars: 20 });
  assert.equal(d2.tps, null);

  // 3rd delta at 1800ms -> window 600ms, 60 chars / 4 = 15 est tokens -> 25 t/s estimated.
  const d3 = meter.delta(1800, { kind: "text", chars: 20 });
  assert.equal(d3.source, "deltas");
  assert.equal(d3.estimated, true);
  assert.ok(d3.tps !== null && Math.abs(d3.tps - 25) < 0.01, `got ${d3.tps}`);

  // Finish fires 5s after last delta (teardown lag): denominator MUST stay 600ms.
  const done = meter.finish(60, 6800);
  assert.equal(done.source, "deltas");
  assert.equal(done.estimated, false);
  assert.equal(done.ttftMs, 200);
  assert.ok(done.tps !== null && Math.abs(done.tps - 100) < 0.01, `got ${done.tps}`);
  assert.equal(fmtTps(done.tps), "100t/s");
});

test("TpsMeter: delta-count fallback when provider omits output tokens", () => {
  const meter = new TpsMeter();
  meter.start(0);
  meter.delta(100, { kind: "text", chars: 1 });
  meter.delta(600, { kind: "text", chars: 1 });
  const done = meter.finish(null, 1000);
  assert.equal(done.source, "deltas");
  assert.equal(done.estimated, true);
  assert.ok(done.tps !== null && Math.abs(done.tps - 4) < 0.01, `got ${done.tps}`);
});

test("TpsMeter: silent server-side reasoning degrades to window estimate", () => {
  const meter = new TpsMeter();
  meter.start(0);
  // Long silent think before first visible token at 4000ms.
  meter.delta(4000, { kind: "text", chars: 100 });
  meter.delta(4500, { kind: "text", chars: 100 });

  // 80 of 100 tokens were unstreamed reasoning (80% >= 20% threshold).
  const done = meter.finish(100, 5000, { reasoningTokens: 80 });
  assert.equal(done.source, "window");
  assert.equal(done.estimated, true);
  // streamPlusWait = 4500ms -> 100 / 4.5s ~= 22.22 t/s
  assert.ok(done.tps !== null && Math.abs(done.tps - 100 / 4.5) < 0.01, `got ${done.tps}`);
});

test("TpsMeter: streamed thinking does not trigger silent-reasoning fallback", () => {
  const meter = new TpsMeter();
  meter.start(0);
  meter.delta(500, { kind: "thinking", chars: 160 });
  meter.delta(1500, { kind: "text", chars: 80 });

  const done = meter.finish(100, 2000, { reasoningTokens: 50 });
  assert.equal(done.source, "deltas");
  assert.equal(done.estimated, false);
  assert.ok(done.tps !== null && Math.abs(done.tps - 100) < 0.01, `got ${done.tps}`);
});

test("TpsMeter: short burst falls back to window and cancel restores last completed", () => {
  const meter = new TpsMeter();
  meter.start(0);
  meter.delta(100, { kind: "text", chars: 10 });
  meter.delta(1100, { kind: "text", chars: 10 });
  const baseline = meter.finish(50, 1200);
  assert.equal(baseline.source, "deltas");
  assert.equal(baseline.tps, 50);

  // Error/abort restores baseline.
  meter.start(2000);
  meter.delta(2100, { kind: "text", chars: 5 });
  const aborted = meter.cancel();
  assert.deepEqual(aborted, baseline);

  // Zero output also restores baseline.
  meter.start(3000);
  const zeroOut = meter.finish(0, 4000);
  assert.deepEqual(zeroOut, baseline);

  // Short burst (< 300ms delta span) uses window estimate.
  meter.start(5000);
  meter.delta(5400, { kind: "text", chars: 20 });
  meter.delta(5500, { kind: "text", chars: 20 });
  const burst = meter.finish(25, 5600);
  assert.equal(burst.source, "window");
  assert.equal(burst.estimated, true);
  assert.ok(burst.tps !== null && Math.abs(burst.tps - 50) < 0.01, `got ${burst.tps}`);
});

// ---------------------------------------------------------------------------
// loadConfig
// ---------------------------------------------------------------------------

test("loadConfig: defaults, error safety, statusline vs nerdline precedence", () => {
  const d1 = loadConfig({});
  assert.deepEqual(d1.segments, DEFAULTS.segments);
  assert.equal(d1.style, "text");
  assert.equal(d1.separator, " · ");
  assert.equal(defaultSeparator("chips"), " ");
  assert.equal(defaultSeparator("theme"), " · ");

  const d2 = loadConfig({
    getSettings: () => {
      throw new Error("boom");
    },
  });
  assert.deepEqual(d2, DEFAULTS);

  // nerdline alias works when statusline is absent.
  const alias = loadConfig({
    getSettings: () => ({
      nerdline: { style: "chips", icons: "emoji", contextBar: true },
    }),
  });
  assert.equal(alias.style, "chips");
  assert.equal(alias.separator, " ");
  assert.equal(alias.icons, "emoji");
  assert.equal(alias.contextBar, true);

  // statusline takes precedence when both exist.
  const both = loadConfig({
    getSettings: () => ({
      nerdline: { style: "chips", icons: "emoji" },
      statusline: { style: "theme", icons: "none" },
    }),
  });
  assert.equal(both.style, "theme");
  assert.equal(both.icons, "none");
  assert.equal(both.separator, " · ");
});

test("loadConfig: thinking->effort alias, clamping, and ignoring unknown keys/types", () => {
  const cfg = loadConfig({
    getSettings: () => ({
      statusline: {
        unknownKey: "ignored",
        enabled: "yes",
        segments: ["model", "thinking", "effort", "bogus", 42, "git"],
        separator: " | ",
        modelNames: { "a/b": "ShortB", bad: 123, empty: "" },
        showStatuses: false,
        icons: "invalid",
        style: "invalid",
        contextBar: "true",
        tickMs: 10,
        gitTtlMs: 999_999,
      },
    }),
  });

  assert.equal(cfg.enabled, true);
  assert.deepEqual(cfg.segments, ["model", "effort", "git"]);
  assert.equal(cfg.separator, " | ");
  assert.deepEqual(cfg.modelNames, { "a/b": "ShortB" });
  assert.equal(cfg.showStatuses, false);
  assert.equal(cfg.icons, "nerd");
  assert.equal(cfg.style, "text");
  assert.equal(cfg.contextBar, false);
  assert.equal(cfg.tickMs, 250);
  assert.equal(cfg.gitTtlMs, 60_000);

  // High tickMs and low gitTtlMs clamp properly.
  const clamped = loadConfig({
    getSettings: () => ({ statusline: { tickMs: 50_000, gitTtlMs: 1 } }),
  });
  assert.equal(clamped.tickMs, 10_000);
  assert.equal(clamped.gitTtlMs, 500);
});

// ---------------------------------------------------------------------------
// ContextCache
// ---------------------------------------------------------------------------

test("ContextCache: caches by leafId, modelKey, TTL, and resets cleanly", () => {
  let calls = 0;
  let leaf = "leaf-1";
  let model = { provider: "anthropic", id: "claude-sonnet-4", contextWindow: 200_000 };
  const source: ContextSource = {
    get model() {
      return model;
    },
    getContextUsage() {
      calls += 1;
      return { tokens: calls * 1000, contextWindow: model.contextWindow, percent: calls * 5 };
    },
    sessionManager: {
      getLeafId: () => leaf,
    },
  };

  const cache = new ContextCache();
  assert.equal(cache.get(null), null);
  assert.equal(cache.get(source, 5000)?.tokens, 1000);
  assert.equal(cache.get(source, 5000)?.tokens, 1000);
  assert.equal(calls, 1);

  leaf = "leaf-2";
  assert.equal(cache.get(source, 5000)?.tokens, 2000);
  assert.equal(calls, 2);

  model = { provider: "anthropic", id: "claude-opus-4", contextWindow: 1_000_000 };
  assert.equal(cache.get(source, 5000)?.tokens, 3000);
  assert.equal(calls, 3);

  cache.reset();
  assert.equal(cache.get(source, 5000)?.tokens, 4000);
  assert.equal(calls, 4);
});

// ---------------------------------------------------------------------------
// UsageCache & collectUsage
// ---------------------------------------------------------------------------

test("collectUsage, SessionUsageCache, and sessionStartMs", () => {
  const entries = [
    { type: "meta", timestamp: "not-a-date" },
    { type: "usage", timestamp: "2026-01-01T00:00:10.000Z", usage: { input: 10, output: 5 } },
    { type: "compaction", usage: { input: 20, cacheRead: 10 } },
    { type: "branch_summary", usage: { output: 3, cacheWrite: 7 } },
    {
      type: "message",
      message: { role: "assistant", usage: { input: 100, output: 50, cacheRead: 300, cacheWrite: 0 } },
    },
    {
      type: "message",
      message: { role: "assistant", usage: { input: 60, output: 20, cacheRead: 40, cacheWrite: 0 } },
    },
    {
      type: "message",
      message: { role: "toolResult", usage: { input: 5, cacheRead: 95 } },
    },
  ];

  const usage = collectUsage(entries);
  assert.deepEqual(usage.totals, { input: 195, output: 78, cacheRead: 445, cacheWrite: 7 });
  // Latest assistant message only: 40 / (60 + 40 + 0) * 100 = 40%
  assert.equal(usage.cacheHitRate, 40);
  assert.equal(sessionStartMs(entries), Date.parse("2026-01-01T00:00:10.000Z"));
  assert.equal(sessionStartMs([], 1234), 1234);

  let branchReads = 0;
  let leaf = "l1";
  const cache = new SessionUsageCache();
  const source = {
    sessionManager: {
      getLeafId: () => leaf,
      getBranch: () => {
        branchReads += 1;
        return entries;
      },
    },
  };
  assert.equal(cache.get(source).cacheHitRate, 40);
  assert.equal(cache.get(source).cacheHitRate, 40);
  assert.equal(branchReads, 1);

  leaf = "l2";
  assert.equal(cache.get(source).cacheHitRate, 40);
  assert.equal(branchReads, 2);

  cache.reset();
  assert.equal(cache.get(source).cacheHitRate, 40);
  assert.equal(branchReads, 3);
});

// ---------------------------------------------------------------------------
// Mock pi host integration tests
// ---------------------------------------------------------------------------

interface HostHarness {
  api: ExtensionAPILike;
  ctx: ExtensionContextLike;
  footer: () => FooterComponentLike | undefined;
  footerSets: number;
  renderRequests: number;
  notifications: Array<{ message: string; type?: string }>;
  emit(event: string, payload?: Record<string, unknown>): Promise<void>;
  runCommand(name: string, args?: string): Promise<void>;
  triggerBranchChange(): void;
  setBranch(branch: string | null): void;
  setStatuses(entries: Array<[string, string]>): void;
  setEntries(entries: unknown[]): void;
  setLeaf(leaf: string): void;
  setTheme(theme: ThemeLike): void;
}

function createFakeHost(opts: {
  settings?: Record<string, unknown>;
  mode?: string;
  hasUI?: boolean;
  cwd?: string;
  branch?: string | null;
  theme?: ThemeLike;
  entries?: unknown[];
  statuses?: Array<[string, string]>;
  contextUsage?: { tokens: number | null; contextWindow: number; percent: number | null };
}): HostHarness {
  const handlers = new Map<
    string,
    Array<(event: Record<string, unknown>, ctx: ExtensionContextLike) => unknown>
  >();
  const commands = new Map<
    string,
    (args: string, ctx: ExtensionContextLike) => Promise<void> | void
  >();

  let currentFooter: FooterComponentLike | undefined;
  let footerSets = 0;
  let renderRequests = 0;
  let branch: string | null = opts.branch === undefined ? "main" : opts.branch;
  let branchCb: (() => void) | null = null;
  let entries = opts.entries ?? [
    { type: "meta", timestamp: new Date(Date.now() - 125_000).toISOString() },
    {
      type: "message",
      message: { role: "assistant", usage: { input: 60, output: 20, cacheRead: 40, cacheWrite: 0 } },
    },
  ];
  let leafId = "leaf-1";
  let statuses = new Map<string, string>(opts.statuses ?? [["ext", "ready"]]);
  let theme: ThemeLike = opts.theme ?? {
    appearance: "dark",
    getColorMode: () => "truecolor",
    fg: (color, text) => `\x1b]9;${color}\x07${text}\x1b[0m`,
    bold: (text) => `\x1b[1m${text}\x1b[22m`,
  };
  const notifications: Array<{ message: string; type?: string }> = [];

  const tui = {
    requestRender() {
      renderRequests += 1;
    },
  };

  const footerData: FooterDataLike = {
    getGitBranch: () => branch,
    getExtensionStatuses: () => statuses,
    onBranchChange: (cb) => {
      branchCb = cb;
      return () => {
        if (branchCb === cb) branchCb = null;
      };
    },
  };

  const ctx: ExtensionContextLike = {
    cwd: opts.cwd ?? "/Users/dev/nerdline",
    mode: opts.mode ?? "tui",
    hasUI: opts.hasUI ?? true,
    model: {
      provider: "anthropic",
      id: "anthropic/claude-opus-4-20250514",
      name: "Claude Opus 4 (high)",
      contextWindow: 200_000,
    },
    thinkingLevel: "high",
    getContextUsage: () =>
      opts.contextUsage ?? { tokens: 50_000, contextWindow: 200_000, percent: 25 },
    sessionManager: {
      getSessionId: () => "sess-1",
      getLeafId: () => leafId,
      getEntries: () => entries,
      getBranch: () => entries,
    },
    ui: {
      setFooter(factory) {
        footerSets += 1;
        currentFooter?.dispose();
        currentFooter = factory ? factory(tui, theme, footerData) : undefined;
      },
      notify(message, type) {
        notifications.push({ message, type });
      },
    },
  };

  const api: ExtensionAPILike = {
    getSettings: () => opts.settings ?? {},
    on(event, handler) {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
    },
    registerCommand(name, command) {
      commands.set(name, command.handler);
    },
  };

  return {
    api,
    ctx,
    footer: () => currentFooter,
    get footerSets() {
      return footerSets;
    },
    get renderRequests() {
      return renderRequests;
    },
    notifications,
    async emit(event, payload = {}) {
      for (const h of handlers.get(event) ?? []) {
        await h(payload, ctx);
      }
    },
    async runCommand(name, args = "") {
      const handler = commands.get(name);
      assert.ok(handler, `command ${name} not registered`);
      await handler(args, ctx);
    },
    triggerBranchChange() {
      branchCb?.();
    },
    setBranch(next) {
      branch = next;
    },
    setStatuses(next) {
      statuses = new Map(next);
    },
    setEntries(next) {
      entries = next;
    },
    setLeaf(next) {
      leafId = next;
    },
    setTheme(next) {
      theme = next;
    },
  };
}

test("pi extension: synchronous zero-IO render across text, chips, and theme styles", async () => {
  const styles: Array<"text" | "chips" | "theme"> = ["text", "chips", "theme"];

  for (const style of styles) {
    let gitCalls = 0;
    const host = createFakeHost({
      settings: {
        statusline: {
          style,
          icons: "none",
          segments: ["model", "thinking", "dir", "git", "diff", "context", "cache", "tps", "duration", "statuses"],
        },
      },
      theme: {
        appearance: style === "chips" ? "light" : "dark",
        getColorMode: () => "truecolor",
        fg: (color, text) => `\x1b]9;${color}\x07${text}\x1b[0m`,
        bold: (text) => `\x1b[1m${text}\x1b[22m`,
      },
    });

    const readGit = async (_opts: GitReadOptions): Promise<GitInfo> => {
      gitCalls += 1;
      return {
        repo: true,
        branch: "main",
        oid7: "abc1234",
        ahead: 1,
        behind: 0,
        insertions: 12,
        deletions: 3,
      };
    };

    piStatusline(host.api, { readGit });
    await host.emit("session_start");
    // Flush background git microtasks.
    await new Promise((r) => setImmediate(r));
    assert.equal(gitCalls, 1);

    const footer = host.footer();
    assert.ok(footer);

    // Zero IO during render().
    const lines = footer.render(160);
    assert.equal(lines.length, 1);
    assert.equal(gitCalls, 1);
    const line = lines[0]!;
    assert.ok(visibleWidth(line) <= 160);
    assert.ok(line.includes("Claude Opus 4"), `missing model in: ${line}`);
    assert.ok(line.includes("high"), `missing effort alias in: ${line}`);
    assert.ok(line.includes("nerdline"), `missing dir in: ${line}`);
    assert.ok(line.includes("main"), `missing git branch in: ${line}`);
    assert.ok(line.includes("+12"), `missing insertions in: ${line}`);
    assert.ok(line.includes("−3"), `missing deletions in: ${line}`);
    assert.ok(line.includes("25%/200k"), `missing context in: ${line}`);
    assert.ok(line.includes("40%"), `missing low cache hit rate (0.4 ratio) in: ${line}`);
    assert.ok(line.includes("ready"), `missing extension status in: ${line}`);

    if (style === "text") {
      assert.ok(line.includes("\x1b[38;2;131;165;152m"), `expected Gruvbox dark text ANSI: ${line}`);
    } else if (style === "chips") {
      assert.ok(line.includes("\x1b[48;2;7;102;120m"), `expected Gruvbox light chip ANSI: ${line}`);
    } else {
      assert.ok(line.includes("\x1b]9;accent\x07Claude Opus 4\x1b[0m"), `expected theme token fg(): ${line}`);
    }

    footer.dispose();
  }
});

test("pi extension: single-flight git refresh, change-only redraws, and showStatuses=false", async () => {
  let resolveGit!: (info: GitInfo) => void;
  let gitCalls = 0;
  const gitInfo: GitInfo = {
    repo: true,
    branch: "feat",
    oid7: "1234567",
    ahead: 0,
    behind: 0,
    insertions: 4,
    deletions: 1,
  };

  const host = createFakeHost({
    settings: { statusline: { showStatuses: false, icons: "none" } },
    branch: "feat",
    statuses: [["other", "secret-status"]],
    entries: [
      {
        type: "message",
        message: { role: "assistant", usage: { input: 20, output: 10, cacheRead: 80, cacheWrite: 0 } },
      },
    ],
  });

  piStatusline(host.api, {
    readGit: () => {
      gitCalls += 1;
      return new Promise<GitInfo>((resolve) => {
        resolveGit = resolve;
      });
    },
  });

  await host.emit("session_start");
  // Trigger concurrent turn_end/agent_settled while first git call is in flight.
  await host.emit("turn_end");
  await host.emit("agent_settled");
  assert.equal(gitCalls, 1, "concurrent refreshes must deduplicate single-flight");

  const rendersBefore = host.renderRequests;
  resolveGit(gitInfo);
  await new Promise((r) => setImmediate(r));
  assert.equal(host.renderRequests, rendersBefore + 1, "first git result changes state -> redraw");

  const line = host.footer()!.render(160)[0]!;
  assert.ok(!line.includes("secret-status"), "showStatuses=false must hide statuses");
  assert.ok(!line.includes("80%"), "cache >= 50% must stay hidden");

  // Second git call returning identical info should NOT request another render.
  await host.emit("turn_end");
  const rendersAfterSame = host.renderRequests;
  resolveGit({ ...gitInfo });
  await new Promise((r) => setImmediate(r));
  assert.equal(host.renderRequests, rendersAfterSame, "unchanged git info should not redraw");

  host.footer()!.dispose();
});

test("pi extension: /statusline toggle, /statusline debug, TPS lifecycle, and non-TUI guard", async () => {
  const host = createFakeHost({
    settings: { statusline: { icons: "none" } },
  });

  piStatusline(host.api, {
    readGit: async () => ({
      repo: true,
      branch: "main",
      oid7: null,
      ahead: 0,
      behind: 0,
      insertions: 2,
      deletions: 0,
    }),
  });

  await host.emit("session_start");
  await new Promise((r) => setImmediate(r));
  assert.ok(host.footer());

  // Feed TPS lifecycle events.
  await host.emit("message_start", { message: { role: "assistant" } });
  await host.emit("message_update", { assistantMessageEvent: { type: "text_start", delta: "ignored" } });
  await host.emit("message_update", { assistantMessageEvent: { type: "text_delta", delta: "hello world" } });
  await host.emit("message_end", {
    message: { role: "assistant", stopReason: "stop", usage: { output: 20 }, durationMs: 500 },
  });

  await host.runCommand("statusline", "debug");
  const debugNote = host.notifications.at(-1)?.message ?? "";
  assert.ok(debugNote.includes("style=text"), debugNote);
  assert.ok(debugNote.includes("cache=40%"), debugNote);
  assert.ok(debugNote.includes("git=2+/0-"), debugNote);
  assert.ok(debugNote.includes("statuses=1"), debugNote);
  assert.ok(debugNote.includes("tps="), debugNote);

  // Toggle off restores built-in footer.
  await host.runCommand("statusline", "");
  assert.equal(host.footer(), undefined);
  assert.match(host.notifications.at(-1)?.message ?? "", /statusline off/);

  // Toggle back on reinstalls footer.
  await host.runCommand("statusline", "");
  assert.ok(host.footer());
  assert.match(host.notifications.at(-1)?.message ?? "", /statusline on/);
  host.footer()!.dispose();

  // Non-TUI host does not install footer.
  const headless = createFakeHost({ mode: "print" });
  piStatusline(headless.api, {
    readGit: async () => ({
      repo: false,
      branch: null,
      oid7: null,
      ahead: 0,
      behind: 0,
      insertions: 0,
      deletions: 0,
    }),
  });
  await headless.emit("session_start");
  assert.equal(headless.footer(), undefined);
  assert.equal(headless.footerSets, 0);
});
