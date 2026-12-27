import * as nativeLocation from "../lib/engine/tauri";
import { fetchExitInfo } from "../lib/exitInfo";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LINKS } from "../../../../packages/xray-config/test/fixtures";
import { engine, type HttpResult } from "../lib/engine";
import { DEMO_LINKS } from "../lib/engine/mock";
import * as feedback from "../lib/haptics";
import { refreshAccount, refreshServers, signOut, useAccount } from "./account";
import { connect, disconnect, initEngine, reconnectIfConnected, refreshExit, useConnection } from "./connection";
import { useServers } from "./servers";
import { useUsage } from "./usage";
import { useSettings } from "./settings";

vi.hoisted(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

const servers = useServers.getState;
const state = useConnection.getState;
const caps = { platform: "android", mobile: true, modes: ["tun"] } as const;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", new EventTarget());
  useServers.setState(useServers.getInitialState());
  useSettings.getState().reset();
  useAccount.setState(useAccount.getInitialState());
  useConnection.setState({ ...useConnection.getInitialState(), caps: { ...caps, modes: ["tun"] } });
  servers().addFromText(DEMO_LINKS.join("\n"));
  vi.spyOn(engine, "connect").mockResolvedValue(undefined);
  vi.spyOn(engine, "disconnect").mockResolvedValue(undefined);
  vi.spyOn(engine, "capabilities").mockResolvedValue({ ...caps, modes: ["tun"] });
  vi.spyOn(engine, "status").mockResolvedValue({ state: "connected" });
  vi.spyOn(engine, "httpGet").mockResolvedValue({ status: 404, body: "" });
  vi.spyOn(engine, "measureDelay").mockResolvedValue(60);
});

afterEach(async () => {
  vi.mocked(engine.status).mockResolvedValue({ state: "disconnected" });
  await disconnect();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  Reflect.deleteProperty(globalThis, "window");
});

it("stages the opt-in without disconnecting, preserves exclusions and restores the original config", async () => {
  const { added } = servers().addFromText(LINKS.xhttpReality);
  servers().select(added[0]!.id);
  useSettings.getState().set({ excludedApps: ["com.tencent.mm"], directSites: ["direct.example"] });
  expect(useSettings.getState().adaptiveConnections).toBe(false);
  await connect();
  const baseline = vi.mocked(engine.connect).mock.calls[0]![0];
  expect(JSON.parse(baseline.config)).not.toHaveProperty("umbraAdaptive");
  useSettings.getState().set({ adaptiveConnections: true });
  expect(state().adaptive).toBe("off");
  expect(engine.connect).toHaveBeenCalledTimes(1);
  await reconnectIfConnected();
  const next = vi.mocked(engine.connect).mock.calls[1]![0];
  expect(next.excludedApps).toEqual(["com.tencent.mm"]);
  expect(JSON.parse(next.config)).toEqual({ ...JSON.parse(baseline.config), umbraAdaptive: ["proxy-0"] });
  expect(state().adaptive).toBe("checking");
  useSettings.getState().set({ adaptiveConnections: false });
  await reconnectIfConnected();
  expect(vi.mocked(engine.connect).mock.calls[2]![0]).toEqual(baseline);
  expect(engine.disconnect).not.toHaveBeenCalled();
  useSettings.getState().set({ adaptiveConnections: true });
  useSettings.getState().reset();
  expect(useSettings.getState().adaptiveConnections).toBe(false);
});

it("tracks the selected Mac route and the native fallback without counting stream decisions as traffic", async () => {
  mac();
  servers().addFromText(LINKS.xhttpReality);
  servers().select("auto");
  useSettings.getState().set({ adaptiveConnections: true });
  await connect();
  const request = vi.mocked(engine.connect).mock.calls[0]![0];
  expect(request).toMatchObject({ mode: "tun", macSession: true });
  const cfg = JSON.parse(request.config);
  const [tag] = cfg.umbraAdaptive;
  const other = cfg.outbounds.find((o: { tag: string }) => o.tag.startsWith("proxy-") && o.tag !== tag).tag;
  const sample = (active: string, uplink: number, fallback = 0) => ({
    observatory: { [active]: { alive: true, delay: 50 } },
    stats: { outbound: { [tag]: { uplink, downlink: 300 } },
      adaptive: { [tag]: { shared: 5, reserved: 2, cooldowns: 1, fallback } } },
  });
  vi.mocked(engine.metrics).mockResolvedValueOnce(sample(other, 100))
    .mockResolvedValueOnce(sample(tag, 200)).mockResolvedValueOnce(null).mockResolvedValueOnce(sample(tag, 350, 1));
  await vi.advanceTimersByTimeAsync(1000);
  expect(state().adaptive).toBe("ready");
  await vi.advanceTimersByTimeAsync(2000);
  expect(state().adaptive).toBe("active");
  expect(state().adaptiveCounters?.reserved).toBe(2);
  await vi.advanceTimersByTimeAsync(1000);
  expect(state().adaptive).toBe("fallback");
  expect(state().session.up).toBe(250);
  expect(engine.connect).toHaveBeenCalledTimes(1);
});

it("reports the Android service's applied mode on reattach and skips the experiment during sign-up", async () => {
  const { added } = servers().addFromText(LINKS.xhttpReality);
  servers().select(added[0]!.id);
  vi.spyOn(engine, "metrics").mockResolvedValue({ stats: {
    outbound: { "proxy-0": { uplink: 200, downlink: 300 } },
    adaptive: { "proxy-0": { shared: 1, reserved: 0, cooldowns: 0, fallback: 0 } },
  } });
  await initEngine();
  await vi.advanceTimersByTimeAsync(1000);
  expect(state().adaptive).toBe("active");
  expect(useSettings.getState().adaptiveConnections).toBe(false);
  expect(engine.connect).not.toHaveBeenCalled();
  vi.mocked(engine.status).mockResolvedValue({ state: "disconnected" });
  await disconnect();
  useSettings.getState().set({ adaptiveConnections: true });
  await connect({ servers: added, purpose: "onboarding" });
  expect(JSON.parse(vi.mocked(engine.connect).mock.calls[0]![0].config)).not.toHaveProperty("umbraAdaptive");
});

it("applies the newest server and app list once when startup finishes", async () => {
  const pulse = vi.spyOn(feedback, "haptic");
  const start = deferred<void>();
  vi.mocked(engine.connect).mockReturnValueOnce(start.promise);
  const [first, second] = servers().servers;
  servers().select(first!.id);
  useSettings.getState().set({ excludedApps: ["com.tencent.mm"] });
  const pending = connect({ feedback: true });
  expect(pulse).not.toHaveBeenCalled();
  servers().select(second!.id);
  await reconnectIfConnected();
  useSettings.getState().reset();
  await reconnectIfConnected();
  start.resolve();
  await pending;
  expect(engine.connect).toHaveBeenCalledTimes(2);
  expect(engine.connect).toHaveBeenLastCalledWith(expect.objectContaining({ excludedApps: [], mode: "tun" }));
  expect(state().sessionServers.map((s) => s.serverId)).toEqual([second!.id]);
  expect(engine.disconnect).not.toHaveBeenCalled();
  expect(pulse).toHaveBeenCalledExactlyOnceWith("success");
  await reconnectIfConnected();
  expect(pulse).toHaveBeenCalledTimes(1);
});

it("cancellation wins over a late startup and a pending settings change", async () => {
  const pulse = vi.spyOn(feedback, "haptic");
  const start = deferred<void>();
  vi.mocked(engine.connect).mockReturnValueOnce(start.promise);
  vi.mocked(engine.status).mockResolvedValue({ state: "disconnected" });
  const pending = connect({ feedback: true });
  await reconnectIfConnected();
  const stopped = disconnect();
  start.resolve();
  await Promise.all([pending, stopped]);
  expect(engine.connect).toHaveBeenCalledTimes(1);
  expect(engine.disconnect).toHaveBeenCalledTimes(1);
  expect(state().state).toBe("disconnected");
  expect(pulse).not.toHaveBeenCalled();
});

it("reports a failed manual connection once without a success pulse", async () => {
  const pulse = vi.spyOn(feedback, "haptic");
  vi.mocked(engine.connect).mockRejectedValueOnce(new Error("unavailable"));
  await connect({ feedback: true });
  expect(state().state).toBe("error");
  expect(pulse).toHaveBeenCalledExactlyOnceWith("error");
});

it("also gives a single rejection when a saved setting prevents startup", async () => {
  const pulse = vi.spyOn(feedback, "haptic");
  useSettings.getState().set({ domesticDns: "invalid" });
  await connect({ feedback: true });
  expect(engine.connect).not.toHaveBeenCalled();
  expect(state().state).toBe("error");
  expect(pulse).toHaveBeenCalledExactlyOnceWith("error");
});

it("starts silently on launch when auto-connect is enabled", async () => {
  const pulse = vi.spyOn(feedback, "haptic");
  useSettings.getState().set({ autoConnect: true });
  vi.mocked(engine.status).mockResolvedValueOnce({ state: "disconnected" });
  await initEngine();
  await vi.advanceTimersByTimeAsync(10);
  expect(state().state).toBe("connected");
  expect(pulse).not.toHaveBeenCalled();
});

it("picks up a tunnel still starting when the app launches", async () => {
  vi.mocked(engine.status).mockResolvedValueOnce({ state: "connecting" });
  await initEngine();
  expect(state().state).toBe("connecting");
  await vi.advanceTimersByTimeAsync(1100);
  expect(state().state).toBe("connected");
  expect(engine.connect).not.toHaveBeenCalled();
});

it("keeps the previous counter across missing samples and rebases after a real reset", async () => {
  const values = [1000, null, 1200, 1300, 20, 35];
  vi.spyOn(engine, "metrics").mockImplementation(async () => {
    const uplink = values.shift();
    return uplink == null ? null : { stats: { outbound: { "proxy-0": { uplink, downlink: 0 } } } };
  });
  await connect();
  await vi.advanceTimersByTimeAsync(6000);
  expect(state().session.up).toBe(315);
});

it("keeps a subscription and its selection on a captive portal and ignores removed subscriptions", () => {
  const { id } = servers().addSubscription("https://example.invalid/list");
  const links = DEMO_LINKS.join("\n");
  servers().replaceSubscriptionServers(id, links);
  const selected = servers().servers.find((s) => s.subscriptionId === id)!.id;
  servers().select(selected);
  for (const body of ["", "<html>Sign in</html>"]) {
    expect(servers().replaceSubscriptionServers(id, body).count).toBe(0);
    expect(servers().selected).toBe(selected);
    expect(servers().servers.filter((s) => s.subscriptionId === id)).toHaveLength(2);
  }
  expect(servers().replaceSubscriptionServers(id, DEMO_LINKS[0]!).count).toBe(1);
  servers().removeSubscription(id);
  expect(servers().replaceSubscriptionServers(id, links).count).toBe(0);
});

it("ignores an old server list after sign-out", async () => {
  useAccount.setState({ apiUrl: "https://example.invalid", token: "first", deviceId: "demo" });
  const response = deferred<HttpResult>();
  vi.spyOn(engine, "httpRequest").mockReturnValueOnce(response.promise).mockResolvedValue({ status: 204, body: "" });
  const pending = refreshServers();
  await signOut();
  response.resolve({ status: 200, body: JSON.stringify({ servers: [{ id: "demo", links: DEMO_LINKS }] }) });
  expect(await pending).toBe(false);
  expect(servers().servers.some((s) => s.cloudServerId)).toBe(false);
  expect(useAccount.getState().serversAt).toBeNull();
});

it("an old unauthorized response cannot sign out a different account", async () => {
  useAccount.setState({ apiUrl: "https://example.invalid", token: "first" });
  const response = deferred<HttpResult>();
  vi.spyOn(engine, "httpRequest").mockReturnValueOnce(response.promise);
  const pending = refreshAccount();
  useAccount.setState({ token: "second" });
  response.resolve({ status: 401, body: "{}" });
  await pending;
  expect(useAccount.getState().token).toBe("second");
});

it("retries once after Android gets back online and two probes fail, never after disconnect", async () => {
  vi.mocked(engine.status).mockResolvedValueOnce({ state: "disconnected" });
  await initEngine();
  await connect();
  vi.mocked(engine.measureDelay).mockResolvedValue(-1);
  window.dispatchEvent(new Event("online"));
  await vi.advanceTimersByTimeAsync(5000);
  expect(engine.connect).toHaveBeenCalledTimes(2);
  vi.mocked(engine.status).mockResolvedValue({ state: "disconnected" });
  await disconnect();
  window.dispatchEvent(new Event("online"));
  await vi.advanceTimersByTimeAsync(5000);
  expect(engine.connect).toHaveBeenCalledTimes(2);
});

function mac(mode: "proxy" | "tun" = "tun", macSession = true) {
  useConnection.setState({ caps: { platform: "macos", mobile: false, modes: ["proxy", "tun"] } });
  useSettings.getState().set({ tunnelMode: mode, macSession });
  vi.spyOn(engine, "metrics").mockResolvedValue(null);
}

it("repairs a stalled Mac tunnel with the same server and approval, then backs off", async () => {
  mac();
  servers().select(servers().servers[1]!.id);
  vi.mocked(engine.measureDelay).mockResolvedValue(-1);
  await connect();
  const first = vi.mocked(engine.connect).mock.calls[0]![0];
  expect(first).toMatchObject({ macSession: true, mode: "tun", recovery: false });
  await vi.advanceTimersByTimeAsync(8000);
  expect(engine.connect).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(2000);
  expect(engine.connect).toHaveBeenLastCalledWith({ ...first, recovery: true });
  expect(engine.connect).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(50_000);
  expect(engine.connect).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(160_000);
  expect(engine.connect).toHaveBeenCalledTimes(3);
  expect(state().reachable).toBe(false);
});

it("doesn't interrupt a working Mac when only the main health endpoint fails", async () => {
  mac("proxy");
  vi.mocked(engine.measureDelay).mockImplementation(async (url) => url.includes("ipwho") ? 170 : -1);
  await connect();
  await vi.advanceTimersByTimeAsync(11_000);
  expect(engine.connect).toHaveBeenCalledTimes(1);
  expect(state().reachable).toBe(true);
});

it("repairs a Mac core exit but respects a manual stop and the original password mode", async () => {
  mac();
  vi.mocked(engine.status).mockResolvedValueOnce({ state: "error", error: "core stopped" });
  await connect();
  await vi.advanceTimersByTimeAsync(3300);
  expect(engine.connect).toHaveBeenCalledTimes(2);
  vi.mocked(engine.status).mockResolvedValue({ state: "disconnected" });
  await disconnect();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(engine.connect).toHaveBeenCalledTimes(2);
  useSettings.getState().set({ macSession: false });
  vi.mocked(engine.status).mockResolvedValue({ state: "error" });
  await connect();
  await vi.advanceTimersByTimeAsync(15_000);
  expect(engine.connect).toHaveBeenCalledTimes(3);
  expect(state().state).toBe("error");
});

it("lets Android service own recovery when the WebView also sees online", async () => {
  vi.mocked(engine.capabilities).mockResolvedValue({ ...caps, modes: ["tun"], nativeRecovery: true });
  vi.mocked(engine.status).mockResolvedValueOnce({ state: "disconnected" });
  vi.mocked(engine.measureDelay).mockResolvedValue(-1);
  vi.spyOn(engine, "metrics").mockResolvedValue(null);
  await initEngine();
  useSettings.getState().set({ excludedApps: ["com.tencent.mm"] });
  await connect();
  window.dispatchEvent(new Event("online"));
  await vi.advanceTimersByTimeAsync(75_000);
  expect(engine.connect).toHaveBeenCalledTimes(1);
  expect(engine.disconnect).not.toHaveBeenCalled();
  expect(state().reachable).toBe(false);
});

it("samples the new route immediately with a fresh probe, even without traffic counters", async () => {
  mac();
  const metrics = vi.mocked(engine.metrics);
  metrics.mockResolvedValue({ observatory: { "proxy-0": { alive: true, delay: 100 } } });
  await connect();
  await vi.advanceTimersByTimeAsync(1400);
  expect(state().activeTag).toBe("proxy-0");
  metrics.mockResolvedValue({ observatory: { "proxy-1": { alive: true, delay: 80 } } });
  vi.mocked(engine.measureDelay).mockResolvedValue(310);
  await vi.advanceTimersByTimeAsync(1300);
  expect(engine.measureDelay).toHaveBeenLastCalledWith(expect.any(String), 6000, true);
  expect(state().activeTag).toBe("proxy-1");
  expect(state().latency).toBe(310);
  await vi.advanceTimersByTimeAsync(15_000);
  expect(engine.measureDelay).toHaveBeenLastCalledWith(expect.any(String), 6000, false);
});

it("batches usage writes while keeping live samples and clear immediately visible", async () => {
  const usage = useUsage.getState();
  usage.clear();
  const writes = vi.mocked(localStorage.setItem);
  writes.mockClear();
  for (let i = 0; i < 5; i++) usage.addTraffic(10, 0, 0, 1);
  expect(writes).not.toHaveBeenCalled();
  expect(Object.values(useUsage.getState().days)[0]?.up).toBe(50);
  await vi.advanceTimersByTimeAsync(5000);
  expect(writes).toHaveBeenCalledTimes(1);
  usage.addTraffic(10, 0, 0, 1);
  usage.clear();
  expect(writes).toHaveBeenCalledTimes(2);
  expect(JSON.parse(writes.mock.lastCall![1]).state.days).toEqual({});
});

it.each(["macos", "android"])("only bonds the chosen personal Stealth+ entry on %s", async (platform) => {
  if (platform === "macos") mac();
  const { added } = servers().addFromText(LINKS.xhttpReality);
  const id = added[0]!.id;
  servers().select(id);
  const config = () => JSON.parse(vi.mocked(engine.connect).mock.calls.at(-1)![0].config);
  await connect();
  const original = config();
  expect(original).not.toHaveProperty("umbraBond");
  useSettings.getState().set({ bondServerId: id });
  expect(engine.connect).toHaveBeenCalledTimes(1);
  await reconnectIfConnected();
  expect(config()).toEqual({ ...original, umbraAdaptive: ["proxy-0"], umbraBond: true });
  expect(state().bondRequested).toBe(true);
  servers().select("auto");
  await reconnectIfConnected();
  expect(config()).not.toHaveProperty("umbraBond");
  expect(state().bondRequested).toBe(false);
  servers().select(id);
  useSettings.getState().set({ bondServerId: null });
  await reconnectIfConnected();
  expect(config()).toEqual(original);
});

it.each(["macos", "android"])("only prioritises the chosen Stealth+ server on %s", async (platform) => {
  if (platform === "macos") mac();
  const { added } = servers().addFromText(LINKS.xhttpReality);
  const id = added[0]!.id;
  servers().select(id);
  const config = () => JSON.parse(vi.mocked(engine.connect).mock.calls.at(-1)![0].config);
  await connect();
  const original = config();
  expect(original).not.toHaveProperty("umbraPriority");
  useSettings.getState().set({ priorityServerId: id });
  expect(engine.connect).toHaveBeenCalledTimes(1);
  await reconnectIfConnected();
  expect(config()).toEqual({ ...original, umbraAdaptive: ["proxy-0"], umbraPriority: true });
  expect(state().priorityRequested).toBe(true);
  vi.spyOn(engine, "metrics").mockResolvedValue({ stats: {
    outbound: { "proxy-0": { uplink: 10000, downlink: 40 } },
    transport: { "proxy-0": { rttUs: 71000, sent: 120, retrans: 3 } },
    adaptive: { "proxy-0": { shared: 1, reserved: 1, cooldowns: 0, fallback: 0, paced: 8000, cuts: 1 } },
  } });
  await vi.advanceTimersByTimeAsync(1700);
  expect(state().serverSample?.rttUs).toBe(71000);
  expect(state().latency).toBe(60);
  expect(state().primaryHistory).toEqual([60]);
  expect(state().adaptiveCounters?.paced).toBe(8000);
  vi.mocked(engine.metrics).mockResolvedValue(null);
  await vi.advanceTimersByTimeAsync(1100);
  expect(state().serverSample).toBeNull();
  servers().select("auto");
  await reconnectIfConnected();
  expect(config()).not.toHaveProperty("umbraPriority");
  expect(state().priorityRequested).toBe(false);
  expect(state().primaryHistory).toEqual([]);
  servers().select(id);
  useSettings.getState().set({ priorityServerId: null });
  await reconnectIfConnected();
  expect(config()).toEqual(original);
});

it.each(["macos", "android"])("applies both switches with one reconnect and can remove either on %s", async (platform) => {
  if (platform === "macos") mac();
  const id = servers().addFromText(LINKS.xhttpReality).added[0]!.id;
  servers().select(id);
  const config = () => JSON.parse(vi.mocked(engine.connect).mock.calls.at(-1)![0].config);
  await connect();
  const original = config();
  const single = { ...original, umbraAdaptive: ["proxy-0"] };
  useSettings.getState().set({ priorityServerId: id, bondServerId: id });
  expect(engine.connect).toHaveBeenCalledTimes(1);
  await reconnectIfConnected();
  expect(config()).toEqual({ ...single, umbraBond: true, umbraPriority: true });
  expect(state()).toMatchObject({ bondRequested: true, priorityRequested: true });
  servers().select("auto");
  await reconnectIfConnected();
  expect(state()).toMatchObject({ bondRequested: false, priorityRequested: false });
  servers().select(id);
  useSettings.getState().set({ priorityServerId: null });
  await reconnectIfConnected();
  expect(config()).toEqual({ ...single, umbraBond: true });
  useSettings.getState().set({ priorityServerId: id, bondServerId: null });
  await reconnectIfConnected();
  expect(config()).toEqual({ ...single, umbraPriority: true });
  useSettings.getState().set({ priorityServerId: null });
  await reconnectIfConnected();
  expect(config()).toEqual(original);
});

it("keeps TikTok on the VPN ahead of Smart routing, preserves other exceptions and restores them all", async () => {
  const directSites = ["API.TikTok.com", "nottiktok.com", "edgesuite.net"];
  const excludedApps = ["com.zhiliaoapp.musically", "com.ss.android.ugc.trill", "com.ss.android.ugc.aweme"];
  const settings = useSettings.getState();
  expect(settings.tiktokMode || settings.matchExitLocation).toBe(false);
  settings.set({ directSites, excludedApps });
  await connect();
  const baseline = vi.mocked(engine.connect).mock.calls[0]![0];
  settings.set({ tiktokMode: true });
  await reconnectIfConnected();
  const trial = vi.mocked(engine.connect).mock.calls[1]![0];
  expect(trial.excludedApps).toEqual(["com.ss.android.ugc.aweme"]);
  const config = JSON.parse(trial.config);
  const order = JSON.stringify(config.routing.rules);
  expect(order).not.toContain("domain:api.tiktok.com");
  expect(order).toContain("domain:nottiktok.com");
  expect(order.indexOf("domain:tiktokcdn.com.edgesuite.net")).toBeLessThan(order.indexOf("domain:edgesuite.net"));
  for (const host of ["tik-tokapi.com", "tiktok.com", "tiktokrow-cdn.com"]) {
    const name = "domain:" + host;
    expect(order.indexOf(name)).toBeGreaterThan(order.indexOf("geosite:category-ads-all"));
    expect(order.indexOf(name)).toBeLessThan(order.indexOf("geosite:cn"));
    expect(config.dns.servers).toContainEqual(expect.objectContaining({
      address: settings.remoteDns, domains: expect.arrayContaining([name]), skipFallback: true, finalQuery: true,
    }));
  }
  expect(useSettings.getState()).toMatchObject({ directSites, excludedApps });
  settings.set({ tiktokMode: false });
  await reconnectIfConnected();
  expect(vi.mocked(engine.connect).mock.calls[2]![0]).toEqual(baseline);
});

it.each(["smart", "global"] as const)("only adds the Android destination trial marker in %s mode", async (routing) => {
  const { added } = servers().addFromText(LINKS.xhttpReality);
  servers().select(added[0]!.id);
  const settings = useSettings.getState();
  expect(settings.tiktokKeepIp).toBe(false);
  settings.set({ tiktokMode: true, routing, proxySites: ["custom.test"], priorityServerId: added[0]!.id });
  const config = () => JSON.parse(vi.mocked(engine.connect).mock.calls.at(-1)![0].config);
  await connect();
  const original = config();
  expect(original).not.toHaveProperty("umbraKeepDestination");
  settings.set({ tiktokKeepIp: true });
  await reconnectIfConnected();
  const { umbraKeepDestination, ...rest } = config();
  expect(umbraKeepDestination).toContain("tiktok.com");
  expect(umbraKeepDestination).not.toContain("custom.test");
  expect(rest).toEqual(original);
  vi.spyOn(engine, "metrics").mockResolvedValueOnce({ stats: { keptDestinations: 0 } })
    .mockResolvedValue({ stats: { keptDestinations: 3 } });
  await vi.advanceTimersByTimeAsync(1000);
  expect(state().keptDestinations).toBe(0);
  await vi.advanceTimersByTimeAsync(1000);
  expect(state().keptDestinations).toBe(3);
  settings.set({ tiktokKeepIp: false });
  await reconnectIfConnected();
  expect(state().keptDestinations).toBeNull();
  expect(config()).toEqual(original);
});

it.each(["off", "onboarding", "macos", "ios"])("omits the destination experiment for %s", async (mode) => {
  if (mode === "macos") mac();
  if (mode === "ios") useConnection.setState({ caps: { platform: "ios", mobile: true, modes: ["tun"] } });
  useSettings.getState().set({ tiktokMode: mode !== "off", tiktokKeepIp: true });
  const { added } = servers().addFromText(LINKS.xhttpReality);
  await connect(mode === "onboarding" ? { servers: added, purpose: "onboarding" } : {});
  expect(JSON.parse(vi.mocked(engine.connect).mock.calls[0]![0].config)).not.toHaveProperty("umbraKeepDestination");
});

const seoul = { status: 200, body: JSON.stringify({ ip: "203.0.113.10", city: "Seoul", latitude: 37.57, longitude: 126.98 }) };

it("matches only a live Android session and clears providers on disconnect", async () => {
  const mock = vi.spyOn(nativeLocation, "setMockLocation").mockResolvedValue("active");
  vi.mocked(engine.status).mockResolvedValue({ state: "connected", since: 981 });
  vi.mocked(engine.httpGet).mockResolvedValue(seoul);
  useSettings.getState().set({ tiktokMode: true });
  await connect();
  await refreshExit();
  expect(mock).not.toHaveBeenCalled();
  useSettings.getState().set({ matchExitLocation: true });
  await vi.advanceTimersByTimeAsync(1);
  expect(mock).toHaveBeenCalledWith(981, [37.57, 126.98]);
  expect(state().locationStatus).toBe("active");
  vi.mocked(engine.status).mockResolvedValue({ state: "disconnected" });
  await disconnect();
  expect(mock).toHaveBeenLastCalledWith(null, null);
});

it("cannot reactivate a mock when the switch was turned off during the exit request", async () => {
  const mock = vi.spyOn(nativeLocation, "setMockLocation").mockResolvedValue("off");
  const slow = deferred<HttpResult>();
  vi.mocked(engine.status).mockResolvedValue({ state: "connected", since: 982 });
  vi.mocked(engine.httpGet).mockReturnValueOnce(slow.promise);
  useSettings.getState().set({ tiktokMode: true, matchExitLocation: true });
  await connect();
  const pending = refreshExit();
  await vi.advanceTimersByTimeAsync(1);
  useSettings.getState().reset();
  slow.resolve(seoul);
  await pending;
  await vi.advanceTimersByTimeAsync(1);
  expect(mock.mock.calls).toEqual([[null, null]]);
  expect(state().locationStatus).toBe("off");
});

it("discards direct and invalid coordinates and never sets mock providers on Mac", async () => {
  const mock = vi.spyOn(nativeLocation, "setMockLocation");
  vi.mocked(engine.httpGet).mockResolvedValueOnce(seoul)
    .mockResolvedValueOnce({ status: 200, body: '{"ip":"203.0.113.1","latitude":91,"longitude":1}' })
    .mockResolvedValue(seoul);
  expect((await fetchExitInfo(true))?.coordinates).toBeUndefined();
  expect((await fetchExitInfo())?.coordinates).toBeUndefined();
  useConnection.setState({ caps: { platform: "macos", mobile: false, modes: ["proxy"] } });
  useSettings.getState().set({ tiktokMode: true, matchExitLocation: true });
  await connect();
  await refreshExit();
  expect(mock).not.toHaveBeenCalled();
});

it("ignores a late result after switching exits and reports missing developer selection", async () => {
  const mock = vi.spyOn(nativeLocation, "setMockLocation").mockResolvedValue("setup");
  const slow = deferred<HttpResult>();
  vi.mocked(engine.status).mockResolvedValue({ state: "connected", since: 985 });
  vi.mocked(engine.httpGet).mockReturnValueOnce(slow.promise).mockResolvedValue(seoul);
  useSettings.getState().set({ tiktokMode: true, matchExitLocation: true });
  await connect();
  const pending = refreshExit();
  await vi.advanceTimersByTimeAsync(1);
  await refreshExit();
  slow.resolve({ status: 200, body: '{"ip":"203.0.113.23","latitude":52,"longitude":4}' });
  await pending;
  await vi.advanceTimersByTimeAsync(1);
  expect(mock.mock.calls).toEqual([[985, [37.57, 126.98]]]);
  expect(state().locationStatus).toBe("setup");
  expect(state().exit?.city).toBe("Seoul");
});
