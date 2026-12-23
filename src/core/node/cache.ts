import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import type { GitInfo } from "../pure/types.ts";

const LOCK_STALE_MS = 2_000;
const DEFAULT_MAX_STALE_MS = 30_000;

export interface GitCacheEntry {
  savedAt: number;
  headMtimeMs: number;
  indexMtimeMs: number;
  includeDiff: boolean;
  info: GitInfo;
}

function getEnv(env: NodeJS.ProcessEnv, name: string, platform: NodeJS.Platform): string | undefined {
  if (platform !== "win32") return env[name];
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(env)) {
    if (k.toLowerCase() === target) return v;
  }
  return undefined;
}

export function defaultCacheDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const join = platform === "win32" ? path.win32.join : path.posix.join;

  const xdg = getEnv(env, "XDG_CACHE_HOME", platform);
  if (xdg) {
    return join(xdg, "nerdline");
  }

  const home =
    (platform === "win32" ? getEnv(env, "USERPROFILE", platform) : undefined) ||
    getEnv(env, "HOME", platform) ||
    os.homedir();

  if (platform === "darwin") {
    return join(home, "Library", "Caches", "nerdline");
  }

  if (platform === "win32") {
    const localAppData = getEnv(env, "LOCALAPPDATA", platform);
    if (localAppData) {
      return join(localAppData, "nerdline");
    }
  }

  return join(home, ".cache", "nerdline");
}

export function gitCacheKey(gitDir: string, cwd: string): string {
  const digest = createHash("sha256").update(`${gitDir}\0${cwd}`).digest("hex").slice(0, 16);
  return `git-${digest}.json`;
}

function isValidGitInfo(value: unknown): value is GitInfo {
  if (typeof value !== "object" || value === null) return false;
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.repo === "boolean" &&
    (obj.branch === null || typeof obj.branch === "string") &&
    (obj.oid7 === null || typeof obj.oid7 === "string") &&
    typeof obj.ahead === "number" &&
    typeof obj.behind === "number" &&
    typeof obj.insertions === "number" &&
    typeof obj.deletions === "number" &&
    (obj.dirty === undefined || typeof obj.dirty === "boolean")
  );
}

function parseCacheFile(cacheDir: string, key: string): GitCacheEntry | null {
  try {
    const raw = readFileSync(path.join(cacheDir, key), "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const obj = parsed as Record<string, unknown>;
    if (
      typeof obj.savedAt !== "number" ||
      typeof obj.headMtimeMs !== "number" ||
      typeof obj.indexMtimeMs !== "number" ||
      typeof obj.includeDiff !== "boolean" ||
      !isValidGitInfo(obj.info)
    ) {
      return null;
    }
    return {
      savedAt: obj.savedAt,
      headMtimeMs: obj.headMtimeMs,
      indexMtimeMs: obj.indexMtimeMs,
      includeDiff: obj.includeDiff,
      info: obj.info,
    };
  } catch {
    return null;
  }
}

export function readGitCache(
  cacheDir: string,
  key: string,
  headMtimeMs: number,
  indexMtimeMs: number,
  ttlMs: number,
  nowMs: number = Date.now(),
): GitCacheEntry | null {
  const entry = parseCacheFile(cacheDir, key);
  if (!entry) return null;
  if (entry.headMtimeMs !== headMtimeMs || entry.indexMtimeMs !== indexMtimeMs) {
    return null;
  }
  const age = nowMs - entry.savedAt;
  if (age < 0 || age > ttlMs) {
    return null;
  }
  return entry;
}

export function readStaleGitCache(
  cacheDir: string,
  key: string,
  maxStaleMs: number = DEFAULT_MAX_STALE_MS,
  nowMs: number = Date.now(),
): GitCacheEntry | null {
  const entry = parseCacheFile(cacheDir, key);
  if (!entry) return null;
  const age = nowMs - entry.savedAt;
  if (age < 0 || age > maxStaleMs) {
    return null;
  }
  return entry;
}

function tryAcquireLock(lockPath: string, nowMs: number): boolean {
  try {
    const fd = openSync(lockPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
    closeSync(fd);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code !== "EEXIST") return false;
    try {
      const st = statSync(lockPath);
      if (nowMs - st.mtimeMs > LOCK_STALE_MS) {
        unlinkSync(lockPath);
        const fd = openSync(lockPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
        closeSync(fd);
        return true;
      }
    } catch {
      // Lost race or FS error — skip write silently.
    }
    return false;
  }
}

/**
 * Writes a git cache entry atomically using a non-blocking O_EXCL lock file
 * and a stable `<file>.tmp` sibling renamed into place (prevents orphan temp
 * file accumulation under Windows AV / sync-client locks).
 */
export function writeGitCache(cacheDir: string, key: string, entry: GitCacheEntry): void {
  const filePath = path.join(cacheDir, key);
  const lockPath = `${filePath}.lock`;
  const tmpPath = `${filePath}.tmp`;
  let locked = false;

  try {
    mkdirSync(cacheDir, { recursive: true });
    locked = tryAcquireLock(lockPath, Date.now());
    if (!locked) return;

    writeFileSync(tmpPath, JSON.stringify(entry), "utf8");
    renameSync(tmpPath, filePath);
  } catch {
    // Cache failures must never break statusline rendering.
  } finally {
    if (locked) {
      try {
        unlinkSync(lockPath);
      } catch {
        // Ignore unlock errors.
      }
    }
  }
}
