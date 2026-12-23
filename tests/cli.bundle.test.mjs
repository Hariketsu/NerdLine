import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

const CLI = resolve(import.meta.dirname, "../dist/cli.mjs");
const REPO = resolve(import.meta.dirname, "..");

function runCli(args = [], input = undefined, envOverrides = {}) {
  return execFileSync(process.execPath, [CLI, ...args], {
    input,
    encoding: "utf8",
    env: {
      ...process.env,
      NO_COLOR: "1",
      ...envOverrides,
    },
  });
}

test("bundle: --version and --help", () => {
  assert.match(runCli(["--version"]).trim(), /^nerdline 0\.1\.0$/);
  assert.match(runCli(["--help"]), /nerdline/i);
});

test("bundle: doctor, setup, and preview subcommands", () => {
  const doctor = runCli(["doctor"]);
  assert.match(doctor, /nerdline:\s+0\.1\.0/);
  assert.match(doctor, /node:\s+v/);

  const setup = runCli(["setup", "agy"]);
  assert.match(setup, /\/statusline nerdline/);

  const preview = runCli(["preview"]);
  assert.match(preview, /\[agy dark/);
  assert.match(preview, /\[claude-code dark/);
});

test("bundle: renders agy payload with compaction inference and quota", () => {
  const payload = JSON.stringify({
    cycle_mode: "auto",
    model: { id: "gemini-4-neon-high", display_name: "Gemini Neon (High)", effort: "high" },
    workspace: { current_dir: REPO },
    context_window: {
      context_window_size: 1048576,
      used_percentage: 15,
      total_input_tokens: 76800,
    },
    quota: {
      "gemini-5h": { remaining_fraction: 0.95, reset_in_seconds: 7200 },
      "gemini-weekly": { remaining_fraction: 0.9, reset_in_seconds: 500000 },
    },
    terminal_width: 140,
  });

  const out = runCli([], payload).trim();
  assert.match(out, /Gemini Neon/);
  assert.match(out, /high/);
  assert.match(out, /auto/);
  assert.match(out, /15%\/512k/);
  assert.match(out, /5% 2h0m/);
  assert.match(out, /10% 5d18h/);
});

test("bundle: renders claude-code payload with duration and calm model name", () => {
  const payload = JSON.stringify({
    model: { id: "grok-4.5", display_name: "Grok" },
    workspace: { current_dir: REPO },
    effort: { level: "high" },
    cost: { total_duration_ms: 3720000 },
    context_window: {
      context_window_size: 500000,
      current_usage: { input_tokens: 75000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    },
  });

  const out = runCli([], payload).trim();
  assert.match(out, /Grok 4\.5/);
  assert.match(out, /15%\/500k/);
  assert.match(out, /1h2m/);
});

test("bundle: handles empty stdin and invalid JSON gracefully", () => {
  assert.match(runCli([], ""), /no data/);
  assert.equal(runCli([], "{bad json").trim(), "");
});
