import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseAgyPayload } from "../src/adapters/agy.ts";
import { parseClaudeCodePayload } from "../src/adapters/claude-code.ts";
import { detectHarness, parsePayload } from "../src/adapters/detect.ts";
import { parseCliArgs } from "../src/cli/args.ts";

const RESET_NOW_SEC = 1_795_708_800; // 2026-11-26T16:00:00Z
const RESET_NOW_MS = RESET_NOW_SEC * 1000;

describe("parseAgyPayload", () => {
  it("parses full agy payload with cycle_mode, effort, cwd, terminal_width, context, and quota", () => {
    const res = parseAgyPayload(
      {
        cwd: "/tmp/fallback",
        workspace: { current_dir: "/tmp/demo" },
        model: {
          id: "Gemini 4 Neon (Medium)",
          display_name: "Gemini 4 Neon (Medium)",
          effort: "Medium",
        },
        cycle_mode: "auto",
        terminal_width: 112.9,
        context_window: {
          context_window_size: 1_048_576,
          used_percentage: 7.11,
          current_usage: {
            input_tokens: 2355,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 73_886,
          },
        },
        quota: {
          "gemini-5h": {
            remaining_fraction: 0.6459896,
            reset_in_seconds: 13_165,
          },
          "gemini-weekly": {
            remaining_fraction: 0.89548653,
            reset_in_seconds: 599_965,
          },
        },
      },
      { nowMs: RESET_NOW_MS, env: {} },
    );

    assert.equal(res.harness, "agy");
    assert.equal(res.fallbackLine, null);
    assert.equal(res.snapshot.mode, "auto");
    assert.equal(res.snapshot.model.displayName, "Gemini 4 Neon");
    assert.equal(res.snapshot.model.effort, "medium");
    assert.equal(res.snapshot.cwd, "/tmp/demo");
    assert.equal(res.snapshot.terminalWidth, 112);
    assert.deepEqual(res.snapshot.context, {
      usedTokens: Math.round((1_048_576 * 7) / 100),
      effectiveLimit: 1_048_576,
      nominalLimit: 1_048_576,
      usedPercent: 7,
    });
    assert.deepEqual(res.snapshot.quotas, [
      { kind: "5h", usedPercent: 35, resetInSec: 13_165 },
      { kind: "7d", usedPercent: 10, resetInSec: 599_965 },
    ]);
  });

  it("validates cycle_mode and strips CR / falls back to cwd & effort.level", () => {
    const good = parseAgyPayload(
      {
        cwd: "/tmp/fallback\r",
        cycle_mode: "plan-v2\r",
        effort: { level: "HIGH\r" },
        terminal_width: 0,
      },
      { nowMs: RESET_NOW_MS, env: {} },
    );
    assert.equal(good.snapshot.mode, "plan-v2");
    assert.equal(good.snapshot.cwd, "/tmp/fallback");
    assert.equal(good.snapshot.model.effort, "high");
    assert.equal(good.snapshot.terminalWidth, null);

    for (const bad of ["Auto", "1abc", "a".repeat(25), "plan mode", "bad;cmd", ""]) {
      const r = parseAgyPayload({ cycle_mode: bad }, { nowMs: RESET_NOW_MS, env: {} });
      assert.equal(r.snapshot.mode, undefined, `expected ${bad} to be rejected`);
    }
  });

  it("rejects non-finite terminal_width", () => {
    for (const tw of [Number.NaN, Number.POSITIVE_INFINITY, -10, 0, "80"]) {
      const r = parseAgyPayload({ terminal_width: tw }, { nowMs: RESET_NOW_MS, env: {} });
      assert.equal(r.snapshot.terminalWidth, null);
    }
  });

  it("infers 512k compaction limit from unrounded used_percentage", () => {
    const res = parseAgyPayload(
      {
        context_window: {
          context_window_size: 1_048_576,
          total_input_tokens: 101_347,
          used_percentage: 19.7943359375,
        },
      },
      { nowMs: RESET_NOW_MS, env: {} },
    );
    assert.equal(res.snapshot.context.effectiveLimit, 512_000);
    assert.equal(res.snapshot.context.nominalLimit, 1_048_576);
    assert.equal(res.snapshot.context.usedTokens, 101_347);
    assert.equal(res.snapshot.context.usedPercent, 20);
  });

  it("clamps inferred over-100% usage to 100%", () => {
    const res = parseAgyPayload(
      {
        context_window: {
          context_window_size: 1_048_576,
          total_input_tokens: 530_000,
          used_percentage: 103.515625,
        },
      },
      { nowMs: RESET_NOW_MS, env: {} },
    );
    assert.equal(res.snapshot.context.effectiveLimit, 512_000);
    assert.equal(res.snapshot.context.usedPercent, 100);
    assert.equal(res.snapshot.context.usedTokens, 530_000);
  });

  it("does not shrink nominal limit for rounded integer, 1-decimal, or 2-decimal used_percentage", () => {
    const rInt = parseAgyPayload(
      {
        context_window: {
          context_window_size: 1_000_000,
          total_input_tokens: 125_000,
          used_percentage: 13,
        },
      },
      { nowMs: RESET_NOW_MS, env: {} },
    );
    assert.equal(rInt.snapshot.context.effectiveLimit, 1_000_000);
    assert.equal(rInt.snapshot.context.usedPercent, 13);

    const r1 = parseAgyPayload(
      {
        context_window: {
          context_window_size: 1_000_000,
          total_input_tokens: 122_500,
          used_percentage: 12.3,
        },
      },
      { nowMs: RESET_NOW_MS, env: {} },
    );
    assert.equal(r1.snapshot.context.effectiveLimit, 1_000_000);
    assert.equal(r1.snapshot.context.usedPercent, 12);

    const r2 = parseAgyPayload(
      {
        context_window: {
          context_window_size: 1_000_000,
          total_input_tokens: 123_450,
          used_percentage: 12.35,
        },
      },
      { nowMs: RESET_NOW_MS, env: {} },
    );
    assert.equal(r2.snapshot.context.effectiveLimit, 1_000_000);
    assert.equal(r2.snapshot.context.usedPercent, 12);
  });

  it("supports AGY_CLI_AUTO_COMPACT_OVERRIDE raw, k, M, and % forms and rejects invalid values", () => {
    const payload = {
      context_window: {
        context_window_size: 1_000_000,
        used_percentage: 10,
        total_input_tokens: 240_000,
      },
    };

    const r320k = parseAgyPayload(payload, {
      nowMs: RESET_NOW_MS,
      env: { AGY_CLI_AUTO_COMPACT_OVERRIDE: "320K" },
    });
    assert.equal(r320k.snapshot.context.effectiveLimit, 320_000);
    assert.equal(r320k.snapshot.context.usedPercent, 75);

    for (const override of ["0.5M", "50%", "500000"]) {
      const r = parseAgyPayload(payload, {
        nowMs: RESET_NOW_MS,
        env: { AGY_CLI_AUTO_COMPACT_OVERRIDE: override },
      });
      assert.equal(r.snapshot.context.effectiveLimit, 500_000, override);
      assert.equal(r.snapshot.context.usedPercent, 48, override);
    }

    for (const override of ["invalid", "101%", "0", "1.2M"]) {
      const r = parseAgyPayload(payload, {
        nowMs: RESET_NOW_MS,
        env: { AGY_CLI_AUTO_COMPACT_OVERRIDE: override },
      });
      assert.equal(r.snapshot.context.effectiveLimit, 1_000_000, override);
      assert.equal(r.snapshot.context.usedPercent, 10, override);
    }
  });

  it("enforces context limit precedence: max_context_tokens > auto_compact_limit > env override", () => {
    const rMax = parseAgyPayload(
      {
        context_window: {
          context_window_size: 1_000_000,
          used_percentage: 10,
          total_input_tokens: 465_000,
          max_context_tokens: 500_000,
          auto_compact_limit: 400_000,
        },
      },
      { nowMs: RESET_NOW_MS, env: { AGY_CLI_AUTO_COMPACT_OVERRIDE: "300K" } },
    );
    assert.equal(rMax.snapshot.context.effectiveLimit, 500_000);
    assert.equal(rMax.snapshot.context.usedPercent, 93);

    const rAuto = parseAgyPayload(
      {
        context_window: {
          context_window_size: 1_000_000,
          used_percentage: 12.34,
          auto_compact_limit: 300_000,
        },
      },
      { nowMs: RESET_NOW_MS, env: { AGY_CLI_AUTO_COMPACT_OVERRIDE: "200K" } },
    );
    assert.equal(rAuto.snapshot.context.effectiveLimit, 300_000);
    assert.equal(rAuto.snapshot.context.usedPercent, 41);

    const rCapped = parseAgyPayload(
      {
        context_window: {
          context_window_size: 1_000_000,
          used_percentage: 10,
          total_input_tokens: 240_000,
          max_context_tokens: 1_200_000,
        },
      },
      { nowMs: RESET_NOW_MS, env: {} },
    );
    assert.equal(rCapped.snapshot.context.effectiveLimit, 1_000_000);
    assert.equal(rCapped.snapshot.context.usedPercent, 10);
  });

  it("hides context on startup guard but keeps zero percentage without startup indicators", () => {
    const startup = parseAgyPayload(
      {
        model: { display_name: "Gemini 4 Neon" },
        context_window: {
          context_window_size: 0,
          used_percentage: 0,
          remaining_percentage: 0,
          total_input_tokens: 125_840,
        },
      },
      { nowMs: RESET_NOW_MS, env: {} },
    );
    assert.deepEqual(startup.snapshot.context, {
      usedTokens: null,
      effectiveLimit: null,
      nominalLimit: null,
      usedPercent: null,
    });

    const zeroOnly = parseAgyPayload(
      { context_window: { context_window_size: 0, used_percentage: 0 } },
      { nowMs: RESET_NOW_MS, env: {} },
    );
    assert.equal(zeroOnly.snapshot.context.usedPercent, 0);
    assert.equal(zeroOnly.snapshot.context.effectiveLimit, null);
  });

  it("routes all 5 quota bucket cases correctly", () => {
    const quota = {
      "gemini-5h": { remaining_fraction: 0.8, reset_in_seconds: 1000 },
      "gemini-weekly": { remaining_fraction: 0.7, reset_in_seconds: 2000 },
      "gemini-argon-wtu-weekly": { remaining_fraction: 0.4, reset_in_seconds: 3000 },
      "3p-5h": { remaining_fraction: 0.25, reset_in_seconds: 4000 },
      "3p-weekly": { remaining_fraction: 0.08, reset_in_seconds: 5000 },
    };

    // 1. Orchestrator (...) -> gemini-*
    const orch = parseAgyPayload(
      { model: { display_name: "Orchestrator (Argon)" }, quota },
      { nowMs: RESET_NOW_MS, env: {} },
    );
    assert.deepEqual(orch.snapshot.quotas, [
      { kind: "5h", usedPercent: 20, resetInSec: 1000 },
      { kind: "7d", usedPercent: 30, resetInSec: 2000 },
    ]);

    // 2. 3p models -> 3p-*
    for (const name of ["Claude Sonnet 4.6", "GPT-5", "o3-mini", "gpt-oss"]) {
      const r = parseAgyPayload(
        { model: { id: name, display_name: name }, quota },
        { nowMs: RESET_NOW_MS, env: {} },
      );
      assert.deepEqual(
        r.snapshot.quotas,
        [
          { kind: "5h", usedPercent: 75, resetInSec: 4000 },
          { kind: "7d", usedPercent: 92, resetInSec: 5000 },
        ],
        name,
      );
    }

    // 3. Argon with separate bucket -> [null, gemini-argon-wtu-weekly]
    const argonSep = parseAgyPayload(
      { model: { display_name: "Gemini 4 Argon" }, quota },
      { nowMs: RESET_NOW_MS, env: {} },
    );
    assert.deepEqual(argonSep.snapshot.quotas, [
      { kind: "7d", usedPercent: 60, resetInSec: 3000 },
    ]);

    // 3b. Argon without separate bucket -> gemini-*
    const argonShared = parseAgyPayload(
      {
        model: { display_name: "Gemini 4 Argon" },
        quota: {
          "gemini-5h": quota["gemini-5h"],
          "gemini-weekly": quota["gemini-weekly"],
        },
      },
      { nowMs: RESET_NOW_MS, env: {} },
    );
    assert.deepEqual(argonShared.snapshot.quotas, [
      { kind: "5h", usedPercent: 20, resetInSec: 1000 },
      { kind: "7d", usedPercent: 30, resetInSec: 2000 },
    ]);

    // 4. Gemini -> gemini-*
    const gem = parseAgyPayload(
      { model: { display_name: "Gemini 4 Neon" }, quota },
      { nowMs: RESET_NOW_MS, env: {} },
    );
    assert.deepEqual(gem.snapshot.quotas, [
      { kind: "5h", usedPercent: 20, resetInSec: 1000 },
      { kind: "7d", usedPercent: 30, resetInSec: 2000 },
    ]);

    // 5. Unknown / bare Orchestrator -> none
    const unknown = parseAgyPayload(
      { model: { display_name: "Orchestrator" }, quota },
      { nowMs: RESET_NOW_MS, env: {} },
    );
    assert.deepEqual(unknown.snapshot.quotas, []);
  });

  it("handles sentinel reset times, invalid Feb 31 RFC3339, offsets, AGY_STATUSLINE_NOW, expiry, disabled, and remaining >= 1", () => {
    const res = parseAgyPayload(
      {
        model: { display_name: "Gemini 4" },
        quota: {
          "gemini-5h": {
            remaining_fraction: 0.8,
            reset_time: "1970-01-01T00:00:00.000+00:00",
            reset_in_seconds: 0,
          },
          "gemini-weekly": {
            remaining_fraction: 0.6,
            reset_time: "0001-01-01T00:00:00Z",
            reset_in_seconds: 0,
          },
        },
      },
      { nowMs: RESET_NOW_MS, env: {} },
    );
    assert.deepEqual(res.snapshot.quotas, [
      { kind: "5h", usedPercent: 20, resetInSec: null },
      { kind: "7d", usedPercent: 40, resetInSec: null },
    ]);

    const invalidDate = parseAgyPayload(
      {
        model: { display_name: "Gemini 4" },
        quota: {
          "gemini-5h": {
            remaining_fraction: 0.5,
            reset_time: "2026-02-31T00:00:00Z",
            reset_in_seconds: 7200,
          },
          "gemini-weekly": {
            remaining_fraction: 0.5,
            reset_time: "2026-11-26T16:00:00Z",
            reset_in_seconds: 7200,
          },
        },
      },
      { env: { AGY_STATUSLINE_NOW: String(RESET_NOW_SEC) } },
    );
    assert.deepEqual(invalidDate.snapshot.quotas, [
      { kind: "5h", usedPercent: 50, resetInSec: 7200 },
    ]);

    const offsetAndFull = parseAgyPayload(
      {
        model: { display_name: "Gemini 4" },
        quota: {
          "gemini-5h": {
            remaining_fraction: 0.5,
            reset_time: "2026-11-27T01:00:00.125+08:00",
            reset_in_seconds: 7200,
          },
          "gemini-weekly": {
            remaining_fraction: 1,
            reset_time: "2026-11-27T16:00:00Z",
            reset_in_seconds: 90_000,
          },
        },
      },
      { env: { AGY_STATUSLINE_NOW: String(RESET_NOW_SEC) } },
    );
    assert.deepEqual(offsetAndFull.snapshot.quotas, [
      { kind: "5h", usedPercent: 50, resetInSec: 3600 },
      { kind: "7d", usedPercent: 0, resetInSec: null },
    ]);

    const disabled = parseAgyPayload(
      {
        model: { display_name: "Gemini 4" },
        quota: {
          "gemini-5h": {
            remaining_fraction: 0.5,
            reset_in_seconds: 3600,
            disabled: true,
          },
        },
      },
      { nowMs: RESET_NOW_MS, env: {} },
    );
    assert.deepEqual(disabled.snapshot.quotas, []);

    const badClock = parseAgyPayload(
      {
        model: { display_name: "Gemini 4" },
        quota: {
          "gemini-5h": {
            remaining_fraction: 0.5,
            reset_time: "1970-01-01T00:00:02Z",
            reset_in_seconds: 7200,
          },
        },
      },
      { nowMs: RESET_NOW_MS, env: { AGY_STATUSLINE_NOW: "1.5" } },
    );
    assert.deepEqual(badClock.snapshot.quotas, []);
  });
});

describe("parseClaudeCodePayload", () => {
  it("applies ANTHROPIC_DEFAULT_*_MODEL_NAME overrides and calm/emoji short names", () => {
    const rOverride = parseClaudeCodePayload(
      {
        model: { id: "claude-opus-4-6", display_name: "Opus" },
        effort: { level: "high" },
        workspace: { current_dir: "/repo/app" },
        cost: { total_duration_ms: 0 },
      },
      {
        nowMs: RESET_NOW_MS,
        env: { ANTHROPIC_DEFAULT_OPUS_MODEL_NAME: "deepseek-v4-pro" },
      },
    );
    assert.equal(rOverride.harness, "claude-code");
    assert.equal(rOverride.snapshot.model.displayName, "DS v4 pro");
    assert.equal(rOverride.snapshot.model.effort, "high");
    assert.equal(rOverride.snapshot.cwd, "/repo/app");
    assert.equal(rOverride.snapshot.durationMs, 0);

    const rEmoji = parseClaudeCodePayload(
      { model: { id: "claude-sonnet-4-6", display_name: "Sonnet" } },
      {
        nowMs: RESET_NOW_MS,
        env: {
          USE_EMOJI_MODEL: "1",
          ANTHROPIC_DEFAULT_SONNET_MODEL_NAME: "grok-4.5",
        },
      },
    );
    assert.equal(rEmoji.snapshot.model.displayName, "𝕏 4.5");

    const rFlashCalm = parseClaudeCodePayload(
      { model: { id: "ds-v4_flash", display_name: "Flash" } },
      { nowMs: RESET_NOW_MS, env: { USE_EMOJI_MODEL: "0" } },
    );
    assert.equal(rFlashCalm.snapshot.model.displayName, "DS v4 flash");

    const rFlashEmoji = parseClaudeCodePayload(
      { model: { id: "ds-v4-flash", display_name: "Flash" } },
      { nowMs: RESET_NOW_MS, env: { USE_EMOJI_MODEL: "1" } },
    );
    assert.equal(rFlashEmoji.snapshot.model.displayName, "🐋 v4 flash");

    const rGrokCalm = parseClaudeCodePayload(
      { model: { id: "grok-4-5", display_name: "Grok" } },
      { nowMs: RESET_NOW_MS, env: {} },
    );
    assert.equal(rGrokCalm.snapshot.model.displayName, "Grok 4.5");
  });

  it("handles context limit fallback chain and current_usage vs used_percentage", () => {
    const rEnv = parseClaudeCodePayload(
      {
        context_window: {
          current_usage: {
            input_tokens: 10_000,
            cache_creation_input_tokens: 5_000,
            cache_read_input_tokens: 35_000,
          },
        },
      },
      { nowMs: RESET_NOW_MS, env: { CLAUDE_CODE_MAX_CONTEXT_TOKENS: "500000" } },
    );
    assert.deepEqual(rEnv.snapshot.context, {
      usedTokens: 50_000,
      effectiveLimit: 500_000,
      nominalLimit: 500_000,
      usedPercent: 10,
    });

    const rDefault = parseClaudeCodePayload(
      {
        context_window: { used_percentage: 25.4 },
      },
      { nowMs: RESET_NOW_MS, env: {} },
    );
    assert.deepEqual(rDefault.snapshot.context, {
      usedTokens: 50_000,
      effectiveLimit: 200_000,
      nominalLimit: 200_000,
      usedPercent: 25,
    });

    const rExplicit = parseClaudeCodePayload(
      {
        context_window: {
          context_window_size: 1_000_000,
          current_usage: { input_tokens: 100_000 },
          used_percentage: 99,
        },
      },
      { nowMs: RESET_NOW_MS, env: { CLAUDE_CODE_MAX_CONTEXT_TOKENS: "500000" } },
    );
    assert.equal(rExplicit.snapshot.context.effectiveLimit, 1_000_000);
    assert.equal(rExplicit.snapshot.context.usedTokens, 100_000);
    assert.equal(rExplicit.snapshot.context.usedPercent, 10);
  });

  it("parses live rate_limits and hides expired windows", () => {
    const res = parseClaudeCodePayload(
      {
        rate_limits: {
          five_hour: { used_percentage: 42.6, resets_at: RESET_NOW_SEC + 1800 },
          seven_day: { used_percentage: 88, resets_at: RESET_NOW_SEC },
        },
      },
      { nowMs: RESET_NOW_MS, env: {} },
    );
    assert.deepEqual(res.snapshot.quotas, [
      { kind: "5h", usedPercent: 43, resetInSec: 1800 },
    ]);
  });

  it("handles 0m duration and cwd fallback", () => {
    const res = parseClaudeCodePayload(
      { cwd: "/fallback/dir", cost: { total_duration_ms: 0 } },
      { nowMs: RESET_NOW_MS, env: {} },
    );
    assert.equal(res.snapshot.cwd, "/fallback/dir");
    assert.equal(res.snapshot.durationMs, 0);
  });
});

describe("detectHarness & parsePayload", () => {
  it("respects explicit harness override", () => {
    assert.equal(detectHarness({ cycle_mode: "auto" }, "claude-code"), "claude-code");
    assert.equal(detectHarness({ rate_limits: {} }, "agy"), "agy");
  });

  it("auto-detects agy from cycle_mode, quota, terminal_width, or model.effort", () => {
    assert.equal(detectHarness({ cycle_mode: "auto" }), "agy");
    assert.equal(detectHarness({ quota: {} }), "agy");
    assert.equal(detectHarness({ terminal_width: 80 }), "agy");
    assert.equal(detectHarness({ model: { effort: "low" } }), "agy");
    assert.equal(detectHarness({ model: { id: "claude-opus-4-6" } }), "claude-code");
    assert.equal(detectHarness({ rate_limits: {} }), "claude-code");
  });

  it("routes parsePayload through detected adapter", () => {
    const r = parsePayload(
      { cycle_mode: "auto", model: { display_name: "Gemini 4" } },
      { nowMs: RESET_NOW_MS, env: {} },
    );
    assert.equal(r.harness, "agy");
    assert.equal(r.snapshot.mode, "auto");
  });
});

describe("parseCliArgs", () => {
  it("parses default flags, inline flags, subcommands, help, and version", () => {
    assert.deepEqual(parseCliArgs([]), { command: "render" });
    assert.deepEqual(
      parseCliArgs(["--harness", "agy", "--style=chips", "--icons", "none", "--appearance=light"]),
      {
        command: "render",
        harness: "agy",
        style: "chips",
        icons: "none",
        appearance: "light",
      },
    );
    assert.deepEqual(parseCliArgs(["setup", "claude-code"]), {
      command: "setup",
      setupTarget: "claude-code",
    });
    assert.deepEqual(parseCliArgs(["doctor"]), { command: "doctor" });
    assert.deepEqual(parseCliArgs(["preview", "--icons", "emoji"]), {
      command: "preview",
      icons: "emoji",
    });
    assert.equal(parseCliArgs(["-v"]).command, "version");
    assert.equal(parseCliArgs(["--help"]).command, "help");
    assert.ok(parseCliArgs(["--harness", "unknown"]).error);
    assert.ok(parseCliArgs(["setup", "invalid"]).error);
    assert.ok(parseCliArgs(["--style"]).error);
  });
});
