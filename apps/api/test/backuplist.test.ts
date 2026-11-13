import { createDecipheriv, createPublicKey, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { PASSWORD_PLACEHOLDER, publicKeyOf, signingKeyFromSeed, slotOf, UUID_PLACEHOLDER } from "../src/backuplist.ts";
import { ADMIN, harness } from "./harness.ts";

const SEED = "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"; // RFC 8032 test key 1
const MIRRORS = ["https://mirror-a.example/umbra-list.json", "https://mirror-b.example/umbra-list.json"];

function decrypt(keyB64: string, blob: string) {
  const raw = Buffer.from(blob, "base64");
  const d = createDecipheriv("aes-256-gcm", Buffer.from(keyB64, "base64"), raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(raw.length - 16));
  return JSON.parse(Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]).toString("utf8"));
}

async function setup() {
  const t = harness({ config: { listSigningKey: SEED, listMirrors: MIRRORS } });
  await t.server("s1", { name: "Tokyo" });
  await t.server("s2", { name: "Seoul", host: "198.51.100.8" });
  await t.server("p1", { group_id: "g2", name: "Elsewhere", host: "203.0.113.50" });
  await t.call("PUT", "/internal/onboarding/ob1", {
    token: ADMIN,
    body: { name: "Sign-up", host: "192.0.2.9", links: ["vless://11111111-2222-3333-4444-555555555555@192.0.2.9:443?type=tcp&security=reality#Sign-up"] },
  });
  const c = await t.customer();
  const servers = (await t.call("GET", "/v1/servers", { token: c.token })).json;
  return { t, c, servers };
}

describe("backup server lists", () => {
  it("hand each account its group's key and its own credentials", async () => {
    const { servers } = await setup();
    expect(Buffer.from(servers.backup.key, "base64")).toHaveLength(32);
    expect(servers.device).toEqual({ uuid: expect.stringMatching(/^[0-9a-f-]{36}$/), hy2_password: expect.stringMatching(/^[0-9a-f]{32}$/) });
  });

  it("are signed, list the mirrors and sign-up servers, and give a group exactly its own servers", async () => {
    const { t, servers } = await setup();
    const r = await t.call("GET", "/v1/list");
    expect(r.status).toBe(200);
    const { payload, sig } = r.json;
    // the apps are built with the raw public key; RFC 8032's test vector pins the derivation
    expect(Buffer.from(publicKeyOf(signingKeyFromSeed(SEED)), "base64").toString("hex")).toBe(
      "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a",
    );
    const pub = createPublicKey(signingKeyFromSeed(SEED));
    expect(verify(null, Buffer.from(payload), pub, Buffer.from(sig, "base64"))).toBe(true);
    expect(verify(null, Buffer.from(payload + "x"), pub, Buffer.from(sig, "base64"))).toBe(false);

    const list = JSON.parse(Buffer.from(payload, "base64").toString("utf8"));
    expect(list).toMatchObject({ v: 1, issued_at: t.nowSec(), expires_at: t.nowSec() + 7 * 86400, mirrors: MIRRORS });
    expect(list.onboarding).toEqual([expect.stringContaining("@192.0.2.9:443")]);
    expect(Object.keys(list.groups)).toHaveLength(2); // g1 and g2, under slots that don't name them

    const mine = decrypt(servers.backup.key, list.groups[slotOf(servers.backup.key)]);
    expect(mine.servers.map((s: { id: string }) => s.id).sort()).toEqual(["s1", "s2"]);
    // with this device's credentials filled in, the links are exactly the ones the API hands out
    const filled = mine.servers
      .flatMap((s: { links: string[] }) => s.links)
      .map((l: string) => l.replaceAll(UUID_PLACEHOLDER, servers.device.uuid).replaceAll(PASSWORD_PLACEHOLDER, servers.device.hy2_password));
    expect(filled.sort()).toEqual(servers.servers.flatMap((s: { links: string[] }) => s.links).sort());
    // the other group's part can't be read with this key
    const other = Object.entries(list.groups).find(([slot]) => slot !== slotOf(servers.backup.key))![1] as string;
    expect(() => decrypt(servers.backup.key, other)).toThrow();
  });

  it("leave out servers that are leaving, and are rebuilt every few minutes", async () => {
    const { t, servers } = await setup();
    await t.call("POST", "/internal/servers/s2/drain", { token: ADMIN, body: { minutes: 30 } });
    t.clock += 6 * 60_000;
    const list = JSON.parse(Buffer.from((await t.call("GET", "/v1/list")).json.payload, "base64").toString("utf8"));
    expect(list.issued_at).toBe(t.nowSec());
    expect(decrypt(servers.backup.key, list.groups[slotOf(servers.backup.key)]).servers.map((s: { id: string }) => s.id)).toEqual(["s1"]);
  });

  it("are rebuilt as soon as the servers change, each newer than the last", async () => {
    const { t, servers } = await setup();
    const read = async () => JSON.parse(Buffer.from((await t.call("GET", "/v1/list")).json.payload, "base64").toString("utf8"));
    const first = await read();
    expect((await read()).issued_at).toBe(first.issued_at); // nothing changed: the same list
    await t.server("s3", { name: "Osaka", host: "198.51.100.9" });
    const second = await read();
    expect(second.issued_at).toBeGreaterThan(first.issued_at); // the same second, still newer
    expect(decrypt(servers.backup.key, second.groups[slotOf(servers.backup.key)]).servers.map((s: { id: string }) => s.id).sort()).toEqual([
      "s1",
      "s2",
      "s3",
    ]);
  });

  it("are public, cacheable, and off without a signing key", async () => {
    const { t } = await setup();
    const res = await t.app.request("/v1/list");
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");
    expect((await t.app.request("/v1/account")).headers.get("cache-control")).toBe("no-store");
    const off = harness();
    expect((await off.call("GET", "/v1/list")).status).toBe(404);
    const c = await off.customer();
    await off.server("s1");
    expect((await off.call("GET", "/v1/servers", { token: c.token })).json.backup).toBeNull();
  });
});
