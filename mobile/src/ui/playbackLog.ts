// A log kept on the phone of what the video players and the heavy work did, to find why a video
// freezes after some seconds (it can't be seen from a desk): the players' events and stalls
// (watchPlayer.ts), when the JS thread was late, and when ffmpeg and the long Works ran. It is shared
// from Pengaturan as a text file. Written with no runtime imports, so that the unit tests run it.

export interface LogEntry {
  at: number;
  kind: string;
  detail: string;
}

const MAX_ENTRIES = 600;
const entries: LogEntry[] = [];

export function logEvent(kind: string, detail = "", at: number = Date.now()): void {
  entries.push({ at, kind, detail });
  if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES);
}

export function clearLog(): void {
  entries.length = 0;
}

export const logSize = (): number => entries.length;

const pad = (value: number, width: number) => String(value).padStart(width, "0");

function clock(at: number): string {
  const date = new Date(at);
  return `${pad(date.getHours(), 2)}:${pad(date.getMinutes(), 2)}:${pad(date.getSeconds(), 2)}.${pad(date.getMilliseconds(), 3)}`;
}

/** The log as text, `header` lines first: one line per entry, oldest first. */
export function formatLog(header: string[]): string {
  const lines = entries.map((entry) => `${clock(entry.at)} ${entry.kind.padEnd(10)} ${entry.detail}`.trimEnd());
  return [...header, "", ...(lines.length ? lines : ["(nothing logged yet)"])].join("\n") + "\n";
}

/** A piece of heavy work: its start now, its end and how long it took when the returned function is called. */
export function trackWork(name: string): () => void {
  const began = Date.now();
  let done = false;
  logEvent("work-start", name, began);
  return () => {
    if (done) return;
    done = true;
    logEvent("work-end", `${name} (${Date.now() - began} ms)`);
  };
}

let lagTimer: ReturnType<typeof setInterval> | null = null;

/** Logs each time the JS thread ran `thresholdMs` or more late: a thread that is blocked can't serve a player. Once. */
export function startLagMonitor(intervalMs = 250, thresholdMs = 700): void {
  if (lagTimer) return;
  let last = Date.now();
  lagTimer = setInterval(() => {
    const now = Date.now();
    const late = now - last - intervalMs;
    last = now;
    if (late >= thresholdMs) logEvent("js-lag", `${Math.round(late)} ms late`, now);
  }, intervalMs);
}

/** An error caught somewhere, with where and its stack: what a message alone ("next of undefined") doesn't say. */
export function logError(label: string, error: unknown): void {
  const stack = error instanceof Error ? error.stack || `${error.name}: ${error.message}` : String(error);
  logEvent("ERROR", `${label}: ${stack}`);
}

/** Logs the errors nobody caught (React Native's global handler), then lets the app handle them as before. */
export function captureErrors(): void {
  const utils = (globalThis as { ErrorUtils?: { getGlobalHandler?: () => unknown; setGlobalHandler?: (handler: unknown) => void } }).ErrorUtils;
  if (!utils?.setGlobalHandler) return;
  const previous = utils.getGlobalHandler?.() as ((error: unknown, fatal?: boolean) => void) | undefined;
  utils.setGlobalHandler((error: unknown, fatal?: boolean) => {
    logError(fatal ? "uncaught (fatal)" : "uncaught", error);
    previous?.(error, fatal);
  });
}
