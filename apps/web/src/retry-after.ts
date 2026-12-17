const minimumRetryDelayMs = 5000;
const invalidRetryAfterDelayMs = 60_000;

/** Parses delta-seconds or an HTTP date with a conservative fallback for malformed headers. */
export function parseRetryAfterDeadline(value: string | null, now: number): number {
  const fallback = now + invalidRetryAfterDelayMs;
  if (value === null || !value.trim()) return fallback;
  const header = value.trim();
  if (/^\d+$/.test(header)) {
    const delayMs = Number(header) * 1000;
    return Number.isSafeInteger(delayMs) ? now + Math.max(minimumRetryDelayMs, delayMs) : fallback;
  }
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(now + minimumRetryDelayMs, date) : fallback;
}
