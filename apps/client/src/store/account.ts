/**
 * Umbra Cloud on this device: the account number, this device's token, the plan and data
 * used, and the cloud servers (kept in the server list like a subscription, refreshed every
 * 30 minutes and whenever the tunnel comes up).
 *
 * Talking to the account API goes through the tunnel while connected (from inside a censored
 * network that's the only way through), and directly otherwise; if one way fails, the other is
 * tried once.
 */
import { create } from "zustand";
import { persist } from "zustand/middleware";
import {
  accountApi,
  ApiError,
  describeError,
  NetworkError,
  formatAccountNumber,
  type AccountSummary,
  type Billing,
  type DeviceInfo,
  type PlanId,
} from "../lib/account/api";
import { unreachableCloudServers } from "../lib/account/blocked";
import { engine, type HttpRequest, type Platform } from "../lib/engine";
import { fetchLists, fillLinks, LIST_KEY, LIST_URLS, readGroup, safeMirrors } from "../lib/account/backup";
import { hasOnboarding, onboardingServers, setSignupLinks } from "../lib/account/onboarding";
import { crackdownOn, parseCrackdown } from "../lib/account/crackdown";
import { addMinute, countsAsDown, dayOf, NETWORK_PROBES, unsent } from "../lib/account/outage";
import { setCrackdown, useCrackdown } from "./crackdown";
import { connect, disconnect, onConnected, onMetrics, useConnection } from "./connection";
import { useServers } from "./servers";
import { toast } from "./toast";

/** The account API's address: set at build time; Settings → Advanced can change it (testing, staging) */
export const DEFAULT_API: string = import.meta.env.VITE_UMBRA_API ?? "";

export interface AccountState {
  /** Where the account API is: this build's address, unless Settings → Advanced set another one */
  apiUrl: string;
  /** True when apiUrl was typed in by hand; otherwise it follows the build (see mergeStored) */
  apiCustom: boolean;
  /** This device's token (umb_…), while signed in */
  token: string | null;
  /** "1234 5678 9012 3456": the only way into the account, shown in the app so it can be saved */
  number: string | null;
  deviceId: string | null;
  summary: AccountSummary | null;
  /** When the cloud server list was last fetched, and how often to fetch it (seconds) */
  serversAt: number | null;
  refreshAfter: number;
  /** Why the last server list fetch failed, if it did (payment_required, data_limit_reached, network…) */
  serversError: string | null;
  /** Cloud server id → when this device last reported it unreachable (ms) */
  reported: Record<string, number>;
  /** Backup server lists: this group's key, this device's credentials (to fill into the list's links) */
  backupKey: string | null;
  device: { uuid: string; hy2_password: string } | null;
  /** Mirrors learned from lists, and the sign-up links of the newest list */
  mirrors: string[];
  signupLinks: string[];
  /** The newest list this device took servers from (issued_at, s) */
  listAt: number | null;
  /** The newest list this device has accepted at all (issued_at, s): an older one is never listened to again */
  listSeenAt: number | null;
  /** The promise: minutes per day Umbra didn't work here, and what the API has heard of them */
  outage: Record<string, number>;
  outageSent: Record<string, number>;
}

const SIGNED_OUT: Omit<AccountState, "apiUrl" | "apiCustom"> = {
  token: null,
  number: null,
  deviceId: null,
  summary: null,
  serversAt: null,
  refreshAfter: 1800,
  serversError: null,
  reported: {},
  backupKey: null,
  device: null,
  mirrors: [],
  signupLinks: [],
  listAt: null,
  listSeenAt: null,
  outage: {},
  outageSent: {},
};

/**
 * What was stored by a version that kept the build's own address like a setting: a device that's
 * signed in keeps talking to the server its token came from; one that isn't follows the build.
 */
export function migrateStored(stored: unknown, version: number): Partial<AccountState> {
  const s = (stored && typeof stored === "object" ? stored : {}) as Partial<AccountState>;
  if (version < 2) s.apiCustom = typeof s.token === "string" && typeof s.apiUrl === "string" && s.apiUrl !== DEFAULT_API;
  return s;
}

/**
 * The stored state over this build's defaults. The account API's address comes from the build
 * unless it was set by hand: an update that moves Umbra Cloud to a new address (the old one
 * blocked, or given up) must reach every installed app, and nobody's token or account number
 * should keep going to an address Umbra no longer owns.
 */
export function mergeStored(stored: unknown, current: AccountState): AccountState {
  const merged = { ...current, ...(stored && typeof stored === "object" ? (stored as Partial<AccountState>) : {}) };
  if (merged.apiCustom !== true || typeof merged.apiUrl !== "string") return { ...merged, apiUrl: DEFAULT_API, apiCustom: false };
  return merged;
}

export const useAccount = create<AccountState>()(
  persist((): AccountState => ({ apiUrl: DEFAULT_API, apiCustom: false, ...SIGNED_OUT }), {
    name: "umbra.account",
    version: 2,
    migrate: migrateStored,
    merge: mergeStored,
  }),
);

/**
 * An address typed into Settings → Advanced: https, or this computer itself over http (the local
 * demo). Anything else in plain http would send the account number over the network in the clear.
 */
export function validApiAddress(url: string): boolean {
  if (/^https:\/\/[^\s/]+(\/[^\s]*)?$/.test(url)) return true;
  return /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?(\/[^\s]*)?$/.test(url);
}

/** Points the app at another account API (testing, staging); "" switches Umbra Cloud off. Only while signed out. */
export function setApiAddress(url: string): void {
  if (signedIn()) throw new Error("The address can only change while signed out");
  if (url !== "" && url !== DEFAULT_API && !validApiAddress(url)) throw new Error("That isn't an address Umbra can use");
  useAccount.setState({ apiUrl: url, apiCustom: url !== DEFAULT_API });
}

const set = useAccount.setState;
const get = useAccount.getState;

// Sign-up links from the last backup list beat the ones built into the app
setSignupLinks(get().signupLinks);
// Requests from an earlier sign-in must never replace a new session's data.
let session = 0;
useAccount.subscribe((s, prev) => {
  if (s.token !== prev.token || s.apiUrl !== prev.apiUrl) session++;
  if (s.signupLinks !== prev.signupLinks) setSignupLinks(s.signupLinks);
});

export const signedIn = (s: AccountState = get()) => s.token !== null;

/** Through the tunnel while connected, else directly; the other way once if the first fails */
async function transport(req: HttpRequest) {
  const viaTunnel = useConnection.getState().state === "connected";
  try {
    return await engine.httpRequest({ ...req, direct: !viaTunnel });
  } catch (e) {
    if (!viaTunnel) throw e;
    return engine.httpRequest({ ...req, direct: true });
  }
}

const api = () => accountApi(get().apiUrl, transport, () => get().token);

const DEVICE_NAMES: Record<Platform, string> = {
  macos: "Mac",
  windows: "Windows PC",
  linux: "Linux computer",
  android: "Android phone",
  ios: "iPhone",
  web: "Browser",
};

function thisDevice(): { name: string; platform: string } {
  const p = useConnection.getState().caps?.platform ?? "web";
  return { name: DEVICE_NAMES[p] ?? "Device", platform: p === "web" ? "other" : p };
}

/** Forgets the account on this device (and its cloud servers); what lists taught us stays */
function forget() {
  const { mirrors, signupLinks, listAt, listSeenAt } = get();
  set({ ...SIGNED_OUT, mirrors, signupLinks, listAt, listSeenAt });
  useServers.getState().replaceCloudServers([]);
}

/* ------------------------------------------------------------------ */
/* Actions                                                             */
/* ------------------------------------------------------------------ */

/** A new account; its number is shown once and kept here. Not signed in yet. */
export async function createAccount(): Promise<string> {
  const { account_number } = await api().createAccount();
  set({ ...SIGNED_OUT, number: account_number });
  return account_number;
}

export type SignInResult = { ok: true; active: boolean } | { ok: false; limit: number; devices: DeviceInfo[] };

/**
 * Signs this device in. At the plan's device limit it answers with the devices instead, and
 * calling again with `replaceDeviceId` signs that one out to make room.
 */
export async function signIn(number: string, replaceDeviceId?: string): Promise<SignInResult> {
  const me = thisDevice();
  try {
    const r = await api().login(number.replace(/\D/g, ""), me.name, me.platform, replaceDeviceId);
    set({ token: r.device_token, number: formatAccountNumber(number), deviceId: r.device.id, summary: r.account, serversError: null });
    if (r.account.active) await refreshServers({ quiet: true });
    return { ok: true, active: r.account.active };
  } catch (e) {
    if (e instanceof ApiError && e.code === "device_limit") {
      return { ok: false, limit: Number(e.data?.limit ?? 0), devices: (e.data?.devices as DeviceInfo[] | undefined) ?? [] };
    }
    throw e;
  }
}

/**
 * Adds this device to an account with a code from a device that's signed in (family, a new
 * phone). Like signIn, but without the account number, which this device then doesn't know.
 */
export async function signInWithCode(code: string, replaceDeviceId?: string): Promise<SignInResult> {
  const me = thisDevice();
  try {
    const r = await api().link(code, me.name, me.platform, replaceDeviceId);
    set({ token: r.device_token, number: null, deviceId: r.device.id, summary: r.account, serversError: null });
    if (r.account.active) await refreshServers({ quiet: true });
    return { ok: true, active: r.account.active };
  } catch (e) {
    if (e instanceof ApiError && e.code === "device_limit") {
      return { ok: false, limit: Number(e.data?.limit ?? 0), devices: (e.data?.devices as DeviceInfo[] | undefined) ?? [] };
    }
    throw e;
  }
}

/** A code to add another device with (valid 10 minutes, once) */
export async function createLinkCode(): Promise<{ code: string; expiresAt: number; url: string | null }> {
  const r = await api().linkCode();
  return { code: r.code, expiresAt: Date.parse(r.expires_at), url: r.url };
}

export async function renameDevice(id: string, name: string): Promise<void> {
  await api().renameDevice(id, name);
  await refreshAccount();
}

/** Plan, access, devices and data used */
export async function refreshAccount(): Promise<AccountSummary | null> {
  if (!signedIn()) return null;
  const startedIn = session;
  try {
    const summary = await api().account();
    if (startedIn !== session) return null;
    set({ summary });
    return summary;
  } catch (e) {
    if (startedIn !== session) return null;
    if (e instanceof ApiError && e.status === 401) {
      forget();
      toast({ kind: "info", title: "Signed out", body: "This device was signed out of Umbra Cloud." });
      return null;
    }
    throw e;
  }
}

/** Fetches the cloud servers into the server list; keeps the old ones if the API can't be reached */
export async function refreshServers(o: { quiet?: boolean } = {}): Promise<boolean> {
  if (!signedIn()) return false;
  const startedIn = session;
  try {
    const r = await api().servers();
    if (startedIn !== session) return false;
    const { count } = useServers.getState().replaceCloudServers(r.servers);
    set({
      serversAt: Date.now(),
      refreshAfter: r.refresh_after || 1800,
      serversError: null,
      ...(r.backup?.key ? { backupKey: r.backup.key } : {}),
      ...(r.device ? { device: r.device } : {}),
    });
    setCrackdown(parseCrackdown(r.crackdown));
    // On a sign-up server: the customer's own servers are here, so move over to them
    if (count > 0 && useConnection.getState().purpose === "onboarding") void switchToOwnServers();
    if (!o.quiet) toast({ kind: "success", title: "Servers updated", body: `${count} way${count === 1 ? "" : "s"} to connect` });
    return count > 0;
  } catch (e) {
    if (startedIn !== session) return false;
    if (e instanceof ApiError) {
      if (e.status === 401) {
        forget();
        toast({ kind: "info", title: "Signed out", body: "This device was signed out of Umbra Cloud." });
        return false;
      }
      // No plan, or the data is used up: these servers would refuse us anyway; the plan shown is out of date
      if (e.code === "payment_required" || e.code === "data_limit_reached") {
        useServers.getState().replaceCloudServers([]);
        void refreshAccount().catch(() => undefined);
      }
      set({ serversError: e.code });
    } else {
      set({ serversError: "network" });
      // Umbra Cloud can't be reached: the backup lists may know where the servers are now
      if (await refreshFromBackups()) {
        if (!o.quiet) toast({ kind: "success", title: "Servers updated", body: "Found through a backup list" });
        return true;
      }
    }
    if (!o.quiet) toast({ kind: "error", title: "Couldn't update servers", body: describeError(e) });
    return false;
  }
}

/** Can this device reach a big website directly? (Then a dead tunnel is Umbra's fault, not the network's) */
async function networkWorks(): Promise<boolean> {
  const tries = NETWORK_PROBES.map((url) =>
    engine.httpRequest({ url, method: "GET", headers: {}, timeoutMs: 8000, direct: true }).then((r) => (r.status > 0 && r.status < 500 ? true : Promise.reject())),
  );
  return Promise.any(tries).catch(() => false);
}

/** One minute of the promise's clock: counted if Umbra Cloud should work right now and doesn't */
export async function countOutageMinute(now = Date.now()): Promise<boolean> {
  const s = get();
  if (!signedIn(s) || !s.summary?.active) return false;
  const c = useConnection.getState();
  const servers = useServers.getState().servers;
  const cloud = c.sessionServers.some((x) => servers.find((e) => e.id === x.serverId)?.cloudServerId);
  if (c.purpose !== "normal" || !countsAsDown({ state: c.state, reachable: c.reachable, attemptAt: c.attemptAt, cloud, now })) return false;
  if (!(await networkWorks()) || s.token !== get().token) return false;
  set({ outage: addMinute(get().outage, dayOf(now)) });
  return true;
}

/** Tells the account API about minutes it hasn't heard of yet (it keeps the most per day) */
export async function reportOutage(): Promise<void> {
  const s = get();
  if (!signedIn(s)) return;
  const days = unsent(s.outage, s.outageSent);
  if (!Object.keys(days).length) return;
  await api().reportOutage(days);
  if (s.token !== get().token) return;
  set({ outageSent: { ...get().outageSent, ...days } });
  void refreshAccount().catch(() => undefined);
}

/**
 * Checks every backup list it knows of (built in, learned from earlier lists, and the API's own
 * copy). Always keeps what's new: mirrors and sign-up links. Takes the servers from it only when
 * the list is newer than what the account API last gave us. True if servers came from it.
 */
export async function refreshFromBackups(): Promise<boolean> {
  if (!LIST_KEY) return false;
  const startedIn = session;
  const s0 = get();
  const urls = [...LIST_URLS, ...s0.mirrors, ...(s0.apiUrl ? [`${s0.apiUrl.replace(/\/+$/, "")}/v1/list`] : [])];
  if (!urls.length) return false;
  const [best] = await fetchLists(urls, transport).catch(() => []);
  if (!best || startedIn !== session) return false;
  // Older than a list this device already accepted: a mirror serving an old copy must not bring
  // back the mirrors, sign-up servers or crackdown state that a newer list replaced
  const seen = get().listSeenAt;
  if (seen !== null && best.issued_at < seen) return false;
  set({
    mirrors: safeMirrors(best.mirrors),
    signupLinks: best.onboarding.filter((l) => l.length <= 2000).slice(0, 10),
    listSeenAt: best.issued_at,
  });
  const s = get();
  // Crackdown mode, unless the account API has said something newer
  if (s.serversAt === null || best.issued_at >= Math.floor(s.serversAt / 1000)) setCrackdown(parseCrackdown(best.crackdown));
  if (!signedIn(s) || !s.summary?.active || !s.backupKey || !s.device) return false;
  // Older than what the account API last said: keep that (a list from the same second is as good)
  if (s.serversAt !== null && best.issued_at < Math.floor(s.serversAt / 1000)) return false;
  if (s.listAt !== null && best.issued_at <= s.listAt) return false; // seen it
  const servers = await readGroup(best, s.backupKey);
  const latest = get();
  if (!servers || startedIn !== session || latest.listSeenAt !== best.issued_at ||
      latest.serversAt !== s.serversAt || latest.listAt !== s.listAt || !latest.summary?.active) return false;
  const premium = latest.summary.plan?.id === "totality";
  const usable = servers.filter((x) => premium || !x.premium).map((x) => ({ id: x.id, links: fillLinks(x.links, s.device!) }));
  if (!usable.length) return false;
  const { count } = useServers.getState().replaceCloudServers(usable);
  set({ listAt: best.issued_at });
  if (count > 0 && useConnection.getState().purpose === "onboarding") void switchToOwnServers();
  return count > 0;
}

/** Plan first, then the servers if there's a plan (none without one: they'd refuse us anyway) */
export async function refreshAll(o: { quiet?: boolean } = {}): Promise<void> {
  const startedIn = session;
  let s: AccountSummary | null;
  try {
    s = await refreshAccount();
  } catch (e) {
    if (startedIn !== session) return;
    // Umbra Cloud can't be reached: try the backup lists for fresh servers instead
    if (e instanceof NetworkError) {
      set({ serversError: "network" });
      await refreshFromBackups();
      return;
    }
    throw e;
  }
  if (!s || startedIn !== session) return;
  if (s.active) {
    await refreshServers(o);
  } else {
    useServers.getState().replaceCloudServers([]);
    set({ serversError: "payment_required" });
  }
}

/**
 * Umbra Cloud can't be reached from here (a network that blocks it): connect through a built-in
 * sign-up server, which reaches only the account API, the checkout and Paddle. True if connected.
 */
export async function connectForSignup(): Promise<boolean> {
  if (!hasOnboarding()) return false;
  if (useConnection.getState().state === "connected") await disconnect();
  await connect({ servers: onboardingServers(), purpose: "onboarding" });
  return useConnection.getState().state === "connected";
}

async function switchToOwnServers() {
  if (useConnection.getState().purpose !== "onboarding") return;
  await disconnect();
  await connect();
  if (useConnection.getState().state === "connected") {
    toast({ kind: "success", title: "Switched to your servers", body: "The sign-up connection is no longer needed." });
  }
}

/** Signs this device out (and tells the API, if it can be reached) */
export async function signOut(): Promise<void> {
  const id = get().deviceId;
  // Dispatch with the current token, then invalidate local requests immediately.
  const removal = id ? api().removeDevice(id).catch(() => undefined) : undefined;
  forget();
  await removal;
}

/** Signs another device out */
export async function removeDevice(id: string): Promise<void> {
  if (id === get().deviceId) return signOut();
  await api().removeDevice(id);
  await refreshAccount();
}

/** A new account number (if the old one leaked); the old one stops working, devices stay signed in */
export async function newAccountNumber(): Promise<string> {
  const startedIn = session;
  const { account_number } = await api().newNumber();
  if (startedIn !== session) throw new Error("Account changed");
  set({ number: account_number });
  return account_number;
}

/** Opens Paddle's portal (cancel, card, invoices) in the browser */
export async function openPortal(): Promise<void> {
  const { url } = await api().portal();
  await engine.openUrl(url);
}

/**
 * Switches the running subscription to another plan or billing period. Paddle charges or credits
 * the difference and tells the API; this waits (up to a minute) until the account shows it.
 */
export async function changePlan(plan: PlanId, billing: Billing): Promise<boolean> {
  await api().changePlan(plan, billing);
  const until = Date.now() + 60_000;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 2000));
    const s = await refreshAccount().catch(() => null);
    if (s?.plan?.id === plan && s.billing === billing) {
      await refreshServers({ quiet: true });
      return true;
    }
  }
  return false;
}

/** Lost number: the invoice number and email from a Paddle receipt get a new one (shown once) */
export async function recoverAccount(email: string, invoiceNumber: string): Promise<string> {
  const { account_number } = await api().recover(email.trim(), invoiceNumber.trim());
  set({ ...SIGNED_OUT, number: account_number });
  return account_number;
}

/** Opens the checkout for a plan in the browser */
export async function startCheckout(plan: PlanId, billing: Billing): Promise<void> {
  const { url } = await api().checkout(plan, billing);
  await engine.openUrl(url);
}

/** A trip pass: one payment, no subscription */
export async function startPassCheckout(days: number): Promise<void> {
  const { url } = await api().checkoutPass(days);
  await engine.openUrl(url);
}

/**
 * After the checkout opened: checks every few seconds until the payment arrives (Paddle tells
 * the API within seconds), then fetches the servers. False if stopped or after 20 minutes.
 */
export async function waitForPayment(signal: AbortSignal, accessAfter?: number): Promise<boolean> {
  const until = Date.now() + 20 * 60_000;
  while (!signal.aborted && Date.now() < until) {
    try {
      const s = await refreshAccount();
      if (!s) return false;
      // Adding days to a running pass: wait for its end to move, not just for "active"
      if (s.active && (accessAfter === undefined || Date.parse(s.access_until ?? "") > accessAfter)) {
        await refreshServers({ quiet: true });
        return true;
      }
    } catch {
      /* keep trying */
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* Keeping it fresh                                                    */
/* ------------------------------------------------------------------ */

/** Cloud server id → since when every way into it has failed (memory only) */
const deadSince = new Map<string, number>();
const REPORT_AFTER_MS = 2 * 60_000;
let started = false;

/** At app start: refresh now, every minute check whether it's time again, and watch the tunnel */
export function initAccount(): void {
  if (started) return;
  started = true;

  const due = () => {
    const s = get();
    return signedIn(s) && (s.serversAt === null || Date.now() - s.serversAt > s.refreshAfter * 1000);
  };
  const refresh = () => void refreshAll({ quiet: true }).catch(() => undefined);
  if (signedIn()) refresh();
  setInterval(() => due() && refresh(), 60_000);

  // A fresh copy of the backup list every few hours (every hour in crackdown mode), so the app
  // knows the mirrors and sign-up servers when it needs them
  const backupEvery = () => (crackdownOn(useCrackdown.getState().crackdown) ? 3600_000 : 6 * 3600_000);
  let backupsAt = 0;
  setInterval(() => {
    if (Date.now() - backupsAt < backupEvery()) return;
    backupsAt = Date.now();
    void refreshFromBackups().catch(() => undefined);
  }, 60_000);

  // The promise: count the minutes Umbra Cloud should work and doesn't, report them now and then.
  // The browser preview can run this clock faster for its tests (dev builds only: ?minute=200).
  const minute = (import.meta.env.DEV && Number(new URLSearchParams(globalThis.location?.search ?? "").get("minute"))) || 60_000;
  setInterval(() => void countOutageMinute().catch(() => undefined), minute);
  let outageReportAt = 0;
  setInterval(() => {
    if (Date.now() - outageReportAt < 15 * minute) return;
    outageReportAt = Date.now();
    void reportOutage().catch(() => undefined);
  }, minute);

  // A fresh tunnel: fetch through it if the list is more than a few minutes old
  onConnected(() => {
    const s = get();
    if (signedIn(s) && (s.serversAt === null || Date.now() - s.serversAt > 5 * 60_000)) refresh();
  });

  // A cloud server that can't be reached while others work, for 2 minutes: tell the API (once an hour)
  onMetrics((m, session) => {
    const s = get();
    if (!signedIn(s)) return;
    const now = Date.now();
    const dead = new Set(unreachableCloudServers(m?.observatory, session, useServers.getState().servers));
    for (const id of [...deadSince.keys()]) if (!dead.has(id)) deadSince.delete(id);
    for (const id of dead) {
      const since = deadSince.get(id) ?? now;
      deadSince.set(id, since);
      if (now - since < REPORT_AFTER_MS || now - (s.reported[id] ?? 0) < 3600_000) continue;
      set({ reported: { ...get().reported, [id]: now } });
      void api().reportUnreachable(id).catch(() => undefined);
    }
  });
}
