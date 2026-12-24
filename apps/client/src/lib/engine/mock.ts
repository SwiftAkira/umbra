import type {
  ConnectRequest,
  EngineCapabilities,
  EngineStatus,
  HttpRequest,
  HttpResult,
  InstalledApp,
  VpnEngine,
  XrayMetrics,
} from "./types";
import { NETWORK_PROBES } from "../account/outage";

/** Example links used by the preview only (documentation IP ranges, fake keys). */
export const DEMO_LINKS = [
  "vless://2b7e1516-28ae-4d2a-a6ab-f7158809cf4f@198.51.100.7:443?type=tcp&security=reality&flow=xtls-rprx-vision&sni=www.microsoft.com&fp=chrome&pbk=Gx2uCxs8bLnS3T2y0nQ1u2Pq9Gm3L9B4PZ1t3O5hVkM&sid=6ba85179#%F0%9F%87%AF%F0%9F%87%B5%20Tokyo%20Home",
  "hysteria2://correct-horse-battery@198.51.100.7:443?sni=www.bing.com&obfs=salamander&obfs-password=staple&insecure=0#%F0%9F%87%AF%F0%9F%87%B5%20Tokyo%20Fast%20Lane",
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rand = (a: number, b: number) => a + Math.random() * (b - a);
const MB = 1024 ** 2;
const API_BASE = import.meta.env.VITE_UMBRA_API ?? "";

/**
 * Browser-only engine used by `pnpm dev`. It pretends to be Xray so the UI
 * can be designed and demoed without a server: everyday traffic (scrolling a
 * feed, then a video loading in bursts), jittering latency, and so on.
 */
export class MockEngine implements VpnEngine {
  private state: EngineStatus = { state: "disconnected" };
  private up = 0;
  private down = 0;
  private direct = 0;
  private lastTick = 0;
  private burst = 0;
  private rate = 0;
  private priority = false;
  private bonding = false;
  private adaptiveTags: string[] = [];
  private outboundTags: string[] = ["proxy-0"];
  /** ?blocked: pretend this network blocks Umbra Cloud (only reachable through the tunnel) */
  private blocked = typeof location !== "undefined" && new URLSearchParams(location.search).has("blocked");
  /** ?android: pretend to be the Android app (e.g. to choose apps that skip the VPN) */
  private android = typeof location !== "undefined" && new URLSearchParams(location.search).has("android");
  private macos = typeof location !== "undefined" && new URLSearchParams(location.search).has("macos");
  /** For the browser tests: the apps the last connect let skip the VPN */
  lastExcludedApps: string[] = [];

  async capabilities(): Promise<EngineCapabilities> {
    const ua = navigator.userAgent.toLowerCase();
    const mobile = this.android || /android|iphone|ipad/.test(ua);
    return {
      platform: this.android ? "android" : this.macos ? "macos" : "web",
      mobile,
      modes: mobile ? ["tun"] : ["proxy", "tun"],
      coreVersion: "26.12.22 (preview)",
      mock: true,
    };
  }

  async connect(req: ConnectRequest) {
    this.state = { state: "connecting" };
    this.lastExcludedApps = req.excludedApps ?? [];
    document.documentElement.dataset.previewExcludedApps = this.lastExcludedApps.join(" ");
    try {
      const cfg = JSON.parse(req.config) as {
        umbraAdaptive?: string[];
        umbraPriority?: boolean;
        umbraBond?: boolean;
        outbounds?: { tag?: string; protocol?: string }[];
        routing?: { rules?: { domain?: string[]; outboundTag?: string; balancerTag?: string }[] };
      };
      this.priority = !!cfg.umbraPriority;
      this.bonding = !!cfg.umbraBond;
      this.adaptiveTags = cfg.umbraAdaptive ?? [];
      document.documentElement.dataset.previewAdaptive = this.adaptiveTags.join(" ");
      const proxies = (cfg.outbounds ?? []).filter((o) => (o.tag ?? "").startsWith("proxy"));
      const tags = proxies.map((o) => o.tag!);
      if (tags.length) this.outboundTags = tags;
      // For the browser tests (e2e/cloud.mjs): which kinds of connection the tunnel was given
      document.documentElement.dataset.previewProtocols = proxies.map((o) => o.protocol).join(" ");
      // …and the user's own website rules, as "where:site,site"
      document.documentElement.dataset.previewSiteRules = (cfg.routing?.rules ?? [])
        .filter((r) => r.domain?.some((d) => d.startsWith("domain:")))
        .map((r) => `${(r.outboundTag ?? r.balancerTag ?? "").replace(/^proxy-\d+$/, "proxy").replace(/^auto$/, "proxy")}:${r.domain!.join(",")}`)
        .join(" ");
    } catch {
      /* not important for the mock */
    }
    await sleep(rand(900, 1600));
    this.up = 0;
    this.down = 0;
    this.direct = 0;
    this.rate = 0;
    this.lastTick = performance.now();
    this.state = { state: "connected", since: Date.now() };
  }

  async disconnect() {
    this.state = { state: "disconnecting" };
    await sleep(350);
    this.state = { state: "disconnected" };
  }

  async status() {
    return this.state;
  }

  async metrics(): Promise<XrayMetrics | null> {
    if (this.state.state !== "connected") return null;
    const now = performance.now();
    const dt = Math.max(0.05, (now - this.lastTick) / 1000);
    this.lastTick = now;

    // Everyday use: scrolling a feed at a few MB/s, with a video now and then
    // loading in a short burst. Eases between levels like a real connection.
    if (this.burst <= 0 && Math.random() < 0.18) this.burst = Math.round(rand(2, 5));
    const video = this.burst > 0;
    if (video) this.burst--;
    const target = (video ? rand(12, 28) : rand(1.6, 6.5)) * MB;
    this.rate += (target - this.rate) * 0.6;
    const downRate = this.rate;
    const upRate = rand(1.05, 1.8) * MB + downRate * 0.04;

    this.down += downRate * dt;
    this.up += upRate * dt;
    this.direct += rand(0, 60e3) * dt;

    const primary = this.outboundTags[0] ?? "proxy-0";
    const outbound: Record<string, { uplink: number; downlink: number }> = {
      [primary]: { uplink: Math.round(this.up), downlink: Math.round(this.down) },
      direct: { uplink: Math.round(this.direct * 0.1), downlink: Math.round(this.direct) },
    };
    const observatory: XrayMetrics["observatory"] = {};
    this.outboundTags.forEach((tag, i) => {
      observatory[tag] = { alive: true, delay: Math.round(rand(70, 140) + i * 40), outbound_tag: tag };
    });
    const adaptive = Object.fromEntries(this.adaptiveTags.map((tag) => [
      tag, { shared: 0, reserved: 0, cooldowns: 0, fallback: 0, ...(this.bonding ? { bonded: 1, drops: 0, misses: 0 } : {}),
        ...(this.priority ? { paced: Math.round(this.up), cuts: 0 } : {}) },
    ]));
    const transport = { [primary]: { rttUs: Math.round(rand(68, 95) * 1000), sent: Math.ceil(this.up / 1200), retrans: 0 } };
    return { stats: { outbound, adaptive, transport }, observatory };
  }

  async measureDelay() {
    await sleep(rand(80, 200));
    if (this.state.state !== "connected") return -1;
    // ?unreachable previews a server that's switched off or blocked
    if (new URLSearchParams(location.search).has("unreachable")) return -1;
    return Math.round(rand(68, 165));
  }

  async httpGet(url: string, _timeoutMs: number, direct = false): Promise<HttpResult> {
    await sleep(rand(200, 500));
    if (direct && !url.includes("ipwho")) {
      // Pretend the subscription URL returned two servers
      return { status: 200, body: btoa(DEMO_LINKS.join("\n")) };
    }
    if (url.includes("ipwho") && direct) {
      // Without the tunnel: where the demo "really" is
      return {
        status: 200,
        body: JSON.stringify({
          success: true,
          ip: "198.51.100.23",
          country: "China",
          country_code: "CN",
          city: "Shanghai",
          connection: { isp: "Example Telecom" },
        }),
      };
    }
    if (url.includes("ipwho")) {
      return {
        status: 200,
        body: JSON.stringify({
          success: true,
          ip: "203.0.113.42",
          country: "Japan",
          country_code: "JP",
          city: "Tokyo",
          region: "Tokyo",
          connection: { isp: "Example Broadband" },
        }),
      };
    }
    return { status: 204, body: "" };
  }

  /**
   * The browser preview makes real requests: with `pnpm demo` they reach the account API running
   * on this computer (which allows the preview's origin), so signing up and paying can be clicked
   * through for real while the tunnel itself stays simulated.
   */
  async httpRequest(req: HttpRequest): Promise<HttpResult> {
    // The promise's "does the network itself work?" check: yes, unless ?offline
    if (NETWORK_PROBES.includes(req.url)) {
      await sleep(rand(80, 200));
      if (new URLSearchParams(location.search).has("offline")) throw new Error("No internet (the preview pretends)");
      return { status: 200, body: "" };
    }
    // ?blocked: Umbra Cloud's own address can't be reached except through a tunnel; other hosts
    // (the backup lists' mirrors) can, as big shared hosts usually are
    const umbraCloud = req.url.includes("/demo/api") || (!!API_BASE && req.url.startsWith(API_BASE));
    if (this.blocked && umbraCloud && (req.direct || this.state.state !== "connected")) {
      await sleep(rand(600, 1200));
      throw new Error("Connection timed out (the preview pretends this network blocks Umbra Cloud)");
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), req.timeoutMs);
    try {
      const res = await fetch(req.url, { method: req.method ?? "GET", headers: req.headers, body: req.body, signal: ctrl.signal });
      return { status: res.status, body: (await res.text()).slice(0, 1 << 20) };
    } finally {
      clearTimeout(timer);
    }
  }

  async openUrl(url: string) {
    // `pnpm demo` serves its test checkout through this page's own server: open it from here
    // (which also works when the preview is reached through a proxy under another address)
    let target = url;
    try {
      const u = new URL(url);
      if (u.pathname.startsWith("/demo/pay/")) target = new URL(u.pathname + u.search, location.origin).toString();
    } catch {
      /* not a URL: let the browser complain */
    }
    // Where new tabs can't open (some embedded previews), go there in this one: the paid page links back
    if (!window.open(target, "_blank")) location.assign(target);
  }

  async tcpPing() {
    await sleep(rand(60, 220));
    return Math.random() < 0.06 ? -1 : Math.round(rand(45, 230));
  }

  async installedApps(): Promise<InstalledApp[]> {
    if (!this.android) return [];
    await sleep(rand(120, 300));
    return PREVIEW_APPS;
  }

  async logs() {
    const t = new Date().toISOString().replace("T", " ").slice(0, 19);
    return [
      `${t} [Info] preview engine – no real traffic is being tunnelled`,
      `${t} [Warning] core: Xray 26.12.22 started`,
    ];
  }
}

/** Browser preview only: fills a month of plausible usage history for the Usage screen. */
export function demoUsageDays(): Record<string, { up: number; down: number; direct: number; seconds: number }> {
  const out: Record<string, { up: number; down: number; direct: number; seconds: number }> = {};
  const now = new Date();
  for (let i = 1; i < 30; i++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const weekend = d.getDay() === 0 || d.getDay() === 6;
    const down = (weekend ? rand(1.2, 3.6) : rand(0.4, 1.8)) * 1024 ** 3 * (Math.random() < 0.12 ? 0.05 : 1);
    out[key] = { down, up: down * rand(0.05, 0.12), direct: down * rand(0.1, 0.4), seconds: rand(1800, 5 * 3600) };
  }
  return out;
}

/** What a phone in the preview has installed (?android) */
const PREVIEW_APPS: InstalledApp[] = [
  { id: "com.eg.android.AlipayGphone", name: "Alipay" },
  { id: "com.android.chrome", name: "Chrome" },
  { id: "com.sdu.didi.psnger", name: "DiDi" },
  { id: "com.google.android.gm", name: "Gmail" },
  { id: "com.google.android.apps.maps", name: "Maps" },
  { id: "com.sankuai.meituan", name: "Meituan" },
  { id: "com.spotify.music", name: "Spotify" },
  { id: "com.taobao.taobao", name: "Taobao" },
  { id: "com.tencent.mm", name: "WeChat" },
  { id: "com.whatsapp", name: "WhatsApp" },
  { id: "com.google.android.youtube", name: "YouTube" },
];
