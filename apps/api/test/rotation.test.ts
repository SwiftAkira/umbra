import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { ROTATION, shq, successorId, userData } from "../src/rotation.ts";
import { ADMIN, DAY, FakeProvider, harness, serverInfo } from "./harness.ts";

const MIN = 60_000;
const placement = (id = "vm-old", provider = "hetzner") => ({ placement: { provider, provider_id: id, region: "sin", size: "cpx11" } });

/** The enrollment token in a cloud-init script */
const enrollToken = (script: string) => /fleet enroll '[^']+' '(umbe_[\w-]+)'/.exec(script)![1];

describe("enrollment", () => {
  it("lets a new server register itself once, in the group the admin chose", async () => {
    const t = harness();
    const e = await t.call("POST", "/internal/enrollments", { token: ADMIN, body: { server_id: "tokyo-3", group_id: "g1", premium: true } });
    expect(e.status).toBe(201);
    expect(e.json.command).toBe(`sudo umbra fleet enroll https://api.umbra.example ${e.json.enroll_token}`);

    // a broken request doesn't use the token up
    expect((await t.call("POST", "/agent/enroll", { token: e.json.enroll_token, body: { host: "x" } })).status).toBe(400);
    // the server can't pick its own group or premium routes
    const r = await t.call("POST", "/agent/enroll", { token: e.json.enroll_token, body: serverInfo("198.51.100.20", { group_id: "other", premium: false }) });
    expect(r.status).toBe(201);
    expect(r.json.server_id).toBe("tokyo-3");
    expect(r.json.agent_token).toMatch(/^umbs_/);
    expect(t.store.serverById("tokyo-3")).toMatchObject({ groupId: "g1", premium: true, host: "198.51.100.20", active: true });
    expect((await t.call("GET", "/agent/users", { token: r.json.agent_token })).status).toBe(200);

    // single use
    expect((await t.call("POST", "/agent/enroll", { token: e.json.enroll_token, body: serverInfo("198.51.100.21") })).status).toBe(403);
    expect((await t.call("POST", "/agent/enroll", { token: "umbe_made_up", body: serverInfo("198.51.100.21") })).status).toBe(403);
  });

  it("expires after two hours", async () => {
    const t = harness();
    const e = await t.call("POST", "/internal/enrollments", { token: ADMIN, body: { server_id: "s9", group_id: "g1" } });
    t.clock += ROTATION.enrollSeconds * 1000 + 1000;
    expect((await t.call("POST", "/agent/enroll", { token: e.json.enroll_token, body: serverInfo("198.51.100.20") })).status).toBe(403);
  });

  it("needs the admin token and sane ids", async () => {
    const t = harness();
    expect((await t.call("POST", "/internal/enrollments", { body: { server_id: "s1", group_id: "g1" } })).status).toBe(403);
    expect((await t.call("POST", "/internal/enrollments", { token: ADMIN, body: { server_id: "../x", group_id: "g1" } })).status).toBe(400);
    expect((await t.call("POST", "/internal/enrollments", { token: ADMIN, body: { server_id: "s1" } })).status).toBe(400);
  });

  it("refuses an address in a /24 where one of ours was just blocked", async () => {
    const t = harness();
    await t.server("s1", { host: "198.51.100.7" });
    t.store.markBlocked("s1", t.nowSec());
    const e = await t.call("POST", "/internal/enrollments", { token: ADMIN, body: { server_id: "s2", group_id: "g1" } });
    const r = await t.call("POST", "/agent/enroll", { token: e.json.enroll_token, body: serverInfo("198.51.100.99") });
    expect(r).toMatchObject({ status: 409, json: { error: "blocked_range" } });
    expect(t.store.serverById("s2")).toBeNull();
    // a month later the range is fine again
    t.clock += 31 * DAY * 1000;
    const e2 = await t.call("POST", "/internal/enrollments", { token: ADMIN, body: { server_id: "s2", group_id: "g1" } });
    expect((await t.call("POST", "/agent/enroll", { token: e2.json.enroll_token, body: serverInfo("198.51.100.99") })).status).toBe(201);
  });

  it("validates addresses", async () => {
    const t = harness();
    for (const host of ["198.51.100.7", "2001:db8::7", "vpn.example.com"]) {
      expect((await t.call("PUT", "/internal/servers/s1", { token: ADMIN, body: { group_id: "g1", ...serverInfo(host) } })).status).toBe(200);
    }
    for (const host of ["999.1.1.1", "not a host", "-x.example.com", "a.b"]) {
      expect((await t.call("PUT", "/internal/servers/s1", { token: ADMIN, body: { group_id: "g1", ...serverInfo(host) } })).status).toBe(400);
    }
  });
});

describe("a server's address changing in place", () => {
  it("updates the links and drops the blocked mark", async () => {
    const t = harness();
    await t.server("s1");
    const c = await t.customer();
    t.store.markBlocked("s1", t.nowSec());
    const r = await t.call("POST", "/agent/address", { token: t.agents.s1, body: { host: "192.0.2.44" } });
    expect(r).toMatchObject({ status: 200, json: { ok: true, blocked_range: false } });
    expect(t.store.serverById("s1")).toMatchObject({ host: "192.0.2.44", blockedAt: null });
    const links = (await t.call("GET", "/v1/servers", { token: c.token })).json.servers[0].links;
    expect(links.every((l: string) => l.includes("@192.0.2.44:"))).toBe(true);
    expect((await t.call("POST", "/agent/address", { token: t.agents.s1, body: { host: "$(reboot)" } })).status).toBe(400);
    expect((await t.call("POST", "/agent/address", { body: { host: "192.0.2.45" } })).status).toBe(403);
  });
});

describe("draining", () => {
  it("takes a server out of the lists at once, and its customers off later", async () => {
    const t = harness();
    await t.server("s1");
    await t.server("s2");
    const c = await t.customer();
    expect(await t.listed(c.token)).toEqual(["s1", "s2"]);
    const d = (await t.call("POST", "/internal/servers/s1/drain", { token: ADMIN, body: { minutes: 30 } })).json;
    expect(d.retire_at).toBe(new Date(t.clock + 30 * MIN).toISOString());
    expect(await t.listed(c.token)).toEqual(["s2"]);
    expect(await t.users("s1")).toHaveLength(1); // still connected
    t.clock += 31 * MIN;
    expect(await t.users("s1")).toEqual([]);
    expect(t.store.retireDrained(t.nowSec())).toBe(1);
    expect(t.store.serverById("s1")?.active).toBe(false);
  });

  it("right away with 0 minutes, and an earlier time wins", async () => {
    const t = harness();
    await t.server("s1");
    await t.server("s2");
    await t.call("POST", "/internal/servers/s1/drain", { token: ADMIN, body: { minutes: 60 } });
    await t.call("POST", "/internal/servers/s1/drain", { token: ADMIN, body: { minutes: 0 } });
    expect(t.store.serverById("s1")?.active).toBe(false);
    expect((await t.call("POST", "/internal/servers/s1/drain", { token: ADMIN, body: { minutes: 5 } })).status).toBe(404);
    expect((await t.call("POST", "/internal/servers/s2/drain", { token: ADMIN, body: { minutes: -1 } })).status).toBe(400);
  });

  it("doesn't send new accounts to a group whose servers are all leaving", async () => {
    const t = harness();
    await t.server("s1");
    await t.call("POST", "/internal/servers/s1/drain", { token: ADMIN, body: { minutes: 30 } });
    const c = await t.customer();
    expect((await t.call("GET", "/v1/servers", { token: c.token })).status).toBe(503);
  });
});

describe("blocked reports from apps", () => {
  it("marks a server blocked once two accounts can't reach it, and alerts once", async () => {
    const t = harness();
    await t.server("s1");
    await t.server("s2");
    const a = await t.customer();
    const b = await t.customer();
    await t.listed(a.token);
    await t.listed(b.token); // both in group g1 now
    const report = (token: string, id = "s1") => t.call("POST", `/v1/servers/${id}/unreachable`, { token });
    expect((await report(a.token)).status).toBe(202);
    expect((await report(a.token)).status).toBe(202); // the same account twice counts once
    expect(t.store.serverById("s1")?.blockedAt).toBeNull();
    expect((await report(b.token)).status).toBe(202);
    expect(t.store.serverById("s1")?.blockedAt).toBe(t.nowSec());
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]).toContain("looks blocked");
    expect(t.sent[0]).toContain("sudo umbra address auto"); // no provider set up: fix by hand
    expect((await report(b.token)).status).toBe(202);
    expect(t.sent).toHaveLength(1);
    // the /24 is remembered, nothing about who reported
    expect(t.store.inBlockedRange("198.51.100.200", t.nowSec() - 60)).toBe(true);
  });

  it("forgets reports after an hour", async () => {
    const t = harness();
    await t.server("s1");
    const a = await t.customer();
    const b = await t.customer();
    await t.listed(a.token);
    await t.listed(b.token);
    await t.call("POST", "/v1/servers/s1/unreachable", { token: a.token });
    t.clock += 61 * MIN;
    await t.call("POST", "/v1/servers/s1/unreachable", { token: b.token });
    expect(t.store.serverById("s1")?.blockedAt).toBeNull();
  });

  it("needs only one report in a group with one paying account", async () => {
    const t = harness();
    await t.server("s1");
    const a = await t.customer();
    await t.listed(a.token);
    await t.call("POST", "/v1/servers/s1/unreachable", { token: a.token });
    expect(t.store.serverById("s1")?.blockedAt).not.toBeNull();
  });

  it("only takes reports about the account's own servers, from paying accounts, a few an hour", async () => {
    const t = harness();
    await t.server("s1");
    await t.server("p1", { group_id: "g2" });
    const a = await t.customer();
    await t.listed(a.token);
    expect((await t.call("POST", "/v1/servers/p1/unreachable", { token: a.token })).status).toBe(404);
    expect((await t.call("POST", "/v1/servers/nope/unreachable", { token: a.token })).status).toBe(404);
    expect((await t.call("POST", "/v1/servers/s1/unreachable")).status).toBe(401);
    for (let i = 0; i < 8; i++) await t.call("POST", "/v1/servers/p1/unreachable", { token: a.token });
    expect((await t.call("POST", "/v1/servers/s1/unreachable", { token: a.token })).status).toBe(429);
    const number = (await t.call("POST", "/v1/accounts")).json.account_number;
    const unpaid = (await t.call("POST", "/v1/login", { body: { account_number: number } })).json.device_token;
    expect((await t.call("POST", "/v1/servers/s1/unreachable", { token: unpaid })).status).toBe(402);
  });
});

describe("rotation", () => {
  /** A fleet of one rotatable server with a customer on it */
  async function setup(o: Parameters<typeof harness>[0] = {}) {
    const provider = new FakeProvider();
    const t = harness({ providers: [provider], ...o });
    await t.server("tokyo-1", { hop_ports: "20000-20255" });
    expect((await t.call("PATCH", "/internal/servers/tokyo-1", { token: ADMIN, body: placement() })).status).toBe(200);
    await t.server("tokyo-2");
    const c = await t.customer();
    expect(await t.listed(c.token)).toEqual(["tokyo-1", "tokyo-2"]);
    return { t, provider, c };
  }

  /** What the new server does on first boot: enroll with the token from its script, then sync */
  async function boot(t: ReturnType<typeof harness>, script: string, host = "203.0.113.80") {
    const r = await t.call("POST", "/agent/enroll", { token: enrollToken(script), body: serverInfo(host) });
    if (r.status !== 201) return r;
    t.agents[r.json.server_id] = r.json.agent_token;
    await t.users(r.json.server_id);
    return r;
  }

  it("replaces a server make-before-break, then deletes the old one", async () => {
    const { t, provider, c } = await setup();
    const started = await t.call("POST", "/internal/servers/tokyo-1/rotate", { token: ADMIN });
    expect(started.status).toBe(202);
    expect(started.json).toMatchObject({ old_server: "tokyo-1", new_server: "tokyo-1-r2611131200", reason: "manual" });
    await t.rotator!.tick();

    // ordered at the same provider, region and size, with a script that installs and enrolls
    expect(provider.created).toHaveLength(1);
    const vm = provider.created[0]!;
    expect(vm).toMatchObject({ label: "umbra-tokyo-1-r2611131200", region: "sin", size: "cpx11" });
    expect(vm.userData).toContain("UMBRA_NAME='Tokyo tokyo-1'");
    expect(vm.userData).toContain("UMBRA_HOP_PORTS='20000-20255'");
    expect(vm.userData).toContain("'https://umbra.example/install.sh'");
    expect(vm.userData).toContain("fleet enroll 'https://api.umbra.example' 'umbe_");

    // not live yet: the old one stays
    await t.rotator!.tick();
    expect(await t.listed(c.token)).toEqual(["tokyo-1", "tokyo-2"]);

    t.clock += 3 * MIN;
    expect((await boot(t, vm.userData)).status).toBe(201);
    expect((await t.listed(c.token)).sort()).toEqual(["tokyo-1", "tokyo-1-r2611131200", "tokyo-2"]);
    await t.rotator!.tick();
    // live: the old one leaves the lists but keeps its customers for a while
    expect((await t.listed(c.token)).sort()).toEqual(["tokyo-1-r2611131200", "tokyo-2"]);
    expect(await t.users("tokyo-1")).toHaveLength(1);
    expect(t.store.serverById("tokyo-1-r2611131200")?.placement).toEqual({ provider: "hetzner", providerId: "vm-1", region: "sin", size: "cpx11" });

    t.clock += 44 * MIN;
    await t.rotator!.tick();
    expect(provider.destroyed).toEqual([]);
    t.clock += 2 * MIN;
    await t.rotator!.tick();
    expect(provider.destroyed).toEqual(["vm-old"]);
    expect(await t.users("tokyo-1")).toEqual([]);
    expect(t.store.serverById("tokyo-1")?.active).toBe(false);
    const rotations = (await t.call("GET", "/internal/rotations", { token: ADMIN })).json.rotations;
    expect(rotations).toEqual([expect.objectContaining({ state: "done", old_server: "tokyo-1", new_server: "tokyo-1-r2611131200" })]);
    expect(t.sent).toEqual([expect.stringContaining("is replaced by tokyo-1-r2611131200")]);

    // and the new one can be replaced in turn, without its id growing
    t.clock += DAY * 1000;
    const again = await t.call("POST", "/internal/servers/tokyo-1-r2611131200/rotate", { token: ADMIN });
    expect(again.json.new_server).toBe("tokyo-1-r2611141249");
  });

  it("tries a new server again when ordering fails, and gives up after three", async () => {
    const { t, provider } = await setup();
    provider.failCreate = 2;
    t.rotator!.start("tokyo-1", "manual");
    await t.rotator!.tick();
    await t.rotator!.tick();
    await t.rotator!.tick();
    expect(provider.created).toHaveLength(1);
    expect(provider.created[0]!.label).toBe("umbra-tokyo-1-r2611131200-3");
    expect(t.store.openRotations()[0]).toMatchObject({ state: "waiting", attempts: 2 });

    const { t: t2, provider: p2 } = await setup();
    p2.failCreate = 3;
    t2.rotator!.start("tokyo-1", "manual");
    for (let i = 0; i < 4; i++) await t2.rotator!.tick();
    expect(t2.store.recentRotations(1)[0]).toMatchObject({ state: "failed", attempts: 3 });
    expect(t2.sent[0]).toContain("failed");
    expect(t2.sent[0]).toContain("quota exceeded");
    expect(await t2.listed((await t2.customer()).token)).toContain("tokyo-1"); // the old one is untouched
  });

  it("waits six hours before trying a server again after its rotation failed", async () => {
    const { t, provider, c } = await setup();
    provider.failCreate = 3;
    await t.call("POST", "/v1/servers/tokyo-1/unreachable", { token: c.token });
    for (let i = 0; i < 4; i++) await t.rotator!.tick();
    expect(t.store.recentRotations(5).map((r) => r.state)).toEqual(["failed"]);
    for (let i = 0; i < 5; i++) await t.rotator!.tick();
    expect(t.store.recentRotations(5)).toHaveLength(1);
    expect(t.sent.filter((m) => m.includes("not rotating it again today"))).toEqual([]);
    t.clock += 6 * 3600_000 + MIN;
    await t.rotator!.tick();
    expect(provider.created).toHaveLength(1);
    expect(t.store.openRotations()[0]).toMatchObject({ oldServer: "tokyo-1", reason: "blocked", state: "waiting" });
  });

  it("throws away a new server that doesn't join in time", async () => {
    const { t, provider } = await setup();
    t.rotator!.start("tokyo-1", "manual");
    await t.rotator!.tick();
    t.clock += 21 * MIN;
    await t.rotator!.tick();
    expect(provider.destroyed).toEqual(["vm-1"]);
    expect(t.store.openRotations()[0]).toMatchObject({ state: "creating", attempts: 1 });
    // its token is no use any more
    expect((await boot(t, provider.created[0]!.userData)).status).toBe(403);
    await t.rotator!.tick();
    expect(provider.created).toHaveLength(2);
  });

  it("orders another server at once when the address it got is in a blocked /24", async () => {
    const { t, provider } = await setup();
    await t.server("old-blocked", { host: "203.0.113.5" });
    t.store.markBlocked("old-blocked", t.nowSec());
    t.rotator!.start("tokyo-1", "manual");
    await t.rotator!.tick();
    expect((await boot(t, provider.created[0]!.userData, "203.0.113.80")).status).toBe(409);
    await t.rotator!.tick();
    expect(provider.destroyed).toEqual(["vm-1"]);
    await t.rotator!.tick();
    expect(provider.created).toHaveLength(2);
    expect((await boot(t, provider.created[1]!.userData, "192.0.2.80")).status).toBe(201);
    await t.rotator!.tick();
    expect(t.store.openRotations()[0]?.state).toBe("draining");
  });

  it("replaces blocked servers by itself, quickly, but not endlessly", async () => {
    const { t, provider, c } = await setup();
    await t.call("POST", "/v1/servers/tokyo-1/unreachable", { token: c.token });
    expect(t.sent[0]).toContain("Replacing it");
    await t.rotator!.tick();
    expect(t.store.openRotations()[0]).toMatchObject({ oldServer: "tokyo-1", reason: "blocked" });
    await boot(t, provider.created[0]!.userData);
    await t.rotator!.tick();
    // drains in 10 minutes rather than 45: nobody behind the block is using it anyway
    expect(t.store.serverById("tokyo-1")?.retireAt).toBe(t.nowSec() + ROTATION.blockedDrainMinutes * 60);

    // a group whose servers keep getting blocked is left alone after 4 a day (likely a censor's account)
    const fresh = () => t.store.allServers().filter((s) => s.active && s.retireAt === null && s.id.startsWith("tokyo-1-r"))[0]!.id;
    for (let i = 0; i < 3; i++) {
      t.clock += 11 * MIN;
      await t.rotator!.tick(); // finishes the previous one
      t.store.markBlocked(fresh(), t.nowSec());
      await t.rotator!.tick();
      await boot(t, provider.created.at(-1)!.userData, `192.0.${2 + i}.9`);
      await t.rotator!.tick();
    }
    t.clock += 11 * MIN;
    await t.rotator!.tick();
    t.store.markBlocked(fresh(), t.nowSec());
    await t.rotator!.tick();
    await t.rotator!.tick();
    expect(provider.created).toHaveLength(4);
    expect(t.sent.filter((m) => m.includes("not rotating it again today"))).toHaveLength(1);
  });

  it("replaces every server after UMBRA_ROTATE_HOURS, one per group at a time", async () => {
    const { t, provider } = await setup({ settings: { rotateHours: 24 } });
    await t.call("PATCH", "/internal/servers/tokyo-2", { token: ADMIN, body: placement("vm-two") });
    await t.rotator!.tick();
    expect(provider.created).toHaveLength(0);
    t.clock += 24 * 3600_000;
    await t.rotator!.tick();
    await t.rotator!.tick();
    expect(provider.created).toHaveLength(1);
    expect(t.store.openRotations()).toEqual([expect.objectContaining({ reason: "scheduled" })]);
    expect(t.sent).toEqual([]); // routine: no alerts
  });

  it("keeps trying to delete the old server, then asks a human", async () => {
    const { t, provider } = await setup();
    provider.failDestroy = 100;
    t.rotator!.start("tokyo-1", "manual");
    await t.rotator!.tick();
    await boot(t, provider.created[0]!.userData);
    await t.rotator!.tick();
    t.clock += 46 * MIN;
    for (let i = 0; i < ROTATION.destroyTries; i++) await t.rotator!.tick();
    expect(t.store.recentRotations(1)[0]?.state).toBe("failed");
    expect(t.sent.at(-1)).toContain("delete umbra-tokyo-1 by hand");
    expect(t.store.serverById("tokyo-1")?.active).toBe(false);
  });

  it("explains why a server can't be rotated", async () => {
    const off = harness();
    await off.server("s1");
    expect((await off.call("POST", "/internal/servers/s1/rotate", { token: ADMIN })).status).toBe(503);

    const { t } = await setup();
    expect((await t.call("POST", "/internal/servers/tokyo-2/rotate", { token: ADMIN })).json.error).toBe("no_placement");
    expect((await t.call("POST", "/internal/servers/nope/rotate", { token: ADMIN })).status).toBe(404);
    await t.call("PATCH", "/internal/servers/tokyo-2", { token: ADMIN, body: placement("vm-2", "vultr") });
    expect((await t.call("POST", "/internal/servers/tokyo-2/rotate", { token: ADMIN })).json.error).toBe("no_provider_token");
    expect((await t.call("POST", "/internal/servers/tokyo-1/rotate", { token: ADMIN })).status).toBe(202);
    expect((await t.call("POST", "/internal/servers/tokyo-1/rotate", { token: ADMIN })).json.error).toBe("already_rotating");
    const list = (await t.call("GET", "/internal/servers", { token: ADMIN })).json.servers;
    expect(list.find((s: { id: string }) => s.id === "tokyo-1")).toMatchObject({ rotatable: true, placement: { provider: "hetzner" } });
    expect(list.find((s: { id: string }) => s.id === "tokyo-2")).toMatchObject({ rotatable: false });
  });

  it("checks placements", async () => {
    const t = harness();
    await t.server("s1");
    const patch = (body: unknown) => t.call("PATCH", "/internal/servers/s1", { token: ADMIN, body });
    expect((await patch({ placement: { provider: "aws", provider_id: "1", region: "x", size: "y" } })).status).toBe(400);
    expect((await patch({ placement: { provider: "vultr", provider_id: "a b", region: "x", size: "y" } })).status).toBe(400);
    expect((await patch(placement("123", "linode"))).status).toBe(200);
    expect(t.store.serverById("s1")?.placement?.provider).toBe("linode");
    expect((await patch({ placement: null })).status).toBe(200);
    expect(t.store.serverById("s1")?.placement).toBeNull();
    expect((await t.call("PATCH", "/internal/servers/nope", { token: ADMIN, body: {} })).status).toBe(404);
  });
});

describe("browser origins", () => {
  it("get CORS answers only when configured", async () => {
    const off = harness();
    const r1 = await off.app.request("/v1/accounts", { method: "OPTIONS", headers: { origin: "http://localhost:1420", "access-control-request-method": "POST" } });
    expect(r1.headers.get("access-control-allow-origin")).toBeNull();
    const on = harness({ config: { corsOrigins: ["http://localhost:1420"] } });
    const r2 = await on.app.request("/v1/accounts", { method: "OPTIONS", headers: { origin: "http://localhost:1420", "access-control-request-method": "POST" } });
    expect(r2.headers.get("access-control-allow-origin")).toBe("http://localhost:1420");
    const r3 = await on.app.request("/v1/accounts", { method: "OPTIONS", headers: { origin: "https://evil.example", "access-control-request-method": "POST" } });
    expect(r3.headers.get("access-control-allow-origin")).toBeNull();
    expect((await on.app.request("/internal/servers", { method: "OPTIONS", headers: { origin: "http://localhost:1420" } })).headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("the new server's first-boot script", () => {
  const script = userData({
    installerUrl: "https://raw.githubusercontent.com/SwiftAkira/umbra/main/apps/server/install.sh",
    apiUrl: "https://api.umbra.example",
    enrollToken: "umbe_abc-DEF_123",
    name: `Tokyo's "best" $(touch /tmp/pwned) \`id\``,
    hopPorts: "20000-20255",
    sshPublicKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample owner@laptop",
  });

  it("is valid bash", () => {
    execFileSync("bash", ["-n"], { input: script });
  });

  it("quotes everything that came from elsewhere", () => {
    for (const s of [`Tokyo's "best" $(touch /tmp/pwned) \`id\``, "plain", "it's", "a'b'c", "$HOME"]) {
      expect(execFileSync("bash", ["-c", `printf %s ${shq(s)}`]).toString()).toBe(s);
    }
    expect(script).toContain(`UMBRA_NAME=${shq(`Tokyo's "best" $(touch /tmp/pwned) \`id\``)}`);
    expect(script).toContain("authorized_keys");
  });

  it("names successors without growing", () => {
    const t = Date.parse("2026-11-13T12:05:00Z") / 1000;
    expect(successorId("tokyo-1", t, 0)).toBe("tokyo-1-r2611131205");
    expect(successorId("tokyo-1-r2611131205", t + 86400, 0)).toBe("tokyo-1-r2611141205");
    expect(successorId("tokyo-1-r2611131205-2", t, 2)).toBe("tokyo-1-r2611131205-3");
  });
});
