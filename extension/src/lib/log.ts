/**
 * Levelled logger. Never pass tokens, auth codes or command payloads that may carry user code;
 * log ids, reasons and error messages only.
 */
export type LogLevel = "debug" | "info" | "warn" | "error";

export interface Logger {
  debug(message: string, detail?: unknown): void;
  info(message: string, detail?: unknown): void;
  warn(message: string, detail?: unknown): void;
  error(message: string, detail?: unknown): void;
}

const PREFIX = "[ha-browser-control]";
const ORDER: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };
let threshold: LogLevel = "info";

/** Messages below this level are dropped (default `info`). */
export function setLogLevel(level: LogLevel): void {
  threshold = level;
}

function line(level: LogLevel, write: (...data: unknown[]) => void): (message: string, detail?: unknown) => void {
  return (message, detail) => {
    if (ORDER[level] < ORDER[threshold]) return;
    if (detail === undefined) write(`${PREFIX} ${message}`);
    else write(`${PREFIX} ${message}`, detail);
  };
}

export const log: Logger = {
  debug: line("debug", console.debug),
  info: line("info", console.info),
  warn: line("warn", console.warn),
  error: line("error", console.error),
};

/** The message of anything thrown, for results sent to Home Assistant. */
export function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  if (typeof error === "object" && error !== null && "message" in error && typeof error.message === "string") {
    return error.message;
  }
  return String(error);
}
