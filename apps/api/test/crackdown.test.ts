import { describe, expect, it } from "vitest";
import { CRACKDOWN_REFRESH_SECONDS, currentCrackdown, sensitivePeriod } from "../src/crackdown.ts";
import { REFRESH_SECONDS } from "../src/app.ts";
import { checkCrackdown } from "../src/monitor.ts";
import { ADMIN, harness } from "./harness.ts";

const sec = (iso: string) => Date.parse(iso) / 1000;
const SEED = "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60";

describe("sensitive dates (China time)", () => {
  it("cover whole days in China, both ends included", () => {
    // 1 March 00:00 in Beijing is 28 February 16:00 UTC
    expect(sensitivePeriod(sec("2026-02-28T15:59:59Z"))).toBeNull();
    expect(sensitivePeriod(sec("2026-02-28T16:00:00Z"))).toEqual({ until: sec("2026-03-15T16:00:00Z"), note: "China's National People's Congress" });
    expect(sensitivePeriod(sec("2027-06-04T12:00:00Z"))).toEqual({ until: sec("2027-06-05T16:00:00Z"), note: "the June 4 anniversary" });
    expect(sensitivePeriod(sec("2027-06-05T16:00:00Z"))).toBeNull();
    expect(sensitivePeriod(sec("2026-10-01T00:00:00Z"))?.note).toBe("China's National Day");
    expect(sensitivePeriod(sec("2026-11-13T12:00:00Z"))).toBeNull();
  });

  it("can run over New Year", () => {
    const periods = [{ from: "12-30", to: "01-02", note: "New Year" }];
    expect(sensitivePeriod(sec("2027-01-01T12:00:00Z"), periods)).toEqual({ until: sec("2027-01-02T16:00:00Z"), note: "New Year" });
    expect(sensitivePeriod(sec("2026-12-30T12:00:00Z"), periods)?.until).toBe(sec("2027-01-02T16:00:00Z"));
    expect(sensitivePeriod(sec("2027-01-03T12:00:00Z"), periods)).toBeNull();
  });
});

describe("crackdown mode", () => {
  async function fleet() {
    const t = harness({ config: { listSigningKey: SEED } });
    for (const [id, group, host] of [
      ["a1", "g1", "198.51.100.1"],
      ["a2", "g1", "198.51.100.2"],
      ["b1", "g2", "203.0.113.1"],
      ["b2", "g2", "203.0.113.2"],
      ["c1", "g3", "192.0.2.1"],
    ] as const) {
      await t.server(id, { group_id: group, host });
    }
    return t;
  }

  it("starts with a wave of blocks across groups, not with one group's", async () => {
    const t = await fleet();
    expect(currentCrackdown(t.store, t.nowSec())).toBeNull();
    // Three servers of one group: more likely a censor's account in that group
    await t.server("a3", { group_id: "g1", host: "198.51.100.3" });
    for (const id of ["a1", "a2", "a3"]) t.store.markBlocked(id, t.nowSec());
    expect(currentCrackdown(t.store, t.nowSec())).toBeNull();
    // A server in another group too: a wave
    t.store.markBlocked("b1", t.nowSec() + 60);
    expect(currentCrackdown(t.store, t.nowSec() + 60)).toEqual({ reason: "blocks", until: t.nowSec() + 60 + 48 * 3600, note: null });
    // Two days after the last block it's over; a block that turned out wrong doesn't count
    expect(currentCrackdown(t.store, t.nowSec() + 60 + 48 * 3600)).toBeNull();
    t.store.clearBlocked("b1");
    expect(currentCrackdown(t.store, t.nowSec() + 60)).toBeNull();
  });

  it("needs a tenth of a big fleet", async () => {
    const t = await fleet();
    for (let i = 0; i < 40; i++) await t.server(`x${i}`, { group_id: `gx${i % 8}`, host: `192.0.2.${100 + i}` });
    for (const id of ["a1", "b1", "c1"]) t.store.markBlocked(id, t.nowSec());
    expect(currentCrackdown(t.store, t.nowSec())).toBeNull(); // 3 of 45
    for (const id of ["x0", "x1"]) t.store.markBlocked(id, t.nowSec());
    expect(currentCrackdown(t.store, t.nowSec())?.reason).toBe("blocks"); // 5 of 45
  });

  it("follows the owners' switch, which wins over everything until it runs out", async () => {
    const t = await fleet();
    const r = await t.call("PUT", "/internal/crackdown", { token: ADMIN, body: { on: true, hours: 24, note: "Party congress" } });
    expect(r.json.current).toEqual({ reason: "manual", until: t.nowSec() + 86400, note: "Party congress" });
    expect((await t.call("PUT", "/internal/crackdown", { token: ADMIN, body: { on: true, hours: 0 } })).status).toBe(400);
    expect((await t.call("PUT", "/internal/crackdown", { body: { on: true, hours: 1 } })).status).toBe(403);

    // Off by hand during a sensitive date
    t.clock = Date.parse("2027-06-03T12:00:00Z");
    expect(currentCrackdown(t.store, t.nowSec())?.reason).toBe("dates");
    await t.call("PUT", "/internal/crackdown", { token: ADMIN, body: { on: false, hours: 12 } });
    expect(currentCrackdown(t.store, t.nowSec())).toBeNull();
    t.clock += 13 * 3600_000;
    expect(currentCrackdown(t.store, t.nowSec())?.reason).toBe("dates");
    await t.call("PUT", "/internal/crackdown", { token: ADMIN, body: { on: false, hours: 12 } });
    expect((await t.call("DELETE", "/internal/crackdown", { token: ADMIN })).json.current.reason).toBe("dates");
  });

  it("reaches apps through their server list and the signed backup list", async () => {
    const t = await fleet();
    const c = await t.customer();
    const calm = (await t.call("GET", "/v1/servers", { token: c.token })).json;
    expect(calm).toMatchObject({ crackdown: null, refresh_after: REFRESH_SECONDS });
    const listed = async () => JSON.parse(Buffer.from((await t.call("GET", "/v1/list")).json.payload, "base64").toString("utf8")).crackdown;
    expect(await listed()).toBeNull();

    await t.call("PUT", "/internal/crackdown", { token: ADMIN, body: { on: true, hours: 6 } });
    const tense = (await t.call("GET", "/v1/servers", { token: c.token })).json;
    expect(tense).toMatchObject({ crackdown: { reason: "manual", until: t.nowSec() + 6 * 3600, note: null }, refresh_after: CRACKDOWN_REFRESH_SECONDS });
    expect(await listed()).toEqual({ reason: "manual", until: t.nowSec() + 6 * 3600, note: null }); // the cached list is rebuilt at once
  });

  it("tells the owners when it starts and ends", async () => {
    const t = await fleet();
    let state = await checkCrackdown(t.store, t.nowSec(), async (m) => void t.sent.push(m), null);
    expect(t.sent).toEqual([]);
    await t.call("PUT", "/internal/crackdown", { token: ADMIN, body: { on: true, hours: 2, note: "test" } });
    state = await checkCrackdown(t.store, t.nowSec(), async (m) => void t.sent.push(m), state);
    state = await checkCrackdown(t.store, t.nowSec() + 60, async (m) => void t.sent.push(m), state);
    expect(t.sent).toEqual(["🚧 Crackdown mode on: turned on by hand (test), until 2026-11-13 14:00 UTC. Apps stick to their stealthiest connections and check for new servers more often."]);
    await checkCrackdown(t.store, t.nowSec() + 3 * 3600, async (m) => void t.sent.push(m), state);
    expect(t.sent[1]).toBe("✅ Crackdown mode off");
  });
});
