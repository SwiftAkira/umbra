import { describe, expect, it } from "vitest";
import { CDN_ALERT_AFTER_SECONDS, CdnNamer, cloudflareDns } from "../src/cdn.ts";
import { loadConfig } from "../src/config.ts";
import { userData } from "../src/rotation.ts";
import { ADMIN, harness } from "./harness.ts";

const ZONE = "0123456789abcdef0123456789abcdef";

/** Cloudflare's DNS API, as far as relays use it */
function fakeCloudflare() {
  const records = new Map<string, { type: string; name: string; content: string; proxied: boolean; comment: string }>();
  const calls: string[] = [];
  let down = false;
  let n = 0;
  const fetch = (async (url: string, init: RequestInit) => {
    const u = new URL(url);
    calls.push(`${init.method} ${u.pathname}`);
    if (down) return Response.json({ success: false, errors: [{ code: 10000, message: "Authentication error" }] }, { status: 403 });
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer cf-token");
    const m = /^\/client\/v4\/zones\/([0-9a-f]+)\/dns_records(?:\/(\w+))?$/.exec(u.pathname);
    if (!m || m[1] !== ZONE) return Response.json({ success: false }, { status: 404 });
    const id = m[2];
    if (init.method === "POST") {
      const rec = JSON.parse(String(init.body));
      const newId = `rec${++n}`;
      records.set(newId, rec);
      return Response.json({ success: true, result: { id: newId, ...rec } });
    }
    if (!id || !records.has(id)) return Response.json({ success: false, errors: [{ code: 81044, message: "Record does not exist." }] }, { status: 404 });
    if (init.method === "PATCH") {
      records.set(id, { ...records.get(id)!, ...JSON.parse(String(init.body)) });
      return Response.json({ success: true, result: { id } });
    }
    if (init.method === "DELETE") {
      records.delete(id);
      return Response.json({ success: true, result: { id } });
    }
    return Response.json({ success: false }, { status: 405 });
  }) as unknown as typeof globalThis.fetch;
  return { records, calls, fetch, setDown: (d: boolean) => (down = d) };
}

async function setup() {
  const t = harness();
  const cf = fakeCloudflare();
  const dns = cloudflareDns({ token: "cf-token", zoneId: ZONE, fetch: cf.fetch });
  const namer = new CdnNamer(t.store, dns, "r.example.net", async (m) => void t.sent.push(m));
  await t.server("s1", { cdn_port: 2053, cdn_path: "/a1b2c3d4e5f6" });
  await t.server("s2", { host: "198.51.100.8" }); // no relay
  return { t, cf, namer, tick: () => namer.tick(t.nowSec()) };
}

describe("CDN relays", () => {
  it("get a random name of their own, proxied, pointing at the server", async () => {
    const { t, cf, tick } = await setup();
    expect(await tick()).toBe(1);
    expect(await tick()).toBe(0); // nothing to do
    const [rec] = [...cf.records.values()];
    expect(rec).toEqual({ type: "A", name: expect.stringMatching(/^[a-z2-9]{12}\.r\.example\.net$/), content: "198.51.100.7", ttl: 1, proxied: true, comment: "Umbra relay" });
    expect(t.store.serverById("s1")!.cdn).toEqual({ host: rec!.name, ip: "198.51.100.7", record: "rec1" });
    expect(t.store.serverById("s2")!.cdn).toBeNull();

    // the Relay link, with the CDN name, the relay's port and path
    const c = await t.customer();
    const links = (await t.call("GET", "/v1/servers", { token: c.token })).json.servers.find((s: { id: string }) => s.id === "s1").links as string[];
    const relay = links.find((l) => l.endsWith("%C2%B7%20Relay"))!;
    expect(relay).toMatch(
      new RegExp(`^vless://[0-9a-f-]{36}@${rec!.name}:2053\\?type=xhttp&security=tls&encryption=none&path=%2Fa1b2c3d4e5f6&host=${rec!.name}&mode=packet-up&sni=${rec!.name}&fp=chrome&alpn=h2%2Chttp%2F1.1#`),
    );
    expect(links).toHaveLength(4);
    const listing = (await t.call("GET", "/internal/servers", { token: ADMIN })).json.servers;
    expect(listing.find((s: { id: string }) => s.id === "s1").relay).toEqual({ port: 2053, name: rec!.name, points_at: "198.51.100.7" });
    expect(listing.find((s: { id: string }) => s.id === "s2").relay).toBeNull();
  });

  it("follow the server to a new address, and go when it's retired", async () => {
    const { t, cf, tick } = await setup();
    await tick();
    const name = t.store.serverById("s1")!.cdn!.host;
    await t.call("POST", "/agent/address", { token: t.agents.s1, body: { host: "203.0.113.70" } });
    expect(await tick()).toBe(1);
    expect([...cf.records.values()]).toMatchObject([{ name, content: "203.0.113.70" }]); // same name, new address
    expect(cf.calls.at(-1)).toBe(`PATCH /client/v4/zones/${ZONE}/dns_records/rec1`);

    // Draining: customers still use it, so the name stays until it's retired
    await t.call("POST", "/internal/servers/s1/drain", { token: ADMIN, body: { minutes: 10 } });
    expect(await tick()).toBe(0);
    t.clock += 11 * 60_000;
    t.store.retireDrained(t.nowSec());
    expect(await tick()).toBe(1);
    expect(cf.records.size).toBe(0);
    expect(t.store.serverById("s1")!.cdn).toBeNull();
  });

  it("make the record again if someone deleted it by hand", async () => {
    const { t, cf, tick } = await setup();
    await tick();
    cf.records.clear();
    await t.call("POST", "/agent/address", { token: t.agents.s1, body: { host: "203.0.113.71" } });
    await tick();
    expect([...cf.records.keys()]).toEqual(["rec2"]);
    expect(t.store.serverById("s1")!.cdn!.record).toBe("rec2");
  });

  it("alert once when Cloudflare refuses for half an hour, and when it works again", async () => {
    const { t, cf, tick } = await setup();
    cf.setDown(true);
    expect(await tick()).toBe(0);
    t.clock += (CDN_ALERT_AFTER_SECONDS - 60) * 1000;
    await tick();
    expect(t.sent).toEqual([]);
    t.clock += 60_000;
    await tick();
    await tick();
    expect(t.sent).toEqual(["⚠️ Relay for s1: couldn't point its CDN name at the server for 30 minutes (Cloudflare said 403: Authentication error)"]);
    cf.setDown(false);
    await tick();
    expect(t.sent[1]).toBe("✅ Relay for s1 works again (CDN name up to date)");
  });

  it("are checked when a server registers, and carried over when it's replaced", async () => {
    const { t } = await setup();
    const bad = await t.call("PUT", "/internal/servers/s3", { token: ADMIN, body: { group_id: "g1", ...serverBody(), cdn_port: 2053 } });
    expect(bad.status).toBe(400);
    expect(bad.json.missing).toContain("cdn_path");
    const bad2 = await t.call("PUT", "/internal/servers/s3", { token: ADMIN, body: { group_id: "g1", ...serverBody(), cdn_port: 2053, cdn_path: "no slash" } });
    expect(bad2.json.missing).toContain("cdn_path");
    const script = userData({ installerUrl: "https://x.example/i.sh", apiUrl: "https://api.example.com", enrollToken: "umbe_x", name: "Tokyo", hopPorts: null, cdnPort: 2053, sshPublicKey: null });
    expect(script).toMatch(/bash "\$f" install\nbash "\$f" cdn on 2053\nbash "\$f" fleet enroll/);
    expect(userData({ installerUrl: "https://x.example/i.sh", apiUrl: "https://api.example.com", enrollToken: "umbe_x", name: "Tokyo", hopPorts: null, sshPublicKey: null })).not.toContain("cdn on");
  });

  it("need all three settings", () => {
    const base = { UMBRA_PEPPER: "p".repeat(40), UMBRA_ADMIN_TOKEN: "a".repeat(40), PADDLE_WEBHOOK_SECRET: "s".repeat(20) };
    expect(loadConfig(base).cdn).toBeNull();
    expect(() => loadConfig({ ...base, CLOUDFLARE_API_TOKEN: "t" })).toThrow(/all three/);
    expect(() => loadConfig({ ...base, CLOUDFLARE_API_TOKEN: "t", UMBRA_CDN_ZONE_ID: "zone", UMBRA_CDN_DOMAIN: "r.example.net" })).toThrow(/zone's id/);
    expect(loadConfig({ ...base, CLOUDFLARE_API_TOKEN: "t", UMBRA_CDN_ZONE_ID: ZONE, UMBRA_CDN_DOMAIN: "R.Example.net." }).cdn).toEqual({
      token: "t",
      zoneId: ZONE,
      domain: "r.example.net",
      baseUrl: null,
    });
  });
});

function serverBody() {
  return {
    name: "Osaka",
    host: "198.51.100.9",
    port: 443,
    reality_sni: "www.example.com",
    reality_pbk: "k",
    reality_sid: "ab",
    xhttp_path: "/x",
    hy2_obfs: "o",
    hy2_pin: "p",
  };
}
