import { readFileSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parsePayload } from "../adapters/detect.ts";
import {
  defaultCacheDir,
  loadConfigFile,
  readGitInfo,
  readStdinJson,
  resolveGitExecutable,
  resolveTerminalWidth,
} from "../core/node/index.ts";
import { applyClaudeCodeSetup } from "./apply.ts";
import {
  detectAppearance,
  detectColorDepth,
  paintRole,
  renderSnapshot,
} from "../core/pure/index.ts";
import type { Appearance, IconSet, Snapshot, StyleMode } from "../core/pure/types.ts";
import { parseCliArgs } from "./args.ts";

function getVersion(): string {
  try {
    const dir = dirname(fileURLToPath(import.meta.url));
    for (const candidate of [
      resolve(dir, "../package.json"),
      resolve(dir, "../../package.json"),
    ]) {
      try {
        const raw = JSON.parse(readFileSync(candidate, "utf8")) as {
          version?: unknown;
        };
        if (typeof raw.version === "string" && raw.version.length > 0) {
          return raw.version;
        }
      } catch {
        // try next location
      }
    }
  } catch {
    // ignore
  }
  return "0.1.0";
}

function printHelp(): void {
  process.stdout.write(
    [
      "nerdline - calm Gruvbox statusline for AI coding harnesses",
      "",
      "Usage:",
      "  nerdline [--harness agy|claude-code] [--style text|chips] [--icons nerd|emoji|none] [--appearance dark|light]",
      "  nerdline setup [agy|claude-code|pi] [--apply]",
      "  nerdline doctor",
      "  nerdline preview [--icons nerd|emoji|none]",
      "  nerdline --version | -v",
      "  nerdline --help | -h",
      "",
      "When invoked without a subcommand, nerdline reads harness JSON from stdin",
      "and writes a single rendered status line to stdout.",
      "",
    ].join("\n"),
  );
}

function printSetup(target?: "agy" | "claude-code" | "pi"): void {
  const isWin = process.platform === "win32";
  const targets: readonly ("agy" | "claude-code" | "pi")[] = target
    ? [target]
    : ["agy", "claude-code", "pi"];

  const blocks: string[] = [];

  for (const t of targets) {
    if (t === "agy") {
      if (isWin) {
        blocks.push(
          [
            "## Antigravity CLI (Windows)",
            "Recommended (quote-free slash command inside agy):",
            "  /statusline nerdline",
            "",
            "Or copy shims/nerdline.cmd next to nerdline.mjs on a quote-free PATH dir and run:",
            "  /statusline nerdline.cmd",
            "  (or set statusline.command in settings to nerdline.cmd without extra quotes)",
          ].join("\n"),
        );
      } else {
        blocks.push(
          [
            "## Antigravity CLI (macOS / Linux)",
            "Run inside agy:",
            "  /statusline nerdline",
            "",
            "Or specify the harness explicitly:",
            "  nerdline --harness agy",
          ].join("\n"),
        );
      }
    } else if (t === "claude-code") {
      if (isWin) {
        blocks.push(
          [
            "## Claude Code (Windows)",
            "Add to %USERPROFILE%\\.claude\\settings.json:",
            "  statusLine:",
            "    type: command",
            "    command: nerdline.cmd",
            "",
            "(Put nerdline.cmd and nerdline.mjs together in a directory on PATH; no quotes needed.)",
          ].join("\n"),
        );
      } else {
        blocks.push(
          [
            "## Claude Code (macOS / Linux)",
            "Add to ~/.claude/settings.json:",
            "  statusLine:",
            "    type: command",
            "    command: nerdline",
            "",
            "Or explicitly:",
            "  command: nerdline --harness claude-code",
          ].join("\n"),
        );
      }
    } else if (t === "pi") {
      blocks.push(
        [
          "## pi",
          "Install the pi extension directly:",
          "  pi install npm:@hariketsu/nerdline",
          "",
          "Then start a new session or run /reload.",
        ].join("\n"),
      );
    }
  }

  blocks.push("Note: nerdline setup is print-only unless --apply is passed (supported for claude-code).");
  process.stdout.write(blocks.join("\n\n") + "\n");
}

function runDoctor(): void {
  const isWin = process.platform === "win32";
  const env = process.env;
  const gitPath = resolveGitExecutable(env, process.platform);
  const appearance = detectAppearance(env);
  const colorDepth = detectColorDepth(env);
  const cacheDir = defaultCacheDir(env, process.platform);
  const entryPath = process.argv[1] ?? "(unknown)";

  const cfg = loadConfigFile({ env, platform: process.platform });

  const lines: string[] = [
    `nerdline:     ${getVersion()}`,
    `node:         ${process.version}`,
    `platform:     ${process.platform} ${process.arch}`,
    `entry:        ${entryPath}`,
    `git:          ${gitPath ?? "NOT FOUND"}`,
    `cache dir:    ${cacheDir}`,
    `config:       ${cfg.path} (${cfg.note})`,
    `COLORTERM:    ${env.COLORTERM ?? "(unset)"}`,
    `TERM:         ${env.TERM ?? "(unset)"}`,
    `NO_COLOR:     ${env.NO_COLOR ?? "(unset)"}`,
    `appearance:   ${appearance}`,
    `color depth:  ${colorDepth}`,
  ];

  if (isWin) {
    const pathEntries = (env.PATH ?? env.Path ?? "").split(";").filter(Boolean);
    const cwdHasSpaces = process.cwd().includes(" ");
    const entryHasSpaces = entryPath.includes(" ");
    const hasWinApps = pathEntries.some((p) =>
      p.toLowerCase().includes("\\windowsapps"),
    );
    const hasSys32 = pathEntries.some((p) =>
      p.toLowerCase().includes("\\system32"),
    );
    const quotedEntries = pathEntries.filter((p) => p.includes('"'));

    lines.push(
      `win PATH:     ${pathEntries.length} entries (System32=${hasSys32 ? "yes" : "no"}, WindowsApps=${hasWinApps ? "yes" : "no"})`,
      `spaces check: cwd=${cwdHasSpaces ? "has spaces" : "ok"}, entry=${entryHasSpaces ? "has spaces" : "ok"}`,
    );
    if (quotedEntries.length > 0) {
      lines.push(`PATH warning: ${quotedEntries.length} quoted PATH entry(ies) found`);
    }
    if (!gitPath) {
      lines.push("tip:          Install Git for Windows (winget install Git.Git)");
    }
  } else {
    if (process.cwd().includes(" ")) {
      lines.push("spaces check: cwd has spaces");
    }
  }

  process.stdout.write(lines.join("\n") + "\n");
}

function makeSampleAgySnapshot(): Snapshot {
  return {
    harness: "agy",
    nowMs: 1_795_708_800_000,
    terminalWidth: 120,
    model: {
      id: "Gemini 4 Neon",
      displayName: "Gemini 4 Neon",
      effort: "medium",
    },
    mode: "auto",
    cwd: "/workspace/nerdline",
    git: {
      repo: true,
      branch: "main",
      oid7: "a1b2c3d",
      ahead: 1,
      behind: 0,
      insertions: 42,
      deletions: 7,
      dirty: true,
    },
    context: {
      usedTokens: 148_000,
      effectiveLimit: 512_000,
      nominalLimit: 1_048_576,
      usedPercent: 29,
    },
    quotas: [
      { kind: "5h", usedPercent: 35, resetInSec: 13_165 },
      { kind: "7d", usedPercent: 72, resetInSec: 599_965 },
    ],
    cacheHitRate: null,
    tps: { value: null, estimated: false },
    durationMs: null,
    statuses: new Map<string, string>(),
  };
}

function makeSampleClaudeSnapshot(): Snapshot {
  return {
    harness: "claude-code",
    nowMs: 1_795_708_800_000,
    terminalWidth: 120,
    model: {
      id: "claude-sonnet-4-6",
      displayName: "Sonnet 4.6",
      effort: "high",
    },
    cwd: "/workspace/nerdline",
    git: {
      repo: true,
      branch: "feat/adapters-cli",
      oid7: "deadbee",
      ahead: 0,
      behind: 0,
      insertions: 12,
      deletions: 3,
      dirty: true,
    },
    context: {
      usedTokens: 164_000,
      effectiveLimit: 200_000,
      nominalLimit: 200_000,
      usedPercent: 82,
    },
    quotas: [
      { kind: "5h", usedPercent: 48, resetInSec: 2_520 },
      { kind: "7d", usedPercent: 91, resetInSec: 90_000 },
    ],
    cacheHitRate: null,
    tps: { value: null, estimated: false },
    durationMs: 4_320_000,
    statuses: new Map<string, string>(),
  };
}

function runPreview(icons?: IconSet): void {
  const colorDepth = detectColorDepth(process.env);
  const agy = makeSampleAgySnapshot();
  const claude = makeSampleClaudeSnapshot();
  const buildOpts = icons ? { icons } : undefined;

  const cases: readonly {
    label: string;
    snapshot: Snapshot;
    appearance: Appearance;
    style: StyleMode;
    width: number;
  }[] = [
    { label: "agy dark (120 cols)", snapshot: agy, appearance: "dark", style: "text", width: 120 },
    { label: "agy light (120 cols)", snapshot: agy, appearance: "light", style: "text", width: 120 },
    { label: "agy narrow (70 cols)", snapshot: agy, appearance: "dark", style: "text", width: 70 },
    { label: "agy chips (120 cols)", snapshot: agy, appearance: "dark", style: "chips", width: 120 },
    { label: "claude-code dark (120 cols)", snapshot: claude, appearance: "dark", style: "text", width: 120 },
    { label: "claude-code light (120 cols)", snapshot: claude, appearance: "light", style: "text", width: 120 },
    { label: "claude-code narrow (70 cols)", snapshot: claude, appearance: "dark", style: "text", width: 70 },
    { label: "claude-code chips (120 cols)", snapshot: claude, appearance: "dark", style: "chips", width: 120 },
  ];

  const lines: string[] = [];
  for (const c of cases) {
    lines.push(paintRole(`[${c.label}]`, "dim", c.appearance, colorDepth));
    lines.push(
      renderSnapshot(c.snapshot, buildOpts, {
        width: c.width,
        style: c.style,
        appearance: c.appearance,
        colorDepth,
        cliLineGuard: false,
      }),
    );
    lines.push("");
  }

  lines.push(
    paintRole("[glyph check]", "dim", "dark", colorDepth),
    `brain=\u{F09D1}  git=\u{F418}  gauge=\u{F0873}\u{F0875}\u{F029A}\u{F0874}  clock=\u{F0150}  cal=\u{F00ED}  timer=\u{F051B}`,
  );

  process.stdout.write(lines.join("\n") + "\n");
}

async function runRender(options: {
  harness?: "agy" | "claude-code";
  style?: StyleMode;
  icons?: IconSet;
  appearance?: Appearance;
}): Promise<number> {
  const appearance = options.appearance ?? detectAppearance(process.env);
  const colorDepth = detectColorDepth(process.env);

  const input = await readStdinJson();
  if (input.kind === "empty") {
    process.stdout.write(paintRole("no data", "dim", appearance, colorDepth) + "\n");
    return 0;
  }
  if (input.kind === "invalid") {
    return 0;
  }

  const parsed = parsePayload(input.data, {
    harness: options.harness,
    env: process.env,
  });

  const cfgResult = loadConfigFile({
    env: process.env,
    platform: process.platform,
    harness: parsed.harness,
  });
  const cfg = cfgResult.config;

  const effectiveAppearance: Appearance =
    options.appearance ??
    (cfg.appearance === "dark" || cfg.appearance === "light" ? cfg.appearance : appearance);
  const effectiveStyle: StyleMode = options.style ?? cfg.style;
  const effectiveIcons: IconSet = options.icons ?? cfg.icons;

  const width = resolveTerminalWidth({
    hostWidth: parsed.snapshot.terminalWidth,
    env: process.env,
    platform: process.platform,
  });

  const snapshot = parsed.snapshot.cwd
    ? {
        ...parsed.snapshot,
        git: await readGitInfo({
          cwd: parsed.snapshot.cwd,
          includeDiff: true,
          ttlMs: cfg.gitTtlMs,
          env: process.env,
        }),
      }
    : parsed.snapshot;

  let line = renderSnapshot(
    snapshot,
    {
      icons: effectiveIcons,
      contextBar: cfg.contextBar,
      modelNames: cfg.modelNames,
      segments: cfg.segments,
    },
    {
      width,
      separator: cfg.separator,
      style: effectiveStyle,
      appearance: effectiveAppearance,
      colorDepth,
      cliLineGuard: true,
    },
  );
  if (cfgResult.note === "invalid") {
    const notice = paintRole("! config", "warning", effectiveAppearance, colorDepth);
    line = line ? `${line} ${notice}` : notice;
  }
  process.stdout.write(line + "\n");
  return 0;
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const args = parseCliArgs(argv);
  if (args.error) {
    process.stderr.write(`nerdline: ${args.error}\n`);
    return 1;
  }

  switch (args.command) {
    case "help":
      printHelp();
      return 0;
    case "version":
      process.stdout.write(`nerdline ${getVersion()}\n`);
      return 0;
    case "setup":
      if (args.apply) {
        if (args.setupTarget !== "claude-code") {
          process.stderr.write("nerdline: --apply is currently supported only for 'setup claude-code'\n");
          return 1;
        }
        const res = applyClaudeCodeSetup({ env: process.env });
        if (!res.changed) {
          process.stdout.write(`Already configured: ${res.settingsPath}\n`);
        } else {
          process.stdout.write(`Updated ${res.settingsPath}\n`);
          if (res.backupPath) {
            process.stdout.write(`Backup saved to ${res.backupPath}\n`);
          }
        }
        return 0;
      }
      printSetup(args.setupTarget);
      return 0;
    case "doctor":
      runDoctor();
      return 0;
    case "preview":
      runPreview(args.icons);
      return 0;
    case "render":
      return runRender({
        harness: args.harness,
        style: args.style,
        icons: args.icons,
        appearance: args.appearance,
      });
  }
}

function isDirectEntry(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    const selfPath = fileURLToPath(import.meta.url);
    const resolvedEntry = resolve(entry);
    try {
      return realpathSync(selfPath) === realpathSync(resolvedEntry);
    } catch {
      return import.meta.url === pathToFileURL(resolvedEntry).href;
    }
  } catch {
    return false;
  }
}

if (isDirectEntry()) {
  main().then(
    (code) => {
      if (code !== 0) process.exitCode = code;
    },
    (err: unknown) => {
      process.stderr.write(`nerdline: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    },
  );
}
