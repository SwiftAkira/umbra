import { describe, expect, it } from "vitest";
import { PLANS as API_PLANS } from "../../api/src/plans";
import { checkoutParams, paddleEnvironment, PASS_FEATURES, PASSES, PLANS, readCheckoutLink } from "../src/checkout-params";

const price = "pri_01h04vsbhqc62t8hmd4z3b578c";
const account = "acc_0123456789abcdef01234567";

describe("readCheckoutLink", () => {
  it("reads what the app puts in the link", () => {
    expect(readCheckoutLink(`?price=${price}&account=${account}&plan=umbra&billing=year`)).toEqual({
      ok: true,
      link: { priceId: price, accountId: account, plan: "umbra", billing: "year", passDays: null },
    });
  });

  it("works without the optional plan and billing", () => {
    expect(readCheckoutLink(`?price=${price}&account=${account}&plan=gold`)).toEqual({
      ok: true,
      link: { priceId: price, accountId: account, plan: null, billing: null, passDays: null },
    });
  });

  it("refuses links that aren't from the app", () => {
    expect(readCheckoutLink("")).toEqual({ ok: false, reason: "missing" });
    expect(readCheckoutLink(`?price=${price}`)).toEqual({ ok: false, reason: "invalid" });
    expect(readCheckoutLink(`?price=pri_x&account=${account}`)).toEqual({ ok: false, reason: "invalid" });
    // never an account number, never anything that could be injected into the page
    expect(readCheckoutLink(`?price=${price}&account=1234567890123456`)).toEqual({ ok: false, reason: "invalid" });
    expect(readCheckoutLink(`?price=${price}&account=acc_<script>`)).toEqual({ ok: false, reason: "invalid" });
  });
});

describe("checkoutParams", () => {
  it("prefers the #fragment, which never reaches the web server", () => {
    const link = `price=${price}&account=${account}&plan=umbra&billing=year`;
    expect(readCheckoutLink(checkoutParams("", `#${link}`))).toMatchObject({ ok: true, link: { priceId: price, accountId: account, plan: "umbra" } });
    // older apps and API versions put it in the ?query
    expect(readCheckoutLink(checkoutParams(`?${link}`, ""))).toMatchObject({ ok: true, link: { accountId: account } });
    expect(readCheckoutLink(checkoutParams(`?${link}`, "#top"))).toMatchObject({ ok: true, link: { accountId: account } });
    expect(readCheckoutLink(checkoutParams("", ""))).toEqual({ ok: false, reason: "missing" });
    expect(readCheckoutLink(checkoutParams("", "#price=pri_x&account=<script>"))).toEqual({ ok: false, reason: "invalid" });
  });
});

describe("paddleEnvironment", () => {
  it("tells sandbox and live tokens apart", () => {
    expect(paddleEnvironment("test_7d279f61a3499fed520f7cd8c08")).toBe("sandbox");
    expect(paddleEnvironment("live_7d279f61a3499fed520f7cd8c08")).toBe("production");
    expect(paddleEnvironment("")).toBeNull();
    expect(paddleEnvironment(undefined)).toBeNull();
    expect(paddleEnvironment("pdl_secret_api_key")).toBeNull(); // an API key must never end up here
  });
});

describe("PLANS", () => {
  it("matches what the account API enforces", () => {
    for (const [id, api] of Object.entries(API_PLANS)) {
      if (id === "trip") {
        // The trip pass has its own card
        expect(PASS_FEATURES).toContain(`${api.devices} devices`);
        expect(PASS_FEATURES).toContain(`${api.monthlyBytes! / 1_000_000_000} GB a month`);
        expect(PASS_FEATURES.includes("Premium routes into China")).toBe(api.premium);
        continue;
      }
      const page = PLANS[id as keyof typeof PLANS];
      expect(page.name).toBe(api.name);
      expect(page.features).toContain(`${api.devices} devices`);
      const gb = api.monthlyBytes === null ? null : api.monthlyBytes / 1_000_000_000;
      expect(page.features[0]).toBe(gb === null ? "Unlimited (fair use)" : `${gb} GB a month`);
    }
  });
});

import { detectOs, readLinkCode } from "../src/link-params";

describe("the add-a-device page", () => {
  it("reads the code from the QR code's link, and nothing else", () => {
    expect(readLinkCode("#K7PQ4XMZ")).toBe("K7PQ-4XMZ");
    expect(readLinkCode("#k7pq-4xmz")).toBe("K7PQ-4XMZ");
    expect(readLinkCode("")).toBeNull();
    expect(readLinkCode("#K7PQ4XM0")).toBeNull(); // no zeros in codes
    expect(readLinkCode("#<script>")).toBeNull();
  });

  it("puts this device's download first", () => {
    expect(detectOs("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)")).toBe("ios");
    expect(detectOs("Mozilla/5.0 (Linux; Android 15; Pixel 9)")).toBe("android");
    expect(detectOs("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5)")).toBe("mac");
    expect(detectOs("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("win");
  });
});

describe("trip passes on the checkout page", () => {
  it("reads a pass from the link", () => {
    const r = readCheckoutLink(`?price=${price}&account=${account}&plan=trip&billing=pass&days=14`);
    expect(r).toEqual({ ok: true, link: { priceId: price, accountId: account, plan: null, billing: null, passDays: 14 } });
    expect(readCheckoutLink(`?price=${price}&account=${account}&plan=trip&billing=pass&days=9`)).toMatchObject({ link: { passDays: null } });
  });

  it("show the same prices as the app", async () => {
    const { PASSES: APP_PASSES } = await import("../../client/src/lib/account/plans");
    for (const p of APP_PASSES) expect(PASSES[p.days as 7 | 14 | 30].price).toBe(`€${p.price.toFixed(2)}`);
  });
});
