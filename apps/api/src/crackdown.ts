/**
 * Crackdown mode: times when censors are stricter than usual. Apps then use only their
 * stealthiest connections, fetch servers and backup lists more often, and say so in one sentence.
 *
 * On when (first match wins):
 *   1. the owners say so (PUT /internal/crackdown: on or off, for some hours), or
 *   2. a wave of blocks: in the last 48 hours, servers in more than one group got marked blocked,
 *      at least 3 of them and at least a tenth of the fleet (one group alone is more likely a
 *      censor's account in it than a crackdown), or
 *   3. a sensitive date in China, where blocking reliably gets stricter.
 */
import type { Store } from "./store.ts";

export type CrackdownReason = "manual" | "blocks" | "dates";

export interface Crackdown {
  reason: CrackdownReason;
  /** Until when (s), as far as known now */
  until: number;
  /** What it's about, in words that fit "around …" (dates), or the owners' own note */
  note: string | null;
}

export interface SensitivePeriod {
  /** MM-DD, China time, both days included */
  from: string;
  to: string;
  note: string;
}

export const SENSITIVE_PERIODS: SensitivePeriod[] = [
  { from: "03-01", to: "03-15", note: "China's National People's Congress" },
  { from: "05-28", to: "06-05", note: "the June 4 anniversary" },
  { from: "09-28", to: "10-08", note: "China's National Day" },
];

export const WAVE = { windowSeconds: 48 * 3600, minServers: 3, share: 0.1 };

/** What the owners set by hand (the `crackdown` setting) */
export interface ManualCrackdown {
  on: boolean;
  until: number;
  note: string | null;
}

const CHINA_OFFSET = 8 * 3600;
const DAY = 86400;

/** The unix second a China-time MM-DD of `year` starts at */
function chinaDayStart(year: number, mmdd: string): number {
  const [m, d] = mmdd.split("-").map(Number);
  return Date.UTC(year, m! - 1, d!) / 1000 - CHINA_OFFSET;
}

/** The sensitive period `nowSec` falls in, and when it ends */
export function sensitivePeriod(nowSec: number, periods: SensitivePeriod[] = SENSITIVE_PERIODS): { until: number; note: string } | null {
  const year = new Date((nowSec + CHINA_OFFSET) * 1000).getUTCFullYear();
  for (const p of periods) {
    // A period over New Year starts in the year before
    for (const y of [year - 1, year]) {
      const start = chinaDayStart(y, p.from);
      const endYear = p.to < p.from ? y + 1 : y;
      const end = chinaDayStart(endYear, p.to) + DAY;
      if (nowSec >= start && nowSec < end) return { until: end, note: p.note };
    }
  }
  return null;
}

export function manualCrackdown(store: Store): ManualCrackdown | null {
  const raw = store.setting("crackdown");
  if (!raw) return null;
  try {
    const m = JSON.parse(raw) as ManualCrackdown;
    return typeof m.on === "boolean" && typeof m.until === "number" ? m : null;
  } catch {
    return null;
  }
}

export function currentCrackdown(store: Store, nowSec: number, periods: SensitivePeriod[] = SENSITIVE_PERIODS): Crackdown | null {
  const manual = manualCrackdown(store);
  if (manual && manual.until > nowSec) return manual.on ? { reason: "manual", until: manual.until, note: manual.note } : null;

  const blocked = store.blockedSince(nowSec - WAVE.windowSeconds);
  const needed = Math.max(WAVE.minServers, Math.ceil(WAVE.share * (store.fleetSize() + blocked.servers)));
  if (blocked.groups > 1 && blocked.servers >= needed && blocked.latest !== null) {
    return { reason: "blocks", until: blocked.latest + WAVE.windowSeconds, note: null };
  }

  const p = sensitivePeriod(nowSec, periods);
  return p ? { reason: "dates", until: p.until, note: p.note } : null;
}

/** For apps: refresh the server list this often while it's on */
export const CRACKDOWN_REFRESH_SECONDS = 10 * 60;
