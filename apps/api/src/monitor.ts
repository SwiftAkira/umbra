/**
 * Watches the fleet: a server's agent checks in every 30 seconds, so a server that has been
 * quiet for 10 minutes is down, blocked from reaching the API, or stuck. One alert when it goes
 * quiet and one when it's back, posted to a Discord channel if DISCORD_WEBHOOK_URL is set
 * (always also printed to the log).
 *
 * Only servers that have checked in at least once are watched, so one that was registered but
 * hasn't joined yet doesn't raise an alarm.
 */
import { currentCrackdown, type CrackdownReason } from "./crackdown.ts";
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

const CRACKDOWN_WHY: Record<CrackdownReason, string> = {
  manual: "turned on by hand",
  blocks: "servers in several groups got blocked in the last two days",
  dates: "a sensitive date",
};

/** Tells the owners when crackdown mode starts, changes or ends; returns the reason now */
export async function checkCrackdown(store: Store, nowSec: number, notify: Notify, before: string | null): Promise<string | null> {
  const c = currentCrackdown(store, nowSec);
  const reason = c?.reason ?? null;
  if (reason === before) return reason;
  if (c) {
    const until = new Date(c.until * 1000).toISOString().slice(0, 16).replace("T", " ");
    await notify(`🚧 Crackdown mode on: ${CRACKDOWN_WHY[c.reason]}${c.note ? ` (${c.note})` : ""}, until ${until} UTC. Apps stick to their stealthiest connections and check for new servers more often.`);
  } else {
    await notify("✅ Crackdown mode off");
  }
  return reason;
}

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
  let crackdown: string | null = currentCrackdown(store, Math.floor(now() / 1000))?.reason ?? null;
  const timer = setInterval(() => {
    (async () => {
      store.retireDrained(Math.floor(now() / 1000));
      await checkFleet(store, Math.floor(now() / 1000), notify);
      crackdown = await checkCrackdown(store, Math.floor(now() / 1000), notify, crackdown);
      await rotator?.tick();
    })().catch((e) => console.error("monitor failed:", e instanceof Error ? e.message : e));
  }, 60_000);
  timer.unref();
  return () => clearInterval(timer);
}
