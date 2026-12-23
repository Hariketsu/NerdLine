import type {
  AdapterParseOptions,
  AdapterResult,
  ContextInfo,
  QuotaWindow,
  Snapshot,
} from "../core/pure/types.ts";

const DEFAULT_CONTEXT_LIMIT = 200_000;

function stripCr(s: string): string {
  return s.replace(/\r/g, "");
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function finiteNum(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function toUint(v: unknown): number | null {
  let n: number;
  if (typeof v === "string") {
    if (!/^[0-9]+$/.test(v)) return null;
    n = Number(v);
  } else if (typeof v === "number") {
    n = v;
  } else {
    return null;
  }
  if (!Number.isFinite(n) || n < 0 || Math.floor(n) !== n) return null;
  return n;
}

function resolveModelDisplay(
  rawId: string,
  rawName: string,
  env: NodeJS.ProcessEnv,
): string {
  let modelName = rawName || "?";

  if (rawId.includes("fable") && env.ANTHROPIC_DEFAULT_FABLE_MODEL_NAME) {
    modelName = stripCr(env.ANTHROPIC_DEFAULT_FABLE_MODEL_NAME);
  } else if (rawId.includes("opus") && env.ANTHROPIC_DEFAULT_OPUS_MODEL_NAME) {
    modelName = stripCr(env.ANTHROPIC_DEFAULT_OPUS_MODEL_NAME);
  } else if (
    rawId.includes("sonnet") &&
    env.ANTHROPIC_DEFAULT_SONNET_MODEL_NAME
  ) {
    modelName = stripCr(env.ANTHROPIC_DEFAULT_SONNET_MODEL_NAME);
  } else if (
    rawId.includes("haiku") &&
    env.ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME
  ) {
    modelName = stripCr(env.ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME);
  }

  const useEmoji = env.USE_EMOJI_MODEL === "1";
  const key = `${rawId}|${modelName}`;

  if (key.includes("v4-pro") || key.includes("v4_pro")) {
    return useEmoji ? "🐋 v4 pro" : "DS v4 pro";
  }
  if (key.includes("v4-flash") || key.includes("v4_flash")) {
    return useEmoji ? "🐋 v4 flash" : "DS v4 flash";
  }
  if (
    key.includes("grok-4.5") ||
    key.includes("grok_4.5") ||
    key.includes("grok-4-5")
  ) {
    return useEmoji ? "𝕏 4.5" : "Grok 4.5";
  }

  if (modelName && modelName !== "?" && modelName !== "null") {
    return modelName;
  }
  if (rawId && rawId !== "null") {
    return rawId;
  }
  return "?";
}

function parseContext(
  cwRaw: unknown,
  envMaxContext: string | undefined,
): ContextInfo {
  const cw = isObj(cwRaw) ? cwRaw : undefined;
  const ctxSize = toUint(cw?.context_window_size);
  const envLimit = toUint(envMaxContext);

  const effectiveLimit =
    ctxSize !== null && ctxSize > 0
      ? ctxSize
      : envLimit !== null && envLimit > 0
        ? envLimit
        : DEFAULT_CONTEXT_LIMIT;

  let usedTokens: number | null = null;
  const cu = isObj(cw?.current_usage) ? cw.current_usage : undefined;
  const inputTokens = toUint(cu?.input_tokens);
  if (inputTokens !== null) {
    const cacheCreate = toUint(cu?.cache_creation_input_tokens) ?? 0;
    const cacheRead = toUint(cu?.cache_read_input_tokens) ?? 0;
    usedTokens = inputTokens + cacheCreate + cacheRead;
  }

  const reportedPct = finiteNum(cw?.used_percentage);
  let usedPercent: number | null = null;

  if (usedTokens !== null && effectiveLimit > 0) {
    usedPercent = Math.round((usedTokens * 100) / effectiveLimit);
  } else if (reportedPct !== null) {
    usedPercent = Math.max(0, Math.floor(reportedPct + 0.5));
    if (effectiveLimit > 0) {
      usedTokens = Math.round((effectiveLimit * usedPercent) / 100);
    }
  }

  return {
    usedTokens,
    effectiveLimit,
    nominalLimit: effectiveLimit,
    usedPercent,
  };
}

function parseRateLimit(
  kind: "5h" | "7d",
  windowRaw: unknown,
  nowSec: number,
): QuotaWindow | null {
  if (!isObj(windowRaw)) return null;

  const resetsAt = finiteNum(windowRaw.resets_at);
  if (resetsAt !== null && resetsAt <= nowSec) return null;

  const rawPct = finiteNum(windowRaw.used_percentage);
  if (rawPct === null) return null;

  const usedPercent = Math.max(0, Math.floor(rawPct + 0.5));
  const resetInSec =
    resetsAt !== null && resetsAt > nowSec
      ? Math.floor(resetsAt - nowSec)
      : null;

  return { kind, usedPercent, resetInSec };
}

export function parseClaudeCodePayload(
  data: Record<string, unknown>,
  options?: AdapterParseOptions,
): AdapterResult {
  const env = options?.env ?? process.env;
  const nowMs = options?.nowMs ?? Date.now();
  const nowSec = Math.floor(nowMs / 1000);

  const modelObj = isObj(data.model) ? data.model : undefined;
  const rawId = typeof modelObj?.id === "string" ? stripCr(modelObj.id) : "";
  const rawName =
    typeof modelObj?.display_name === "string"
      ? stripCr(modelObj.display_name)
      : "";
  const displayName = resolveModelDisplay(rawId, rawName, env);

  const effortObj = isObj(data.effort) ? data.effort : undefined;
  const effort =
    typeof effortObj?.level === "string"
      ? stripCr(effortObj.level) || undefined
      : undefined;

  const workspaceObj = isObj(data.workspace) ? data.workspace : undefined;
  const rawCwd =
    typeof workspaceObj?.current_dir === "string" &&
    workspaceObj.current_dir.length > 0
      ? workspaceObj.current_dir
      : typeof data.cwd === "string"
        ? data.cwd
        : "";
  const cwd = stripCr(rawCwd) || undefined;

  const tw = finiteNum(data.terminal_width);
  const terminalWidth = tw !== null && tw > 0 ? Math.floor(tw) : null;

  const context = parseContext(
    data.context_window,
    env.CLAUDE_CODE_MAX_CONTEXT_TOKENS,
  );

  const quotas: QuotaWindow[] = [];
  if (isObj(data.rate_limits)) {
    const q5 = parseRateLimit("5h", data.rate_limits.five_hour, nowSec);
    const q7 = parseRateLimit("7d", data.rate_limits.seven_day, nowSec);
    if (q5) quotas.push(q5);
    if (q7) quotas.push(q7);
  }

  const costObj = isObj(data.cost) ? data.cost : undefined;
  const durationMs = toUint(costObj?.total_duration_ms);

  const snapshot: Snapshot = {
    harness: "claude-code",
    nowMs,
    terminalWidth,
    model: {
      id: rawId || undefined,
      displayName,
      effort,
    },
    cwd,
    git: {
      repo: false,
      branch: null,
      oid7: null,
      ahead: 0,
      behind: 0,
      insertions: 0,
      deletions: 0,
    },
    context,
    quotas,
    cacheHitRate: null,
    tps: { value: null, estimated: false },
    durationMs,
    statuses: new Map<string, string>(),
  };

  return {
    harness: "claude-code",
    snapshot,
    fallbackLine: null,
  };
}
