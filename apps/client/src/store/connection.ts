import { create } from "zustand";
import { causeCode, record, recording, routeCode, transferInProgress } from "../lib/diagnostics";
import { takeReconnect } from "../lib/relaunch";
import { buildClientConfig, proxyTag, TAGS } from "@umbra/xray-config";
import { engine, type AdaptiveCounters, type EngineCapabilities, type EngineState, type TransportSample, type TunnelMode, type XrayMetrics } from "../lib/engine";
import { fetchExitInfo, type ExitInfo } from "../lib/exitInfo";
import { onboardingServers } from "../lib/account/onboarding";
import { crackdownOn, noneAlive, stealthiest } from "../lib/account/crackdown";
import { useCrackdown } from "./crackdown";
import { activeServers, newId, useServers, type ServerEntry } from "./servers";
import { useSettings } from "./settings";
import { useUsage } from "./usage";
import { toast } from "./toast";
import { haptic, setHapticsAvailable } from "../lib/haptics";
import { tiktokDomains, tiktokRoutes } from "../lib/tiktok";
import { setMockLocation, type LocationStatus } from "../lib/engine/tauri";
import { smoothRate } from "../lib/speed";

export interface SpeedSample {
  t: number;
  up: number;
  down: number;
}

export interface SessionServer {
  tag: string;
  serverId: string;
  name: string;
}

interface ConnectionState {
  caps: EngineCapabilities | null;
  state: EngineState;
  error: string | null;
  since: number | null;
  /** One sample per second, newest last */
  samples: SpeedSample[];
  /** Smoothed over a few seconds for display (see lib/speed); `samples` stay raw */
  speed: { up: number; down: number };
  peak: { up: number; down: number };
  session: { up: number; down: number; direct: number };
  latency: number | null;
  latencyHistory: number[];
  /** Does anything actually get through? null = still checking */
  reachable: boolean | null;
  exit: ExitInfo | null;
  exitLoading: boolean;
  locationStatus: LocationStatus;
  keptDestinations: number | null;
  /** Where websites see you WITHOUT Umbra, looked up directly while disconnected */
  here: ExitInfo | null;
  /** In automatic mode: which server Xray is currently using */
  activeTag: string | null;
  sessionServers: SessionServer[];
  sessionMode: TunnelMode | null;
  /** The live core can differ from the switch until the next connection. */
  adaptive: "off" | "checking" | "ready" | "active" | "fallback" | null;
  priorityRequested: boolean;
  serverSample: TransportSample | null;
  primaryHistory: number[];
  bondRequested: boolean;
  adaptiveCounters: AdaptiveCounters | null;
  /** "onboarding": connected through a sign-up server, which only reaches Umbra's own pages */
  purpose: "normal" | "onboarding";
  /** Crackdown mode left the less stealthy ways in out of this connection (see lib/account/crackdown) */
  narrowed: boolean;
  /** When the person last tried to connect (ms): the promise counts failed tries for a while */
  attemptAt: number | null;
}

export const HISTORY_SECONDS = 90;

/** The text entries of a saved list (storage can hand back anything) */
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
/** An Android package name, e.g. com.tencent.mm */
const PACKAGE_NAME = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;
/**
 * Has to be a host Smart routing sends through the VPN: www.gstatic.com is on China's list
 * (geosite:cn), so a probe there went direct and "worked" while the server was down. Google itself
 * is blocked in China, so an answer from it proves the tunnel works. lib/routing.ts OWN_CHECKS
 * keeps it off the always-direct list.
 */
const PROBE_URL = "https://www.google.com/generate_204";

const initialLive = {
  samples: [] as SpeedSample[],
  speed: { up: 0, down: 0 },
  peak: { up: 0, down: 0 },
  session: { up: 0, down: 0, direct: 0 },
  latency: null,
  latencyHistory: [] as number[],
  reachable: null as boolean | null,
  exit: null,
  exitLoading: false,
  locationStatus: "off" as const,
  keptDestinations: null,
  activeTag: null,
  sessionMode: null,
  adaptive: null,
  priorityRequested: false,
  serverSample: null,
  primaryHistory: [] as number[],
  bondRequested: false,
  adaptiveCounters: null,
};

export const useConnection = create<ConnectionState>()(() => ({
  here: null,
  caps: null,
  state: "disconnected",
  error: null,
  since: null,
  sessionServers: [],
  purpose: "normal",
  narrowed: false,
  attemptAt: null,
  ...initialLive,
}));

const set = useConnection.setState;
const get = useConnection.getState;

function recordRoute() {
  const s = get();
  if (!recording() || s.purpose !== "normal") return;
  const entry = s.sessionServers.length === 1 ? s.sessionServers[0] : s.sessionServers.find(x => x.tag === s.activeTag);
  const profile = entry && useServers.getState().servers.find(x => x.id === entry.serverId)?.profile;
  record("ROUTE", routeCode(profile));
}

function recordMode() {
  const st = useSettings.getState();
  record(st.routing === "smart" ? "SMART" : "GLOBAL");
  record(get().caps?.mobile || st.tunnelMode === "tun" ? "TUN" : "PROXY");
  recordRoute();
  recordAdaptive();
}

function recordAdaptive() {
  const { adaptive, adaptiveCounters, bondRequested, priorityRequested } = get();
  const bonding = bondRequested || adaptiveCounters?.bonded !== undefined;
  if (priorityRequested || adaptiveCounters?.paced !== undefined) {
    if (adaptive === "fallback") record("FALLBACK");
    else if (!bonding) record("PRIORITY");
    else if (adaptiveCounters?.misses) record("PRIORITY_ONLY");
    else record(adaptiveCounters?.bonded ? "BOND_PRIORITY" : "BOND_PRIORITY_PENDING");
    if (adaptiveCounters?.paced) record("PACED");
    return;
  }
  if (bonding) {
    if (adaptive === "fallback" || adaptiveCounters?.misses) record("FALLBACK");
    else record(adaptiveCounters?.bonded ? "BONDED" : "BONDING");
    return;
  }
  if (adaptive === "active" || adaptive === "fallback" || adaptive === "ready") {
    record(adaptive === "active" ? "ADAPTIVE" : adaptive === "fallback" ? "FALLBACK" : "STANDBY");
    if (adaptive === "active" && adaptiveCounters?.reserved) record("RESERVE_USED");
  }
}

/** Also works when recording starts in the middle of a long session. */
export function recordSnapshot() {
  const state = get().state;
  record(({ connected: "CONNECTED", disconnected: "DISCONNECTED", error: "ERROR",
    connecting: "CONNECTING", disconnecting: "DISCONNECTING" } as const)[state]);
  if (state === "connected") recordMode();
}

/* ------------------------------------------------------------------ */
/* Hooks for other stores (the account store keeps cloud servers fresh) */
/* ------------------------------------------------------------------ */

type MetricsListener = (m: XrayMetrics | null, session: SessionServer[]) => void;
const metricsListeners = new Set<MetricsListener>();
const connectedListeners = new Set<() => void>();

/** Called every few seconds while connected, with Xray's stats and observatory */
export function onMetrics(fn: MetricsListener): () => void {
  metricsListeners.add(fn);
  return () => metricsListeners.delete(fn);
}

/** Called whenever the tunnel comes up */
export function onConnected(fn: () => void): () => void {
  connectedListeners.add(fn);
  return () => connectedListeners.delete(fn);
}

function notifyConnected() {
  for (const fn of connectedListeners) {
    try {
      fn();
    } catch (e) {
      console.error(e);
    }
  }
}

/* ------------------------------------------------------------------ */
/* Loops                                                               */
/* ------------------------------------------------------------------ */

let statsTimer: ReturnType<typeof setInterval> | null = null;
let pingTimer: ReturnType<typeof setInterval> | null = null;
let last: { t: number; up: number; down: number; direct: number } | null = null;
let tickCount = 0;
let pingFails = 0;
// Late callbacks from an old tunnel must not modify its replacement.
let generation = 0;
let starting: Promise<void> | null = null;
let stopping: Promise<void> | null = null;
let applyPending = false;
let statsBusy = false;
let pinging = false;
let recoveringNetwork = false;
let lastRecovery = -Infinity;
let repairs = 0;
let probeTag: string | null = null;
let routeCheck: ReturnType<typeof setTimeout> | null = null;
let firstPing: ReturnType<typeof setTimeout> | null = null;
let firstExit: ReturnType<typeof setTimeout> | null = null;
let statusRetry: ReturnType<typeof setTimeout> | null = null;
/** While narrowed by crackdown mode: since when no way in has worked (ms) */
let noneAliveSince: number | null = null;
const WIDEN_AFTER_MS = 90_000;
let pingRetry: ReturnType<typeof setTimeout> | null = null;

function sumProxy(m: XrayMetrics | null) {
  const out = m?.stats?.outbound ?? {};
  let up = 0;
  let down = 0;
  for (const [tag, c] of Object.entries(out)) {
    if (tag.startsWith(TAGS.proxyPrefix)) {
      up += c.uplink ?? 0;
      down += c.downlink ?? 0;
    }
  }
  const d = out[TAGS.direct];
  return { up, down, direct: (d?.uplink ?? 0) + (d?.downlink ?? 0) };
}

function pickActive(m: XrayMetrics | null): string | null {
  const obs = m?.observatory;
  if (!obs) return null;
  let best: { tag: string; delay: number } | null = null;
  for (const [tag, o] of Object.entries(obs)) {
    if (!tag.startsWith(TAGS.proxyPrefix) || !o.alive) continue;
    if (!best || o.delay < best.delay) best = { tag, delay: o.delay };
  }
  return best?.tag ?? null;
}

// Android can reattach to a service that kept running while the UI was gone.
// Read the applied mode from the same metrics as traffic, never from the saved switch.
function updateAdaptive(stats: NonNullable<XrayMetrics["stats"]>) {
  const s = get();
  if (s.caps?.platform !== "android" && s.caps?.platform !== "macos") return;
  const tag = s.sessionServers.length === 1 ? s.sessionServers[0]?.tag : s.activeTag;
  const current = tag ? stats.adaptive?.[tag] : undefined;
  const previous = s.adaptiveCounters;
  if (current && ![current.shared, current.reserved, current.cooldowns, current.fallback,
    current.paced ?? 0, current.cuts ?? 0, current.bonded ?? 0, current.drops ?? 0, current.misses ?? 0]
    .every((n) => Number.isSafeInteger(n) && n >= 0)) return;

  let mode: ConnectionState["adaptive"] = "off";
  if (current) mode = current.fallback ? "fallback" : "active";
  else if (stats.adaptive && Object.keys(stats.adaptive).length) mode = "ready";
  else if (s.adaptive && s.adaptive !== "off") mode = "fallback";
  if (s.adaptive === mode && previous?.shared === current?.shared && previous?.reserved === current?.reserved
    && previous?.paced === current?.paced && previous?.cuts === current?.cuts
    && previous?.cooldowns === current?.cooldowns && previous?.bonded === current?.bonded
    && previous?.misses === current?.misses && previous?.drops === current?.drops) return;
  set({ adaptive: mode, adaptiveCounters: current ?? null });
  if (mode !== s.adaptive || !!previous?.bonded !== !!current?.bonded || !!previous?.misses !== !!current?.misses) recordAdaptive();
  if (mode === s.adaptive && current?.paced && !previous?.paced) record("PACED");
  // Coalesce repeated adjustments so sustained traffic fits the hourly log budget.
  if (current?.cuts && (!previous?.cuts || Math.floor(current.cuts / 50) > Math.floor(previous.cuts / 50))) {
    record("BACKOFF", current.cuts);
  }
  if (current?.drops && current.drops !== previous?.drops) record("BOND_DROP", current.drops);
  if (mode === s.adaptive && current?.reserved && !previous?.reserved) record("RESERVE_USED");
  if (current?.cooldowns && current.cooldowns !== previous?.cooldowns) record("COOLDOWN", current.cooldowns);
}

async function statsTick() {
  if (statsBusy) return;
  const id = generation;
  statsBusy = true;
  try {
    await sampleStats(id);
  } finally {
    if (id === generation) statsBusy = false;
  }
}

async function sampleStats(id: number) {
  tickCount++;
  let m: XrayMetrics | null = null;
  try {
    m = await engine.metrics();
  } catch {
    /* transient – keep going */
  }

  // Every few seconds make sure the tunnel didn't die underneath us
  if (generation !== id) return;
  if (tickCount % 3 === 0) {
    try {
      const st = await engine.status();
      if (generation !== id) return;
      if (get().state === "connected" && (st.state === "disconnected" || st.state === "error")) {
        onUnexpectedDrop(st.error ?? null, st.state === "error");
        return;
      }
    } catch {
      /* ignore */
    }
  }
  if (id !== generation || get().state !== "connected") return;
  if (tickCount % 5 === 0) {
    for (const fn of metricsListeners) {
      try {
        fn(m, get().sessionServers);
      } catch (e) {
        console.error(e);
      }
    }
    // Crackdown mode kept only the stealthiest ways in, and none of them works: quietly try them all
    if (get().narrowed && m) {
      if (!noneAlive(m.observatory, get().sessionServers)) noneAliveSince = null;
      else if (noneAliveSince === null) noneAliveSince = Date.now();
      else if (Date.now() - noneAliveSince >= WIDEN_AFTER_MS) {
        noneAliveSince = null;
        void widen();
        return;
      }
    }
  }

  // Missing cumulative counters are not a zero reading. Preserve the baseline
  // so the next valid sample only adds traffic since the last good one.
  const kept = m?.stats?.keptDestinations;
  if (typeof kept === "number" && Number.isSafeInteger(kept) && kept >= 0 && kept !== get().keptDestinations) {
    set({ keptDestinations: kept });
  }
  const tag = pickActive(m);
  if (tag && tag !== get().activeTag) {
    const switched = get().activeTag !== null;
    set({ activeTag: tag, ...(switched ? { latency: null, latencyHistory: [], primaryHistory: [], serverSample: null } : {}) });
    recordRoute();
    if (switched) {
      if (matchingLocation()) syncLocation(null);
      void refreshExit();
      // The balancer only changes NEW connections. Don't measure the old
      // server's keep-alive socket for another 15 seconds after switching.
      if (routeCheck) clearTimeout(routeCheck);
      routeCheck = setTimeout(() => {
        routeCheck = null;
        void pingTick();
      }, 500);
    }
  }
  const active = get().sessionServers.length === 1 ? get().sessionServers[0]?.tag : get().activeTag;
  const socket = active ? m?.stats?.transport?.[active] : undefined;
  const serverSample = socket && [socket.rttUs, socket.sent, socket.retrans].every((n) => Number.isSafeInteger(n) && n >= 0)
    && socket.rttUs > 0 ? socket : null;
  if (serverSample || get().serverSample) set({ serverSample });
  if (!m?.stats?.outbound || !Object.keys(m.stats.outbound).some((tag) => tag.startsWith(TAGS.proxyPrefix))) return;
  updateAdaptive(m.stats);
  const now = performance.now();
  const cur = sumProxy(m);
  if (last && !m.stats.outbound[TAGS.direct]) cur.direct = last.direct;
  if (!last || cur.up < last.up || cur.down < last.down) {
    last = { t: now, ...cur };
    return;
  }
  const dt = Math.max(0.2, (now - last.t) / 1000);
  const dUp = cur.up - last.up;
  const dDown = cur.down - last.down;
  const dDirect = Math.max(0, cur.direct - last.direct);
  last = { t: now, ...cur };

  const sample = { t: Date.now(), up: dUp / dt, down: dDown / dt };
  const s = get();
  const samples = [...s.samples, sample].slice(-HISTORY_SECONDS);
  set({
    samples,
    speed: smoothRate(s.speed, sample, dt),
    peak: { up: Math.max(s.peak.up, sample.up), down: Math.max(s.peak.down, sample.down) },
    session: { up: s.session.up + dUp, down: s.session.down + dDown, direct: s.session.direct + dDirect },
  });
  useUsage.getState().addTraffic(dUp, dDown, dDirect, dt);
}

function canRepairMac() {
  const s = get();
  const settings = useSettings.getState();
  return s.caps?.platform === "macos" && s.purpose === "normal" &&
    (settings.tunnelMode === "proxy" || settings.macSession) &&
    repairs < 2 && performance.now() - lastRecovery >= 60_000 &&
    useServers.getState().servers.length > 0;
}

async function repair() {
  lastRecovery = performance.now();
  repairs++;
  await startConnection({ recovery: true });
}

/**
 * Measures latency through the tunnel, which doubles as a health check: the
 * tunnel can be "up" on the device while the server is unreachable (switched
 * off, blocked, or a Wi-Fi that won't let devices talk to each other). Two
 * misses in a row means nothing gets through, so say so instead of "Protected".
 */
async function pingTick() {
  // A sign-up server only reaches Umbra's own pages: the probe can't get through, and needn't
  if (pinging || get().purpose === "onboarding") return;
  const id = generation;
  pinging = true;
  const tag = get().activeTag;
  const busy = transferInProgress(get().samples.at(-1));
  let ms: number;
  let backup = false;
  try {
    ms = await engine.measureDelay(PROBE_URL, 6000, tag !== probeTag);
    if (id !== generation || tag !== get().activeTag) return;
    probeTag = tag;
    // A single unavailable endpoint is not a reason to interrupt a VPN.
    if (ms < 0 && pingFails >= 1 && ["macos", "android"].includes(get().caps?.platform ?? "")) {
      backup = true;
      ms = await engine.measureDelay("https://ipwho.is/", 4000);
    }
  } catch {
    if (id === generation) record("CHECK_ERROR");
    return; // the probe itself failed to run; that says nothing about the server
  } finally {
    if (id === generation) pinging = false;
  }
  if (id !== generation) return;
  const s = get();
  if (s.state !== "connected" || tag !== s.activeTag) return;
  const check = backup ? "BACKUP" : "CHECK";
  if (s.serverSample) record("SERVER_RTT", Math.max(1, Math.round(s.serverSample.rttUs / 1000)));
  record(busy ? `BUSY_${check}` : check, ms);
  const latencyHistory = [...s.latencyHistory, ms].slice(-30);
  // A successful backup still means the primary endpoint missed a check.
  set({ primaryHistory: [...s.primaryHistory, backup ? -1 : ms].slice(-30) });
  if (ms >= 0) {
    pingFails = repairs = 0;
    recoveringNetwork = false;
    if (pingRetry) clearTimeout(pingRetry);
    pingRetry = null;
    if (s.reachable === false) toast({ kind: "success", title: "Your server is answering again" });
    set({ latency: ms, latencyHistory, reachable: true });
    return;
  }
  pingFails++;
  // Android's service owns repairs when available, even with the screen off.
  // macOS also handles a silent stall with no browser "online" event.
  const legacyHandover = recoveringNetwork && !s.caps?.nativeRecovery && s.caps?.platform === "android" &&
    performance.now() - lastRecovery >= 60_000 && useServers.getState().servers.length > 0;
  const failures = pingFails;
  if (failures >= (recoveringNetwork ? 2 : 3) && (canRepairMac() || legacyHandover) &&
      (typeof navigator === "undefined" || navigator.onLine !== false)) {
    const native = await engine.status().catch(() => null);
    if (id !== generation || get().state !== "connected" || pingFails !== failures || tag !== get().activeTag) return;
    if (native?.state === "connected") {
      await repair();
      return;
    }
  }
  set({ latency: null, latencyHistory });
  if (pingFails >= 2 && s.reachable !== false) {
    set({ reachable: false });
    toast(
      {
        kind: "error",
        title: "Your server isn't answering",
        body: "Umbra is connected, but nothing gets through the VPN. Check that the server is on and that this network can reach it. Some Wi-Fi networks block it.",
      },
      9000,
    );
  }
  // Keep checking more often until it answers
  if (!pingRetry && pingFails < 5) {
    pingRetry = setTimeout(() => {
      pingRetry = null;
      void pingTick();
    }, 4000);
  }
}

let hereAt = 0;

/** Where you are without Umbra. Cached for 10 minutes; skipped while the tunnel is up. */
export async function refreshHere(force = false) {
  if (!force && get().here && Date.now() - hereAt < 10 * 60_000) return;
  if (get().state !== "disconnected" && get().state !== "error") return;
  const info = await fetchExitInfo(true);
  if (!info || (get().state !== "disconnected" && get().state !== "error")) return;
  hereAt = Date.now();
  set({ here: info });
}

// Serialize writes so disabling a switch always wins over an in-flight
// activation. Android also checks the native session ID before publishing.
let locationWrites = Promise.resolve();
let exitRequest = 0;
function matchingLocation() {
  const s = get();
  const settings = useSettings.getState();
  return s.caps?.platform === "android" && !s.caps.mock && s.purpose === "normal"
    && settings.tiktokMode === true && settings.matchExitLocation === true;
}

function syncLocation(since: number | null, point?: [number, number], fallback: LocationStatus = "off") {
  const ticket = exitRequest;
  locationWrites = locationWrites.then(async () => {
    if (point && (ticket !== exitRequest || !matchingLocation() || get().state !== "connected")) return;
    try {
      const status = await setMockLocation(since, point ?? null);
      if (ticket === exitRequest) set({ locationStatus: status === "off" ? (point ? "unavailable" : fallback) : status });
    } catch {
      if (ticket === exitRequest) set({ locationStatus: "error" });
    }
  });
}

useSettings.subscribe((next, prev) => {
  if (get().caps?.platform !== "android" || get().caps?.mock) return;
  if (next.matchExitLocation === prev.matchExitLocation && next.tiktokMode === prev.tiktokMode) return;
  if (matchingLocation() && get().state === "connected") void refreshExit();
  else if (prev.matchExitLocation && get().state === "connected") {
    exitRequest++;
    set({ exitLoading: false, locationStatus: "off" });
    syncLocation(null);
  }
});

export async function refreshExit() {
  if (get().purpose === "onboarding") return; // the lookup site isn't reachable through a sign-up server
  const ticket = ++exitRequest;
  const match = matchingLocation();
  const id = generation;
  set({ exitLoading: true, ...(match ? { locationStatus: "pending" as const } : {}) });
  const session = match ? await engine.status().catch(() => null) : null;
  if (id !== generation || ticket !== exitRequest) return;
  const info = await fetchExitInfo();
  if (id !== generation || ticket !== exitRequest) return;
  if (get().state !== "connected") return set({ exitLoading: false });
  set({ exit: info, exitLoading: false });
  if (match && matchingLocation()) {
    if (session?.state === "connected" && session.since && info?.coordinates)
      syncLocation(session.since, info.coordinates);
    else syncLocation(null, undefined, "unavailable");
  }
  // Remember where a server actually is, so the list can show a flag next time
  const servers = get().sessionServers;
  const tag = get().activeTag ?? servers[0]?.tag;
  const owner = servers.length === 1 ? servers[0] : servers.find((x) => x.tag === tag);
  if (info?.countryCode && owner) useServers.getState().setLocation(owner.serverId, info.countryCode, info.city);
}

function startLoops() {
  stopLoops();
  last = null;
  tickCount = 0;
  pingFails = 0;
  statsTimer = setInterval(statsTick, 1000);
  pingTimer = setInterval(pingTick, 15000);
  firstPing = setTimeout(pingTick, 1200);
  // The UI can show one continuous loading state through the initial lookup delay.
  if (!get().exit && get().purpose !== "onboarding") set({ exitLoading: true });
  firstExit = setTimeout(refreshExit, 900);
}

function stopLoops() {
  generation++;
  exitRequest++;
  if (get().locationStatus !== "off") {
    set({ locationStatus: "off" });
    syncLocation(null);
  }
  if (get().exitLoading) set({ exitLoading: false });
  pinging = statsBusy = recoveringNetwork = false;
  probeTag = null;
  if (routeCheck) clearTimeout(routeCheck);
  routeCheck = null;
  if (statusRetry) clearTimeout(statusRetry);
  if (firstPing) clearTimeout(firstPing);
  if (firstExit) clearTimeout(firstExit);
  statusRetry = firstPing = firstExit = null;
  if (statsTimer) clearInterval(statsTimer);
  if (pingTimer) clearInterval(pingTimer);
  if (pingRetry) clearTimeout(pingRetry);
  statsTimer = pingTimer = pingRetry = null;
}

function recordSession() {
  const s = get();
  if (!s.since) return;
  const names = s.sessionServers.map((x) => x.name);
  useUsage.getState().addSession({
    id: newId(),
    serverName: names.length > 1 ? "Automatic" : (names[0] ?? "Server"),
    start: s.since,
    end: Date.now(),
    up: s.session.up,
    down: s.session.down,
  });
}

function onUnexpectedDrop(reason: string | null, failed = false) {
  record("DROP", causeCode(reason));
  // A native error can be repaired. A normal stop (including OS controls)
  // must never be treated as permission to start the tunnel again.
  if (failed && canRepairMac()) {
    void repair();
    return;
  }
  stopLoops();
  recordSession();
  set({ state: "error", error: friendlyError(reason ?? "The connection dropped"), since: null });
  toast({ kind: "error", title: "Connection lost", body: friendlyError(reason ?? "The tunnel stopped unexpectedly.") });
}

/* ------------------------------------------------------------------ */
/* Public actions                                                      */
/* ------------------------------------------------------------------ */

// Android can start the service independently (Always-on or a package update).
// Follow transitional states even when we have no metrics loop running yet.
async function reconcileStatus() {
  if (starting || stopping) return true;
  const id = generation;
  const st = await engine.status();
  if (id !== generation || starting || stopping) return true;
  if (st.state === "connecting" || st.state === "disconnecting") {
    stopLoops();
    set({ state: st.state });
    retryStatus();
    return true;
  }
  if (st.state === "connected") {
    if (get().state === "connected") return true;
    const list = activeServers(useServers.getState().servers, useServers.getState().selected);
    set({
      ...initialLive,
      state: "connected",
      error: null,
      since: st.since ?? Date.now(),
      sessionServers: list.map((x, i) => ({ tag: proxyTag(i), serverId: x.id, name: x.profile.name })),
    });
    record("ATTACHED");
    recordMode();
    if (applyPending) await reconnectIfConnected();
    else {
      startLoops();
      notifyConnected();
    }
    return true;
  }
  if (get().state === "connected") onUnexpectedDrop(st.error ?? null, st.state === "error");
  else if (get().state === "connecting" || get().state === "disconnecting") {
    applyPending = false;
    set({ state: st.state, error: st.error ?? null, since: null });
  }
  return false;
}

function retryStatus() {
  if (statusRetry) clearTimeout(statusRetry);
  statusRetry = setTimeout(() => {
    statusRetry = null;
    void reconcileStatus().catch(retryStatus);
  }, 1000);
}

function networkRestored() {
  const s = get();
  if (s.caps?.platform !== "android" && s.caps?.platform !== "macos") return;
  if (s.state !== "connected" || s.purpose !== "normal") return;
  recoveringNetwork = true;
  pingFails = 0;
  void pingTick();
}

function resume() {
  if (document.hidden) return;
  record("RESUME");
  const id = generation;
  void reconcileStatus().then(() => {
    if (id === generation && get().caps?.platform === "macos") networkRestored();
    if (id === generation && get().state === "connected" && matchingLocation()) void refreshExit();
  }).catch(retryStatus);
}

export async function initEngine() {
  try {
    const caps = await engine.capabilities();
    set({ caps });
    setHapticsAvailable(caps.mobile && caps.platform !== "web");
    if (caps.mobile && useSettings.getState().tunnelMode !== "tun") useSettings.getState().set({ tunnelMode: "tun" });
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", resume);
    if (typeof window !== "undefined") {
      window.addEventListener("online", () => { record("ONLINE"); networkRestored(); });
      window.addEventListener("offline", () => { record("OFFLINE"); });
    }
    if (await reconcileStatus()) return;
    const again = takeReconnect();
    if ((useSettings.getState().autoConnect || again) && useServers.getState().servers.length) void connect();
    else void refreshHere();
  } catch (e) {
    if (!get().caps) set({ caps: { platform: "web", mobile: false, modes: ["proxy"] } });
    else retryStatus();
    console.error("engine init failed", e);
  }
}

/**
 * Connects with the selected servers, or (`servers`) with given ones, e.g. sign-up servers.
 * In crackdown mode only the stealthiest of the selected ones, unless `wide`.
 */
export async function connect(opts: ConnectOptions = {}) {
  if (get().state !== "disconnected" && get().state !== "error") return;
  repairs = 0;
  lastRecovery = -Infinity;
  await startConnection(opts);
}

type ConnectOptions = {
  servers?: Pick<ServerEntry, "id" | "profile">[];
  purpose?: "normal" | "onboarding";
  wide?: boolean;
  recovery?: boolean;
  /** Confirm a deliberate Home gesture, never an automatic start or a settings refresh. */
  feedback?: boolean;
};

// Every native engine supports replacing the current tunnel with one connect
// call. Build first, so a bad setting never tears down a working connection.
async function startConnection(opts: ConnectOptions) {
  const s = get();
  const { servers, selected } = useServers.getState();
  const chosen = opts.servers ?? activeServers(servers, selected);
  const narrow = !opts.servers && !opts.wide && crackdownOn(useCrackdown.getState().crackdown);
  const list = narrow ? stealthiest(chosen) : chosen;
  const purpose = opts.purpose ?? "normal";
  if (!list.length) {
    if (s.state === "connecting" && applyPending) await disconnect();
    toast({ kind: "info", title: "Add a server first", body: "Paste the link your server gave you." });
    return;
  }
  const st = useSettings.getState();
  const tiktok = purpose === "normal" && st.tiktokMode === true;
  const routes = tiktokRoutes(tiktok,
    texts(st.directSites), texts(st.proxySites), texts(st.excludedApps));
  const mobile = s.caps?.mobile ?? false;
  const mode = mobile ? "tun" : st.tunnelMode;
  const attempt = performance.now();
  record(opts.wide ? "WIDEN" : opts.recovery ? "REPAIR" : s.state === "connected" ? "REPLACE" : "START");
  let config: string;
  let adaptive: boolean;
  let bondRequested: boolean;
  let priorityRequested: boolean;
  const personal = purpose === "normal" && !opts.servers && list.length === 1
    && list[0]?.id === selected && servers.some((e) => e.id === selected && !e.cloudServerId);
  try {
    const built = buildClientConfig({
      profiles: list.map((x) => x.profile),
      target: mobile ? "mobile" : mode === "tun" ? "desktop-tun" : "desktop-proxy",
      platform: s.caps?.platform,
      adaptiveConnections: purpose === "normal" && st.adaptiveConnections,
      bondTransfers: personal && selected === st.bondServerId,
      priorityTransfers: personal && selected === st.priorityServerId,
      routing: st.routing,
      directSites: routes.directSites,
      proxySites: routes.proxySites,
      blockAds: st.blockAds,
      ports: st.ports,
      allowLan: st.allowLan,
      remoteDns: st.remoteDns,
      domesticDns: st.domesticDns,
      logLevel: st.logLevel,
    });
    // Native post-routing test. Only the curated names qualify, never custom site rules.
    if (tiktok && st.tiktokKeepIp === true && mobile && s.caps?.platform === "android") {
      built.umbraKeepDestination = tiktokDomains;
    }
    adaptive = !!built.umbraAdaptive;
    bondRequested = !!built.umbraBond;
    priorityRequested = !!built.umbraPriority;
    config = JSON.stringify(built);
  } catch (e) {
    record("FAIL", causeCode(e));
    if (s.state === "connecting" && applyPending) await disconnect();
    if (s.state === "connected") toast({ kind: "error", title: "Couldn't apply changes", body: friendlyError(e) });
    else {
      set({ state: "error", error: friendlyError(e) });
      if (opts.feedback) haptic("error"); // An inline error has no toast of its own.
    }
    return;
  }

  stopLoops();
  if (s.state === "connected") recordSession();
  const id = generation;
  applyPending = false;
  set({
    ...initialLive,
    state: "connecting",
    sessionMode: mode,
    error: null,
    since: null,
    sessionServers: list.map((x, i) => ({ tag: proxyTag(i), serverId: x.id, name: x.profile.name })),
    purpose,
    adaptive: adaptive ? "checking" : "off",
    bondRequested,
    priorityRequested,
    narrowed: list.length < chosen.length,
    attemptAt: Date.now(),
  });
  noneAliveSince = null;

  try {
    starting = engine.connect({
      config,
      mode,
      ...(s.caps?.platform === "macos" ? { macSession: st.macSession, recovery: !!opts.recovery } : {}),
      socksPort: st.ports.socks,
      httpPort: st.ports.http,
      metricsPort: st.ports.metrics,
      sessionName: purpose === "onboarding" ? "Umbra · sign-up" : list.length > 1 ? "Umbra · Automatic" : `Umbra · ${list[0]!.profile.name}`,
      // Android only; a list that came back from storage oddly shaped mustn't reach the service
      excludedApps: s.caps?.platform === "android" ? routes.excludedApps.filter((x) => PACKAGE_NAME.test(x)) : undefined,
    });
    await starting;
  } catch (e) {
    if (id !== generation) return;
    record("FAIL", causeCode(e));
    applyPending = false;
    set({ state: "error", error: friendlyError(e) });
    retryStatus();
    toast({ kind: "error", title: "Couldn't connect", body: friendlyError(e) });
    return;
  } finally {
    starting = null;
  }
  if (id !== generation) return;
  if (applyPending) {
    // Collapse edits during startup into a single replacement using the latest settings.
    await startConnection({ ...opts, recovery: false });
    return;
  }
  set({ state: "connected", since: Date.now() });
  record("UP", performance.now() - attempt);
  recordMode();
  if (opts.feedback) haptic("success");
  startLoops();
  notifyConnected();
}

export async function disconnect() {
  if (stopping) return stopping;
  if (get().state === "disconnected") return;
  stopping = stopConnection();
  try {
    await stopping;
  } finally {
    stopping = null;
  }
}

async function stopConnection() {
  record("STOP");
  stopLoops();
  applyPending = false;
  recordSession();
  set({ state: "disconnecting" });
  try {
    // A permission dialog or a pending start can otherwise bring the VPN
    // back after a stop. Invalidate its callbacks first, then stop in order.
    await starting?.catch(() => undefined);
    await engine.disconnect();
    const st = await engine.status();
    if (st.state !== "disconnected" && st.state !== "error") {
      retryStatus();
      return;
    }
  } catch (e) {
    record("STOP_FAILED", causeCode(e));
    toast({ kind: "error", title: "Couldn't confirm disconnection", body: friendlyError(e) });
    retryStatus();
    return;
  }
  set({ state: "disconnected", since: null, error: null, speed: { up: 0, down: 0 }, exit: null, latency: null, purpose: "normal" });
  void refreshHere();
}

export function toggle() {
  const s = get().state;
  if (s === "connected" || s === "connecting") return disconnect();
  return connect();
}

/** Crackdown mode's stealthy ways in all failed: reconnect with every one, without a word */
async function widen() {
  if (get().state !== "connected" || !get().narrowed) return;
  if (get().caps?.platform === "macos" && useSettings.getState().tunnelMode === "tun" && !useSettings.getState().macSession) return;
  await startConnection({ wide: true, recovery: true });
}

export async function reconnectIfConnected() {
  const s = get();
  if (s.state === "connecting") {
    applyPending = true;
    return;
  }
  if (s.state !== "connected") return;
  await startConnection(s.purpose === "onboarding" ? { servers: onboardingServers(), purpose: "onboarding" } : {});
}

/** Turns raw native/core errors into something a normal person understands. */
export function friendlyError(e: unknown): string {
  const msg = (e instanceof Error ? e.message : typeof e === "string" ? e : JSON.stringify(e)) || "";
  const m = msg.toLowerCase();
  if (m.includes("administrator permission was declined") && get().caps?.platform === "macos")
    return "Mac VPN approval was cancelled. Connect again when you're ready.";
  if (m.includes("permission") && (m.includes("vpn") || m.includes("denied")))
    return "The VPN permission was declined. Tap connect again and choose Allow.";
  if (m.includes("admin") || m.includes("elevat") || m.includes("operation not permitted"))
    return "Full-device mode needs administrator rights. Switch to System proxy in Settings, or run the app as administrator.";
  if (m.includes("address already in use") || m.includes("port in use") || m.includes("bind"))
    return "A local port is already in use by another app. Change the ports in Settings → Advanced.";
  if (m.includes("no such file") || m.includes("core not found") || m.includes("sidecar"))
    return "The VPN core is missing from this build. Reinstall the app.";
  if (m.includes("timeout") || m.includes("timed out")) return "The server didn't answer in time. Check that it's online.";
  if (m.includes("invalid") && m.includes("link")) return "That link doesn't look right. Copy it again from your server.";
  return msg.length > 180 ? msg.slice(0, 180) + "…" : msg || "Something went wrong.";
}
