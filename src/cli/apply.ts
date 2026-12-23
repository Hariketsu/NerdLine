import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export interface ApplyClaudeCodeSetupOptions {
  settingsPath?: string;
  command?: string;
  env?: NodeJS.ProcessEnv;
}

export interface ApplyClaudeCodeSetupResult {
  settingsPath: string;
  backupPath: string | null;
  changed: boolean;
}

const DEFAULT_REFRESH_INTERVAL = 30;
const DEFAULT_PADDING = 0;

function getEnv(
  env: NodeJS.ProcessEnv,
  name: string,
  platform: NodeJS.Platform,
): string | undefined {
  if (platform !== "win32") return env[name];
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(env)) {
    if (k.toLowerCase() === target) return v;
  }
  return undefined;
}

function defaultClaudeSettingsPath(env: NodeJS.ProcessEnv): string {
  const platform = process.platform;
  const join = platform === "win32" ? path.win32.join : path.posix.join;
  const home =
    (platform === "win32" ? getEnv(env, "USERPROFILE", platform) : undefined) ||
    getEnv(env, "HOME", platform) ||
    os.homedir();
  return join(home, ".claude", "settings.json");
}

function stripBom(raw: string): string {
  return raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function statusLineMatches(
  current: unknown,
  expected: { type: string; command: string; padding: number; refreshInterval: number },
): boolean {
  if (!isPlainObject(current)) return false;
  const keys = Object.keys(current);
  if (keys.length !== 4) return false;
  return (
    current.type === expected.type &&
    current.command === expected.command &&
    current.padding === expected.padding &&
    current.refreshInterval === expected.refreshInterval
  );
}

/**
 * Configures Claude Code's settings.json to use NerdLine as its statusLine command.
 * Preserves all existing keys, creates a `.nerdline-bak` backup when modifying an
 * existing file, and writes atomically via a `.tmp` sibling rename.
 */
export function applyClaudeCodeSetup(
  options: ApplyClaudeCodeSetupOptions = {},
): ApplyClaudeCodeSetupResult {
  const env = options.env ?? process.env;
  const settingsPath = options.settingsPath ?? defaultClaudeSettingsPath(env);
  const desiredStatusLine = {
    type: "command",
    command: options.command ?? "nerdline",
    padding: DEFAULT_PADDING,
    refreshInterval: DEFAULT_REFRESH_INTERVAL,
  };

  let existed = false;
  let originalRaw = "";
  let settings: Record<string, unknown> = {};

  try {
    originalRaw = readFileSync(settingsPath, "utf8");
    existed = true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code !== "ENOENT") {
      throw err;
    }
  }

  if (existed) {
    const parsed: unknown = JSON.parse(stripBom(originalRaw));
    if (!isPlainObject(parsed)) {
      throw new Error(`Expected JSON object in ${settingsPath}`);
    }
    settings = parsed;

    if (statusLineMatches(settings.statusLine, desiredStatusLine)) {
      return {
        settingsPath,
        backupPath: null,
        changed: false,
      };
    }
  }

  const nextSettings: Record<string, unknown> = {
    ...settings,
    statusLine: desiredStatusLine,
  };

  mkdirSync(path.dirname(settingsPath), { recursive: true });

  let backupPath: string | null = null;
  if (existed) {
    backupPath = `${settingsPath}.nerdline-bak`;
    writeFileSync(backupPath, originalRaw, "utf8");
  }

  const tmpPath = `${settingsPath}.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify(nextSettings, null, 2)}\n`, "utf8");
  renameSync(tmpPath, settingsPath);

  return {
    settingsPath,
    backupPath,
    changed: true,
  };
}
