/** A miss breaks the jitter series. Keep it in the denominator, never turn
 * it into zero milliseconds. A backup response is a primary miss too. */
export function stability(history: readonly number[]) {
  let changes = 0, delta = 0, misses = 0, spikes = 0;
  let previous: number | undefined;
  for (const ms of history) {
    if (ms < 0 || !Number.isFinite(ms)) {
      misses++;
      previous = undefined;
      continue;
    }
    if (ms >= 300) spikes++;
    if (previous != null) {
      changes++;
      delta += Math.abs(ms - previous);
    }
    previous = ms;
  }
  return { spikes, misses, jitter: changes ? Math.round(delta / changes) : null };
}
