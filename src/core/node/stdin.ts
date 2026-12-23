import { StringDecoder } from "node:string_decoder";
import type { StdinReadResult } from "../pure/types.ts";

const DEFAULT_TIMEOUT_MS = 300;
const DEFAULT_MAX_BYTES = 1024 * 1024;

function resolveDefaultTimeoutMs(): number {
  const parsed = Number(process.env.NERDLINE_STDIN_TIMEOUT_MS);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_TIMEOUT_MS;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function tryParseObject(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function stripCr(chunk: string, isStart: boolean): string {
  const withoutBom = isStart && chunk.startsWith("\uFEFF") ? chunk.slice(1) : chunk;
  return withoutBom.replaceAll("\r", "");
}

function parseFinal(raw: string): StdinReadResult {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { kind: "empty" };
  }
  const parsed = tryParseObject(trimmed);
  if (parsed !== null) {
    return { kind: "ok", data: parsed, raw: trimmed };
  }
  return { kind: "invalid", raw: trimmed };
}

export interface ReadStdinJsonOptions {
  stream?: NodeJS.ReadableStream;
  timeoutMs?: number;
  maxBytes?: number;
}

/**
 * Reads a JSON object from stdin (or a custom readable stream) with eager
 * top-level `{ ... }` boundary detection so open pipes do not hang until EOF.
 */
export function readStdinJson(options: ReadStdinJsonOptions = {}): Promise<StdinReadResult> {
  const stream = options.stream ?? process.stdin;
  const timeoutMs =
    options.timeoutMs !== undefined && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : resolveDefaultTimeoutMs();
  const maxBytes =
    options.maxBytes !== undefined && Number.isFinite(options.maxBytes) && options.maxBytes > 0
      ? options.maxBytes
      : DEFAULT_MAX_BYTES;

  return new Promise<StdinReadResult>((resolve) => {
    const decoder = new StringDecoder("utf8");
    let settled = false;
    let bytesRead = 0;
    let buffer = "";

    // Incremental brace scanner state for top-level JSON object detection.
    let scanPos = 0;
    let startIdx = -1;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let sawLeadingNonWhitespace = false;

    const cleanup = () => {
      clearTimeout(timer);
      stream.removeListener("data", onData);
      stream.removeListener("end", onEnd);
      stream.removeListener("error", onError);
      if (typeof stream.pause === "function") {
        stream.pause();
      }
      const unrefable = stream as { unref?: () => void };
      if (typeof unrefable.unref === "function") {
        unrefable.unref();
      }
    };

    const finish = (result: StdinReadResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const scanForObjectEnd = (): StdinReadResult | null => {
      if (sawLeadingNonWhitespace) return null;

      while (scanPos < buffer.length) {
        const ch = buffer[scanPos];

        if (startIdx === -1) {
          if (ch === " " || ch === "\t" || ch === "\n") {
            scanPos += 1;
            continue;
          }
          if (ch === "{") {
            startIdx = scanPos;
            depth = 1;
            scanPos += 1;
            continue;
          }
          sawLeadingNonWhitespace = true;
          return null;
        }

        if (inString) {
          if (escaped) {
            escaped = false;
          } else if (ch === "\\") {
            escaped = true;
          } else if (ch === '"') {
            inString = false;
          }
        } else if (ch === '"') {
          inString = true;
        } else if (ch === "{") {
          depth += 1;
        } else if (ch === "}") {
          depth -= 1;
          if (depth === 0) {
            const candidate = buffer.slice(startIdx, scanPos + 1);
            const parsed = tryParseObject(candidate);
            if (parsed !== null) {
              return { kind: "ok", data: parsed, raw: candidate };
            }
            // Top-level object closed but failed JSON.parse; wait for EOF/timeout.
            sawLeadingNonWhitespace = true;
            return null;
          }
        }

        scanPos += 1;
      }

      return null;
    };

    const onData = (chunk: string | Buffer | Uint8Array) => {
      if (settled) return;

      const chunkBytes = typeof chunk === "string" ? Buffer.byteLength(chunk, "utf8") : chunk.byteLength;
      if (bytesRead + chunkBytes > maxBytes) {
        const remaining = Math.max(0, maxBytes - bytesRead);
        if (remaining > 0) {
          const partial =
            typeof chunk === "string"
              ? Buffer.from(chunk, "utf8").subarray(0, remaining)
              : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength).subarray(0, remaining);
          buffer += stripCr(decoder.write(partial), buffer.length === 0);
        }
        bytesRead = maxBytes + 1;
        finish({ kind: "invalid", raw: buffer.trim() });
        return;
      }

      bytesRead += chunkBytes;
      const decoded =
        typeof chunk === "string"
          ? chunk
          : decoder.write(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
      buffer += stripCr(decoded, buffer.length === 0);

      const eager = scanForObjectEnd();
      if (eager !== null) {
        finish(eager);
      }
    };

    const onEnd = () => {
      if (settled) return;
      buffer += stripCr(decoder.end(), buffer.length === 0);
      const eager = scanForObjectEnd();
      if (eager !== null) {
        finish(eager);
        return;
      }
      finish(parseFinal(buffer));
    };

    const onError = () => {
      if (settled) return;
      buffer += stripCr(decoder.end(), buffer.length === 0);
      finish(parseFinal(buffer));
    };

    const timer = setTimeout(() => {
      if (settled) return;
      buffer += stripCr(decoder.end(), buffer.length === 0);
      finish(parseFinal(buffer));
    }, timeoutMs);

    stream.on("data", onData);
    stream.once("end", onEnd);
    stream.once("error", onError);

    if (typeof stream.resume === "function") {
      stream.resume();
    }
  });
}
