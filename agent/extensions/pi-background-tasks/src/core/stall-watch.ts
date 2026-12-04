/**
 * Stall watch: a background task that is still running but has written nothing
 * for a while is reported to its parent once. No model call, no polling loop:
 * one timer per task, armed for the moment the silence would reach the
 * threshold. A task whose output grows again can be reported again later; the
 * same silence is never reported twice. The watch only observes; it never
 * stops a task.
 */

export const DEFAULT_STALL_MINUTES = 10;
/** setTimeout's ceiling is 2^31 ms; a day is far beyond any useful stall threshold. */
const MAX_STALL_MINUTES = 24 * 60;

/** Silence, in milliseconds, after which a running task counts as stalled: PI_BG_STALL_MIN, 0 = off, unset or invalid = 10 min. */
export function stallThresholdMs(env: Record<string, string | undefined> = process.env): number {
  const raw = env.PI_BG_STALL_MIN?.trim();
  if (!raw) return DEFAULT_STALL_MINUTES * 60_000;
  const minutes = Number(raw);
  if (!Number.isFinite(minutes) || minutes < 0) return DEFAULT_STALL_MINUTES * 60_000;
  return Math.round(Math.min(minutes, MAX_STALL_MINUTES) * 60_000);
}

export function formatSilence(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 90) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 120) return `${minutes} min`;
  return `${Math.round(minutes / 60)} h`;
}

/** The one line the parent reads. */
export function stallLine(taskName: string, taskId: string, silentMs: number): string {
  return `Background task ${JSON.stringify(taskName)} (${taskId}) has written no output for ${formatSilence(silentMs)} and is still running. Suggested action: check its output with bg_logs, stop it with bg_kill, or keep waiting.`;
}

export interface StallWatchOptions {
  thresholdMs: number;
  /** When the task last produced output (or started), in `now()` time. */
  lastOutputAt: () => number;
  /** False once the task is finished or the registry is closing; the watch then ends. */
  active: () => boolean;
  onStall: (silentMs: number) => void;
  now?: () => number;
}

/** Start watching; the returned function ends the watch. A threshold of 0 or less watches nothing. */
export function watchStall(options: StallWatchOptions): () => void {
  const now = options.now ?? Date.now;
  if (!(options.thresholdMs > 0)) return () => {};
  let handle: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  /** The output time of the silence already reported. */
  let reportedFor: number | undefined;
  const arm = (ms: number) => {
    handle = setTimeout(check, Math.max(1, Math.ceil(ms)));
    handle.unref?.();
  };
  const check = () => {
    handle = undefined;
    if (stopped || !options.active()) return;
    const last = options.lastOutputAt();
    const silent = now() - last;
    if (reportedFor !== last && silent >= options.thresholdMs) {
      reportedFor = last;
      options.onStall(silent);
    }
    arm(reportedFor === last ? options.thresholdMs : options.thresholdMs - silent);
  };
  arm(options.thresholdMs - (now() - options.lastOutputAt()));
  return () => {
    stopped = true;
    if (handle) clearTimeout(handle);
    handle = undefined;
  };
}
