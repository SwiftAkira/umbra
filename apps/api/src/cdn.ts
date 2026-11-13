/**
 * CDN relays: a server with `umbra cdn on` also takes VLESS + XHTTP + TLS through a CDN
 * (Cloudflare), which keeps working when the server's own address is blocked. The API gives
 * each relay a CDN name of its own (random, so one customer's name says nothing about anyone
 * else's), points it at the server through Cloudflare's DNS API (proxied, so the world sees
 * only Cloudflare), follows the server when its address changes, and removes the name once the
 * server is retired. Apps get a "Relay" link with that name.
 *
 * Needs CLOUDFLARE_API_TOKEN (Zone → DNS → Edit, for that one zone), UMBRA_CDN_ZONE_ID and
 * UMBRA_CDN_DOMAIN (the names go under it, e.g. r.example.net → k3x9….r.example.net). In
 * Cloudflare: SSL/TLS mode "Full" (the server has a certificate of its own).
 */
import { randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { logNotifier, type Notify } from "./monitor.ts";
import type { Server, Store } from "./store.ts";

export interface CdnDns {
  /** Points `name` at `target` (proxied); updates `recordId` if given; returns the record's id */
  upsert(name: string, target: string, recordId: string | null): Promise<string>;
  remove(recordId: string): Promise<void>;
}

export class CdnError extends Error {}

/** Cloudflare's DNS API (v4) */
export function cloudflareDns(o: { token: string; zoneId: string; baseUrl?: string; fetch?: typeof fetch }): CdnDns {
  const base = `${(o.baseUrl ?? "https://api.cloudflare.com/client/v4").replace(/\/+$/, "")}/zones/${o.zoneId}/dns_records`;
  const f = o.fetch ?? fetch;
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await f(base + path, {
      method,
      headers: { authorization: `Bearer ${o.token}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20_000),
    });
    const json = (await res.json().catch(() => null)) as { success?: boolean; result?: { id?: string }; errors?: { message?: string }[] } | null;
    return { status: res.status, ok: res.ok && json?.success !== false, json };
  };
  const why = (r: { status: number; json: { errors?: { message?: string }[] } | null }) =>
    `Cloudflare said ${r.status}${r.json?.errors?.[0]?.message ? `: ${r.json.errors[0].message}` : ""}`;
  const record = (name: string, target: string) => ({
    type: isIP(target) === 4 ? "A" : isIP(target) === 6 ? "AAAA" : "CNAME",
    name,
    content: target,
    ttl: 1,
    proxied: true,
    comment: "Umbra relay",
  });
  return {
    async upsert(name, target, recordId) {
      if (recordId) {
        const r = await call("PATCH", `/${recordId}`, record(name, target));
        if (r.ok && r.json?.result?.id) return r.json.result.id;
        if (r.status !== 404) throw new CdnError(why(r));
        // Deleted by hand: make it again
      }
      const r = await call("POST", "", record(name, target));
      if (!r.ok || !r.json?.result?.id) throw new CdnError(why(r));
      return r.json.result.id;
    },
    async remove(recordId) {
      const r = await call("DELETE", `/${recordId}`);
      if (!r.ok && r.status !== 404) throw new CdnError(why(r));
    },
  };
}

/** A random first label: 12 characters, letters and digits (no guessing anyone else's) */
export const relayLabel = () => {
  const alphabet = "abcdefghijkmnpqrstuvwxyz23456789";
  return [...randomBytes(12)].map((b) => alphabet[b % alphabet.length]).join("");
};

/** Alert after a relay's DNS has failed this long */
export const CDN_ALERT_AFTER_SECONDS = 30 * 60;

/** Keeps every relay's CDN name pointing at its server; run once a minute */
export class CdnNamer {
  private failing = new Map<string, { since: number; alerted: boolean }>();
  private store: Store;
  private dns: CdnDns;
  private domain: string;
  private notify: Notify;

  constructor(store: Store, dns: CdnDns, domain: string, notify: Notify = logNotifier) {
    this.store = store;
    this.dns = dns;
    this.domain = domain;
    this.notify = notify;
  }

  /** What each server needs: a name (or an update to it), or its name taken away */
  private work(s: Server): "name" | "remove" | null {
    const wanted = s.active && !!s.cdnPort && !!s.cdnPath;
    if (wanted) return s.cdn && s.cdn.ip === s.host ? null : "name";
    return s.cdn ? "remove" : null;
  }

  async tick(nowSec: number): Promise<number> {
    let changed = 0;
    for (const s of this.store.allServers()) {
      const job = this.work(s);
      if (!job) continue;
      try {
        if (job === "name") {
          const host = s.cdn?.host ?? `${relayLabel()}.${this.domain}`;
          const record = await this.dns.upsert(host, s.host, s.cdn?.record ?? null);
          this.store.setCdn(s.id, { host, ip: s.host, record });
        } else {
          await this.dns.remove(s.cdn!.record);
          this.store.setCdn(s.id, null);
        }
        changed++;
        const f = this.failing.get(s.id);
        if (f?.alerted) await this.notify(`✅ Relay for ${s.id} works again (${job === "name" ? "CDN name up to date" : "CDN name removed"})`);
        this.failing.delete(s.id);
      } catch (e) {
        const f = this.failing.get(s.id) ?? { since: nowSec, alerted: false };
        this.failing.set(s.id, f);
        const why = e instanceof Error ? e.message : String(e);
        console.error(`relay ${s.id}: ${why}`);
        if (!f.alerted && nowSec - f.since >= CDN_ALERT_AFTER_SECONDS) {
          f.alerted = true;
          await this.notify(`⚠️ Relay for ${s.id}: couldn't ${job === "name" ? "point its CDN name at the server" : "remove its CDN name"} for 30 minutes (${why})`);
        }
      }
    }
    return changed;
  }
}
