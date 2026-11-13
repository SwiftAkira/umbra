/**
 * The promise: "for every day Umbra doesn't work for you, 2 free days and extra data". The app
 * counts the minutes when it wants to protect you through Umbra Cloud and nothing gets through,
 * while the network itself works (a direct request to a big website succeeds: otherwise it's the
 * Wi-Fi, not Umbra). It reports the minutes per day; the account API keeps the most any of your
 * devices saw, and every full 24 hours in a month adds 2 free days to the plan and two days'
 * worth of data (apps/api/src/promise.ts).
 */

/** Asked directly (outside the tunnel) to tell "Umbra doesn't work" from "no internet at all" */
export const NETWORK_PROBES = ["https://www.apple.com/library/test/success.html", "https://www.baidu.com/favicon.ico"];

/** After a failed connect, the app keeps counting this long (while the person still wants in) */
export const AFTER_FAILED_CONNECT_MS = 60 * 60_000;

/** Days kept on the device (the API takes the last 40) */
const KEEP_DAYS = 35;

/** "2026-11-13", in UTC like the API */
export const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * Is this minute one where Umbra Cloud should work and doesn't? The tunnel is up but nothing
 * gets through, or the last try to connect failed not long ago. Only for Umbra Cloud servers:
 * the promise doesn't cover a server of your own.
 */
export function countsAsDown(o: { state: string; reachable: boolean | null; attemptAt: number | null; cloud: boolean; now: number }): boolean {
  if (!o.cloud) return false;
  if (o.state === "connected") return o.reachable === false;
  if (o.state === "error") return o.attemptAt !== null && o.now - o.attemptAt < AFTER_FAILED_CONNECT_MS;
  return false;
}

/** One more minute on that day (at most a whole day), forgetting days long past */
export function addMinute(days: Record<string, number>, day: string): Record<string, number> {
  const out: Record<string, number> = {};
  const oldest = dayOf(Date.parse(`${day}T00:00:00Z`) - KEEP_DAYS * 86400_000);
  for (const [d, m] of Object.entries(days)) if (d >= oldest) out[d] = m;
  out[day] = Math.min(24 * 60, (out[day] ?? 0) + 1);
  return out;
}

/** The days with minutes the API hasn't heard about yet */
export function unsent(days: Record<string, number>, sent: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(days).filter(([d, m]) => m > (sent[d] ?? 0)));
}

/** "45 min", "3 h", "1 day 2 h" */
export function formatOutage(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const h = Math.round(minutes / 60);
  if (h < 24) return `${h} h`;
  const d = Math.floor(h / 24);
  return `${d} day${d === 1 ? "" : "s"}${h % 24 ? ` ${h % 24} h` : ""}`;
}
