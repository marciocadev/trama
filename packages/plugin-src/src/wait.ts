import { setTimeout as sleep } from "node:timers/promises";

/** Calls `read` every `everyMs` until it returns a value, or returns null after `limitMs`. */
export async function pollUntil<T>(
  read: () => T | null,
  options: { everyMs: number; limitMs: number; signal?: AbortSignal; onTick?: () => void },
): Promise<T | null> {
  const deadline = Date.now() + options.limitMs;
  for (;;) {
    const value = read();
    if (value !== null) return value;
    if (Date.now() >= deadline) return null;
    await sleep(options.everyMs, undefined, options.signal ? { signal: options.signal } : {});
    options.onTick?.();
  }
}
