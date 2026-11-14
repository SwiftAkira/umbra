import { createDecipheriv, createPublicKey, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { certMessage, checkListCert, makeListCert, PASSWORD_PLACEHOLDER, publicKeyFromRaw, publicKeyOf, signingKeyFromSeed, slotOf, UUID_PLACEHOLDER } from "../src/backuplist.ts";
import { ConfigError, loadConfig } from "../src/config.ts";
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

  describe("with a root key kept off the server", () => {
    const ROOT = "4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb"; // RFC 8032 test key 2
    const signing = signingKeyFromSeed(SEED);
    const root = signingKeyFromSeed(ROOT);
    const until = Math.floor(Date.parse("2027-02-01T00:00:00Z") / 1000);

    it("attaches the root's certificate for the signing key to every list", async () => {
      const cert = makeListCert(root, publicKeyOf(signing), until);
      const t = harness({ config: { listSigningKey: SEED, listCert: cert, listMirrors: MIRRORS } });
      await t.server("s1");
      const list = (await t.call("GET", "/v1/list")).json;
      expect(list.cert).toEqual({ key: publicKeyOf(signing), not_after: until, sig: cert.sig });
      // What an app built with the root key does: the root vouches for the key, the key signed the list
      expect(verify(null, certMessage(list.cert.key, list.cert.not_after), createPublicKey(root), Buffer.from(list.cert.sig, "base64"))).toBe(true);
      expect(verify(null, Buffer.from(list.payload), publicKeyFromRaw(list.cert.key), Buffer.from(list.sig, "base64"))).toBe(true);
      // The root never signed the list itself, and a later date isn't what it vouched for
      expect(verify(null, Buffer.from(list.payload), createPublicKey(root), Buffer.from(list.sig, "base64"))).toBe(false);
      expect(verify(null, certMessage(list.cert.key, list.cert.not_after + 86400), createPublicKey(root), Buffer.from(list.cert.sig, "base64"))).toBe(false);
      // Without one, lists look as they always did
      const plain = harness({ config: { listSigningKey: SEED } });
      await plain.server("s1");
      expect((await plain.call("GET", "/v1/list")).json.cert).toBeUndefined();
    });

    it("refuses a certificate that isn't for this signing key, or was damaged", () => {
      const base = { UMBRA_PEPPER: "p".repeat(40), UMBRA_ADMIN_TOKEN: "a".repeat(40), PADDLE_WEBHOOK_SECRET: "s".repeat(20), UMBRA_LIST_SIGNING_KEY: SEED };
      const cert = makeListCert(root, publicKeyOf(signing), until);
      expect(loadConfig({ ...base, UMBRA_LIST_CERT: JSON.stringify(cert) }).listCert).toEqual(cert);
      expect(loadConfig(base).listCert).toBeNull();
      const other = makeListCert(root, publicKeyOf(root), until);
      expect(() => loadConfig({ ...base, UMBRA_LIST_CERT: JSON.stringify(other) })).toThrow(/different signing key/);
      expect(() => loadConfig({ ...base, UMBRA_LIST_CERT: JSON.stringify({ ...cert, not_after: until + 1 }) })).toThrow(/signature/);
      expect(() => loadConfig({ ...base, UMBRA_LIST_CERT: JSON.stringify({ ...cert, root: publicKeyOf(signing) }) })).toThrow(/signature/);
      expect(() => loadConfig({ ...base, UMBRA_LIST_CERT: "{not json" })).toThrow(ConfigError);
      expect(() => loadConfig({ ...base, UMBRA_LIST_CERT: "{}" })).toThrow(/delegate/);
      expect(() => loadConfig({ ...base, UMBRA_LIST_SIGNING_KEY: "", UMBRA_LIST_CERT: JSON.stringify(cert) })).toThrow(/UMBRA_LIST_SIGNING_KEY/);
      expect(() => checkListCert(null, signing)).toThrow();
    });

    it("is made on the owners' own computer: list-cli.ts delegate", () => {
      const run = (args: string[], env: Record<string, string> = {}) =>
        execFileSync(process.execPath, ["--disable-warning=ExperimentalWarning", "src/list-cli.ts", ...args], { env: { ...process.env, ...env }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      const out = run(["delegate", publicKeyOf(signing), "30"], { UMBRA_LIST_ROOT_SEED: ROOT });
      const cert = checkListCert(JSON.parse(out.trim().replace(/^UMBRA_LIST_CERT=/, "")), signing);
      expect(cert.root).toBe(publicKeyOf(root));
      expect(cert.not_after - Date.now() / 1000).toBeGreaterThan(29 * 86400);
      expect(cert.not_after - Date.now() / 1000).toBeLessThan(31 * 86400);
      expect(() => run(["delegate", publicKeyOf(signing)])).toThrow(); // no root seed
      expect(() => run(["delegate", "not-a-key"], { UMBRA_LIST_ROOT_SEED: ROOT })).toThrow();
      expect(run(["keygen"])).toMatch(/^UMBRA_LIST_SIGNING_KEY=[0-9a-f]{64}\nUMBRA_LIST_KEY=[A-Za-z0-9+/]{43}=\n$/);
    });
  });
});
