import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { applyClaudeCodeSetup } from "../src/cli/apply.ts";
import { defaultConfigPath, loadConfigFile } from "../src/core/node/config.ts";

function makeTempDir(prefix: string): string {
  return mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe("defaultConfigPath", () => {
  it("prefers NERDLINE_CONFIG over platform defaults", () => {
    const env = {
      NERDLINE_CONFIG: "/custom/my-nerdline.json",
      XDG_CONFIG_HOME: "/xdg",
      APPDATA: "C:\\Users\\dev\\AppData\\Roaming",
      HOME: "/home/dev",
    };
    assert.equal(defaultConfigPath(env, "darwin"), "/custom/my-nerdline.json");
    assert.equal(defaultConfigPath(env, "linux"), "/custom/my-nerdline.json");
    assert.equal(defaultConfigPath(env, "win32"), "/custom/my-nerdline.json");
  });

  it("uses XDG_CONFIG_HOME when set", () => {
    assert.equal(
      defaultConfigPath({ XDG_CONFIG_HOME: "/xdg/cfg", HOME: "/home/dev" }, "linux"),
      "/xdg/cfg/nerdline/config.json",
    );
    assert.equal(
      defaultConfigPath({ XDG_CONFIG_HOME: "/xdg/cfg", HOME: "/Users/dev" }, "darwin"),
      "/xdg/cfg/nerdline/config.json",
    );
  });

  it("uses APPDATA on win32 (case-insensitive)", () => {
    assert.equal(
      defaultConfigPath({ AppData: "C:\\Users\\dev\\AppData\\Roaming" }, "win32"),
      "C:\\Users\\dev\\AppData\\Roaming\\nerdline\\config.json",
    );
  });

  it("falls back to ~/.config/nerdline/config.json on darwin, linux, and win32", () => {
    assert.equal(
      defaultConfigPath({ HOME: "/Users/dev" }, "darwin"),
      "/Users/dev/.config/nerdline/config.json",
    );
    assert.equal(
      defaultConfigPath({ HOME: "/home/dev" }, "linux"),
      "/home/dev/.config/nerdline/config.json",
    );
    assert.equal(
      defaultConfigPath({ USERPROFILE: "C:\\Users\\dev" }, "win32"),
      "C:\\Users\\dev\\.config\\nerdline\\config.json",
    );
  });
});

describe("loadConfigFile", () => {
  it("returns defaults with note 'missing' when file does not exist", () => {
    const dir = makeTempDir("nerdline-cfg-missing-");
    try {
      const cfgPath = path.join(dir, "config.json");
      const result = loadConfigFile({ path: cfgPath });
      assert.equal(result.note, "missing");
      assert.equal(result.path, cfgPath);
      assert.equal(result.config.style, "text");
      assert.equal(result.config.appearance, "auto");
      assert.equal(result.config.icons, "nerd");
      assert.equal(result.config.separator, undefined);
      assert.equal(result.config.contextBar, false);
      assert.deepEqual(result.config.modelNames, {});
      assert.equal(result.config.gitTtlMs, 2_000);
      assert.equal(result.config.segments, undefined);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("strips BOM, merges harness override, maps thinking->effort, clamps gitTtlMs, and ignores unknown keys", () => {
    const dir = makeTempDir("nerdline-cfg-valid-");
    try {
      const cfgPath = path.join(dir, "config.json");
      const payload = {
        style: "chips",
        appearance: "light",
        icons: "emoji",
        separator: " | ",
        contextBar: true,
        gitTtlMs: 100,
        modelNames: { "claude-sonnet-4-6": "Sonnet" },
        segments: ["model", "thinking", "git", "unknown-seg"],
        unknownTopLevel: 123,
        harnesses: {
          agy: {
            style: "text",
            icons: "none",
            gitTtlMs: 999_999,
            modelNames: { "gemini-4": "Gem4" },
            segments: ["model", "thinking", "effort", "quota"],
            extraIgnored: true,
          },
        },
      };
      writeFileSync(cfgPath, `\uFEFF${JSON.stringify(payload)}`, "utf8");

      const base = loadConfigFile({ path: cfgPath });
      assert.equal(base.note, "fine");
      assert.equal(base.config.style, "chips");
      assert.equal(base.config.appearance, "light");
      assert.equal(base.config.icons, "emoji");
      assert.equal(base.config.separator, " | ");
      assert.equal(base.config.contextBar, true);
      assert.equal(base.config.gitTtlMs, 500);
      assert.deepEqual(base.config.modelNames, { "claude-sonnet-4-6": "Sonnet" });
      assert.deepEqual(base.config.segments, ["model", "effort", "git"]);

      const agy = loadConfigFile({ path: cfgPath, harness: "agy" });
      assert.equal(agy.note, "fine");
      assert.equal(agy.config.style, "text");
      assert.equal(agy.config.appearance, "light");
      assert.equal(agy.config.icons, "none");
      assert.equal(agy.config.gitTtlMs, 60_000);
      assert.deepEqual(agy.config.modelNames, {
        "claude-sonnet-4-6": "Sonnet",
        "gemini-4": "Gem4",
      });
      assert.deepEqual(agy.config.segments, ["model", "effort", "quota"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns defaults with note 'invalid' for malformed JSON or non-object without throwing", () => {
    const dir = makeTempDir("nerdline-cfg-invalid-");
    try {
      const badJsonPath = path.join(dir, "bad.json");
      writeFileSync(badJsonPath, "{not valid json", "utf8");
      const badJson = loadConfigFile({ path: badJsonPath });
      assert.equal(badJson.note, "invalid");
      assert.equal(badJson.path, badJsonPath);
      assert.equal(badJson.config.style, "text");

      const arrayPath = path.join(dir, "array.json");
      writeFileSync(arrayPath, JSON.stringify(["a", "b"]), "utf8");
      const arrayRes = loadConfigFile({ path: arrayPath });
      assert.equal(arrayRes.note, "invalid");
      assert.equal(arrayRes.config.gitTtlMs, 2_000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("applyClaudeCodeSetup", () => {
  it("creates settings.json cleanly when missing", () => {
    const dir = makeTempDir("nerdline-apply-fresh-");
    try {
      const settingsPath = path.join(dir, ".claude", "settings.json");
      const res = applyClaudeCodeSetup({ settingsPath });
      assert.equal(res.settingsPath, settingsPath);
      assert.equal(res.backupPath, null);
      assert.equal(res.changed, true);

      const saved = JSON.parse(readFileSync(settingsPath, "utf8")) as Record<string, unknown>;
      assert.deepEqual(saved, {
        statusLine: {
          type: "command",
          command: "nerdline",
          padding: 0,
          refreshInterval: 30,
        },
      });
      assert.equal(existsSync(`${settingsPath}.tmp`), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("preserves unknown keys, strips BOM, creates .nerdline-bak, and is idempotent", () => {
    const dir = makeTempDir("nerdline-apply-existing-");
    try {
      const settingsPath = path.join(dir, "settings.json");
      const initialRaw = `\uFEFF${JSON.stringify(
        {
          theme: "dark",
          permissions: { allow: ["Read"] },
          statusLine: { type: "command", command: "old-cmd" },
        },
        null,
        2,
      )}`;
      writeFileSync(settingsPath, initialRaw, "utf8");

      const first = applyClaudeCodeSetup({ settingsPath, command: "nerdline.cmd" });
      assert.equal(first.changed, true);
      assert.equal(first.backupPath, `${settingsPath}.nerdline-bak`);
      assert.equal(readFileSync(first.backupPath, "utf8"), initialRaw);

      const saved = JSON.parse(readFileSync(settingsPath, "utf8")) as Record<string, unknown>;
      assert.deepEqual(saved, {
        theme: "dark",
        permissions: { allow: ["Read"] },
        statusLine: {
          type: "command",
          command: "nerdline.cmd",
          padding: 0,
          refreshInterval: 30,
        },
      });
      assert.equal(existsSync(`${settingsPath}.tmp`), false);

      const second = applyClaudeCodeSetup({ settingsPath, command: "nerdline.cmd" });
      assert.equal(second.changed, false);
      assert.equal(second.backupPath, null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
