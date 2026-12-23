import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";
import {
  defaultCacheDir,
  findGitDir,
  gitCacheKey,
  readGitCache,
  readGitHeadFallback,
  readGitInfo,
  readStaleGitCache,
  readStdinJson,
  resolveGitExecutable,
  resolveTerminalWidth,
  writeGitCache,
} from "../src/core/node/index.ts";

function makeTempDir(prefix: string): string {
  return mkdtempSync(path.join(os.tmpdir(), prefix));
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  }).trim();
}

function withCleanup(fn: (tmp: string) => void | Promise<void>): () => Promise<void> {
  return async () => {
    const tmp = makeTempDir("nerdline-core-node-");
    try {
      await fn(tmp);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  };
}

describe("readStdinJson", () => {
  it("resolves eagerly on complete JSON object without waiting for EOF", async () => {
    const stream = new PassThrough();
    const start = Date.now();
    const promise = readStdinJson({ stream, timeoutMs: 2_000 });
    stream.write('{"model":"gemini","nested":{"brace":"}"},"quote":"a\\"b\\\\"}');
    // Intentionally leave stream open!
    const result = await promise;
    const elapsed = Date.now() - start;

    assert.equal(result.kind, "ok");
    if (result.kind === "ok") {
      assert.deepEqual(result.data, {
        model: "gemini",
        nested: { brace: "}" },
        quote: 'a"b\\',
      });
    }
    assert.ok(elapsed < 500, `Expected eager resolution, took ${elapsed}ms`);
    stream.end();
  });

  it("handles chunked JSON split across strings, escapes, and braces", async () => {
    const stream = new PassThrough();
    const promise = readStdinJson({ stream, timeoutMs: 1_000 });
    const chunks = ['  {"a": "hel', 'lo } \\"wor', 'ld\\\\", "b": {', '"c": 42}}'];
    for (const chunk of chunks) {
      stream.write(chunk);
      await new Promise((r) => setTimeout(r, 5));
    }
    const result = await promise;
    assert.equal(result.kind, "ok");
    if (result.kind === "ok") {
      assert.deepEqual(result.data, { a: 'hello } "world\\', b: { c: 42 } });
    }
    stream.end();
  });

  it("strips UTF-8 BOM and CRLF line endings", async () => {
    const stream = new PassThrough();
    const promise = readStdinJson({ stream, timeoutMs: 1_000 });
    stream.end(Buffer.from('\uFEFF{\r\n  "ok": true\r\n}\r\n', "utf8"));
    const result = await promise;
    assert.equal(result.kind, "ok");
    if (result.kind === "ok") {
      assert.deepEqual(result.data, { ok: true });
    }
  });

  it("returns empty on empty or whitespace-only closed stream", async () => {
    const stream = new PassThrough();
    const promise = readStdinJson({ stream, timeoutMs: 1_000 });
    stream.end("  \r\n\t  ");
    const result = await promise;
    assert.deepEqual(result, { kind: "empty" });
  });

  it("returns invalid for malformed JSON, arrays, and primitives", async () => {
    for (const payload of ["{not json}", "[1,2,3]", '"hello"', "123", "null"]) {
      const stream = new PassThrough();
      const promise = readStdinJson({ stream, timeoutMs: 1_000 });
      stream.end(payload);
      const result = await promise;
      assert.equal(result.kind, "invalid", `Expected invalid for ${payload}`);
    }
  });

  it("returns empty on timeout for hanging empty stream", async () => {
    const stream = new PassThrough();
    const start = Date.now();
    const result = await readStdinJson({ stream, timeoutMs: 60 });
    const elapsed = Date.now() - start;
    assert.deepEqual(result, { kind: "empty" });
    assert.ok(elapsed >= 45, `Expected timeout wait, took ${elapsed}ms`);
    stream.end();
  });

  it("returns invalid on timeout for partial hanging JSON", async () => {
    const stream = new PassThrough();
    const promise = readStdinJson({ stream, timeoutMs: 60 });
    stream.write('{"partial":');
    const result = await promise;
    assert.equal(result.kind, "invalid");
    if (result.kind === "invalid") {
      assert.equal(result.raw, '{"partial":');
    }
    stream.end();
  });

  it("enforces the 1 MiB maxBytes cap", async () => {
    const stream = new PassThrough();
    const promise = readStdinJson({ stream, timeoutMs: 1_000 });
    const overLimit = `{"pad":"${"x".repeat(1024 * 1024 + 64)}"}`;
    stream.end(overLimit);
    const result = await promise;
    assert.equal(result.kind, "invalid");
    if (result.kind === "invalid") {
      assert.ok(result.raw.length <= 1024 * 1024);
    }
  });
});

describe("cache and defaultCacheDir", () => {
  it("resolves platform-specific cache directories", () => {
    assert.equal(
      defaultCacheDir({ XDG_CACHE_HOME: "/custom/cache", HOME: "/home/u" }, "linux"),
      "/custom/cache/nerdline",
    );
    assert.equal(defaultCacheDir({ HOME: "/Users/u" }, "darwin"), "/Users/u/Library/Caches/nerdline");
    assert.equal(
      defaultCacheDir({ LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" }, "win32"),
      "C:\\Users\\u\\AppData\\Local\\nerdline",
    );
    assert.equal(defaultCacheDir({ HOME: "/home/u" }, "linux"), "/home/u/.cache/nerdline");
  });

  it(
    "reads fresh cache, invalidates on mtime or TTL, and supports stale fallback",
    withCleanup((tmp) => {
      const cacheDir = path.join(tmp, "cache");
      const key = gitCacheKey("/repo/.git", "/repo");
      assert.match(key, /^git-[0-9a-f]{16}\.json$/);

      const now = 100_000;
      writeGitCache(cacheDir, key, {
        savedAt: now,
        headMtimeMs: 100,
        indexMtimeMs: 200,
        includeDiff: true,
        info: {
          repo: true,
          branch: "main",
          oid7: "abcdef0",
          ahead: 1,
          behind: 0,
          insertions: 12,
          deletions: 3,
          dirty: true,
        },
      });

      assert.ok(readGitCache(cacheDir, key, 100, 200, 2_000, now + 1_500));
      assert.equal(readGitCache(cacheDir, key, 101, 200, 2_000, now + 100), null);
      assert.equal(readGitCache(cacheDir, key, 100, 201, 2_000, now + 100), null);
      assert.equal(readGitCache(cacheDir, key, 100, 200, 2_000, now + 2_001), null);

      assert.ok(readStaleGitCache(cacheDir, key, 30_000, now + 25_000));
      assert.equal(readStaleGitCache(cacheDir, key, 30_000, now + 30_001), null);

      // No leftover .lock or .tmp files.
      assert.deepEqual(readdirSync(cacheDir), [key]);
    }),
  );

  it(
    "skips write on fresh lock contention and steals stale locks",
    withCleanup((tmp) => {
      const cacheDir = path.join(tmp, "cache");
      mkdirSync(cacheDir, { recursive: true });
      const key = gitCacheKey("/r/.git", "/r");
      const lockPath = path.join(cacheDir, `${key}.lock`);

      writeFileSync(lockPath, "");
      writeGitCache(cacheDir, key, {
        savedAt: Date.now(),
        headMtimeMs: 1,
        indexMtimeMs: 2,
        includeDiff: true,
        info: { repo: true, branch: "blocked", oid7: null, ahead: 0, behind: 0, insertions: 0, deletions: 0 },
      });
      assert.equal(existsSync(path.join(cacheDir, key)), false);

      // Age lock beyond 2000ms so writeGitCache steals it.
      const oldTime = new Date(Date.now() - 5_000);
      utimesSync(lockPath, oldTime, oldTime);
      writeGitCache(cacheDir, key, {
        savedAt: Date.now(),
        headMtimeMs: 1,
        indexMtimeMs: 2,
        includeDiff: true,
        info: { repo: true, branch: "stolen", oid7: null, ahead: 0, behind: 0, insertions: 0, deletions: 0 },
      });
      const entry = readGitCache(cacheDir, key, 1, 2, 5_000);
      assert.equal(entry?.info.branch, "stolen");
      assert.equal(existsSync(lockPath), false);
    }),
  );

  it(
    "swallows FS errors when cache dir is unwritable",
    withCleanup((tmp) => {
      const blocker = path.join(tmp, "file-not-dir");
      writeFileSync(blocker, "x");
      assert.doesNotThrow(() => {
        writeGitCache(blocker, "git-0000000000000000.json", {
          savedAt: Date.now(),
          headMtimeMs: 1,
          indexMtimeMs: 1,
          includeDiff: true,
          info: { repo: true, branch: "main", oid7: null, ahead: 0, behind: 0, insertions: 0, deletions: 0 },
        });
      });
    }),
  );
});

describe("resolveGitExecutable", () => {
  it(
    "skips cwd, relative, and \\\\? PATH entries on win32 and finds git.exe in absolute dir",
    withCleanup((tmp) => {
      const absBin = path.join(tmp, "git-bin");
      mkdirSync(absBin, { recursive: true });
      const fakeGitExe = path.join(absBin, "git.exe");
      writeFileSync(fakeGitExe, "");

      const resolved = resolveGitExecutable(
        { Path: `.;relative;\\\\?\\C:\\bad;${absBin}` },
        "win32",
      );
      assert.equal(resolved, fakeGitExe);

      const missing = resolveGitExecutable({ PATH: ".;./bin;relative" }, "win32");
      assert.equal(missing, null);
    }),
  );

  it("resolves git from PATH on unix and falls back to bare 'git'", () => {
    const resolved = resolveGitExecutable(process.env, "darwin");
    assert.ok(resolved);
    const fallback = resolveGitExecutable({ PATH: "" }, "linux");
    assert.equal(fallback, "git");
  });
});

describe("readGitInfo, findGitDir, and readGitHeadFallback", () => {
  it(
    "returns repo: false outside any git repository",
    withCleanup(async (tmp) => {
      const cacheDir = path.join(tmp, "cache");
      const info = await readGitInfo({ cwd: tmp, cacheDir });
      assert.deepEqual(info, {
        repo: false,
        branch: null,
        oid7: null,
        ahead: 0,
        behind: 0,
        insertions: 0,
        deletions: 0,
      });
      assert.equal(findGitDir(tmp, { PATH: process.env.PATH }), null);
    }),
  );

  it(
    "handles initial commit with staged changes",
    withCleanup(async (tmp) => {
      const repo = path.join(tmp, "repo");
      const cacheDir = path.join(tmp, "cache");
      mkdirSync(repo, { recursive: true });
      git(repo, "init", "-b", "main");
      writeFileSync(path.join(repo, "a.txt"), "one\ntwo\nthree\n");
      git(repo, "add", "a.txt");

      const info = await readGitInfo({ cwd: repo, cacheDir });
      assert.equal(info.repo, true);
      assert.equal(info.branch, "main");
      assert.equal(info.oid7, null);
      assert.equal(info.dirty, true);
      assert.equal(info.insertions, 3);
      assert.equal(info.deletions, 0);
    }),
  );

  it(
    "reads clean repo, dirty working tree (+N -M), detached HEAD, and worktree",
    withCleanup(async (tmp) => {
      const repo = path.join(tmp, "repo");
      const wt = path.join(tmp, "worktree");
      const cacheDir = path.join(tmp, "cache");
      mkdirSync(repo, { recursive: true });
      git(repo, "init", "-b", "main");
      writeFileSync(path.join(repo, "app.txt"), "alpha\nbeta\ngamma\n");
      git(repo, "add", "app.txt");
      git(repo, "commit", "-m", "init");

      const clean = await readGitInfo({ cwd: repo, cacheDir, ttlMs: 0 });
      assert.equal(clean.repo, true);
      assert.equal(clean.branch, "main");
      assert.match(clean.oid7 ?? "", /^[0-9a-f]{7}$/);
      assert.equal(clean.dirty, false);
      assert.equal(clean.insertions, 0);
      assert.equal(clean.deletions, 0);

      // Modify tracked file (1 deletion, 2 insertions) + stage a new file (1 insertion).
      writeFileSync(path.join(repo, "app.txt"), "alpha\nBETA\ndelta\ngamma\n");
      writeFileSync(path.join(repo, "new.txt"), "extra\n");
      git(repo, "add", "new.txt");

      const dirty = await readGitInfo({ cwd: repo, cacheDir, ttlMs: 0 });
      assert.equal(dirty.dirty, true);
      assert.equal(dirty.insertions, 3);
      assert.equal(dirty.deletions, 1);

      // Test linked worktree.
      git(repo, "worktree", "add", "-b", "feat/wt", wt);
      const wtLoc = findGitDir(wt, { PATH: process.env.PATH });
      assert.ok(wtLoc);
      assert.notEqual(wtLoc.gitDir, wtLoc.commonDir);

      const wtInfo = await readGitInfo({ cwd: wt, cacheDir, ttlMs: 0 });
      assert.equal(wtInfo.repo, true);
      assert.equal(wtInfo.branch, "feat/wt");
      assert.equal(wtInfo.dirty, false);
      assert.deepEqual(readGitHeadFallback(wtLoc.gitDir), { branch: "feat/wt", oid7: null });

      // Test detached HEAD.
      const fullSha = git(repo, "rev-parse", "HEAD");
      git(repo, "checkout", "--detach", fullSha);
      const detached = await readGitInfo({ cwd: repo, cacheDir, ttlMs: 0 });
      assert.equal(detached.branch, null);
      assert.equal(detached.oid7, fullSha.slice(0, 7));

      const mainLoc = findGitDir(repo, { PATH: process.env.PATH });
      assert.ok(mainLoc);
      assert.deepEqual(readGitHeadFallback(mainLoc.gitDir), {
        branch: null,
        oid7: fullSha.slice(0, 7),
      });
    }),
  );

  it(
    "serves fresh cache hit without re-running git",
    withCleanup(async (tmp) => {
      const repo = path.join(tmp, "repo");
      const cacheDir = path.join(tmp, "cache");
      mkdirSync(repo, { recursive: true });
      git(repo, "init", "-b", "main");
      writeFileSync(path.join(repo, "a.txt"), "hello\n");
      git(repo, "add", "a.txt");
      git(repo, "commit", "-m", "init");

      const loc = findGitDir(repo, { PATH: process.env.PATH });
      assert.ok(loc);
      const key = gitCacheKey(loc.gitDir, repo);
      const headMtimeMs = statSync(path.join(loc.gitDir, "HEAD")).mtimeMs;
      const indexMtimeMs = statSync(path.join(loc.gitDir, "index")).mtimeMs;

      writeGitCache(cacheDir, key, {
        savedAt: Date.now(),
        headMtimeMs,
        indexMtimeMs,
        includeDiff: true,
        info: {
          repo: true,
          branch: "from-cache",
          oid7: "1234567",
          ahead: 2,
          behind: 1,
          insertions: 99,
          deletions: 7,
          dirty: true,
        },
      });

      // Empty PATH ensures any spawn attempt would fail; cache hit must succeed.
      const cached = await readGitInfo({
        cwd: repo,
        cacheDir,
        ttlMs: 5_000,
        env: { PATH: "/nonexistent-dir-for-cache-test" },
      });
      assert.equal(cached.branch, "from-cache");
      assert.equal(cached.insertions, 99);
      assert.equal(cached.deletions, 7);
    }),
  );

  it(
    "degrades to HEAD fallback + stale cached diff on git timeout",
    withCleanup(async (tmp) => {
      const repo = path.join(tmp, "repo");
      const cacheDir = path.join(tmp, "cache");
      const fakeBin = path.join(tmp, "fake-bin");
      mkdirSync(repo, { recursive: true });
      mkdirSync(fakeBin, { recursive: true });
      git(repo, "init", "-b", "timeout-branch");
      writeFileSync(path.join(repo, "a.txt"), "hi\n");
      git(repo, "add", "a.txt");
      git(repo, "commit", "-m", "init");

      const loc = findGitDir(repo, { PATH: process.env.PATH });
      assert.ok(loc);
      const key = gitCacheKey(loc.gitDir, repo);
      writeGitCache(cacheDir, key, {
        savedAt: Date.now(),
        headMtimeMs: -999, // force cache miss so git runs
        indexMtimeMs: -999,
        includeDiff: true,
        info: {
          repo: true,
          branch: "old",
          oid7: "0000000",
          ahead: 0,
          behind: 0,
          insertions: 17,
          deletions: 4,
          dirty: true,
        },
      });

      if (process.platform !== "win32") {
        const fakeGit = path.join(fakeBin, "git");
        writeFileSync(fakeGit, "#!/bin/sh\nsleep 5\n");
        chmodSync(fakeGit, 0o755);

        const start = Date.now();
        const info = await readGitInfo({
          cwd: repo,
          cacheDir,
          timeoutMs: 80,
          env: { PATH: fakeBin },
        });
        const elapsed = Date.now() - start;

        assert.ok(elapsed < 1_000, `Expected fast timeout fallback, took ${elapsed}ms`);
        assert.equal(info.repo, true);
        assert.equal(info.branch, "timeout-branch");
        assert.equal(info.insertions, 17);
        assert.equal(info.deletions, 4);
      }
    }),
  );

  it("readGitHeadFallback returns null fields for missing git dir", () => {
    assert.deepEqual(readGitHeadFallback("/nonexistent-nerdline-git-dir"), {
      branch: null,
      oid7: null,
    });
  });
});

describe("resolveTerminalWidth", () => {
  it("respects precedence hostWidth > NERDLINE_WIDTH > COLUMNS > null", () => {
    assert.equal(
      resolveTerminalWidth({ hostWidth: 100, env: { NERDLINE_WIDTH: "80", COLUMNS: "60" } }),
      100,
    );
    assert.equal(
      resolveTerminalWidth({ hostWidth: null, env: { NERDLINE_WIDTH: "80", COLUMNS: "60" } }),
      80,
    );
    assert.equal(resolveTerminalWidth({ env: { COLUMNS: "60" } }), 60);
    assert.equal(resolveTerminalWidth({ hostWidth: 0, env: { NERDLINE_WIDTH: "-5", COLUMNS: "abc" } }), null);
    assert.equal(resolveTerminalWidth({ hostWidth: Number.NaN, env: { NERDLINE_WIDTH: "0" } }), null);
    assert.equal(resolveTerminalWidth({ hostWidth: 120.9, env: {} }), 120);
    assert.equal(resolveTerminalWidth({ env: {} }), process.stdout.columns ?? null);
  });
});
