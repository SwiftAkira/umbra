import { describe, expect, it } from "vitest";
import { LINK_SECONDS } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { normalizeLinkCode } from "../src/secrets.ts";
import { harness } from "./harness.ts";

describe("family on one plan: adding a device with a code", () => {
  async function setup(price = "pri_umbra_m") {
    const t = harness();
    await t.server("s1");
    const c = await t.customer(price);
    const newCode = async () => (await t.call("POST", "/v1/account/link", { token: c.token })).json;
    const link = (code: string, extra: Record<string, unknown> = {}) =>
      t.call("POST", "/v1/link", { body: { code, device_name: "Mum's iPhone", platform: "ios", ...extra } });
    return { t, c, newCode, link };
  }

  it("gives a short code (and a link to the website's page for it)", async () => {
    const { newCode, t } = await setup();
    const r = await newCode();
    expect(r.code).toMatch(/^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/);
    expect(r.url).toBe(`https://swiftakira.github.io/umbra/link/#${r.code.replace("-", "")}`);
    expect(Date.parse(r.expires_at) / 1000).toBe(t.nowSec() + LINK_SECONDS);
    expect((await t.call("POST", "/v1/account/link")).status).toBe(401);
  });

  it("signs the new device in to the same account, once", async () => {
    const { t, c, newCode, link } = await setup();
    const { code } = await newCode();
    const r = await link(code.toLowerCase().replace("-", " "));
    expect(r.status).toBe(201);
    expect(r.json.account.account_id).toBe(c.accountId);
    expect(r.json.device).toMatchObject({ name: "Mum's iPhone", platform: "ios" });
    expect(await t.listed(r.json.device_token)).toEqual(["s1"]); // its own servers, its own credentials
    expect((await link(code)).status).toBe(401); // used up
  });

  it("stops working after 10 minutes, and when a new code is made", async () => {
    const { t, newCode, link } = await setup();
    const first = (await newCode()).code;
    const second = (await newCode()).code;
    expect((await link(first)).json.error).toBe("wrong_code");
    t.clock += (LINK_SECONDS + 1) * 1000;
    expect((await link(second)).json.error).toBe("wrong_code");
  });

  it("respects the plan's device limit, and the code survives picking a device to sign out", async () => {
    const { t, c, newCode, link } = await setup("pri_penumbra_m"); // 2 devices
    const { code } = await newCode();
    expect((await link(code, { device_name: "Partner's phone" })).status).toBe(201);
    const full = await link((await newCode()).code);
    expect(full.status).toBe(409);
    expect(full.json.devices.map((d: { name: string }) => d.name).sort()).toEqual(["Partner's phone", "Phone"]);
    const again = await t.call("POST", "/v1/account/link", { token: c.token });
    const ok = await link(again.json.code, { replace_device_id: full.json.devices.find((d: { name: string }) => d.name === "Partner's phone").id });
    expect(ok.status).toBe(201);
  });

  it("refuses made-up codes, with the same limits as wrong account numbers", async () => {
    const { t, link } = await setup();
    expect((await link("nope")).status).toBe(400);
    for (let i = 0; i < 20; i++) expect((await link("ABCD-EFGH")).status).toBe(401);
    expect((await link("ABCD-EFGH")).status).toBe(429);
    t.ip = "198.51.100.200";
    expect((await link("ABCD-EFGH")).status).toBe(401);
    expect(normalizeLinkCode("abcd efgh")).toBe("ABCDEFGH");
    expect(normalizeLinkCode("ABCD-EFG0")).toBeNull(); // no zeros: they look like O
  });

  it("lets the account rename its devices (and only its own)", async () => {
    const { t, c } = await setup();
    const me = (await t.call("GET", "/v1/account", { token: c.token })).json.devices[0];
    expect((await t.call("PATCH", `/v1/devices/${me.id}`, { token: c.token, body: { name: "  Dad's laptop " } })).status).toBe(200);
    expect((await t.call("GET", "/v1/account", { token: c.token })).json.devices[0].name).toBe("Dad's laptop");
    expect((await t.call("PATCH", `/v1/devices/${me.id}`, { token: c.token, body: { name: "" } })).status).toBe(400);
    // PUT does the same (Android can't send PATCH while it isn't connected)
    expect((await t.call("PUT", `/v1/devices/${me.id}`, { token: c.token, body: { name: "Dad's old laptop" } })).status).toBe(200);
    expect((await t.call("GET", "/v1/account", { token: c.token })).json.devices[0].name).toBe("Dad's old laptop");
    const other = await t.customer();
    expect((await t.call("PATCH", `/v1/devices/${me.id}`, { token: other.token, body: { name: "Mine now" } })).status).toBe(404);
  });

  it("puts the website's page next to the checkout", () => {
    const base = { UMBRA_PEPPER: "p".repeat(40), UMBRA_ADMIN_TOKEN: "a".repeat(40), PADDLE_WEBHOOK_SECRET: "s".repeat(20) };
    expect(loadConfig(base).linkUrl).toBe("https://swiftakira.github.io/umbra/link/");
    expect(loadConfig({ ...base, UMBRA_CHECKOUT_URL: "https://example.com/checkout/" }).linkUrl).toBe("https://example.com/link/");
    expect(loadConfig({ ...base, UMBRA_LINK_URL: "https://umbra.example/add/" }).linkUrl).toBe("https://umbra.example/add/");
  });
});
