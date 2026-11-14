/**
 * Screenshots of the real app for the ads (marketing/render.mjs), taken against `pnpm demo`:
 *
 *   UMBRA_DEMO_ADMIN_TOKEN=<48 hex> pnpm demo --port 19787 --app-port 19420
 *   node marketing/shoot.mjs            (APP=http://127.0.0.1:19420 by default)
 *
 * A phone at 3x (1170 × 2532, like an iPhone) and a desktop at 2x. Toasts are hidden; the
 * device list gets an iPhone for "this device" (the browser preview calls itself "Other").
 */
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const APP = process.env.APP ?? "http://127.0.0.1:19420";
const API = `${APP}/demo/api`;
const OUT = new URL("./shots/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 };

async function context(options = PHONE) {
  const ctx = await browser.newContext(options);
  await ctx.addInitScript(() =>
    addEventListener("DOMContentLoaded", () => {
      const s = document.createElement("style");
      s.textContent = ".toasts{display:none!important} *{caret-color:transparent!important}";
      document.head.append(s);
    }),
  );
  return ctx;
}

const shot = async (page, name, settle = 1600) => {
  await page.waitForTimeout(settle);
  await page.screenshot({ path: `${OUT}${name}.png` });
  console.log(`✓ ${name}`);
};
const state = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("umbra.account")).state);
const api = (path, token, body, method = body ? "POST" : "GET") =>
  fetch(API + path, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }).then((r) => r.json());

/* Signed out: the welcome sheet ------------------------------------------ */
{
  const ctx = await context();
  const page = await ctx.newPage();
  await page.goto(`${APP}/?cloud=welcome`);
  await page.getByRole("button", { name: /Create an account/ }).waitFor();
  await shot(page, "welcome");
  await ctx.close();
}

/* A new phone, typing the code from the family sheet ------------------------ */
{
  const ctx = await context();
  const page = await ctx.newPage();
  await page.goto(`${APP}/?cloud=code`);
  await page.getByLabel("Code").pressSequentially("3ZNXWUTB", { delay: 30 });
  await page.getByLabel("Code").blur();
  await shot(page, "join", 700);
  await ctx.close();
}

/* A customer: sign up, pay, connect ----------------------------------------- */
const ctx = await context();
const page = await ctx.newPage();
// The preview's own device shows as an iPhone, named like a family member's would be
await page.route("**/demo/api/v1/account", async (route) => {
  const res = await route.fetch();
  const json = await res.json();
  for (const d of json.devices ?? []) if (d.this_device) Object.assign(d, { platform: "ios" });
  await route.fulfill({ response: res, json });
});
await page.goto(`${APP}/?cloud=welcome`);
await page.getByRole("button", { name: /Create an account/ }).click();
await page.getByLabel("I've saved my account number").check();
await page.getByRole("button", { name: "Continue", exact: true }).click();
await page.getByRole("tab", { name: "Yearly" }).waitFor();
await shot(page, "plans", 900);
const checkoutOpened = ctx.waitForEvent("page");
await page.getByRole("button", { name: "Continue to payment" }).click();
const pay = await checkoutOpened;
await pay.getByRole("button", { name: "Pay (test)" }).click();
await pay.getByText("Paid ✓").waitFor();
await pay.close();
await page.locator(".cloud__done").waitFor({ timeout: 20_000 });
await page.getByRole("button", { name: "Connect now" }).click();
await page.locator(".hero__title", { hasText: "Protected" }).waitFor();
await page.waitForTimeout(2600);
await page.locator(".where__place").waitFor({ timeout: 15_000 });
await shot(page, "home", 400);

await page.getByRole("button", { name: "Locations" }).first().click();
await page.getByRole("heading", { name: "Locations" }).waitFor();
await shot(page, "locations");

const { token } = await state(page);

// Family: two more devices joined with codes, this one named
const me = (await api("/v1/account", token)).devices[0];
await api(`/v1/devices/${me.id}`, token, { name: "Dad's iPhone" }, "PATCH");
for (const [name, platform] of [
  ["Mum's iPhone", "ios"],
  ["Lin's laptop", "macos"],
]) {
  const { code } = await api("/v1/account/link", token, {});
  await fetch(`${API}/v1/link`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, device_name: name, platform }) });
}
await page.goto(`${APP}/?cloud=family`);
await page.getByRole("button", { name: "Add a phone or computer" }).click();
await page.locator(".linkcode__code").waitFor();
await shot(page, "family", 1200);

// Trip passes
await page.goto(`${APP}/?cloud=passes`);
await page.getByRole("button", { name: /Continue to payment/ }).waitFor();
await shot(page, "passes", 900);

// The promise: a day when Umbra didn't work for this account
const today = new Date().toISOString().slice(0, 10);
await api("/v1/account/outage", token, { days: { [today]: 1440 } });
await page.goto(APP);
await page.getByRole("button", { name: "Settings" }).first().click();
const promise = page.getByText("We made up for it");
await promise.waitFor({ timeout: 15_000 });
await page.locator(".cloudcard").evaluate((el) => el.scrollIntoView({ block: "start" }));
await page.evaluate(() => scrollBy(0, -24));
await shot(page, "promise", 1200);

// Crackdown mode, as around June 4 (the server list says so)
await page.route("**/demo/api/v1/servers", async (route) => {
  const res = await route.fetch();
  const json = await res.json();
  json.crackdown = { reason: "dates", until: Math.floor(Date.now() / 1000) + 3 * 86400, note: "the June 4 anniversary" };
  await route.fulfill({ response: res, json });
});
await page.goto(APP);
await page.getByRole("button", { name: "Settings" }).first().click();
await page.getByRole("button", { name: "Refresh" }).click();
await page.getByRole("button", { name: "Home" }).first().click();
await page.getByRole("button", { name: "Connect", exact: true }).click();
await page.locator(".hero__title", { hasText: "Protected" }).waitFor();
await page.locator(".crackdown").waitFor({ timeout: 15_000 });
await page.waitForTimeout(2600);
await page.evaluate(() => scrollTo(0, 0));
await page.locator(".where__place").waitFor({ timeout: 15_000 });
await shot(page, "crackdown", 400);
await page.unroute("**/demo/api/v1/servers");
await ctx.close();

/* The desktop app, connected ---------------------------------------------- */
{
  const desk = await context({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
  const p = await desk.newPage();
  await p.goto(`${APP}/?demo`);
  await p.evaluate(() => localStorage.setItem("umbra.settings", JSON.stringify({ state: { expert: true }, version: 0 })));
  await p.goto(`${APP}/?demo`);
  await p.getByRole("button", { name: "Connect", exact: true }).click();
  await p.locator(".hero__title", { hasText: "Protected" }).waitFor();
  await shot(p, "desktop", 6000);
  await desk.close();
}

await browser.close();
