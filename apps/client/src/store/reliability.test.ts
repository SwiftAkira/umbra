import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { engine, type HttpResult } from "../lib/engine";
import { DEMO_LINKS } from "../lib/engine/mock";
import { refreshAccount, refreshServers, signOut, useAccount } from "./account";
import { connect, disconnect, initEngine, reconnectIfConnected, useConnection } from "./connection";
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

it("applies the newest server and app list once when startup finishes", async () => {
  const start = deferred<void>();
  vi.mocked(engine.connect).mockReturnValueOnce(start.promise);
  const [first, second] = servers().servers;
  servers().select(first!.id);
  useSettings.getState().set({ excludedApps: ["com.tencent.mm"] });
  const pending = connect();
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
});

it("cancellation wins over a late startup and a pending settings change", async () => {
  const start = deferred<void>();
  vi.mocked(engine.connect).mockReturnValueOnce(start.promise);
  vi.mocked(engine.status).mockResolvedValue({ state: "disconnected" });
  const pending = connect();
  await reconnectIfConnected();
  const stopped = disconnect();
  start.resolve();
  await Promise.all([pending, stopped]);
  expect(engine.connect).toHaveBeenCalledTimes(1);
  expect(engine.disconnect).toHaveBeenCalledTimes(1);
  expect(state().state).toBe("disconnected");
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
