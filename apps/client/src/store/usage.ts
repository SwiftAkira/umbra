import { create } from "zustand";
import { createJSONStorage, persist, type PersistStorage, type StorageValue } from "zustand/middleware";
import { dayKey } from "../lib/format";

export interface DayUsage {
  up: number;
  down: number;
  direct: number;
  /** Seconds connected that day */
  seconds: number;
}

export interface SessionRecord {
  id: string;
  serverName: string;
  start: number;
  end: number;
  up: number;
  down: number;
}

interface UsageState {
  days: Record<string, DayUsage>;
  sessions: SessionRecord[];
  addTraffic: (up: number, down: number, direct: number, seconds: number) => void;
  addSession: (s: SessionRecord) => void;
  clear: () => void;
}

const MAX_SESSIONS = 100;
const MAX_DAYS = 400;

// The speed chart needs each sample immediately. Serializing up to 400
// days on every tick is unnecessary. Flush at session end, clear and hide.
function usageStorage(): PersistStorage<UsageState> | undefined {
  const storage = createJSONStorage<UsageState>(() => localStorage);
  if (!storage) return;
  let sessions: SessionRecord[] | undefined;
  let pending: StorageValue<UsageState> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (pending) storage.setItem("umbra.usage", pending);
    pending = null;
  };
  if (typeof window !== "undefined") {
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", () => { if (document.hidden) flush(); });
  }
  return {
    ...storage,
    getItem: (name) => pending ?? storage.getItem(name),
    setItem(_, value) {
      pending = value;
      if (sessions !== value.state.sessions) {
        sessions = value.state.sessions;
        flush();
      } else {
        timer ??= setTimeout(flush, 5000);
      }
    },
    removeItem(name) {
      pending = null;
      flush();
      storage.removeItem(name);
    },
  };
}

export const useUsage = create<UsageState>()(
  persist(
    (set) => ({
      days: {},
      sessions: [],
      addTraffic: (up, down, direct, seconds) =>
        set((s) => {
          const key = dayKey();
          const prev = s.days[key] ?? { up: 0, down: 0, direct: 0, seconds: 0 };
          const days = {
            ...s.days,
            [key]: {
              up: prev.up + up,
              down: prev.down + down,
              direct: prev.direct + direct,
              seconds: prev.seconds + seconds,
            },
          };
          const keys = Object.keys(days);
          if (keys.length > MAX_DAYS) {
            keys.sort().slice(0, keys.length - MAX_DAYS).forEach((k) => delete days[k]);
          }
          return { days };
        }),
      addSession: (rec) => set((s) => ({ sessions: [rec, ...s.sessions].slice(0, MAX_SESSIONS) })),
      clear: () => set({ days: {}, sessions: [] }),
    }),
    { name: "umbra.usage", version: 1, storage: usageStorage() },
  ),
);

export function sumDays(days: Record<string, DayUsage>, keys: string[]): DayUsage {
  return keys.reduce<DayUsage>(
    (acc, k) => {
      const d = days[k];
      if (d) {
        acc.up += d.up;
        acc.down += d.down;
        acc.direct += d.direct;
        acc.seconds += d.seconds;
      }
      return acc;
    },
    { up: 0, down: 0, direct: 0, seconds: 0 },
  );
}

/** Day keys for the last `n` days, oldest first, ending today */
export function lastDays(n: number): string[] {
  const out: string[] = [];
  const d = new Date();
  for (let i = n - 1; i >= 0; i--) {
    const x = new Date(d.getFullYear(), d.getMonth(), d.getDate() - i);
    out.push(dayKey(x));
  }
  return out;
}

export function monthDays(): string[] {
  const d = new Date();
  const out: string[] = [];
  for (let i = 1; i <= d.getDate(); i++) out.push(dayKey(new Date(d.getFullYear(), d.getMonth(), i)));
  return out;
}
