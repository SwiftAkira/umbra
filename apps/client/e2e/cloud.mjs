/**
 * Umbra Cloud in the app, clicked through in a real browser against `pnpm demo` (the real
 * account API, a test checkout and a stand-in for Paddle). Run: pnpm --filter @umbra/client e2e
 *
 *   1. a new customer: create an account, pay, connect, servers, the account card
 *   2. a second device: a wrong number, then the right one
 *   3. an unpaid account at its device limit: sign one out to get in
 *   4. changing plans, managing the subscription (the portal) and canceling
 *   5. a lost number: the receipt's invoice number and email get a new one
 *   6. a network that blocks Umbra Cloud: a sign-up server gets a new customer in, then their own
 *      servers take over
 *   7. Umbra Cloud goes dark for a customer: a new server still reaches the app, through the signed
 *      backup list on a mirror
 *   8. crackdown mode, turned on while the app still can't reach Umbra Cloud: the list brings it, the
 *      app says so in one sentence and connects through the stealthiest ways in only
 *   9. the promise: connected, nothing gets through, the network works: the app counts the time,
 *      reports it, and the account card says so; a full day adds 2 free days (the next payment
 *      moves back in "Paddle") and 13 GB of data
 *  10. family on one plan: a code (and QR code) from a signed-in device adds a phone without the
 *      account number; it gets its own servers; the payer renames it and can sign it out
 *  11. a trip pass: one payment, no subscription; buying another adds the days on
 *  (5b and 5c: Simple and Expert mode; your own websites and, on Android, apps that skip the VPN)
 *
 * Fails on any error in the page. Starts its own demo on other ports (18787–18789, app 18420).
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const repo = fileURLToPath(new URL("../../..", import.meta.url));
const APP = "http://127.0.0.1:18420";
const API = `${APP}/demo/api`;
const ADMIN = randomBytes(24).toString("hex");

const demo = spawn("pnpm", ["demo", "--port", "18787", "--app-port", "18420"], {
  cwd: repo,
  env: { ...process.env, UMBRA_DEMO_ADMIN_TOKEN: ADMIN },
  detached: true,
  stdio: ["ignore", "pipe", "pipe"],
});
let demoLog = "";
demo.stdout.on("data", (d) => (demoLog += d));
demo.stderr.on("data", (d) => (demoLog += d));
const stopDemo = () => {
  try {
    process.kill(-demo.pid, "SIGINT");
  } catch {
    /* already gone */
  }
};

let browser;
let failed = false;
const step = (s) => console.log(`▸ ${s}`);
const ok = (s) => console.log(`✓ ${s}`);
function expect(cond, what) {
  if (!cond) throw new Error(what);
}

async function waitFor(url) {
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      /* not yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${url} didn't come up`);
}

/** A page that records every error it shows (failed requests the app handles are expected) */
async function newPage(options = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, ...options });
  const page = await ctx.newPage();
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error" && !m.text().startsWith("Failed to load resource")) page.errors.push(m.text());
  });
  return { ctx, page };
}

function noErrors(page, where) {
  expect(page.errors.length === 0, `${where}: errors in the page:\n${page.errors.join("\n")}`);
}

async function until(what, check, ms = 20_000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 250))) if (await check()) return;
  throw new Error(`timed out: ${what}`);
}

const cloudServers = (page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem("umbra.servers") ?? '{"state":{"servers":[]}}').state.servers.filter((s) => s.subscriptionId === "umbra-cloud").length);

try {
  step("starting pnpm demo");
  await waitFor(`${APP}/`);
  await waitFor(`${API}/health`);
  browser = await chromium.launch();

  /* 1 ------------------------------------------------------------------ */
  step("a new customer signs up, pays and connects");
  const { ctx, page } = await newPage();
  await page.goto(APP);
  await page.getByRole("button", { name: "Get Umbra Cloud" }).click();
  await page.getByRole("button", { name: /Create an account/ }).click();
  const number = (await page.locator(".cloud__number").textContent()).trim();
  expect(/^\d{4} \d{4} \d{4} \d{4}$/.test(number), `odd account number: ${number}`);
  await page.getByLabel("I've saved my account number").check();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByRole("tab", { name: "Monthly" }).click();
  await page.locator(".plan", { hasText: "Everyday" }).click();
  const checkoutOpened = ctx.waitForEvent("page");
  await page.getByRole("button", { name: "Continue to payment" }).click();
  const checkout = await checkoutOpened;
  await checkout.getByLabel("Email for the receipt").fill("alice@example.com");
  await checkout.getByRole("button", { name: "Pay (test)" }).click();
  const invoice = /Invoice number\s*([0-9-]+)/.exec(await checkout.locator(".receipt").textContent())?.[1];
  expect(invoice, "no invoice number on the receipt");
  await checkout.close();
  await page.locator(".cloud__done").waitFor({ timeout: 20_000 });
  await page.getByRole("button", { name: "Connect now" }).click();
  await page.getByText("Protected", { exact: true }).first().waitFor({ timeout: 15_000 });
  expect((await cloudServers(page)) === 12, `expected 12 cloud server entries, got ${await cloudServers(page)}`);
  await page.getByRole("button", { name: "Settings" }).first().click();
  // Simple mode (the default): plain words, no device list
  await page.locator(".cloudcard").getByText(/Monthly · renews/).waitFor();
  await page.locator(".cloudcard").getByText("1 of 5 · family and your other devices").waitFor();
  noErrors(page, "new customer");
  ok(`signed up (${number}), paid (receipt ${invoice}), connected, 12 server entries, account card`);

  /* 2 ------------------------------------------------------------------ */
  step("a second device signs in with the number");
  const phone = await newPage({ viewport: { width: 390, height: 844 }, isMobile: true });
  await phone.page.goto(`${APP}/?cloud=signin`);
  await phone.page.getByLabel("Account number").fill("1234567890123456");
  await phone.page.getByRole("button", { name: "Sign in", exact: true }).click();
  await phone.page.getByText("There's no account with that number").waitFor();
  await phone.page.getByLabel("Account number").fill(number.replace(/ /g, ""));
  await phone.page.getByRole("button", { name: "Sign in", exact: true }).click();
  await phone.page.locator(".cloud__done").waitFor({ timeout: 15_000 });
  expect((await cloudServers(phone.page)) === 12, "the phone didn't get the servers");
  noErrors(phone.page, "second device");
  await phone.ctx.close();
  ok("a wrong number is refused, the right one signs in and gets the servers");

  /* 3 ------------------------------------------------------------------ */
  step("an unpaid account at its device limit");
  const post = (path, body) =>
    fetch(API + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) }).then((r) => r.json());
  const fresh = (await post("/v1/accounts")).account_number;
  await post("/v1/login", { account_number: fresh, device_name: "Old laptop", platform: "windows" });
  await post("/v1/login", { account_number: fresh, device_name: "Work phone", platform: "android" });
  const third = await newPage({ viewport: { width: 390, height: 844 }, isMobile: true });
  await third.page.goto(`${APP}/?cloud=signin`);
  await third.page.getByLabel("Account number").fill(fresh);
  await third.page.getByRole("button", { name: "Sign in", exact: true }).click();
  await third.page.getByText("Your plan allows 2 devices").waitFor();
  await third.page.locator(".cloud__devices li", { hasText: "Old laptop" }).getByRole("button", { name: "Sign out" }).click();
  await third.page.locator(".plans").waitFor({ timeout: 15_000 });
  noErrors(third.page, "device limit");
  await third.ctx.close();
  ok("at the limit it lists the devices; signing one out lets this one in (then: choose a plan)");

  /* 4 ------------------------------------------------------------------ */
  step("changing plans, managing the subscription, canceling");
  await page.getByRole("button", { name: "Change plan" }).click();
  await page.getByRole("tab", { name: "Yearly" }).click();
  await page.locator(".plan", { hasText: "Totality" }).click();
  await page.getByRole("button", { name: /^Switch to Totality/ }).click();
  await page.locator(".toast", { hasText: "Plan changed" }).waitFor({ timeout: 30_000 });
  await page.locator(".cloudcard").getByText(/Yearly · renews/).waitFor();
  const portalOpened = ctx.waitForEvent("page");
  await page.getByRole("button", { name: "Manage subscription" }).click();
  const portal = await portalOpened;
  await portal.getByText("Billed yearly").waitFor();
  await portal.getByRole("button", { name: /Cancel subscription/ }).click();
  await portal.getByText("Umbra takes the servers away").waitFor();
  await portal.close();
  await page.getByRole("button", { name: "Refresh" }).click();
  await page.locator(".cloudcard").getByText("No active plan").waitFor({ timeout: 15_000 });
  expect((await cloudServers(page)) === 0, "cloud servers are still listed after canceling");
  noErrors(page, "billing");
  ok("Umbra monthly → Totality yearly; the portal cancels; the card and the server list follow");

  /* 5 ------------------------------------------------------------------ */
  step("a lost number, recovered with the receipt");
  const lost = await newPage({ viewport: { width: 390, height: 844 }, isMobile: true });
  await lost.page.goto(`${APP}/?cloud=welcome`);
  await lost.page.getByRole("button", { name: "Lost your account number?" }).click();
  await lost.page.getByLabel("Email").fill("Alice@Example.com");
  await lost.page.getByLabel("Invoice number").fill("325-99999");
  await lost.page.getByRole("button", { name: "Get a new number" }).click();
  await lost.page.getByText("don't match a payment").waitFor();
  await lost.page.getByLabel("Invoice number").fill(invoice);
  await lost.page.getByRole("button", { name: "Get a new number" }).click();
  const recovered = (await lost.page.locator(".cloud__number").textContent()).trim();
  expect(recovered !== number && /^\d{4} \d{4} \d{4} \d{4}$/.test(recovered), "no new number");
  const old = await fetch(`${API}/v1/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ account_number: number }) });
  expect(old.status === 401, `the old number still works (${old.status})`);
  noErrors(lost.page, "recovery");
  await lost.ctx.close();
  ok("a wrong invoice is refused; the right receipt gets a new number and the old one stops working");

  /* 5b ----------------------------------------------------------------- */
  step("Simple and Expert");
  const modes = await newPage();
  await modes.page.goto(`${APP}/?demo`);
  await modes.page.getByRole("button", { name: "Locations" }).first().waitFor();
  expect((await modes.page.getByRole("button", { name: "Usage" }).count()) === 0, "Simple mode shows the Usage tab");
  await modes.page.getByRole("button", { name: "Locations" }).first().click();
  await modes.page.getByRole("heading", { name: "Locations" }).waitFor();
  await modes.page.getByRole("button", { name: "Settings" }).first().click();
  expect((await modes.page.getByText("Advanced").count()) === 0, "Simple mode shows the advanced settings");
  await modes.page.getByRole("switch", { name: "Expert mode" }).click();
  await modes.page.getByText("Advanced").waitFor();
  await modes.page.getByRole("button", { name: "Servers" }).first().click();
  await modes.page.getByRole("heading", { name: "Servers" }).waitFor();
  await modes.page.getByRole("button", { name: "Usage" }).first().click();
  await modes.page.getByRole("tab", { name: "30 days" }).click();
  const bars = modes.page.locator(".bars__col");
  expect(await bars.count() === 30, "Usage did not switch ranges");
  await bars.last().press("ArrowLeft");
  expect(await bars.nth(28).evaluate(el => el === document.activeElement), "keyboard inspection skipped a day");
  await modes.page.getByRole("button", { name: "Clear…", exact: true }).click();
  await modes.page.getByRole("button", { name: "Delete all", exact: true }).click();
  await modes.page.locator(".usage-total__value .num", { hasText: /^0$/ }).waitFor({ timeout: 1000 });
  expect(await modes.page.locator(".usage-mini strong").last().innerText() === "—", "empty usage claimed a VPN share");
  noErrors(modes.page, "modes");
  await modes.ctx.close();
  ok("Simple: three tabs, locations, no advanced settings; Expert brings back everything");

  step("compact Home, gestures, keyboard and reduced motion");
  const compact = await newPage({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });
  const handset = compact.page;
  await handset.goto(`${APP}/?demo&android`);
  const sun = handset.getByRole("button", { name: "Connect", exact: true });
  await sun.waitFor();
  expect(await handset.locator(".main").evaluate(el => el.scrollHeight <= el.clientHeight + 1), "simple Home scrolls on a phone");
  await sun.tap();
  await handset.getByRole("button", { name: "Cancel", exact: true }).tap();
  await handset.locator(".hero--disconnected").waitFor();
  // Capture the real haptics bridge calls after the browser engine has loaded.
  await handset.evaluate(() => {
    window.pulses = [];
    window.__TAURI_INTERNALS__ = { invoke: async (cmd, args) => {
      if (cmd === "plugin:vpn|haptic") window.pulses.push(args.options.kind);
    } };
  });
  const checkPulses = async (expected) => {
    const seen = await handset.evaluate(() => window.pulses.splice(0).join(","));
    expect(seen === expected, `expected haptics "${expected}", saw "${seen}"`);
  };
  await handset.emulateMedia({ reducedMotion: "reduce" });
  await sun.press("Enter");
  await handset.locator(".hero--connected").waitFor();
  await checkPulses("medium,success");
  const box = await handset.locator(".eclipse").boundingBox();
  const slide = async (dx, dy, armed) => {
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await handset.mouse.move(x, y);
    await handset.mouse.down();
    await handset.mouse.move(x + dx, y + dy, { steps: 6 });
    await handset.locator(".eclipse[data-armed]").waitFor({ state: armed ? "attached" : "detached", timeout: 1500 });
    await handset.mouse.up();
  };
  await slide(0, -108, false);
  expect(await handset.locator(".hero--connected").isVisible(), "vertical scroll disconnected the VPN");
  await checkPulses("");
  await slide(72, -54, true);
  await handset.locator(".hero--disconnected").waitFor();
  await checkPulses("thresholdOn");
  // Drag suppression ends with that gesture, including for taps on the text label.
  await handset.getByText("Tap to connect", { exact: true }).tap();
  await handset.getByText("Tap to cancel", { exact: true }).tap();
  await handset.locator(".hero--disconnected").waitFor();
  await checkPulses("medium,toggleOff");
  await handset.emulateMedia({ reducedMotion: "no-preference" });
  await slide(-72, 54, true);
  await handset.locator(".hero--connected").waitFor();
  await checkPulses("thresholdOn,success");
  await handset.getByRole("button", { name: "Disconnect", exact: true }).press("Space");
  await handset.locator(".hero--disconnected").waitFor();
  await checkPulses("toggleOff");
  await handset.getByRole("button", { name: "Settings", exact: true }).tap();
  const feedback = handset.getByRole("switch", { name: "Haptic feedback" });
  const preview = handset.getByRole("button", { name: "Try connection feedback" });
  await preview.tap();
  await checkPulses("selection,success");
  await feedback.tap();
  expect(await preview.isDisabled(), "haptics preview still enabled after switching off");
  await handset.getByRole("switch", { name: "Auto-connect" }).tap();
  await checkPulses("");
  await feedback.tap();
  await checkPulses("toggleOn");
  await handset.getByRole("switch", { name: "Auto-connect" }).tap();
  await checkPulses("toggleOff");
  noErrors(handset, "compact Home");
  await compact.ctx.close();
  ok("Home fits, tap cancels, slides toggle once, haptic feedback follows gestures and settings");

  /* 5c ----------------------------------------------------------------- */
  step("your own websites, and apps that skip the VPN (Android)");
  const routes = await newPage();
  await routes.page.goto(`${APP}/?demo&android`);
  await routes.page.getByRole("button", { name: "Settings" }).first().click();
  const health = routes.page.getByRole("button", { name: /Connection diagnostics/ });
  await health.click();
  await routes.page.getByRole("button", { name: "Start 24-hour recording" }).click();
  await routes.page.locator(".diagnostics pre").getByText(/DISCONNECTED/).waitFor();
  await routes.page.keyboard.press("Escape");
  // Android app exclusions are available in Simple mode, even before the first connection.
  await routes.page.getByRole("button", { name: /Apps that skip the VPN/ }).click();
  const search = routes.page.getByPlaceholder("Search apps");
  await search.click(); // wait for the sheet to settle before measuring the search field
  const start = await search.boundingBox();
  await search.fill("WeChat");
  expect(Math.abs((await search.boundingBox()).y - start.y) < 1, "filtering moved the app search field");
  await routes.page.getByRole("button", { name: "Clear app search" }).click();
  expect((await search.inputValue()) === "" && await search.evaluate(el => el === document.activeElement), "clear lost the search field");
  await search.fill("WeChat");
  await routes.page.getByRole("switch", { name: "WeChat skips the VPN" }).click();
  await routes.page.keyboard.press("Escape");
  await routes.page.getByRole("button", { name: /Apps that skip the VPN.*WeChat/ }).waitFor();
  await routes.page.getByRole("switch", { name: "Expert mode" }).click();
  await routes.page.getByRole("button", { name: /Your own websites/ }).click();
  const viaVpn = routes.page.getByRole("textbox", { name: "Add a website: Always through the VPN" });
  const direct = routes.page.getByRole("textbox", { name: "Add a website: Always direct" });
  await viaVpn.fill("https://www.bilibili.com/video/BV1 not!a-website");
  await viaVpn.press("Enter");
  await routes.page.locator('[data-list="proxySites"] .routing__item', { hasText: "bilibili.com" }).waitFor();
  await routes.page.getByRole("alert").getByText(/isn't a website name/).waitFor();
  expect((await viaVpn.inputValue()) === "not!a-website", "the field keeps more than what couldn't be added");
  await viaVpn.fill("google.com bilibili.com");
  await viaVpn.press("Enter");
  await routes.page.getByRole("status").getByText("Already in this list: bilibili.com").waitFor();
  expect((await viaVpn.inputValue()) === "", "the field isn't empty once everything is in the list");
  // Umbra's own connection check has to stay with the VPN
  await direct.fill("google.com");
  await direct.press("Enter");
  await routes.page.getByRole("alert").getByText(/has to stay with the VPN/).waitFor();
  // …but a site inside it can go direct, and wins
  await direct.fill("dl.google.com");
  await routes.page.getByRole("button", { name: "Add to Always direct" }).click();
  await routes.page.locator('[data-list="directSites"] .routing__item', { hasText: "dl.google.com" }).waitFor();
  // Typed but not added: closing the sheet adds it
  await direct.fill("example.org");
  await routes.page.keyboard.press("Escape");
  await routes.page.getByText("2 always direct · 2 always through the VPN").waitFor();
  await routes.page.getByRole("button", { name: /Apps that skip the VPN/ }).click();
  await routes.page.getByText(/Chinese apps on this phone/).waitFor();
  await routes.page.getByRole("button", { name: "Let them skip it" }).click();
  await routes.page.getByRole("switch", { name: "WeChat skips the VPN" }).click();
  expect((await routes.page.getByRole("switch", { name: "WeChat skips the VPN" }).getAttribute("aria-checked")) === "false", "WeChat still skips the VPN");
  expect((await routes.page.getByRole("switch", { name: "Alipay skips the VPN" }).getAttribute("aria-checked")) === "true", "Alipay doesn't skip the VPN");
  expect((await routes.page.getByRole("switch", { name: "YouTube skips the VPN" }).getAttribute("aria-checked")) === "false", "YouTube was let skip the VPN");
  await routes.page.keyboard.press("Escape");
  await routes.page.getByText(/Alipay, DiDi and 2 more/).waitFor();
  await routes.page.getByRole("button", { name: "Home" }).first().click();
  await routes.page.getByRole("button", { name: "Connect", exact: true }).click();
  await routes.page.locator(".nav__foot").getByText("Protected").waitFor({ timeout: 15_000 });
  const skipped = (await routes.page.evaluate(() => document.documentElement.dataset.previewExcludedApps ?? "")).split(" ").sort();
  expect(
    skipped.join(" ") === "com.eg.android.AlipayGphone com.sankuai.meituan com.sdu.didi.psnger com.taobao.taobao",
    `the VPN was told to let these skip it: ${skipped.join(", ")}`,
  );
  const siteRules = await routes.page.evaluate(() => document.documentElement.dataset.previewSiteRules ?? "");
  expect(
    siteRules === "direct:domain:dl.google.com proxy:domain:bilibili.com,domain:google.com direct:domain:example.org",
    `the config's own site rules: ${siteRules}`,
  );
  await routes.page.getByRole("button", { name: "Settings" }).first().click();
  await health.click();
  await routes.page.getByRole("button", { name: "Mark a problem now" }).click();
  const report = routes.page.locator(".diagnostics pre");
  await report.getByText(/Problem marks/).waitFor();
  await routes.ctx.grantPermissions(["clipboard-read", "clipboard-write"]);
  await routes.page.getByRole("button", { name: "Copy report" }).click();
  await routes.page.getByText("Report copied").waitFor();
  const copied = await routes.page.evaluate(() => navigator.clipboard.readText());
  expect(copied === await report.innerText() && copied.includes("UP=") && !/example|Alipay|bilibili|Tokyo|vless/i.test(copied),
    "diagnostics copy must match the private preview");
  await routes.page.getByRole("button", { name: "Stop and clear" }).click();
  await routes.page.getByRole("button", { name: "Tap again to delete recording" }).click();
  await routes.page.getByRole("button", { name: "Start 24-hour recording" }).waitFor();
  await routes.page.keyboard.press("Escape");
  await routes.page.getByRole("button", { name: "Advanced" }).click();
  const localDns = routes.page.getByLabel("Local DNS (for China sites)");
  await localDns.fill("https://dns.example.org/dns-query");
  await localDns.blur();
  await routes.page.getByRole("alert").filter({ hasText: /Kept your previous DNS/ }).waitFor();
  expect(await localDns.inputValue() === "223.5.5.5", "invalid DNS replaced the working resolver");
  await routes.page.getByRole("button", { name: "Reset settings" }).click();
  await routes.page.waitForFunction(() => document.documentElement.dataset.previewExcludedApps === ""
    && document.documentElement.dataset.previewSiteRules === "" && document.querySelector(".app--connected"));
  noErrors(routes.page, "routing");
  await routes.ctx.close();
  ok("sites cleaned up and checked, one list each, the most specific first; the suggested Chinese apps skip the VPN, one taken back; the tunnel gets both");

  /* 5d ----------------------------------------------------------------- */
  step("adaptive connections on Android and macOS");
  for (const os of ["android", "macos"]) {
    const { ctx, page } = await newPage(os === "android" ? { viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true } : {});
    const url = `${APP}/?demo&screen=settings&${os}`;
    await page.goto(url);
    const toggle = page.getByRole("switch", { name: "Adaptive connections" });
    expect(await toggle.getAttribute("aria-checked") === "false", "experiment enabled for an existing install");
    await toggle.click();
    await page.getByText(/Saved for Stealth/).waitFor();
    // Give the simulated engine one eligible server. Keep a version-1 settings
    // store across a reload, just as on an upgrade.
    await page.evaluate(() => {
      const data = JSON.parse(localStorage.getItem("umbra.servers"));
      const server = data.state.servers[0];
      server.profile.transport = { network: "xhttp", mode: "auto", path: "/app" };
      delete server.profile.flow;
      data.state.selected = server.id;
      localStorage.setItem("umbra.servers", JSON.stringify(data));
    });
    await page.goto(url + "&connect");
    await page.getByText(/Active on Stealth/).waitFor();
    expect(await toggle.getAttribute("aria-checked") === "true", "adaptive switch did not persist");
    await page.getByRole("switch", { name: "Expert mode" }).click();
    await toggle.click();
    const reconnect = page.getByRole("button", { name: "Reconnect now" });
    await reconnect.waitFor();
    expect(await page.evaluate(() => document.documentElement.dataset.previewAdaptive) === "proxy-0", "toggle interrupted an active session");
    await toggle.click();
    expect(await reconnect.count() === 0, "undo left a pending reconnect");
    await toggle.click();
    await reconnect.click();
    await page.waitForFunction(() => document.documentElement.dataset.previewAdaptive === "");
    await reconnect.waitFor({ state: "hidden" });
    noErrors(page, os + " adaptive connections");
    await ctx.close();
  }
  ok("adaptive opt-in persists, is reversible and waits for an explicit reconnect");

  /* 6 ------------------------------------------------------------------ */
  step("a network that blocks Umbra Cloud");
  const china = await newPage();
  await china.page.goto(`${APP}/?blocked`);
  await china.page.getByRole("button", { name: "Get Umbra Cloud" }).click();
  await china.page.getByRole("button", { name: /Create an account/ }).click();
  await china.page.getByText("Couldn't reach Umbra Cloud").waitFor({ timeout: 15_000 });
  await china.page.getByRole("button", { name: "Connect through a sign-up server" }).click();
  await china.page.locator(".cloud__number").waitFor({ timeout: 15_000 }); // the same step, tried again
  await china.page.getByText("Sign-up connection").first().waitFor();
  await china.page.getByLabel("I've saved my account number").check();
  await china.page.getByRole("button", { name: "Continue", exact: true }).click();
  await china.page.locator(".plans").waitFor({ timeout: 15_000 });
  const chinaCheckout = china.ctx.waitForEvent("page");
  await china.page.getByRole("button", { name: "Continue to payment" }).click();
  const pay = await chinaCheckout;
  await pay.getByRole("button", { name: "Pay (test)" }).click();
  await pay.getByText("Paid ✓").waitFor();
  await pay.close();
  await china.page.locator(".toast", { hasText: "Switched to your servers" }).waitFor({ timeout: 25_000 });
  await china.page.locator(".nav__foot").getByText("Protected").waitFor({ timeout: 10_000 });
  expect((await cloudServers(china.page)) === 12, "no cloud servers after paying through the sign-up server");
  noErrors(china.page, "blocked network");
  await china.ctx.close();
  ok("Umbra Cloud unreachable → a sign-up server → sign up and pay → own servers take over");

  /* 7 ------------------------------------------------------------------ */
  step("Umbra Cloud goes dark: the backup list still brings new servers");
  const dark = await newPage();
  await dark.page.goto(APP);
  await dark.page.getByRole("button", { name: "Get Umbra Cloud" }).click();
  await dark.page.getByRole("button", { name: /Create an account/ }).click();
  await dark.page.getByLabel("I've saved my account number").check();
  await dark.page.getByRole("button", { name: "Continue", exact: true }).click();
  const darkCheckout = dark.ctx.waitForEvent("page");
  await dark.page.getByRole("button", { name: "Continue to payment" }).click();
  const darkPay = await darkCheckout;
  await darkPay.getByRole("button", { name: "Pay (test)" }).click();
  await darkPay.getByText("Paid ✓").waitFor();
  await darkPay.close();
  await dark.page.locator(".cloud__done").waitFor({ timeout: 20_000 });
  expect((await cloudServers(dark.page)) === 12, "no cloud servers after paying");
  // While the app can't reach Umbra Cloud, a server joins its group (a rotation, say)
  const added = await fetch(`${API}/internal/servers/osaka-1`, {
    method: "PUT",
    headers: { authorization: `Bearer ${ADMIN}`, "content-type": "application/json" },
    body: JSON.stringify({
      group_id: "demo",
      name: "🇯🇵 Osaka",
      host: "198.51.100.77",
      port: 443,
      reality_sni: "www.microsoft.com",
      reality_pbk: "Gx2uCxs8bLnS3T2y0nQ1u2Pq9Gm3L9B4PZ1t3O5hVkM",
      reality_sid: "0a1b2c3d",
      xhttp_path: "/e2e",
      hy2_obfs: randomBytes(16).toString("hex"),
      hy2_pin: randomBytes(32).toString("hex"),
      hop_ports: "20000-20255",
    }),
  });
  expect(added.ok, `adding a server failed (${added.status})`);
  await dark.page.goto(`${APP}/?blocked`);
  await until("the backup list's servers", async () => (await cloudServers(dark.page)) === 16);
  const links = await dark.page.evaluate(() =>
    JSON.parse(localStorage.getItem("umbra.servers")).state.servers.filter((s) => s.subscriptionId === "umbra-cloud").map((s) => s.link),
  );
  expect(links.some((l) => l.includes("198.51.100.77")), "the new server isn't in the list");
  expect(!links.some((l) => l.includes("UMBRA-DEVICE")), "the backup list's links weren't filled in with this device's credentials");
  noErrors(dark.page, "dark");
  ok("Umbra Cloud unreachable → the signed list on a mirror → the new server, with this device's credentials");

  /* 8 ------------------------------------------------------------------ */
  step("crackdown mode");
  const on = await fetch(`${API}/internal/crackdown`, {
    method: "PUT",
    headers: { authorization: `Bearer ${ADMIN}`, "content-type": "application/json" },
    body: JSON.stringify({ on: true, hours: 6, note: "a test" }),
  });
  expect(on.ok, `turning crackdown mode on failed (${on.status})`);
  await dark.page.reload(); // still ?blocked: only the mirror's list can tell it
  await dark.page.getByText("Censors are stricter than usual right now (a test), so Umbra is staying extra hidden").waitFor({ timeout: 20_000 });
  await dark.page.getByRole("button", { name: "Connect", exact: true }).click();
  await dark.page.locator(".nav__foot").getByText("Protected").waitFor({ timeout: 15_000 });
  const protocols = (await dark.page.evaluate(() => document.documentElement.dataset.previewProtocols ?? "")).split(" ");
  expect(protocols.length === 8 && protocols.every((p) => p === "vless"), `the tunnel got more than the stealthy ways in: ${protocols.join(", ")}`);
  noErrors(dark.page, "crackdown");
  await dark.ctx.close();
  ok("the list carries crackdown mode; one sentence on Home; 8 stealthy ways in, no Turbo");

  /* 9 ------------------------------------------------------------------ */
  step("the promise");
  // ?unreachable: the tunnel comes up but nothing gets through; ?minute=150: the clock runs fast
  const down = await newPage();
  await down.page.goto(`${APP}/?unreachable&minute=150`);
  await down.page.getByRole("button", { name: "Get Umbra Cloud" }).click();
  await down.page.getByRole("button", { name: /Create an account/ }).click();
  await down.page.getByLabel("I've saved my account number").check();
  await down.page.getByRole("button", { name: "Continue", exact: true }).click();
  await down.page.locator(".plan__perks").first().waitFor();
  await down.page.getByText("Our promise: for every day Umbra doesn't work for you, you get 2 free days and extra data.").waitFor();
  const downCheckout = down.ctx.waitForEvent("page");
  await down.page.getByRole("button", { name: "Continue to payment" }).click();
  const downPay = await downCheckout;
  await downPay.getByRole("button", { name: "Pay (test)" }).click();
  await downPay.getByText("Paid ✓").waitFor();
  await downPay.close();
  await down.page.locator(".cloud__done").waitFor({ timeout: 20_000 });
  await down.page.getByRole("button", { name: "Connect now" }).click();
  await down.page.locator(".hero__title", { hasText: "Server not answering" }).waitFor({ timeout: 40_000 });
  await down.page.getByRole("button", { name: "Settings" }).first().click();
  await down.page.locator(".cloudcard__promise", { hasText: /Umbra didn't work for you for \d+ min this month\. Each full day adds 2 free days and 13 GB of data\./ }).waitFor({ timeout: 60_000 });
  // A whole day (another device of the account saw more): 2 free days, 13 GB more
  const renewsBefore = await down.page.evaluate(() => JSON.parse(localStorage.getItem("umbra.account")).state.summary.access_until);
  const deviceToken = await down.page.evaluate(() => JSON.parse(localStorage.getItem("umbra.account")).state.token);
  const today = new Date().toISOString().slice(0, 10);
  const big = await fetch(`${API}/v1/account/outage`, {
    method: "POST",
    headers: { authorization: `Bearer ${deviceToken}`, "content-type": "application/json" },
    body: JSON.stringify({ days: { [today]: 1440 } }),
  });
  expect(big.ok, `reporting failed (${big.status})`);
  await down.page.getByRole("button", { name: "Refresh" }).click();
  await down.page.getByText("We made up for it").waitFor({ timeout: 15_000 });
  await down.page.getByText("so you get 2 free days and 13 GB more data", { exact: false }).waitFor();
  await down.page.locator(".cloudcard").getByText(/of 213 GB/).waitFor();
  await down.page.locator(".cloudcard").getByText("includes 13 GB extra", { exact: false }).waitFor();
  // The next payment moved back two days ("Paddle" confirms it a moment later)
  await until("the renewal two days later", async () => {
    await down.page.getByRole("button", { name: "Refresh" }).click();
    const after = await down.page.evaluate(() => JSON.parse(localStorage.getItem("umbra.account")).state.summary.access_until);
    return Date.parse(after) - Date.parse(renewsBefore) === 2 * 86400_000;
  });
  noErrors(down.page, "promise");
  ok("the promise on the plans; dead tunnel + working network → minutes counted and reported → the card; a full day → 2 free days (renewal moved) + 13 GB");

  /* 10 ----------------------------------------------------------------- */
  step("family on one plan");
  // The payer: flow 9's paying account (a sixth new account would hit the real sign-up limit)
  const payer = down;
  await payer.page.goto(APP);
  await payer.page.getByRole("button", { name: "Settings" }).first().click();
  await payer.page.locator(".cloudcard").getByText("1 of 5 · family and your other devices").waitFor();
  await payer.page.locator(".cloudcard").getByRole("button", { name: "Manage", exact: true }).click();
  await payer.page.getByRole("button", { name: "Add a phone or computer" }).click();
  const familyCode = (await payer.page.locator(".linkcode__code").textContent()).trim();
  expect(/^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/.test(familyCode), `odd code: ${familyCode}`);
  expect((await payer.page.locator(".linkcode__qr svg").count()) === 1, "no QR code");

  const mum = await newPage({ viewport: { width: 390, height: 844 }, isMobile: true });
  await mum.page.goto(`${APP}/?cloud=welcome`);
  await mum.page.getByRole("button", { name: /I have a code from another device/ }).click();
  await mum.page.getByLabel("Code").fill("ABCD-EFGH");
  await mum.page.getByRole("button", { name: "Add this device" }).click();
  await mum.page.getByText("That code doesn't work").waitFor();
  await mum.page.getByLabel("Code").fill(familyCode.toLowerCase().replace("-", ""));
  await mum.page.getByRole("button", { name: "Add this device" }).click();
  await mum.page.locator(".cloud__done").waitFor({ timeout: 15_000 });
  const mumServers = await cloudServers(mum.page);
  expect(mumServers > 0 && mumServers === (await cloudServers(payer.page)), `the added phone got ${mumServers} server entries`);
  const mumState = await mum.page.evaluate(() => JSON.parse(localStorage.getItem("umbra.account")).state);
  expect(mumState.number === null, "the added phone knows the account number");

  // The payer's sheet notices the new device by itself; rename it, then sign it out
  await payer.page.locator(".toast", { hasText: "Browser is in" }).waitFor({ timeout: 15_000 });
  // The added phone uses the plan, but the account stays with whoever has the number: no new
  // number, no billing, no adding or signing out others (in the app, and when asked directly)
  const refused = await fetch(`${API}/v1/account/number`, { method: "POST", headers: { authorization: `Bearer ${mumState.token}` } });
  expect(refused.status === 403, `the added phone could swap the account number (${refused.status})`);
  await mum.page.goto(APP);
  await mum.page.getByRole("button", { name: "Settings" }).first().click();
  const mumCard = mum.page.locator(".cloudcard");
  await mumCard.getByText("With whoever added this device").waitFor({ timeout: 15_000 });
  expect((await mumCard.getByRole("button", { name: /Change plan|Manage subscription|New number/ }).count()) === 0, "the added phone is offered billing or a new number");
  await mumCard.getByRole("button", { name: "Manage", exact: true }).click();
  await mum.page.getByText("This device was added to someone's plan with a code.", { exact: false }).waitFor();
  expect((await mum.page.getByRole("button", { name: /Add a phone or computer|^Sign .* out$/ }).count()) === 0, "the added phone can add or sign out devices");
  await payer.page.getByRole("button", { name: "Rename Browser", exact: true }).last().click();
  await payer.page.getByLabel("Device name").fill("Mum's phone");
  await payer.page.getByRole("button", { name: "Save" }).click();
  await payer.page.locator(".cloud__devices").getByText("Mum's phone").waitFor();
  await payer.page.getByRole("button", { name: "Sign Mum's phone out" }).click();
  await payer.page.locator(".cloud__devices").getByText("Mum's phone").waitFor({ state: "detached" });
  noErrors(payer.page, "family (payer)");
  noErrors(mum.page, "family (added phone)");
  await payer.ctx.close();
  await mum.ctx.close();
  ok("a code adds a phone without the account number; own servers; it can't take the account over; renamed and signed out by the payer");

  /* 11 ----------------------------------------------------------------- */
  step("a trip pass");
  // Flow 1's account, canceled in flow 4: no plan now
  await page.goto(APP);
  await page.getByRole("button", { name: "Settings" }).first().click();
  await page.locator(".cloudcard").getByText("No active plan").waitFor({ timeout: 15_000 });
  await page.locator(".cloudcard").getByRole("button", { name: "Choose a plan" }).click();
  await page.getByRole("button", { name: /Just one trip\?/ }).click();
  await page.locator(".plan", { hasText: "1 week" }).click();
  const passCheckout = ctx.waitForEvent("page");
  await page.getByRole("button", { name: "Continue to payment · €7.99" }).click();
  const passPay = await passCheckout;
  await passPay.getByText("Trip pass · 1 week").waitFor();
  await passPay.getByRole("button", { name: "Pay (test)" }).click();
  await passPay.getByText("Your trip pass (1 week) is active").waitFor();
  await passPay.close();
  await page.locator(".cloud__done").waitFor({ timeout: 20_000 });
  expect((await cloudServers(page)) > 0, "no servers with a trip pass");
  await page.keyboard.press("Escape");
  const card = page.locator(".cloudcard");
  await card.getByText(/Trip pass · until /).waitFor({ timeout: 15_000 });
  const until1 = await page.evaluate(() => JSON.parse(localStorage.getItem("umbra.account")).state.summary.access_until);
  expect((await card.getByRole("button", { name: "Manage subscription" }).count()) === 0, "a pass offers to manage a subscription");
  // More days: the end moves out by two weeks
  await card.getByRole("button", { name: "Add days" }).click();
  await page.locator(".plan", { hasText: "2 weeks" }).click();
  const moreCheckout = ctx.waitForEvent("page");
  await page.getByRole("button", { name: "Continue to payment · €11.99" }).click();
  const morePay = await moreCheckout;
  await morePay.getByRole("button", { name: "Pay (test)" }).click();
  await morePay.getByText("Paid ✓").waitFor();
  await morePay.close();
  await page.locator(".cloud__done").waitFor({ timeout: 20_000 });
  const until2 = await page.evaluate(() => JSON.parse(localStorage.getItem("umbra.account")).state.summary.access_until);
  expect(Date.parse(until2) - Date.parse(until1) === 14 * 86400_000, `the pass didn't grow by 14 days: ${until1} → ${until2}`);
  noErrors(page, "trip pass");
  ok("no plan → a 1-week trip pass (no subscription to manage) → 2 more weeks added on");

  await ctx.close();
  console.log("✓ Umbra Cloud: every flow works in the browser");
} catch (e) {
  failed = true;
  console.error(`✗ ${e instanceof Error ? e.message : e}`);
  console.error("--- demo log (last lines)");
  console.error(demoLog.split("\n").slice(-25).join("\n"));
} finally {
  await browser?.close();
  stopDemo();
}
process.exit(failed ? 1 : 0);
