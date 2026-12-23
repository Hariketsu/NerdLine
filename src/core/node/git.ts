import { execFileSync, spawn } from "node:child_process";
import { accessSync, constants, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { GitInfo, GitReadOptions } from "../pure/types.ts";
import {
  defaultCacheDir,
  gitCacheKey,
  readGitCache,
  readStaleGitCache,
  writeGitCache,
} from "./cache.ts";

const DEFAULT_TIMEOUT_MS = 500;
const DEFAULT_TTL_MS = 2_000;
const STALE_FALLBACK_MAX_MS = 30_000;
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const EMPTY_TREE_SHA1 = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

const NON_REPO_GIT_INFO: GitInfo = {
  repo: false,
  branch: null,
  oid7: null,
  ahead: 0,
  behind: 0,
  insertions: 0,
  deletions: 0,
};

export interface GitDirLocation {
  gitDir: string;
  commonDir: string;
}

function getEnvCaseInsensitive(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === target) return value;
  }
  return undefined;
}

function isExecutableFile(candidate: string, requireExecBit: boolean): boolean {
  try {
    const st = statSync(candidate);
    if (!st.isFile()) return false;
    if (requireExecBit) {
      accessSync(candidate, constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

function stripQuotes(entry: string): string {
  const trimmed = entry.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function isSafeAbsoluteWinPath(entry: string): boolean {
  if (!entry || entry === "." || entry === ".." || entry.startsWith("\\\\?")) {
    return false;
  }
  return path.win32.isAbsolute(entry);
}

/**
 * Resolves the `git` executable path safely.
 * On Windows, never returns bare `"git"` to avoid cwd binary hijacking; scans
 * absolute PATH entries only and falls back to standard Program Files installs.
 */
export function resolveGitExecutable(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (platform === "win32") {
    const rawPath = getEnvCaseInsensitive(env, "PATH") ?? "";
    const join = process.platform === "win32" ? path.win32.join : path.join;
    for (const part of rawPath.split(";")) {
      const dir = stripQuotes(part);
      if (!isSafeAbsoluteWinPath(dir)) continue;
      const candidate = join(dir, "git.exe");
      if (isExecutableFile(candidate, false)) {
        return candidate;
      }
    }

    const programFiles = getEnvCaseInsensitive(env, "ProgramFiles");
    const programFilesX86 = getEnvCaseInsensitive(env, "ProgramFiles(x86)");
    for (const base of [programFiles, programFilesX86]) {
      if (!base || !isSafeAbsoluteWinPath(base)) continue;
      const candidate = join(base, "Git", "cmd", "git.exe");
      if (isExecutableFile(candidate, false)) {
        return candidate;
      }
    }
    return null;
  }

  const rawPath = env.PATH ?? "";
  for (const part of rawPath.split(":")) {
    const dir = part.trim();
    if (!dir || !path.posix.isAbsolute(dir)) continue;
    const candidate = path.posix.join(dir, "git");
    if (isExecutableFile(candidate, true)) {
      return candidate;
    }
  }
  return "git";
}

function resolveCommonDir(gitDir: string, env: NodeJS.ProcessEnv): string {
  if (env.GIT_COMMON_DIR) {
    return path.resolve(gitDir, env.GIT_COMMON_DIR);
  }
  try {
    const raw = readFileSync(path.join(gitDir, "commondir"), "utf8").replace(/^\uFEFF/, "").trim();
    if (raw) {
      return path.resolve(gitDir, raw);
    }
  } catch {
    // Normal repo has no commondir file.
  }
  return gitDir;
}

/**
 * Finds the `.git` directory for `cwd` (supporting linked worktrees, submodules,
 * and `GIT_DIR`) with zero child processes.
 */
export function findGitDir(cwd: string, env: NodeJS.ProcessEnv = process.env): GitDirLocation | null {
  if (env.GIT_DIR) {
    const gitDir = path.resolve(cwd, env.GIT_DIR);
    try {
      if (statSync(gitDir).isDirectory()) {
        return { gitDir, commonDir: resolveCommonDir(gitDir, env) };
      }
    } catch {
      return null;
    }
  }

  let dir = path.resolve(cwd);
  for (;;) {
    const dotGit = path.join(dir, ".git");
    try {
      const st = statSync(dotGit);
      if (st.isDirectory()) {
        return { gitDir: dotGit, commonDir: resolveCommonDir(dotGit, env) };
      }
      if (st.isFile()) {
        const content = readFileSync(dotGit, "utf8").replace(/^\uFEFF/, "");
        const match = /^gitdir:\s*(.+?)\s*$/m.exec(content);
        if (match?.[1]) {
          const gitDir = path.resolve(dir, match[1]);
          return { gitDir, commonDir: resolveCommonDir(gitDir, env) };
        }
      }
    } catch {
      // No .git at this level; walk upward.
    }

    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  return null;
}

/**
 * Reads `.git/HEAD` directly without spawning `git`.
 */
export function readGitHeadFallback(gitDir: string): { branch: string | null; oid7: string | null } {
  try {
    const content = readFileSync(path.join(gitDir, "HEAD"), "utf8").replace(/^\uFEFF/, "").trim();
    if (content.startsWith("ref:")) {
      const ref = content.slice(4).trim();
      if (ref.startsWith("refs/heads/")) {
        const branch = ref.slice("refs/heads/".length);
        return { branch: branch || null, oid7: null };
      }
      return { branch: ref || null, oid7: null };
    }
    if (/^[0-9a-fA-F]{7,40}$/.test(content)) {
      return { branch: null, oid7: content.slice(0, 7).toLowerCase() };
    }
  } catch {
    // Missing or unreadable HEAD.
  }
  return { branch: null, oid7: null };
}

function statMtimeMs(filePath: string): number {
  try {
    return statSync(filePath).mtimeMs;
  } catch {
    return -1;
  }
}

interface RunResult {
  ok: boolean;
  timedOut: boolean;
  stdout: string;
}

function killProcessTree(pid: number, env: NodeJS.ProcessEnv): void {
  if (process.platform === "win32") {
    const systemRoot = getEnvCaseInsensitive(env, "SystemRoot") ?? "C:\\Windows";
    const taskkill = path.win32.join(systemRoot, "System32", "taskkill.exe");
    try {
      execFileSync(taskkill, ["/T", "/F", "/PID", String(pid)], {
        shell: false,
        windowsHide: true,
        stdio: "ignore",
        timeout: 1_000,
      });
    } catch {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Already exited.
      }
    }
    return;
  }

  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already exited.
    }
  }
}

function runGit(
  gitBin: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<RunResult> {
  return new Promise<RunResult>((resolve) => {
    if (timeoutMs <= 0) {
      resolve({ ok: false, timedOut: true, stdout: "" });
      return;
    }

    let settled = false;
    let stdoutBytes = 0;
    let stdout = "";
    const decoder = new StringDecoder("utf8");

    let child;
    try {
      child = spawn(gitBin, args, {
        env,
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
    } catch {
      resolve({ ok: false, timedOut: false, stdout: "" });
      return;
    }

    const finish = (result: RunResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      if (settled) return;
      if (child.pid !== undefined) {
        killProcessTree(child.pid, env);
      }
      child.stdout?.destroy();
      child.stderr?.destroy();
      child.unref();
      finish({ ok: false, timedOut: true, stdout: "" });
    }, timeoutMs);

    child.stdout?.on("data", (chunk: Buffer) => {
      if (settled) return;
      if (stdoutBytes + chunk.byteLength > MAX_OUTPUT_BYTES) {
        const remaining = Math.max(0, MAX_OUTPUT_BYTES - stdoutBytes);
        if (remaining > 0) {
          stdout += decoder.write(chunk.subarray(0, remaining));
        }
        stdoutBytes = MAX_OUTPUT_BYTES + 1;
        return;
      }
      stdoutBytes += chunk.byteLength;
      stdout += decoder.write(chunk);
    });

    // Drain stderr so the child cannot block on a full stderr pipe.
    child.stderr?.resume();

    child.once("error", () => {
      finish({ ok: false, timedOut: false, stdout: "" });
    });

    child.once("close", (code) => {
      stdout += decoder.end();
      finish({ ok: code === 0, timedOut: false, stdout });
    });
  });
}

interface ParsedStatus {
  branch: string | null;
  oid7: string | null;
  ahead: number;
  behind: number;
  dirty: boolean;
  isInitial: boolean;
}

function parseStatusV2(output: string): ParsedStatus {
  let branch: string | null = null;
  let oid7: string | null = null;
  let ahead = 0;
  let behind = 0;
  let dirty = false;
  let isInitial = false;

  for (const line of output.split(/\r?\n/)) {
    if (!line) continue;
    if (line.startsWith("# branch.oid ")) {
      const value = line.slice("# branch.oid ".length).trim();
      if (value === "(initial)") {
        oid7 = null;
        isInitial = true;
      } else {
        oid7 = value.slice(0, 7).toLowerCase();
      }
    } else if (line.startsWith("# branch.head ")) {
      const value = line.slice("# branch.head ".length).trim();
      branch = value === "(detached)" ? null : value || null;
    } else if (line.startsWith("# branch.ab ")) {
      const match = /\+(\d+)\s+-(\d+)/.exec(line);
      if (match?.[1] && match[2]) {
        ahead = Number(match[1]);
        behind = Number(match[2]);
      }
    } else if (!line.startsWith("#") && !line.startsWith("? ")) {
      dirty = true;
    }
  }

  return { branch, oid7, ahead, behind, dirty, isInitial };
}

function parseShortstat(output: string): { insertions: number; deletions: number } {
  const insMatch = /(\d+)\s+insertion/.exec(output);
  const delMatch = /(\d+)\s+deletion/.exec(output);
  return {
    insertions: insMatch?.[1] ? Number(insMatch[1]) : 0,
    deletions: delMatch?.[1] ? Number(delMatch[1]) : 0,
  };
}

function buildFallbackGitInfo(
  gitDir: string,
  cacheDir: string,
  key: string,
): GitInfo {
  const head = readGitHeadFallback(gitDir);
  const stale = readStaleGitCache(cacheDir, key, STALE_FALLBACK_MAX_MS);
  const info: GitInfo = {
    repo: true,
    branch: head.branch,
    oid7: head.oid7,
    ahead: 0,
    behind: 0,
    insertions: stale?.info.insertions ?? 0,
    deletions: stale?.info.deletions ?? 0,
  };
  if (stale?.info.dirty !== undefined) {
    info.dirty = stale.info.dirty;
  }
  return info;
}

/**
 * Reads git status and diff shortstat safely with mtime+TTL caching,
 * hardened git flags, tree-kill timeouts, and zero-spawn fallback.
 */
export async function readGitInfo(options: GitReadOptions): Promise<GitInfo> {
  const { cwd } = options;
  const env = options.env ?? process.env;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const includeDiff = options.includeDiff ?? true;
  const cacheDir = options.cacheDir ?? defaultCacheDir(env);

  const located = findGitDir(cwd, env);
  if (!located) {
    return { ...NON_REPO_GIT_INFO };
  }

  const headMtimeMs = statMtimeMs(path.join(located.gitDir, "HEAD"));
  const indexMtimeMs = statMtimeMs(path.join(located.gitDir, "index"));
  const key = gitCacheKey(located.gitDir, cwd);

  if (ttlMs > 0) {
    const cached = readGitCache(cacheDir, key, headMtimeMs, indexMtimeMs, ttlMs);
    if (cached && (!includeDiff || cached.includeDiff)) {
      return cached.info;
    }
  }

  const gitBin = resolveGitExecutable(env);
  if (!gitBin) {
    return buildFallbackGitInfo(located.gitDir, cacheDir, key);
  }

  const gitEnv: NodeJS.ProcessEnv = {
    ...env,
    GIT_OPTIONAL_LOCKS: "0",
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "Never",
    GIT_NO_LAZY_FETCH: "1",
    LC_ALL: "C",
    LANG: "C",
  };

  const baseArgs = [
    "--no-optional-locks",
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.quotePath=false",
    "-c",
    "protocol.allow=never",
    "-c",
    "safe.bareRepository=explicit",
    "-C",
    cwd,
  ];

  const deadline = Date.now() + timeoutMs;

  const statusRes = await runGit(
    gitBin,
    [...baseArgs, "status", "--porcelain=v2", "--branch", "--untracked-files=no"],
    gitEnv,
    deadline - Date.now(),
  );

  if (!statusRes.ok) {
    return buildFallbackGitInfo(located.gitDir, cacheDir, key);
  }

  const status = parseStatusV2(statusRes.stdout);
  let insertions = 0;
  let deletions = 0;
  let diffComplete = true;

  if (status.dirty && includeDiff) {
    let targetRef = status.isInitial ? EMPTY_TREE_SHA1 : "HEAD";
    let diffRes = await runGit(
      gitBin,
      [...baseArgs, "diff", "--no-ext-diff", "--no-textconv", "--shortstat", targetRef],
      gitEnv,
      deadline - Date.now(),
    );

    if (!diffRes.ok && status.isInitial && !diffRes.timedOut) {
      const devNull = process.platform === "win32" ? "NUL" : "/dev/null";
      const hashRes = await runGit(
        gitBin,
        [...baseArgs, "hash-object", "-t", "tree", devNull],
        gitEnv,
        deadline - Date.now(),
      );
      const emptyHash = hashRes.stdout.trim();
      if (hashRes.ok && /^[0-9a-fA-F]{40,64}$/.test(emptyHash)) {
        targetRef = emptyHash;
        diffRes = await runGit(
          gitBin,
          [...baseArgs, "diff", "--no-ext-diff", "--no-textconv", "--shortstat", targetRef],
          gitEnv,
          deadline - Date.now(),
        );
      }
    }

    if (diffRes.ok) {
      const stats = parseShortstat(diffRes.stdout);
      insertions = stats.insertions;
      deletions = stats.deletions;
    } else {
      diffComplete = false;
      const stale = readStaleGitCache(cacheDir, key, STALE_FALLBACK_MAX_MS);
      if (stale) {
        insertions = stale.info.insertions;
        deletions = stale.info.deletions;
      }
    }
  }

  const info: GitInfo = {
    repo: true,
    branch: status.branch,
    oid7: status.oid7,
    ahead: status.ahead,
    behind: status.behind,
    insertions,
    deletions,
    dirty: status.dirty,
  };

  if (diffComplete) {
    writeGitCache(cacheDir, key, {
      savedAt: Date.now(),
      headMtimeMs,
      indexMtimeMs,
      includeDiff: includeDiff || !status.dirty,
      info,
    });
  }

  return info;
}
