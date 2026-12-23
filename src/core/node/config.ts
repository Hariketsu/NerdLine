import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Appearance, IconSet, SegmentId, StyleMode } from "../pure/types.ts";

export interface NerdlineConfig {
  style?: StyleMode;
  appearance?: Appearance | "auto";
  icons?: IconSet;
  separator?: string;
  contextBar?: boolean;
  modelNames?: Record<string, string>;
  gitTtlMs?: number;
  segments?: SegmentId[];
  harnesses?: Record<string, Partial<Omit<NerdlineConfig, "harnesses">>>;
}

export interface ResolvedNerdlineConfig {
  style: StyleMode;
  appearance: Appearance | "auto";
  icons: IconSet;
  separator: string | undefined;
  contextBar: boolean;
  modelNames: Record<string, string>;
  gitTtlMs: number;
  segments: SegmentId[] | undefined;
}

export interface ConfigLoadResult {
  config: ResolvedNerdlineConfig;
  note: "fine" | "missing" | "invalid";
  path: string;
}

export interface LoadConfigOptions {
  path?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  harness?: string;
}

const DEFAULT_GIT_TTL_MS = 2_000;
const MIN_GIT_TTL_MS = 500;
const MAX_GIT_TTL_MS = 60_000;

const VALID_STYLES: ReadonlySet<string> = new Set<StyleMode>(["text", "chips", "theme"]);
const VALID_APPEARANCES: ReadonlySet<string> = new Set<Appearance | "auto">([
  "dark",
  "light",
  "auto",
]);
const VALID_ICONS: ReadonlySet<string> = new Set<IconSet>(["nerd", "emoji", "none"]);
const VALID_SEGMENTS: ReadonlySet<string> = new Set<SegmentId>([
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
]);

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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stripBom(raw: string): string {
  return raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
}

function createDefaultConfig(): ResolvedNerdlineConfig {
  return {
    style: "text",
    appearance: "auto",
    icons: "nerd",
    separator: undefined,
    contextBar: false,
    modelNames: {},
    gitTtlMs: DEFAULT_GIT_TTL_MS,
    segments: undefined,
  };
}

function normalizeGitTtl(value: number): number {
  return Math.min(MAX_GIT_TTL_MS, Math.max(MIN_GIT_TTL_MS, Math.round(value)));
}

function normalizeSegments(value: unknown): SegmentId[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: SegmentId[] = [];
  const seen = new Set<SegmentId>();
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const mapped = entry === "thinking" ? "effort" : entry;
    if (!VALID_SEGMENTS.has(mapped)) continue;
    const id = mapped as SegmentId;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function applyLayer(target: ResolvedNerdlineConfig, raw: Record<string, unknown>): void {
  if (typeof raw.style === "string" && VALID_STYLES.has(raw.style)) {
    target.style = raw.style as StyleMode;
  }
  if (typeof raw.appearance === "string" && VALID_APPEARANCES.has(raw.appearance)) {
    target.appearance = raw.appearance as Appearance | "auto";
  }
  if (typeof raw.icons === "string" && VALID_ICONS.has(raw.icons)) {
    target.icons = raw.icons as IconSet;
  }
  if (typeof raw.separator === "string") {
    target.separator = raw.separator;
  }
  if (typeof raw.contextBar === "boolean") {
    target.contextBar = raw.contextBar;
  }
  if (isPlainObject(raw.modelNames)) {
    const merged: Record<string, string> = { ...target.modelNames };
    for (const [k, v] of Object.entries(raw.modelNames)) {
      if (typeof v === "string") {
        merged[k] = v;
      }
    }
    target.modelNames = merged;
  }
  if (typeof raw.gitTtlMs === "number" && Number.isFinite(raw.gitTtlMs)) {
    target.gitTtlMs = normalizeGitTtl(raw.gitTtlMs);
  }
  if (raw.segments !== undefined) {
    const normalized = normalizeSegments(raw.segments);
    if (normalized !== undefined) {
      target.segments = normalized;
    }
  }
}

/**
 * Resolves the default optional config file path.
 * Precedence: NERDLINE_CONFIG > XDG_CONFIG_HOME/nerdline/config.json >
 * %APPDATA%\nerdline\config.json (win32) > ~/.config/nerdline/config.json.
 */
export function defaultConfigPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const explicit = getEnv(env, "NERDLINE_CONFIG", platform);
  if (explicit && explicit.trim().length > 0) {
    return explicit.trim();
  }

  const join = platform === "win32" ? path.win32.join : path.posix.join;

  const xdg = getEnv(env, "XDG_CONFIG_HOME", platform);
  if (xdg && xdg.trim().length > 0) {
    return join(xdg, "nerdline", "config.json");
  }

  if (platform === "win32") {
    const appData = getEnv(env, "APPDATA", platform);
    if (appData && appData.trim().length > 0) {
      return join(appData, "nerdline", "config.json");
    }
  }

  const home =
    (platform === "win32" ? getEnv(env, "USERPROFILE", platform) : undefined) ||
    getEnv(env, "HOME", platform) ||
    os.homedir();

  return join(home, ".config", "nerdline", "config.json");
}

/**
 * Loads and validates the optional NerdLine config.json file without throwing.
 * Strips UTF-8 BOM, merges optional `harnesses[harness]` overrides, maps
 * `"thinking"` -> `"effort"` in `segments`, and clamps `gitTtlMs` to 500..60000.
 */
export function loadConfigFile(options: LoadConfigOptions = {}): ConfigLoadResult {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const configPath = options.path ?? defaultConfigPath(env, platform);

  let raw: string;
  try {
    raw = readFileSync(configPath, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    return {
      config: createDefaultConfig(),
      note: code === "ENOENT" ? "missing" : "invalid",
      path: configPath,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(stripBom(raw));
  } catch {
    return {
      config: createDefaultConfig(),
      note: "invalid",
      path: configPath,
    };
  }

  if (!isPlainObject(parsed)) {
    return {
      config: createDefaultConfig(),
      note: "invalid",
      path: configPath,
    };
  }

  const config = createDefaultConfig();
  applyLayer(config, parsed);

  if (options.harness && isPlainObject(parsed.harnesses)) {
    const override = parsed.harnesses[options.harness];
    if (isPlainObject(override)) {
      applyLayer(config, override);
    }
  }

  return {
    config,
    note: "fine",
    path: configPath,
  };
}
