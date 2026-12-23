import type {
  AdapterParseOptions,
  AdapterResult,
  ContextInfo,
  QuotaWindow,
  Snapshot,
} from "../core/pure/types.ts";

const CYCLE_MODE_RE = /^[a-z][a-z0-9-]{0,23}$/;
const EFFORT_SUFFIX_RE = / \((minimal|low|medium|high|xhigh|max)\)$/i;
const SENTINEL_RESET_RE =
  /^(1970|0001)-01-01T00:00:00(\.0+)?([Zz]|[+-]00:00)$/;
const RFC3339_RE =
  /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|([+-])([01]\d|2[0-3]):([0-5]\d))$/;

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

function clampPercent(n: number): number {
  const r = Math.round(n);
  if (r <= 0) return 0;
  if (r >= 100) return 100;
  return r;
}

function sanitizeCycleMode(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const clean = stripCr(v);
  return CYCLE_MODE_RE.test(clean) ? clean : undefined;
}

function parseCompactOverride(
  raw: string | undefined,
  nominal: number,
): number | null {
  if (!raw) return null;
  const s = stripCr(raw);
  let val: number;
  if (/^[0-9]+$/.test(s)) {
    val = Number(s);
  } else if (/^[0-9]+(\.[0-9]+)?[kKmM]$/.test(s)) {
    const unit = s.slice(-1).toLowerCase();
    val = Number(s.slice(0, -1)) * (unit === "k" ? 1000 : 1_000_000);
  } else if (nominal > 0 && /^[0-9]+%$/.test(s)) {
    const pct = Number(s.slice(0, -1));
    if (pct < 1 || pct > 100) return null;
    val = (nominal * pct) / 100;
  } else {
    return null;
  }
  if (!Number.isFinite(val) || val < 1) return null;
  return Math.round(val);
}

function inferCompactionLimit(
  nominal: number,
  total: number,
  pct: number | null,
): number | null {
  if (!(nominal > 0 && total > 0 && pct !== null && pct > 0)) return null;
  const nominalPct = (total * 100) / nominal;
  let tol: number;
  if (pct === Math.floor(pct)) {
    tol = 0.500001;
  } else if (Math.abs(pct * 10 - Math.round(pct * 10)) < 1e-6) {
    tol = 0.050001;
  } else if (Math.abs(pct * 100 - Math.round(pct * 100)) < 1e-6) {
    tol = 0.005001;
  } else {
    tol = 0.0001;
  }
  if (Math.abs(pct - nominalPct) <= tol) return null;
  const inferred = Math.round((total * 100) / pct);
  return inferred >= 1 && inferred < nominal ? inferred : null;
}

function parseContext(
  cwRaw: unknown,
  compactOverrideEnv: string | undefined,
): ContextInfo {
  if (!isObj(cwRaw)) {
    return {
      usedTokens: null,
      effectiveLimit: null,
      nominalLimit: null,
      usedPercent: null,
    };
  }

  const nominal = toUint(cwRaw.context_window_size) ?? 0;
  const reportedPct = finiteNum(cwRaw.used_percentage);
  const total = toUint(cwRaw.total_input_tokens) ?? 0;

  let current: number | null = null;
  if (isObj(cwRaw.current_usage)) {
    const cu = cwRaw.current_usage;
    const nums = [
      toUint(cu.input_tokens),
      toUint(cu.cache_creation_input_tokens),
      toUint(cu.cache_read_input_tokens),
    ].filter((x): x is number => x !== null);
    if (nums.length > 0) {
      current = nums.reduce((acc, n) => acc + n, 0);
    }
  }

  // Startup guard: hide uninitialized context window.
  if (
    nominal === 0 &&
    reportedPct === 0 &&
    (total > 0 || (current !== null && current > 0) || cwRaw.remaining_percentage === 0)
  ) {
    return {
      usedTokens: null,
      effectiveLimit: null,
      nominalLimit: null,
      usedPercent: null,
    };
  }

  const maxCtx = toUint(cwRaw.max_context_tokens);
  const autoCompact = toUint(cwRaw.auto_compact_limit);
  const payloadLimit =
    maxCtx !== null && maxCtx > 0
      ? maxCtx
      : autoCompact !== null && autoCompact > 0
        ? autoCompact
        : null;

  const limit =
    payloadLimit ??
    parseCompactOverride(compactOverrideEnv, nominal) ??
    inferCompactionLimit(nominal, total, reportedPct) ??
    nominal;

  const effectiveLimit = nominal > 0 ? Math.min(nominal, limit) : limit;
  const count = total > 0 ? total : current;

  let usedPercent: number | null = null;
  let usedTokens: number | null = null;

  if (effectiveLimit === nominal && reportedPct !== null) {
    usedPercent = clampPercent(reportedPct);
    usedTokens = Math.round((effectiveLimit * usedPercent) / 100);
  } else if (effectiveLimit > 0) {
    let used: number | null;
    if (count !== null && count > 0) {
      used = count;
    } else if (nominal > 0 && reportedPct !== null) {
      used = Math.max(0, Math.round(nominal * (reportedPct / 100)));
    } else {
      used = count;
    }
    if (used !== null) {
      usedPercent = clampPercent((used * 100) / effectiveLimit);
      usedTokens = used;
    }
  }

  return {
    usedTokens,
    effectiveLimit: effectiveLimit > 0 ? effectiveLimit : null,
    nominalLimit: nominal > 0 ? nominal : null,
    usedPercent,
  };
}

function parseRfc3339Sec(value: unknown): number | null {
  if (typeof value !== "string" || SENTINEL_RESET_RE.test(value)) {
    return null;
  }
  const m = RFC3339_RE.exec(value);
  if (!m) return null;

  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);

  const ms = Date.UTC(year, month - 1, day, hour, minute, second);
  const d = new Date(ms);
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() + 1 !== month ||
    d.getUTCDate() !== day ||
    d.getUTCHours() !== hour ||
    d.getUTCMinutes() !== minute ||
    d.getUTCSeconds() !== second
  ) {
    return null;
  }

  let epoch = Math.floor(ms / 1000);
  const sign = m[7];
  const offH = m[8];
  const offM = m[9];
  if (sign !== undefined && offH !== undefined && offM !== undefined) {
    const offsetSec =
      (Number(offH) * 3600 + Number(offM) * 60) * (sign === "-" ? -1 : 1);
    epoch -= offsetSec;
  }

  return Number.isFinite(epoch) && epoch > 0 ? epoch : null;
}

function parseQuotaBucket(
  kind: "5h" | "7d",
  bucket: unknown,
  nowSec: number,
): QuotaWindow | null {
  if (!isObj(bucket)) return null;
  if (bucket.disabled === true) return null;

  const remaining = finiteNum(bucket.remaining_fraction);
  if (remaining === null) return null;

  const resetSec = parseRfc3339Sec(bucket.reset_time);
  if (resetSec !== null && resetSec <= nowSec) return null;

  const usedPercent = clampPercent((1 - remaining) * 100);
  let resetInSec: number | null = null;

  if (remaining < 1) {
    if (resetSec !== null) {
      const diff = Math.floor(resetSec - nowSec);
      resetInSec = diff > 0 ? diff : null;
    } else {
      const rel = finiteNum(bucket.reset_in_seconds);
      if (rel !== null && rel > 0) {
        resetInSec = Math.floor(rel);
      }
    }
  }

  return { kind, usedPercent, resetInSec };
}

function routeQuotas(
  quotaRaw: unknown,
  modelId: string,
  displayName: string,
  nowSec: number,
): QuotaWindow[] {
  if (!isObj(quotaRaw)) return [];

  const modelText = `${modelId} ${displayName}`.toLowerCase();
  let raw5: unknown = null;
  let raw7: unknown = null;

  if (/orchestrator\s*\(/.test(modelText)) {
    raw5 = quotaRaw["gemini-5h"];
    raw7 = quotaRaw["gemini-weekly"];
  } else if (/claude|sonnet|opus|haiku|gpt|openai|o[134]-|oss/.test(modelText)) {
    raw5 = quotaRaw["3p-5h"];
    raw7 = quotaRaw["3p-weekly"];
  } else if (
    modelText.includes("argon") &&
    !modelText.includes("orchestrator")
  ) {
    if (isObj(quotaRaw["gemini-argon-wtu-weekly"])) {
      raw5 = null;
      raw7 = quotaRaw["gemini-argon-wtu-weekly"];
    } else {
      raw5 = quotaRaw["gemini-5h"];
      raw7 = quotaRaw["gemini-weekly"];
    }
  } else if (modelText.includes("gemini")) {
    raw5 = quotaRaw["gemini-5h"];
    raw7 = quotaRaw["gemini-weekly"];
  }

  const out: QuotaWindow[] = [];
  const q5 = parseQuotaBucket("5h", raw5, nowSec);
  const q7 = parseQuotaBucket("7d", raw7, nowSec);
  if (q5) out.push(q5);
  if (q7) out.push(q7);
  return out;
}

export function parseAgyPayload(
  data: Record<string, unknown>,
  options?: AdapterParseOptions,
): AdapterResult {
  const env = options?.env ?? process.env;
  const nowOverride = toUint(env.AGY_STATUSLINE_NOW);
  const nowSec =
    nowOverride !== null && nowOverride > 0
      ? nowOverride
      : Math.floor((options?.nowMs ?? Date.now()) / 1000);
  const nowMs =
    nowOverride !== null && nowOverride > 0
      ? nowOverride * 1000
      : (options?.nowMs ?? Date.now());

  const modelObj = isObj(data.model) ? data.model : undefined;
  const effortObj = isObj(data.effort) ? data.effort : undefined;

  const rawModelId =
    typeof modelObj?.id === "string" ? stripCr(modelObj.id) : "";
  const rawDisplayName =
    typeof modelObj?.display_name === "string"
      ? stripCr(modelObj.display_name)
      : "";
  const displayName = rawDisplayName.replace(EFFORT_SUFFIX_RE, "");

  const rawEffort = modelObj?.effort ?? effortObj?.level;
  const effort =
    typeof rawEffort === "string"
      ? stripCr(rawEffort).toLowerCase() || undefined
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
    env.AGY_CLI_AUTO_COMPACT_OVERRIDE,
  );
  const quotas = routeQuotas(data.quota, rawModelId, rawDisplayName, nowSec);

  const snapshot: Snapshot = {
    harness: "agy",
    nowMs,
    terminalWidth,
    model: {
      id: rawModelId || undefined,
      displayName: displayName || undefined,
      effort,
    },
    mode: sanitizeCycleMode(data.cycle_mode),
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
    durationMs: null,
    statuses: new Map<string, string>(),
  };

  return {
    harness: "agy",
    snapshot,
    fallbackLine: null,
  };
}
