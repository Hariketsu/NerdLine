export type HarnessId = "agy" | "claude-code" | "pi" | (string & {});

export type SegmentId =
  | "model"
  | "effort"
  | "mode"
  | "dir"
  | "git"
  | "diff"
  | "context"
  | "cache"
  | "quota"
  | "tps"
  | "duration"
  | "statuses";

export type Role =
  | "accent"
  | "path"
  | "vcs"
  | "speed"
  | "text"
  | "muted"
  | "dim"
  | "success"
  | "error"
  | "warning";

export type Appearance = "dark" | "light";
export type StyleMode = "text" | "chips" | "theme";
export type IconSet = "nerd" | "emoji" | "none";
export type ColorDepth = "truecolor" | "256" | "16" | "none";

export interface Part {
  text: string;
  role: Role;
  bold?: boolean;
}

export interface Segment {
  id: SegmentId;
  parts: Part[];
  optional: boolean;
  compactParts?: Part[];
  priority?: number;
  minWidth?: number;
  chip?: boolean;
  /** When set to "space", joins directly after the previous kept segment with a single space instead of the separator (in text/theme style). */
  joinWithPrev?: "space";
}

export interface GitInfo {
  repo: boolean;
  branch: string | null;
  oid7: string | null;
  ahead: number;
  behind: number;
  insertions: number;
  deletions: number;
  dirty?: boolean;
}

export interface QuotaWindow {
  kind: "5h" | "7d";
  usedPercent: number;
  resetInSec: number | null;
}

export interface ContextInfo {
  usedTokens: number | null;
  effectiveLimit: number | null;
  nominalLimit: number | null;
  usedPercent: number | null;
}

export interface Snapshot {
  harness: HarnessId;
  nowMs: number;
  terminalWidth: number | null;
  model: {
    id?: string;
    displayName?: string;
    effort?: string;
  };
  mode?: string;
  cwd?: string;
  git: GitInfo;
  context: ContextInfo;
  quotas: readonly QuotaWindow[];
  cacheHitRate: number | null;
  tps: {
    value: number | null;
    estimated: boolean;
  };
  durationMs: number | null;
  statuses: ReadonlyMap<string, string>;
}

export interface BuildSegmentsOptions {
  icons?: IconSet;
  contextBar?: boolean;
  modelNames?: Record<string, string>;
  segments?: readonly SegmentId[];
}

export interface RenderOptions {
  width: number | null;
  separator?: string;
  style?: StyleMode;
  appearance?: Appearance;
  colorDepth?: ColorDepth;
  cliLineGuard?: boolean;
  paint?: (parts: Part[], chip: boolean) => string;
  visibleWidth?: (text: string) => number;
  truncate?: (text: string, width: number) => string;
}

export type StdinReadResult =
  | { kind: "ok"; data: Record<string, unknown>; raw: string }
  | { kind: "empty" }
  | { kind: "invalid"; raw: string };

export interface GitReadOptions {
  cwd: string;
  timeoutMs?: number;
  ttlMs?: number;
  includeDiff?: boolean;
  cacheDir?: string;
  env?: NodeJS.ProcessEnv;
}

export interface AdapterParseOptions {
  nowMs?: number;
  env?: NodeJS.ProcessEnv;
}

export interface AdapterResult {
  harness: HarnessId;
  snapshot: Snapshot;
  /** Optional fallback output when payload is malformed (null = empty stdout). */
  fallbackLine?: string | null;
}
