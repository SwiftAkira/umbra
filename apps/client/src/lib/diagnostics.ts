import { describeProfile, type ProxyProfile } from "@umbra/xray-config";
import type { EngineCapabilities } from "./engine/types";
import { serviceDiagnostics } from "./engine/tauri";

// One opt-in window, split by hour so a probe doesn't rewrite the whole day.
// Nothing here accepts a log line, host, user label or raw error for storage.
const KEY = "umbra.health.v1";
const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
const LIMIT = 32_768;
const routes = ["unknown", "Stealth", "Stealth+", "Turbo", "Relay", "Secure", "Basic", "Light", "auto"];
const causes = ["unknown", "permission", "timeout", "port busy", "missing core", "resource busy", "network", "config"];
const links = ["offline", "wifi", "cellular", "wifi+cellular", "other", "wifi+other", "cellular+other", "wifi+cellular+other"];
const kinds = [
  "START", "REPLACE", "UP", "ATTACHED", "FAIL", "DROP", "STOP", "STOP_FAILED", "REPAIR", "WIDEN",
  "BONDING", "BONDED", "BOND_DROP", "ADAPTIVE", "STANDBY", "FALLBACK", "RESERVE_USED", "COOLDOWN",
  "MARK", "ONLINE", "OFFLINE", "RESUME", "ROUTE", "CHECK", "BACKUP", "BUSY_CHECK", "BUSY_BACKUP", "CHECK_ERROR",
  "SMART", "GLOBAL", "PROXY", "TUN", "CONNECTED", "DISCONNECTED", "CONNECTING", "DISCONNECTING", "ERROR",
  "LINKS", "WATCH_FAILED", "SERVICE_RESUME", "SERVICE_UP", "SERVICE_FAILED", "REVOKED", "SERVICE_STOP",
  "NATIVE_CHECK", "NATIVE_BACKUP", "NATIVE_ERROR", "RESTART", "RESTARTED", "RESTART_FAILED", "PRIORITY", "PACED", "BACKOFF", "SERVER_RTT",
  "BOND_PRIORITY", "BOND_PRIORITY_PENDING", "PRIORITY_ONLY",
] as const;
type Kind = typeof kinds[number];
interface Entry { t: number; kind: Kind; value: number }
const valid = (name: string): name is Kind => (kinds as readonly string[]).includes(name);
const slot = (i: number) => KEY + "." + i;
let lost = false;

export function recordingStart() {
  try {
    const start = Number(localStorage.getItem(KEY));
    return Number.isSafeInteger(start) && start > 0 ? start : 0;
  } catch {
    return 0;
  }
}

export function recording(now = Date.now()) {
  const start = recordingStart();
  return start > 0 && now >= start && now - start < DAY;
}

export async function setRecording(caps: EngineCapabilities, start: number) {
  // Clear the native copy even after a WebView storage reset.
  if (caps.platform === "android" && !caps.mock) await serviceDiagnostics(start);
  try {
    localStorage.removeItem(KEY);
    for (let i = 0; i < 24; i++) localStorage.removeItem(slot(i));
    localStorage.removeItem(KEY + ".partial");
    lost = false;
    if (start) localStorage.setItem(KEY, String(start));
  } catch (e) {
    if (start && caps.platform === "android" && !caps.mock) await serviceDiagnostics(0);
    throw e;
  }
}

export function record(kind: Kind, value = 0): boolean {
  const start = recordingStart();
  const t = Date.now();
  if (!start || t < start || t - start >= DAY || !valid(kind)) return false;
  try {
    const key = slot(Math.floor((t - start) / HOUR));
    const data = localStorage.getItem(key) ?? "";
    if (data.length >= LIMIT) {
      localStorage.setItem(KEY + ".partial", "1");
      return false;
    }
    const n = Number.isFinite(value) ? Math.min(600_000, Math.max(-1, Math.round(value))) : -1;
    localStorage.setItem(key, data + t + " " + kind + " " + n + "\n");
    return true;
  } catch {
    lost = true;
    return false;
  }
}

export function routeCode(profile?: ProxyProfile) {
  try {
    return profile ? Math.max(0, routes.indexOf(describeProfile(profile).label)) : 8;
  } catch {
    return 0;
  }
}

export function causeCode(error: unknown) {
  const msg = typeof error === "string" ? error : error instanceof Error ? error.message : "";
  return [/permission|denied|administrator|not permitted/i, /timed? ?out/i, /address already|port in use/i,
    /core not found|no such file|sidecar/i, /temporarily unavailable|error 35/i,
    /network|unreachable|dns|refused/i, /invalid|config/i].findIndex((re) => re.test(msg)) + 1;
}

// Parse both stores as untrusted input. Never echo unknown fields into the clipboard.
function parse(data: string, start: number, end: number): Entry[] {
  const rows: Entry[] = [];
  for (const line of data.split("\n")) {
    const [ts, kind, v, extra] = line.split(" ");
    const t = Number(ts), value = Number(v);
    if (!kind || !valid(kind) || extra !== undefined || !Number.isSafeInteger(t) || t < start ||
        t > end || t >= start + DAY || !Number.isInteger(value) || value < -1 || value > 600_000) continue;
    rows.push({ t, kind, value });
  }
  return rows;
}

export async function readReport(caps: EngineCapabilities) {
  const start = recordingStart();
  if (!start) return "";
  let partial = lost || !!localStorage.getItem(KEY + ".partial");
  let native = "";
  if (caps.platform === "android" && !caps.mock) {
    try {
      const data = await serviceDiagnostics(null);
      if (data.startsWith(start + "\n")) native = data;
      else partial = true;
      if (native.endsWith("partial\n")) partial = true;
    } catch { partial = true; }
  }
  const end = Math.min(Date.now(), start + DAY);
  const events = parse(native, start, end);
  for (let i = 0; i < 24; i++) events.push(...parse(localStorage.getItem(slot(i)) ?? "", start, end));
  const platform = ["android", "ios", "macos", "windows", "linux", "web"].includes(caps.platform) ? caps.platform : "unknown";
  return summarize(events.sort((a, b) => a.t - b.t), start, end, platform + (caps.mock ? " preview" : ""), partial);
}

// Use the last raw VPN traffic sample at probe start. A binary flag lets us
// compare like workloads without recording byte counts or adding probes.
const TRANSFER_KIB = 64;
export function transferInProgress(sample?: { t: number; up: number; down: number }) {
  if (!sample) return false;
  const age = Date.now() - sample.t;
  return age >= 0 && age < 2000 && sample.up + sample.down >= TRANSFER_KIB * 1024;
}

const busy = (k: Kind) => k === "BUSY_CHECK" || k === "BUSY_BACKUP";
const backup = (k: Kind) => k === "BACKUP" || k === "NATIVE_BACKUP" || k === "BUSY_BACKUP";
const check = (k: Kind) => k === "CHECK" || k === "NATIVE_CHECK" || k === "BUSY_CHECK" || backup(k);
const elapsed = (ms: number) => [HOUR, 60_000, 1000].map((unit, i) =>
  String(Math.floor(ms / unit) % (i ? 60 : 100)).padStart(2, "0")).join(":");

function distribution(probes: Entry[]) {
  const ok = probes.filter(e => e.value >= 0);
  const primary = ok.filter(e => !backup(e.kind)).map(e => e.value).sort((a, b) => a - b);
  const p = (n: number) => primary[Math.ceil(n * primary.length) - 1];
  return `${probes.length} check${probes.length === 1 ? "" : "s"}, ${probes.length - ok.length} failed, ${ok.length - primary.length} saved by backup` +
    (primary.length ? `, primary ms p50/p95/max ${p(.5)}/${p(.95)}/${p(1)}` : "");
}

function summarize(rows: Entry[], start: number, end: number, platform: string, partial: boolean) {
  const checks = rows.filter(e => check(e.kind));
  const lines = [
    `Umbra ${__APP_VERSION__} • ${platform} • ${elapsed(end - start)} of 24h`,
    "Elapsed time from start. HTTP checks through the VPN.",
    distribution(checks),
  ];
  if (partial) lines.push("Partial recording: storage limit or service data unavailable.");
  const counts = new Map<Kind, number>();
  const groups = new Map<string, Entry[]>();
  const transport = new Map<string, number[]>();
  const paired = new Map<Entry, number>();
  let latestRTT: Entry | undefined;
  const byLink = new Map<string, Entry[]>();
  let available: string | undefined;
  const timeline: string[] = [];
  const markers: string[] = [];
  let route = "unknown";
  let adaptive = "";
  let missed: number | undefined;
  let previous: Entry | undefined;
  for (const e of rows) {
    const { kind, value, t } = e;
    const time = elapsed(t - start);
    if (kind === "SERVER_RTT") {
      latestRTT = e;
      continue;
    }
    if (check(kind)) {
      const source = kind.startsWith("NATIVE") ? "Android service" : "App / " + route + adaptive;
      if (!kind.startsWith("NATIVE") && latestRTT && t - latestRTT.t <= 1000 && latestRTT.value > 0) {
        if (!transport.has(source)) transport.set(source, []);
        transport.get(source)!.push(latestRTT.value);
        paired.set(e, latestRTT.value);
        latestRTT = undefined;
      }
      if (!groups.has(source)) groups.set(source, []);
      groups.get(source)!.push(e);
      if (available) {
        if (!byLink.has(available)) byLink.set(available, []);
        byLink.get(available)!.push(e);
      }
      if (value < 0 && missed === undefined) {
        missed = t;
        timeline.push(time + " missed check (" + source + ")");
      } else if (value >= 0 && missed !== undefined) {
        timeline.push(time + " next success after " + elapsed(t - missed) + (backup(kind) ? " via backup" : ""));
        missed = undefined;
      }
      previous = e;
      continue;
    }
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
    let detail = "";
    if (kind === "UP" || kind === "ATTACHED" || kind === "STANDBY") adaptive = "";
    if (kind === "PRIORITY") adaptive = " (dynamic priority)";
    if (kind === "BOND_PRIORITY") adaptive = " (bonding + priority)";
    if (kind === "BOND_PRIORITY_PENDING") adaptive = " (priority, bonding pending)";
    if (kind === "PRIORITY_ONLY") adaptive = " (priority, relay unavailable)";
    if (kind === "BACKOFF") detail = " " + value;
    if (kind === "BONDING") adaptive = " (bonding pending)";
    if (kind === "BONDED") adaptive = " (bonding session)";
    if (kind === "BOND_DROP") detail = " " + value;
    if (kind === "ADAPTIVE") adaptive = " (adaptive)";
    if (kind === "FALLBACK") adaptive = " (standard after fallback)";
    if (kind === "COOLDOWN") detail = " " + value;
    if (kind === "ROUTE") {
      route = routes[value] ?? "unknown";
      detail = " " + route;
    }
    if (kind === "LINKS") {
      available = links[value];
      detail = " " + (available ?? "unknown");
    }
    if (kind === "SERVICE_STOP" || kind === "SERVICE_UP") available = undefined;
    if (kind === "FAIL" || kind === "DROP" || kind === "STOP_FAILED") detail = " " + (causes[value] ?? "unknown");
    if (kind === "UP") detail = " " + value + "ms";
    if (kind === "STOP" || kind === "SERVICE_STOP" || kind === "REVOKED") {
      route = "unknown";
      missed = undefined;
      previous = undefined;
    }
    if (kind === "MARK") {
      const last = previous ? `last check ${previous.value < 0 ? "failed" : previous.value + "ms"} ${elapsed(t - previous.t)} ago` : "no prior check";
      markers.push([time, route, available, last].filter(Boolean).join(" "));
    } else {
      timeline.push(time + " " + kind + detail);
    }
  }
  for (const [source, probes] of groups) {
    lines.push(source + " — " + distribution(probes));
    const rtt = transport.get(source)?.sort((a, b) => a - b);
    if (rtt?.length) {
      const at = (p: number) => rtt[Math.ceil(rtt.length * p) - 1];
      lines.push(`  Server TCP ms p50/p95/max ${at(.5)}/${at(.95)}/${at(1)} (${rtt.length} samples)`);
    }
    const transfers = probes.filter(e => busy(e.kind));
    if (transfers.length) lines.push(`  At ≥${TRANSFER_KIB} KiB/s before check — ` + distribution(transfers));
  }
  for (const [link, probes] of byLink) lines.push("Available " + link + " — " + distribution(probes));
  if (counts.size) lines.push([...counts].map(([k, n]) => k + "=" + n).join(" "));
  if (markers.length) lines.push("Problem marks (latest 12)", ...markers.slice(-12));
  if (checks.some(e => e.value >= 0 && !backup(e.kind))) {
    lines.push("Slowest primary checks", ...checks.filter(e => e.value >= 0 && !backup(e.kind))
      .sort((a, b) => b.value - a.value).slice(0, 5).map(e => elapsed(e.t - start) + " " + e.value + "ms " + e.kind + (paired.has(e) ? " · server TCP " + paired.get(e) + "ms" : "")));
  }
  lines.push("Timeline • ROUTE is estimated, LINKS shows available networks");
  if (timeline.length > 70) lines.push(...timeline.slice(0, 10), `… ${timeline.length - 70} events omitted …`, ...timeline.slice(-60));
  else lines.push(...timeline);
  return lines.join("\n");
}
