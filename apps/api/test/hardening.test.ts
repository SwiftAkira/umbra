/**
 * What the pre-launch review added: who may change an account by paying for it, money that goes
 * back, what a device added with a code may do, who may use /internal, and limits that one
 * person can't turn against everyone.
 */
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { addressMatcher, isLocalNetwork, limitKey, parseAddressList, plainAddress, sourceAddress } from "../src/addresses.ts";
import { GRACE_SECONDS } from "../src/paddle.ts";
import type { PaddleApi } from "../src/paddle-api.ts";
import { userData } from "../src/rotation.ts";
import { ADMIN, DAY, harness, PADDLE_SECRET, serverInfo } from "./harness.ts";

type T = ReturnType<typeof harness>;

let n = 0;
/** Any Paddle notification, signed */
async function paddleEvent(t: T, eventType: string, data: Record<string, unknown>, occurredAt = t.nowSec()) {
  const raw = JSON.stringify({ event_id: `evt_h${++n}`, event_type: eventType, occurred_at: new Date(occurredAt * 1000).toISOString(), data });
  const ts = t.nowSec();
  const h1 = createHmac("sha256", PADDLE_SECRET).update(`${ts}:${raw}`).digest("hex");
  const r = await t.call("POST", "/webhooks/paddle", { body: raw, headers: { "paddle-signature": `ts=${ts};h1=${h1}` } });
  expect(r.status).toBe(200);
}

const subscription = (t: T, o: { id: string; customer: string; account?: string; status?: string; price?: string }) => ({
  id: o.id,
  status: o.status ?? "active",
  customer_id: o.customer,
  custom_data: o.account ? { account_id: o.account } : null,
  items: [{ price: { id: o.price ?? "pri_umbra_m" } }],
  current_billing_period: { starts_at: new Date(t.nowSec() * 1000).toISOString(), ends_at: new Date((t.nowSec() + 30 * DAY) * 1000).toISOString() },
});

const passBought = (o: { id: string; customer: string; account: string; price?: string; quantity?: number }) => ({
  id: o.id,
  status: "completed",
  customer_id: o.customer,
  subscription_id: null,
  custom_data: { account_id: o.account },
  items: [{ price: { id: o.price ?? "pri_pass_7" }, quantity: o.quantity ?? 1 }],
});

const adjustment = (o: { id?: string; transaction: string; subscription?: string | null; action?: string; status?: string; type?: string | null }) => ({
  id: o.id ?? "adj_1",
  action: o.action ?? "refund",
  type: o.type === undefined ? "full" : o.type,
  status: o.status ?? "approved",
  transaction_id: o.transaction,
  subscription_id: o.subscription ?? null,
  customer_id: "ctm_1",
  items: [{ id: "adjitm_1", item_id: "txnitm_1", type: o.type === "partial" ? "partial" : "full" }],
});

async function newAccount(t: T) {
  const number = (await t.call("POST", "/v1/accounts")).json.account_number as string;
  const l = await t.call("POST", "/v1/login", { body: { account_number: number, device_name: "Phone", platform: "android" } });
  return { number, token: l.json.device_token as string, accountId: l.json.account.account_id as string };
}
const accountOf = async (t: T, token: string) => (await t.call("GET", "/v1/account", { token })).json;
const until = async (t: T, token: string) => Date.parse((await accountOf(t, token)).access_until) / 1000;

describe("paying for an account", () => {
  it("doesn't let someone else's payment take over an account that's paid for", async () => {
    const t = harness();
    const alice = await t.customer(); // sub_1, customer ctm_1
    const before = await accountOf(t, alice.token);
    // Mallory starts her own subscription with Alice's account id in the checkout
    await paddleEvent(t, "subscription.created", subscription(t, { id: "sub_mallory", customer: "ctm_mallory", account: alice.accountId, price: "pri_penumbra_m" }));
    expect(await accountOf(t, alice.token)).toMatchObject({ plan: { id: "umbra" }, access_until: before.access_until });
    expect(t.store.accountById(alice.accountId)).toMatchObject({ paddleSubscriptionId: "sub_1", paddleCustomerId: "ctm_1" });
    expect(t.sent).toEqual([
      `💳 Subscription sub_mallory was started for account ${alice.accountId} by a different Paddle customer than the one paying for it: not attached. Cancel and refund it, or sort it out with them.`,
    ]);
    // …and then cancels it: Alice keeps her access (it used to end right here)
    t.clock += 60_000;
    await paddleEvent(t, "subscription.canceled", subscription(t, { id: "sub_mallory", customer: "ctm_mallory", account: alice.accountId, status: "canceled" }));
    expect((await accountOf(t, alice.token)).active).toBe(true);
    expect(t.sent).toHaveLength(1);
    // The same with a trip pass over a trip pass
    const bob = await newAccount(t);
    await paddleEvent(t, "transaction.completed", passBought({ id: "txn_bob", customer: "ctm_bob", account: bob.accountId }));
    const bobUntil = await until(t, bob.token);
    await paddleEvent(t, "transaction.completed", passBought({ id: "txn_mallory", customer: "ctm_mallory", account: bob.accountId, price: "pri_pass_30" }));
    expect(await until(t, bob.token)).toBe(bobUntil);
    expect(t.store.accountById(bob.accountId)!.paddleCustomerId).toBe("ctm_bob");
    expect(t.sent.at(-1)).toContain(`trip pass (txn_mallory) was bought for account ${bob.accountId} by a different Paddle customer`);
  });

  it("lets anyone pay for an account that has nothing running (whoever pays is its customer)", async () => {
    const t = harness();
    const a = await t.customer();
    t.clock += (30 * DAY + GRACE_SECONDS + 60) * 1000; // ran out
    await paddleEvent(t, "subscription.created", subscription(t, { id: "sub_new", customer: "ctm_other", account: a.accountId }));
    expect((await accountOf(t, a.token)).active).toBe(true);
    expect(t.store.accountById(a.accountId)).toMatchObject({ paddleSubscriptionId: "sub_new", paddleCustomerId: "ctm_other", accessSince: t.nowSec() });
    expect(t.sent).toEqual([]);
  });

  it("takes a customer's own new subscription over the old one, and ignores the old one's news", async () => {
    const t = harness();
    const a = await t.customer(); // sub_1, ctm_1
    t.clock += 5 * DAY * 1000;
    // News from a subscription that isn't on record, before its "created" arrives: not applied
    await paddleEvent(t, "subscription.updated", subscription(t, { id: "sub_2", customer: "ctm_1", account: a.accountId, price: "pri_totality_y" }));
    expect(t.store.accountById(a.accountId)!.paddleSubscriptionId).toBe("sub_1");
    await paddleEvent(t, "subscription.created", subscription(t, { id: "sub_2", customer: "ctm_1", account: a.accountId, price: "pri_totality_y" }));
    expect(t.store.accountById(a.accountId)).toMatchObject({ paddleSubscriptionId: "sub_2", plan: "totality" });
    expect(t.sent).toEqual([`💳 Account ${a.accountId} started a second subscription (sub_2) while sub_1 is still running: the new one counts from now. Cancel the old one in Paddle unless it's ending anyway.`]);
    const now = await until(t, a.token);
    // The old one ends (or renews): the account stays on the new one
    t.clock += 60_000;
    await paddleEvent(t, "subscription.canceled", subscription(t, { id: "sub_1", customer: "ctm_1", account: a.accountId, status: "canceled" }));
    await paddleEvent(t, "subscription.updated", subscription(t, { id: "sub_1", customer: "ctm_1", account: a.accountId }));
    expect(t.store.accountById(a.accountId)).toMatchObject({ paddleSubscriptionId: "sub_2", plan: "totality" });
    expect(await until(t, a.token)).toBe(now);
  });

  it("remembers when the access it has now began", async () => {
    const t = harness();
    const a = await t.customer();
    const first = t.nowSec();
    expect(t.store.accountById(a.accountId)!.accessSince).toBe(first);
    t.clock += 29 * DAY * 1000;
    await t.pay(a.accountId, "sub_1", "pri_umbra_m", "subscription.updated"); // renewed in time: the same stretch
    expect(t.store.accountById(a.accountId)!.accessSince).toBe(first);
    t.clock += 60 * DAY * 1000; // lapsed, then back
    await t.pay(a.accountId, "sub_1", "pri_umbra_m", "subscription.updated");
    expect(t.store.accountById(a.accountId)!.accessSince).toBe(t.nowSec());
  });
});

describe("money that goes back", () => {
  it("takes a refunded or charged-back trip pass's days back, once, and never below now", async () => {
    const t = harness();
    const a = await newAccount(t);
    await paddleEvent(t, "transaction.completed", passBought({ id: "txn_week", customer: "ctm_1", account: a.accountId }));
    t.clock += 2 * DAY * 1000;
    await paddleEvent(t, "transaction.completed", passBought({ id: "txn_month", customer: "ctm_1", account: a.accountId, price: "pri_pass_30" }));
    const start = t.nowSec() - 2 * DAY;
    expect(await until(t, a.token)).toBe(start + 37 * DAY);

    // Asked for, not approved yet: nothing
    await paddleEvent(t, "adjustment.created", adjustment({ transaction: "txn_month", status: "pending_approval" }));
    expect(await until(t, a.token)).toBe(start + 37 * DAY);
    // Approved: the month comes off, the week stays
    await paddleEvent(t, "adjustment.updated", adjustment({ transaction: "txn_month" }));
    expect(await until(t, a.token)).toBe(start + 7 * DAY);
    expect(t.sent).toEqual([`↩️ Paddle refund adj_1 (txn_month): took the trip pass's 30 days back from account ${a.accountId}`]);
    // Told again (another notification about the same refund): not twice
    await paddleEvent(t, "adjustment.updated", adjustment({ transaction: "txn_month" }));
    expect(await until(t, a.token)).toBe(start + 7 * DAY);
    // A chargeback on the week, six days in: access ends now, not in the past
    t.clock += 4 * DAY * 1000;
    await paddleEvent(t, "adjustment.created", adjustment({ id: "adj_2", transaction: "txn_week", action: "chargeback", type: null }));
    expect(await until(t, a.token)).toBe(t.nowSec());
    expect((await t.call("GET", "/v1/servers", { token: a.token })).status).toBe(402);
  });

  it("only tells the owners about partial refunds and other adjustments", async () => {
    const t = harness();
    const a = await newAccount(t);
    await paddleEvent(t, "transaction.completed", passBought({ id: "txn_p", customer: "ctm_1", account: a.accountId }));
    const before = await until(t, a.token);
    await paddleEvent(t, "adjustment.created", adjustment({ transaction: "txn_p", type: "partial" }));
    await paddleEvent(t, "adjustment.created", adjustment({ id: "adj_c", transaction: "txn_p", action: "credit" }));
    await paddleEvent(t, "adjustment.created", adjustment({ id: "adj_w", transaction: "txn_p", action: "chargeback_warning" }));
    expect(await until(t, a.token)).toBe(before);
    expect(t.sent).toEqual(["↩️ Paddle partial refund adj_1 (txn_p): nothing changed here. Not a payment known here (a pass older than half a year, or already taken back)."]);
  });

  it("ends a charged-back subscription's access now; a refunded one is the owners' call", async () => {
    const t = harness();
    await t.server("s1");
    const a = await t.customer(); // sub_1
    const b = await t.customer(); // sub_2
    const bUntil = await until(t, b.token);
    t.clock += DAY * 1000;
    await paddleEvent(t, "adjustment.created", adjustment({ transaction: "txn_a", subscription: "sub_1", action: "chargeback" }));
    expect((await accountOf(t, a.token)).active).toBe(false);
    expect(await t.listed(a.token)).toEqual([]);
    await paddleEvent(t, "adjustment.updated", adjustment({ id: "adj_b", transaction: "txn_b", subscription: "sub_2" }));
    expect(await until(t, b.token)).toBe(bUntil);
    expect(t.sent).toEqual([
      `↩️ Paddle chargeback adj_1 (txn_a): account ${a.accountId}'s access ended now. Cancel sub_1 in Paddle too, or it comes back with the next payment.`,
      `↩️ Paddle refund adj_b (txn_b) for account ${b.accountId}: nothing changed here. If they're leaving, cancel sub_2 in Paddle right away: access ends when Paddle confirms.`,
    ]);
  });

  it("gives two passes' days for two passes bought at once", async () => {
    const t = harness();
    const a = await newAccount(t);
    await paddleEvent(t, "transaction.completed", passBought({ id: "txn_2", customer: "ctm_1", account: a.accountId, quantity: 2 }));
    expect(await until(t, a.token)).toBe(t.nowSec() + 14 * DAY);
  });
});

describe("devices added with a code", () => {
  const paddle: PaddleApi = {
    transactionByInvoice: async () => null,
    customerEmail: async () => null,
    portalUrl: async () => "https://customer-portal.paddle.com/x",
    changePrice: async () => undefined,
    nextBilledAt: async () => null,
    postponeBilling: async () => undefined,
  };

  async function family(price = "pri_umbra_m") {
    const t = harness({ paddle });
    await t.server("s1");
    const owner = await t.customer(price);
    const code = async () => (await t.call("POST", "/v1/account/link", { token: owner.token })).json.code as string;
    const linked = await t.call("POST", "/v1/link", { body: { code: await code(), device_name: "Friend's phone", platform: "ios" } });
    expect(linked.status).toBe(201);
    return { t, owner, code, friend: linked.json.device_token as string, friendId: linked.json.device.id as string };
  }

  it("use the plan, and say so", async () => {
    const { t, owner, friend, friendId } = await family();
    expect(await t.listed(friend)).toEqual(["s1"]);
    const seen = await accountOf(t, friend);
    expect(seen).toMatchObject({ owner: false, manage: false, active: true });
    expect(seen.devices.map((d: { linked: boolean }) => d.linked)).toEqual([false, true]);
    expect(await accountOf(t, owner.token)).toMatchObject({ owner: true, manage: true });
    // Its own name and its own way out are its own
    expect((await t.call("PATCH", `/v1/devices/${friendId}`, { token: friend, body: { name: "My phone" } })).status).toBe(200);
    expect((await t.call("DELETE", `/v1/devices/${friendId}`, { token: friend })).status).toBe(204);
  });

  it("can't take the account over: no new number, no billing, no other devices, no more codes", async () => {
    const { t, owner, friend } = await family();
    const ownerDevice = (await accountOf(t, owner.token)).devices[0].id;
    const refused = { status: 403, json: { error: "owner_only", hint: "Sign in with the account number to do this" } };
    expect(await t.call("POST", "/v1/account/number", { token: friend })).toEqual(refused);
    expect(await t.call("POST", "/v1/account/portal", { token: friend })).toEqual(refused);
    expect(await t.call("POST", "/v1/account/plan", { token: friend, body: { plan: "totality", billing: "year" } })).toEqual(refused);
    expect(await t.call("POST", "/v1/account/link", { token: friend })).toEqual(refused);
    expect(await t.call("DELETE", `/v1/devices/${ownerDevice}`, { token: friend })).toEqual(refused);
    expect(await t.call("PATCH", `/v1/devices/${ownerDevice}`, { token: friend, body: { name: "Mine now" } })).toEqual(refused);
    // The owner's number still works, and the owner still can do all of it
    expect((await t.call("POST", "/v1/login", { body: { account_number: owner.number } })).status).toBe(201);
    expect((await t.call("POST", "/v1/account/portal", { token: owner.token })).status).toBe(200);
    expect((await t.call("POST", "/v1/account/number", { token: owner.token })).status).toBe(200);
  });

  it("can only push out another device that came in with a code", async () => {
    const { t, owner, code } = await family("pri_penumbra_m"); // 2 devices: the owner's and the friend's
    const full = await t.call("POST", "/v1/link", { body: { code: await code(), device_name: "Third" } });
    expect(full.status).toBe(409);
    const [ownerDevice, friendDevice] = full.json.devices as { id: string; linked: boolean }[];
    expect([ownerDevice!.linked, friendDevice!.linked]).toEqual([false, true]);
    // Naming the owner's device changes nothing
    const kick = await t.call("POST", "/v1/link", { body: { code: await code(), device_name: "Third", replace_device_id: ownerDevice!.id } });
    expect(kick.status).toBe(409);
    expect((await accountOf(t, owner.token)).devices).toHaveLength(2);
    // The friend's can be replaced
    expect((await t.call("POST", "/v1/link", { body: { code: await code(), device_name: "Third", replace_device_id: friendDevice!.id } })).status).toBe(201);
    // With the account number, any device can be replaced (as before)
    const again = await t.call("POST", "/v1/login", { body: { account_number: owner.number, replace_device_id: ownerDevice!.id } });
    expect(again.status).toBe(201);
    expect(again.json.account.owner).toBe(true);
  });
});

describe("/internal", () => {
  const body = { group_id: "g1", ...serverInfo("198.51.100.7") };

  it("only answers this machine unless UMBRA_ADMIN_ALLOW names more, whatever the token", async () => {
    const t = harness({ config: { adminAllow: ["loopback"] } });
    t.ip = "203.0.113.50";
    const away = await t.call("PUT", "/internal/servers/s1", { token: ADMIN, body });
    expect(away).toEqual({ status: 403, json: { error: "forbidden", hint: "/internal only answers the addresses in UMBRA_ADMIN_ALLOW (this machine, unless set)" } });
    // Hono decodes the path before routing: an escaped one is the same route, behind the same check
    expect((await t.call("GET", "/%69nternal/servers", { token: ADMIN })).status).toBe(403);
    expect((await t.call("GET", "/internal/servers/", { token: ADMIN })).status).not.toBe(200);
    t.ip = "unknown";
    expect((await t.call("GET", "/internal/servers", { token: ADMIN })).status).toBe(403);
    for (const here of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) {
      t.ip = here;
      expect((await t.call("GET", "/internal/servers", { token: ADMIN })).status, here).toBe(200);
    }
    const office = harness({ config: { adminAllow: ["loopback", "203.0.113.0/24"] } });
    office.ip = "203.0.113.50";
    expect((await office.call("PUT", "/internal/servers/s1", { token: ADMIN, body })).status).toBe(200);
    office.ip = "203.0.114.50";
    expect((await office.call("GET", "/internal/servers", { token: ADMIN })).status).toBe(403);
  });

  it("has a second token that can only look", async () => {
    const READ = "read-token-".padEnd(40, "r");
    const t = harness({ config: { adminReadToken: READ } });
    await t.server("s1");
    expect((await t.call("GET", "/internal/servers", { token: READ })).json.servers).toHaveLength(1);
    expect(await t.call("DELETE", "/internal/servers/s1", { token: READ })).toEqual({ status: 403, json: { error: "forbidden", hint: "this token can only read" } });
    expect((await t.call("PUT", "/internal/crackdown", { token: READ, body: { on: true, hours: 1 } })).status).toBe(403);
    expect((await t.call("GET", "/internal/servers", { token: READ.slice(0, -1) })).status).toBe(403);
    // Without one set, there is none (an empty token doesn't match "no token")
    expect((await harness().call("GET", "/internal/servers", { token: "" })).status).toBe(403);
  });

  it("writes down what was changed, and from where", async () => {
    const t = harness();
    t.ip = "127.0.0.1";
    await t.server("s1");
    t.clock += 5000;
    t.ip = "203.0.113.9";
    await t.call("PUT", "/internal/crackdown", { token: ADMIN, body: { on: true, hours: 2 } });
    await t.call("DELETE", "/internal/servers/nope", { token: ADMIN });
    await t.call("GET", "/internal/servers", { token: ADMIN }); // looking isn't a change
    const { entries } = (await t.call("GET", "/internal/audit", { token: ADMIN })).json;
    expect(entries).toEqual([
      { at: new Date(t.clock).toISOString(), method: "DELETE", path: "/internal/servers/nope", status: 404, source: "203.0.113.9", token: "admin" },
      { at: new Date(t.clock).toISOString(), method: "PUT", path: "/internal/crackdown", status: 200, source: "203.0.113.9", token: "admin" },
      { at: new Date(t.clock - 5000).toISOString(), method: "PUT", path: "/internal/servers/s1", status: 200, source: "127.0.0.1", token: "admin" },
    ]);
    // Kept half a year
    t.store.prune({ eventsBefore: "2026-01-01", exposuresBefore: "2026-01", usageBefore: "2026-01", nowSec: t.nowSec() + 181 * DAY });
    expect((await t.call("GET", "/internal/audit", { token: ADMIN })).json.entries).toEqual([]);
  });

  it("stops looking at tokens from an address that keeps getting them wrong, and says so", async () => {
    const t = harness();
    for (let i = 0; i < 10; i++) expect((await t.call("GET", "/internal/servers", { token: `wrong-${i}` })).status).toBe(403);
    expect((await t.call("GET", "/internal/servers", { token: ADMIN })).status).toBe(429);
    expect(t.sent).toEqual(["🔑 A wrong admin token was tried on GET /internal/servers from 203.0.113.1"]);
    t.ip = "203.0.113.2";
    expect((await t.call("GET", "/internal/servers", { token: ADMIN })).status).toBe(200);
    // No token at all is a stray request, not a guess
    for (let i = 0; i < 20; i++) expect((await t.call("GET", "/internal/servers")).status).toBe(403);
    expect((await t.call("GET", "/internal/servers", { token: ADMIN })).status).toBe(200);
  });
});

describe("where a request comes from", () => {
  it("believes X-Forwarded-For only from our own proxy", () => {
    // Straight to the API: the peer, whatever the headers say
    expect(sourceAddress("127.0.0.1", undefined, true)).toBe("127.0.0.1");
    expect(sourceAddress("::ffff:127.0.0.1", undefined, false)).toBe("127.0.0.1");
    expect(sourceAddress("198.51.100.9", "127.0.0.1", true)).toBe("198.51.100.9"); // "I'm local", says a stranger
    expect(sourceAddress("198.51.100.9", "10.0.0.1", false)).toBe("198.51.100.9");
    // Through the proxy on this machine (or our private network), when told to trust it
    expect(sourceAddress("127.0.0.1", "6.6.6.6, 203.0.113.7", true)).toBe("203.0.113.7");
    expect(sourceAddress("10.0.0.2", "203.0.113.7", true)).toBe("203.0.113.7");
    expect(sourceAddress("::1", "2001:db8::5", true)).toBe("2001:db8::5");
    // Forwarded by something local we weren't told about: not "this machine"
    expect(sourceAddress("127.0.0.1", "203.0.113.7", false)).toBe("unknown");
    expect(sourceAddress(undefined, undefined, true)).toBe("unknown");
    expect(plainAddress("[fe80::1%eth0]")).toBe("fe80::1");
    expect(isLocalNetwork("192.168.1.5")).toBe(true);
    expect(isLocalNetwork("8.8.8.8")).toBe(false);
    expect(isLocalNetwork("not an address")).toBe(false);
  });

  it("matches addresses and ranges", () => {
    const office = addressMatcher(parseAddressList("loopback 203.0.113.7, 198.51.100.0/24 2001:db8::/32"));
    for (const yes of ["127.0.0.1", "127.8.9.1", "::1", "203.0.113.7", "198.51.100.200", "2001:db8:1::9", "::ffff:203.0.113.7"]) expect(office(yes), yes).toBe(true);
    for (const no of ["203.0.113.8", "198.51.101.1", "2001:db9::1", "unknown", "", "203.0.113.7.evil"]) expect(office(no), no).toBe(false);
    expect(addressMatcher(["any"])("unknown")).toBe(true);
  });
});

describe("limits that can't be turned against everyone", () => {
  const wrong = (t: T) => t.call("POST", "/v1/login", { body: { account_number: "1111 2222 3333 4444" } });

  it("gives an Umbra server's address room for its many customers, but not without end", async () => {
    const t = harness();
    await t.server("s1"); // 198.51.100.7
    const a = await newAccount(t);
    t.ip = "198.51.100.7";
    // One person behind a server (or a sign-up server, which anyone can use) guessing away
    for (let i = 0; i < 100; i++) expect((await wrong(t)).status).toBe(401);
    expect((await wrong(t)).status).toBe(429);
    // Everyone else still gets in: the limit everyone shares wasn't used up from one address
    t.ip = "203.0.113.77";
    t.clock += 61_000;
    expect((await t.call("POST", "/v1/login", { body: { account_number: a.number } })).status).toBe(201);
    expect(t.sent).toEqual([]);
  });

  it("counts an IPv6 line as one address, however many of its addresses it uses", async () => {
    const t = harness();
    const a = await newAccount(t);
    // One home connection, a new address for every try
    for (let i = 0; i < 20; i++) {
      t.ip = `2001:db8:aa:1:${i.toString(16)}::${(i * 1000 + 1).toString(16)}`;
      expect((await wrong(t)).status).toBe(401);
    }
    t.ip = "2001:db8:aa:1::ffff";
    expect((await wrong(t)).status).toBe(429);
    t.ip = "2001:db8:aa:2::1"; // the neighbours' line
    expect((await t.call("POST", "/v1/login", { body: { account_number: a.number } })).status).toBe(201);

    expect(limitKey("2001:db8:aa:1:dead:beef:0:1")).toBe("2001:db8:aa:1::/64");
    expect(limitKey("2001:0DB8:00aa:0001::1")).toBe("2001:db8:aa:1::/64");
    expect(limitKey("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(limitKey("::1")).toBe("0:0:0:0::/64");
    expect(limitKey("fe80::1%eth0")).toBe("fe80:0:0:0::/64");
    expect(limitKey("64:ff9b::192.0.2.1")).toBe("64:ff9b:0:0::/64");
    expect(limitKey("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(limitKey("203.0.113.7")).toBe("203.0.113.7");
    expect(limitKey("unknown")).toBe("unknown");
  });

  it("tells the owners when the limit for everyone together is hit", async () => {
    const t = harness();
    for (let i = 0; i < 100; i++) {
      t.ip = `198.51.${Math.floor(i / 10)}.${(i % 10) + 1}`;
      expect((await wrong(t)).status).toBe(401);
    }
    t.ip = "203.0.113.200";
    expect((await wrong(t)).status).toBe(429);
    expect((await wrong(t)).status).toBe(429);
    expect(t.sent).toEqual(["🚦 The limit on wrong account numbers for everyone together was hit: someone may be trying to guess, or to lock others out"]);
    // Wrong device codes have limits of their own: they weren't locked along
    expect((await t.call("POST", "/v1/link", { body: { code: "ABCD-EFGH" } })).status).toBe(401);
  });
});

describe("signing devices in and out", () => {
  it("can't be done in a loop (every device that leaves restarts Turbo for its whole group)", async () => {
    const t = harness();
    const c = await t.customer(); // one device signed in
    const cycle = async () => {
      const l = await t.call("POST", "/v1/login", { body: { account_number: c.number, device_name: "Loop" } });
      if (l.status === 201) await t.call("DELETE", `/v1/devices/${l.json.device.id}`, { token: c.token });
      return l.status;
    };
    for (let i = 0; i < 9; i++) expect(await cycle()).toBe(201);
    expect(await cycle()).toBe(429); // ten an hour, the first sign-in included
    // Other accounts aren't held back, and the hour passes
    t.ip = "203.0.113.2";
    expect((await t.call("POST", "/v1/login", { body: { account_number: (await t.customer()).number } })).status).toBe(201);
    t.clock += 3600_000;
    expect(await cycle()).toBe(201);
    // Hitting the device limit isn't a sign-in: it doesn't count
    const unpaid = (await t.call("POST", "/v1/accounts")).json.account_number as string;
    for (let i = 0; i < 2; i++) expect((await t.call("POST", "/v1/login", { body: { account_number: unpaid } })).status).toBe(201);
    for (let i = 0; i < 15; i++) expect((await t.call("POST", "/v1/login", { body: { account_number: unpaid } })).status).toBe(409);
  });
});

describe("putting new accounts into groups", () => {
  async function groupsOf(t: T, count: number) {
    const seen: string[] = [];
    for (let i = 0; i < count; i++) {
      t.ip = `203.0.113.${i + 1}`; // sign-ups are limited per address
      const c = await t.customer();
      await t.listed(c.token);
      seen.push(t.store.accountById(c.accountId)!.groupId!);
    }
    return seen;
  }
  const three = async (t: T) => {
    for (const g of ["a", "b", "c"]) await t.server(`s-${g}`, { group_id: g, host: `198.51.100.${g.charCodeAt(0)}` });
  };

  it("spreads them evenly unless told to fill: six sign-ups see every group twice", async () => {
    const t = harness();
    await three(t);
    expect(await groupsOf(t, 6)).toEqual(["a", "b", "c", "a", "b", "c"]);
  });

  it("fills one group before the next with UMBRA_GROUP_FILL, so new sign-ups stay together", async () => {
    const t = harness({ config: { groupFill: 4 } });
    await three(t);
    // A censor signing up six accounts in a row sees two groups, not three
    expect(await groupsOf(t, 6)).toEqual(["a", "a", "a", "a", "b", "b"]);
    // Accounts that stopped paying make room again in the group they were in (not a fresh one)
    t.clock += 40 * DAY * 1000;
    expect(await groupsOf(t, 5)).toEqual(["a", "a", "a", "a", "b"]);
    // Every group full: back to the one with the fewest accounts
    const full = harness({ config: { groupFill: 1 } });
    await three(full);
    expect(await groupsOf(full, 5)).toEqual(["a", "b", "c", "a", "b"]);
  });
});

describe("server agents' reports", () => {
  it("count for this month or the last, and not beyond what a server can carry", async () => {
    const t = harness();
    await t.server("s1");
    const c = await t.customer();
    await t.listed(c.token);
    const device = (await accountOf(t, c.token)).devices[0].id as string;
    const report = (bytes: number, month?: string) => t.call("POST", "/agent/usage", { token: t.agents.s1, body: { devices: { [device]: bytes }, ...(month ? { month } : {}) } });
    expect((await report(1000, "2026-10")).json).toEqual({ applied: 1 }); // last month's, reported late
    expect((await report(500, "2031-01")).json).toEqual({ applied: 1 }); // not a month to book ahead on
    expect(t.store.usage(c.accountId, "2026-10")).toBe(1000);
    expect(t.store.usage(c.accountId, "2026-11")).toBe(500);
    expect(t.store.usage(c.accountId, "2031-01")).toBe(0);
    expect((await report(2e14)).status).toBe(400);
    expect((await report(Number.MAX_SAFE_INTEGER)).status).toBe(400);
  });
});

describe("a new server's first boot", () => {
  const base = { installerUrl: "https://example.com/abc123/install.sh", apiUrl: "https://api.example.com", enrollToken: "umbe_x", name: "Tokyo", hopPorts: null, sshPublicKey: null };

  it("runs the installer only if it's the expected file, when a checksum is set", () => {
    const sum = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
    const lines = userData({ ...base, installerSha256: sum }).split("\n");
    const check = lines.findIndex((l) => l.includes("sha256sum"));
    const run = lines.findIndex((l) => l.includes('bash "$f" install'));
    expect(lines[check]).toBe(`[ "$(sha256sum "$f" | cut -d ' ' -f 1)" = '${sum}' ] || { echo "The Umbra installer isn't the expected one (SHA-256 differs): not running it" >&2; exit 1; }`);
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(run);
    expect(userData(base)).not.toContain("sha256sum");
    expect(userData({ ...base, installerSha256: "'; rm -rf / #" })).not.toContain("rm -rf");
  });
});
