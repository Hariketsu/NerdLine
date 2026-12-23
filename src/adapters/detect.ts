import type { AdapterParseOptions, AdapterResult } from "../core/pure/types.ts";
import { parseAgyPayload } from "./agy.ts";
import { parseClaudeCodePayload } from "./claude-code.ts";

export interface ParsePayloadOptions extends AdapterParseOptions {
  harness?: string;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function detectHarness(
  data: Record<string, unknown>,
  explicit?: string,
): "agy" | "claude-code" {
  if (explicit === "agy") return "agy";
  if (explicit === "claude-code") return "claude-code";

  if (
    "cycle_mode" in data ||
    "quota" in data ||
    "terminal_width" in data ||
    (isObj(data.model) && "effort" in data.model)
  ) {
    return "agy";
  }
  return "claude-code";
}

export function parsePayload(
  data: Record<string, unknown>,
  options?: ParsePayloadOptions,
): AdapterResult {
  const harness = detectHarness(data, options?.harness);
  if (harness === "agy") {
    return parseAgyPayload(data, options);
  }
  return parseClaudeCodePayload(data, options);
}
