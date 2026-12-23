function parsePositiveInt(value: string | undefined): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!/^[1-9]\d*$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

export interface ResolveTerminalWidthOptions {
  hostWidth?: number | null;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}

/**
 * Resolves the terminal width without invoking `tput cols` (which returns a
 * misleading 80 in piped environments).
 * Precedence: hostWidth > NERDLINE_WIDTH > COLUMNS > process.stdout.columns > null.
 */
export function resolveTerminalWidth(options: ResolveTerminalWidthOptions = {}): number | null {
  const { hostWidth, env = process.env } = options;

  if (typeof hostWidth === "number" && Number.isFinite(hostWidth) && hostWidth > 0) {
    const floored = Math.floor(hostWidth);
    if (floored > 0) return floored;
  }

  const nerdlineWidth = parsePositiveInt(env.NERDLINE_WIDTH);
  if (nerdlineWidth !== null) return nerdlineWidth;

  const columns = parsePositiveInt(env.COLUMNS);
  if (columns !== null) return columns;

  const stdoutCols = process.stdout?.columns;
  if (typeof stdoutCols === "number" && Number.isInteger(stdoutCols) && stdoutCols > 0) {
    return stdoutCols;
  }

  return null;
}
