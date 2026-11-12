export interface Rate {
  up: number;
  down: number;
}

/**
 * How quickly the headline speeds follow the traffic, in seconds. Video players fetch in
 * bursts (a few seconds of video at full speed, then nothing), so a raw per-second reading
 * flips between e.g. 40 MB/s and a few KB/s. Averaging over a few seconds shows the speed
 * you're actually getting; the live traffic graph keeps the raw per-second samples.
 */
export const SPEED_SMOOTHING_SECONDS = 3;

/**
 * Exponential moving average of a rate, weighted by how much time the new sample covers
 * (`dt` seconds), so a late tick (busy app, throttled timers) counts for what it measured.
 * Over time it averages to the true rate: it smooths bursts without inflating them.
 */
export function smoothRate(prev: Rate, sample: Rate, dt: number, tau = SPEED_SMOOTHING_SECONDS): Rate {
  if (!(dt > 0)) return prev;
  const a = 1 - Math.exp(-dt / tau);
  const up = prev.up + a * (sample.up - prev.up);
  const down = prev.down + a * (sample.down - prev.down);
  // Settle on a clean zero once traffic has stopped, instead of trailing off for ages in B/s
  return { up: up < 1 ? 0 : up, down: down < 1 ? 0 : down };
}
