import type { Appearance, IconSet, StyleMode } from "../core/pure/types.ts";

export type CliCommand = "render" | "setup" | "doctor" | "preview" | "version" | "help";

export interface ParsedCliArgs {
  command: CliCommand;
  setupTarget?: "agy" | "claude-code" | "pi";
  apply?: boolean;
  harness?: "agy" | "claude-code";
  style?: StyleMode;
  icons?: IconSet;
  appearance?: Appearance;
  error?: string;
}

const VALID_HARNESS = new Set(["agy", "claude-code"]);
const VALID_STYLE = new Set(["text", "chips"]);
const VALID_ICONS = new Set(["nerd", "emoji", "none"]);
const VALID_APPEARANCE = new Set(["dark", "light"]);
const VALID_SETUP_TARGETS = new Set(["agy", "claude-code", "pi"]);

function takeValue(
  argv: readonly string[],
  index: number,
  flag: string,
  inline: string | undefined,
): { value: string | undefined; nextIndex: number; error?: string } {
  if (inline !== undefined) {
    return { value: inline, nextIndex: index };
  }
  const next = argv[index + 1];
  if (next === undefined || next.startsWith("-")) {
    return { value: undefined, nextIndex: index, error: `Missing value for ${flag}` };
  }
  return { value: next, nextIndex: index + 1 };
}

export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const result: ParsedCliArgs = { command: "render" };

  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i]!;
    if (raw === "-h" || raw === "--help") {
      return { ...result, command: "help" };
    }
    if (raw === "-v" || raw === "--version") {
      return { ...result, command: "version" };
    }

    if (raw === "--apply") {
      result.apply = true;
      continue;
    }

    if (raw.startsWith("--")) {
      const eqIdx = raw.indexOf("=");
      const flag = eqIdx >= 0 ? raw.slice(0, eqIdx) : raw;
      const inline = eqIdx >= 0 ? raw.slice(eqIdx + 1) : undefined;
      const taken = takeValue(argv, i, flag, inline);
      if (taken.error) return { ...result, error: taken.error };
      i = taken.nextIndex;
      const value = taken.value!;

      switch (flag) {
        case "--harness":
          if (!VALID_HARNESS.has(value)) {
            return { ...result, error: `Invalid --harness value: ${value}` };
          }
          result.harness = value as "agy" | "claude-code";
          break;
        case "--style":
          if (!VALID_STYLE.has(value)) {
            return { ...result, error: `Invalid --style value: ${value}` };
          }
          result.style = value as StyleMode;
          break;
        case "--icons":
          if (!VALID_ICONS.has(value)) {
            return { ...result, error: `Invalid --icons value: ${value}` };
          }
          result.icons = value as IconSet;
          break;
        case "--appearance":
          if (!VALID_APPEARANCE.has(value)) {
            return { ...result, error: `Invalid --appearance value: ${value}` };
          }
          result.appearance = value as Appearance;
          break;
        default:
          return { ...result, error: `Unknown flag: ${flag}` };
      }
      continue;
    }

    if (result.command === "render") {
      if (raw === "setup" || raw === "doctor" || raw === "preview") {
        result.command = raw;
        continue;
      }
      return { ...result, error: `Unknown command: ${raw}` };
    }

    if (result.command === "setup" && result.setupTarget === undefined) {
      if (!VALID_SETUP_TARGETS.has(raw)) {
        return {
          ...result,
          error: `Invalid setup target: ${raw} (expected agy, claude-code, or pi)`,
        };
      }
      result.setupTarget = raw as "agy" | "claude-code" | "pi";
      continue;
    }

    return { ...result, error: `Unexpected argument: ${raw}` };
  }

  return result;
}
