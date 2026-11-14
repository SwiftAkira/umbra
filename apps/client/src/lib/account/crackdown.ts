/**
 * Crackdown mode, the app's side: while censors are stricter than usual (Umbra Cloud says so, in
 * the server list and the signed backup lists), connect only through the stealthiest ways in,
 * fetch servers and backup lists more often, and say so in one plain sentence.
 *
 * "Stealthiest" is REALITY (Stealth and Stealth+), which looks like visiting a big website and
 * survives active probing, and the CDN relay (XHTTP + TLS through a CDN), which doesn't even go
 * to our server's address. Turbo (Hysteria2, over UDP) is the first thing a crackdown throttles,
 * so it's left out, unless the stealthy ways all fail: then the app quietly takes everything.
 */
import type { ObservatoryEntry } from "../engine";

export interface Crackdown {
  reason: "manual" | "blocks" | "dates";
  /** Until when (s) */
  until: number;
  note: string | null;
}

export function crackdownOn(c: Crackdown | null | undefined, nowMs: number = Date.now()): c is Crackdown {
  return !!c && c.until * 1000 > nowMs;
}

/** Shapes the API sends, checked (it also comes from lists on mirrors, though those are signed) */
export function parseCrackdown(raw: unknown): Crackdown | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.reason !== "manual" && r.reason !== "blocks" && r.reason !== "dates") return null;
  if (typeof r.until !== "number" || !Number.isFinite(r.until)) return null;
  const note = typeof r.note === "string" && r.note.trim() ? r.note.trim().slice(0, 80) : null;
  return { reason: r.reason, until: r.until, note };
}

interface WithProfile {
  profile: { protocol: string; security: { type: string }; transport: { network: string } };
}

const CDN_TRANSPORTS = new Set(["xhttp", "ws", "grpc", "httpupgrade"]);

export const isStealthy = (e: WithProfile) =>
  e.profile.protocol !== "hysteria2" &&
  (e.profile.security.type === "reality" || (e.profile.security.type === "tls" && CDN_TRANSPORTS.has(e.profile.transport.network)));

/**
 * The servers to connect with while it's on: only the stealthy ones, if there are at least two
 * (so the automatic mode keeps something to fail over to, and can tell when they all fail).
 */
export function stealthiest<T extends WithProfile>(list: T[]): T[] {
  const stealthy = list.filter(isStealthy);
  return stealthy.length >= 2 && stealthy.length < list.length ? stealthy : list;
}

/** Every way in was probed and none works: time to try the rest */
export function noneAlive(observatory: Record<string, ObservatoryEntry> | undefined, session: { tag: string }[]): boolean {
  if (!observatory || !session.length) return false;
  return session.every((s) => observatory[s.tag] && !observatory[s.tag]!.alive);
}

/** The one sentence on Home */
export function crackdownSentence(c: Crackdown): string {
  const what =
    c.reason === "dates" && c.note
      ? `Censors are usually stricter around ${c.note}`
      : c.reason === "blocks"
        ? "Censors are blocking more than usual right now"
        : c.note
          ? `Censors are stricter than usual right now (${c.note})`
          : "Censors are stricter than usual right now";
  return `${what}, so Umbra is staying extra hidden and keeping spare servers ready.`;
}
