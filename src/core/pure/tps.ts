/**
 * Live generation throughput.
 *
 * pi emits `message_start`, a stream of `message_update` events and one
 * `message_end` per assistant message. Only content-bearing delta events
 * (`text_delta`, `thinking_delta`, `toolcall_delta`) advance the generation
 * clock; lifecycle markers (`*_start`, `*_end`) are ignored.
 *
 * Short bursts (< 300ms) and turns whose billed reasoning happened silently on
 * the server before streaming began cannot isolate decode time from the delta
 * span alone, so they degrade explicitly to a turn-window estimate (`~`).
 *
 * Pure: zero Node imports.
 */

export { fmtTps } from "./format.ts";

export type DeltaKind = "text" | "thinking" | "toolcall";

export interface DeltaOptions {
  kind?: DeltaKind;
  /** Character length of the delta payload, used for live mid-stream estimates. */
  chars?: number;
}

export interface FinishOptions {
  /** Provider-reported reasoning tokens included in `outputTokens`, if any. */
  reasoningTokens?: number | null;
  /** End-to-end turn duration from the host message, in milliseconds. */
  durationMs?: number | null;
}

export interface TpsReading {
  tps: number | null;
  ttftMs: number | null;
  /**
   * `deltas` when the rate came from a measurable content-delta window,
   * `window` when no deltas arrived, the burst was too short to isolate decode
   * time, or silent server-side reasoning dominated the turn. Window figures
   * include pre-delta wait/thinking and are shown with a leading "~".
   */
  source: "deltas" | "window" | null;
  /** True when the rate is an estimate (live chars/4, delta-count fallback, or turn window). */
  estimated: boolean;
}

/** Shortest delta span trusted as an isolated decode-rate sample. */
const MIN_STREAM_WINDOW_MS = 300;
/** Minimum content deltas needed on finish() to trust the delta span. */
const MIN_STREAM_DELTAS = 2;
/** Slightly wider warm-up before showing live mid-stream updates. */
const MIN_LIVE_WINDOW_MS = 500;
const MIN_LIVE_DELTAS = 3;
/** Streamed raw thinking averages ~2-5 chars/token; below 1.5 indicates silent/summary reasoning. */
const MIN_THINKING_CHARS_PER_TOKEN = 1.5;
/** Above this share, unstreamed reasoning dominates the turn so the silent period enters the denominator. */
const SIGNIFICANT_REASONING_SHARE = 0.2;

/** Extract a content-bearing delta from pi's `message_update.assistantMessageEvent`. */
export function classifyStreamDelta(event: unknown): DeltaOptions | null {
  if (!event || typeof event !== "object") return null;
  const ev = event as { type?: unknown; delta?: unknown };
  const chars = typeof ev.delta === "string" ? ev.delta.length : 0;
  if (chars <= 0) return null;
  switch (ev.type) {
    case "text_delta":
      return { kind: "text", chars };
    case "thinking_delta":
      return { kind: "thinking", chars };
    case "toolcall_delta":
      return { kind: "toolcall", chars };
    default:
      return null;
  }
}

const EMPTY_READING: TpsReading = { tps: null, ttftMs: null, source: null, estimated: false };

export class TpsMeter {
  private startedAt: number | null = null;
  private firstDeltaAt: number | null = null;
  private lastDeltaAt: number | null = null;
  private deltas = 0;
  private chars = 0;
  private thinkingChars = 0;
  private lastCompleted: TpsReading = EMPTY_READING;
  private reading: TpsReading = EMPTY_READING;

  /** A new assistant message began. */
  start(now = Date.now()): void {
    this.startedAt = now;
    this.firstDeltaAt = null;
    this.lastDeltaAt = null;
    this.deltas = 0;
    this.chars = 0;
    this.thinkingChars = 0;
  }

  /** Abort the in-flight turn and restore the last completed reading. */
  cancel(): TpsReading {
    this.reading = this.lastCompleted;
    return this.reading;
  }

  /** A content-bearing stream delta arrived. Returns the current reading. */
  delta(now = Date.now(), options: DeltaOptions = {}): TpsReading {
    if (this.firstDeltaAt === null) this.firstDeltaAt = now;
    this.lastDeltaAt = now;
    this.deltas += 1;
    const chars =
      typeof options.chars === "number" && Number.isFinite(options.chars) && options.chars > 0
        ? options.chars
        : 0;
    this.chars += chars;
    if (options.kind === "thinking") this.thinkingChars += chars;

    const windowMs = this.lastDeltaAt - this.firstDeltaAt;
    const ttftMs = this.startedAt !== null ? this.firstDeltaAt - this.startedAt : null;
    if (this.deltas >= MIN_LIVE_DELTAS && windowMs >= MIN_LIVE_WINDOW_MS) {
      const estTokens = Math.max(this.deltas, this.chars / 4);
      this.reading = {
        tps: estTokens / (windowMs / 1000),
        ttftMs,
        source: "deltas",
        estimated: true,
      };
    } else {
      this.reading = { ...this.reading, ttftMs };
    }
    return this.reading;
  }

  /**
   * The message finished: prefer the provider's own output count.
   *
   * Generation ends at the last content delta, not when `message_end` fires —
   * the gap between them is stream teardown, not model time. Short bursts,
   * turns without deltas, and turns dominated by silent server-side reasoning
   * fall back to a turn-level window marked `window` (`~`).
   */
  finish(outputTokens: number | null, now = Date.now(), options: FinishOptions = {}): TpsReading {
    if (outputTokens === 0) return this.cancel();
    const hasProviderTokens =
      typeof outputTokens === "number" && Number.isFinite(outputTokens) && outputTokens > 0;
    const tokens = hasProviderTokens ? outputTokens : this.deltas;
    if (tokens <= 0) return this.cancel();

    const deltaWindowMs =
      this.firstDeltaAt !== null && this.lastDeltaAt !== null ? this.lastDeltaAt - this.firstDeltaAt : 0;
    const ttftMs =
      this.startedAt !== null && this.firstDeltaAt !== null
        ? this.firstDeltaAt - this.startedAt
        : this.lastCompleted.ttftMs;

    const rawReasoning =
      typeof options.reasoningTokens === "number" &&
      Number.isFinite(options.reasoningTokens) &&
      options.reasoningTokens > 0
        ? Math.min(options.reasoningTokens, tokens)
        : 0;
    const unstreamedReasoning =
      rawReasoning > 0 && this.thinkingChars < rawReasoning * MIN_THINKING_CHARS_PER_TOKEN;

    // 1. Significant silent reasoning happened before streaming: include the silent period.
    if (unstreamedReasoning && rawReasoning / tokens >= SIGNIFICANT_REASONING_SHARE) {
      const spanMs = this.fallbackWindowMs(now, options.durationMs);
      if (spanMs > 0) {
        this.reading = { tps: tokens / (spanMs / 1000), ttftMs, source: "window", estimated: true };
        this.lastCompleted = this.reading;
        return this.reading;
      }
      return this.cancel();
    }

    // 2. Sustained, measurable content stream: isolate decode rate from delta span.
    if (this.deltas >= MIN_STREAM_DELTAS && deltaWindowMs >= MIN_STREAM_WINDOW_MS) {
      // If a small unstreamed reasoning pre-phase preceded a long visible stream,
      // exclude it from the stream-only numerator so both sides cover the same span.
      const measuredTokens =
        unstreamedReasoning && tokens - rawReasoning > 0 ? tokens - rawReasoning : tokens;
      this.reading = {
        tps: measuredTokens / (deltaWindowMs / 1000),
        ttftMs,
        source: "deltas",
        estimated: !hasProviderTokens,
      };
      this.lastCompleted = this.reading;
      return this.reading;
    }

    // 3. Short burst, single chunk, or non-streaming turn: fall back to end-to-end window (~).
    const fallbackMs = this.fallbackWindowMs(now, options.durationMs);
    if (fallbackMs > 0) {
      this.reading = { tps: tokens / (fallbackMs / 1000), ttftMs, source: "window", estimated: true };
      this.lastCompleted = this.reading;
      return this.reading;
    }
    return this.cancel();
  }

  private fallbackWindowMs(now: number, durationMs?: number | null): number {
    const hasDuration =
      typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs > 0;
    if (this.startedAt !== null && this.lastDeltaAt !== null) {
      const streamPlusWait = this.lastDeltaAt - this.startedAt;
      if (streamPlusWait >= MIN_STREAM_WINDOW_MS) return streamPlusWait;
      if (hasDuration) return durationMs;
      if (streamPlusWait > 0) return streamPlusWait;
    }
    if (hasDuration) return durationMs;
    if (this.startedAt !== null) return Math.max(0, now - this.startedAt);
    return 0;
  }

  get(): TpsReading {
    return this.reading;
  }

  /** Raw counters, for `/statusline debug`. */
  snapshot(): TpsReading & { deltas: number; startedAt: number; firstDeltaAt: number } {
    return {
      ...this.reading,
      deltas: this.deltas,
      startedAt: this.startedAt ?? 0,
      firstDeltaAt: this.firstDeltaAt ?? 0,
    };
  }

  get estimated(): boolean {
    return this.reading.estimated;
  }
}
