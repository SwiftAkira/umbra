/**
 * Watches the fleet: a server's agent checks in every 30 seconds, so a server that has been
 * quiet for 10 minutes is down, blocked from reaching the API, or stuck. One alert when it goes
 * quiet and one when it's back, posted to a Discord channel if DISCORD_WEBHOOK_URL is set
 * (always also printed to the log).
 *
 * Only servers that have checked in at least once are watched, so one that was registered but
 * hasn't joined yet doesn't raise an alarm.
 */
import type { Store } from "./store.ts";

export const QUIET_SECONDS = 10 * 60;

export type Notify = (message: string) => Promise<void>;

export async function checkFleet(store: Store, nowSec: number, notify: Notify): Promise<number> {
  let sent = 0;
  for (const s of store.allServers()) {
    if (!s.active || !s.joined || s.lastSeen === null) continue;
    const quietFor = nowSec - s.lastSeen;
    if (quietFor > QUIET_SECONDS && !s.alerted) {
      await notify(`⚠️ Umbra server **${s.name}** (${s.id}, group ${s.groupId}) hasn't checked in for ${Math.round(quietFor / 60)} min.`);
      store.setAlerted(s.id, true);
      sent++;
    } else if (quietFor <= QUIET_SECONDS && s.alerted) {
      await notify(`✅ Umbra server **${s.name}** (${s.id}) is checking in again.`);
      store.setAlerted(s.id, false);
      sent++;
    }
  }
  return sent;
}

/** Posts to a Discord channel through an incoming webhook; failures are logged, never thrown */
export function discordNotifier(webhookUrl: string, fetchImpl: typeof fetch = fetch): Notify {
  return async (message) => {
    console.log(message);
    try {
      const res = await fetchImpl(webhookUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: message, allowed_mentions: { parse: [] } }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) console.error(`Discord webhook: HTTP ${res.status}`);
    } catch (e) {
      console.error("Discord webhook failed:", e instanceof Error ? e.message : e);
    }
  };
}

export const logNotifier: Notify = async (message) => console.log(message);

/**
 * Every minute: retire drained servers whose time is up, alert about quiet ones, and move
 * rotations along (if any provider is set up). Returns a function that stops it.
 */
export function startMonitor(
  store: Store,
  notify: Notify,
  rotator: { tick(): Promise<void> } | null = null,
  now: () => number = Date.now,
): () => void {
  const timer = setInterval(() => {
    (async () => {
      store.retireDrained(Math.floor(now() / 1000));
      await checkFleet(store, Math.floor(now() / 1000), notify);
      await rotator?.tick();
    })().catch((e) => console.error("monitor failed:", e instanceof Error ? e.message : e));
  }, 60_000);
  timer.unref();
  return () => clearInterval(timer);
}
