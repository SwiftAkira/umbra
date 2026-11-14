/**
 * Daily cleanup: keep only what the service still needs.
 *
 *   handled Paddle event ids   30 days   (Paddle retries a failed webhook for a few days)
 *   exposures                  3 months  (enough to spot accounts that keep burning servers)
 *   data used per month        3 months  (only the current month counts; a little history helps support)
 *   fleet history              expired enrollments, finished rotations after 90 days, blocked
 *                              /24s after 60 days (servers only, nothing about customers)
 */
import type { Store } from "./store.ts";

const DAY_MS = 24 * 3600 * 1000;

const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** The month `back` months before the one `ms` falls in, as YYYY-MM */
function monthBefore(ms: number, back: number): string {
  const d = new Date(ms);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - back, 1)).toISOString().slice(0, 7);
}

export function pruneOld(store: Store, nowMs: number) {
  return store.prune({
    eventsBefore: ymd(nowMs - 30 * DAY_MS),
    exposuresBefore: monthBefore(nowMs, 3),
    usageBefore: monthBefore(nowMs, 3),
    nowSec: Math.floor(nowMs / 1000),
  });
}

/** Runs pruneOld now and then once a day; returns a function that stops it */
export function startHousekeeping(store: Store, now: () => number = Date.now): () => void {
  const run = () => {
    try {
      pruneOld(store, now());
    } catch (e) {
      console.error("housekeeping failed:", e instanceof Error ? e.message : e);
    }
  };
  run();
  const timer = setInterval(run, DAY_MS);
  timer.unref();
  return () => clearInterval(timer);
}
