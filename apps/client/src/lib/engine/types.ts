/**
 * The VPN engine contract shared by every platform.
 *
 * The UI never talks to Xray directly – it builds an Xray JSON config with
 * @umbra/xray-config and hands it to an engine:
 *   - TauriEngine: desktop (Rust spawns the bundled Xray binary) and
 *                  mobile (Kotlin VpnService / Swift Packet Tunnel run Xray as a library)
 *   - MockEngine:  browser preview with simulated traffic, for UI work
 */

export type Platform = "windows" | "macos" | "linux" | "android" | "ios" | "web";

/** proxy = system proxy, tun = full device. Mobile always runs as "tun" (a real VPN). */
export type TunnelMode = "proxy" | "tun";

export type EngineState = "disconnected" | "connecting" | "connected" | "disconnecting" | "error";

export interface EngineCapabilities {
  platform: Platform;
  mobile: boolean;
  /** Which tunnel modes this platform supports, in order of preference */
  modes: TunnelMode[];
  coreVersion?: string | null;
  /** True for the browser preview */
  mock?: boolean;
  /** Android VPN service handles handovers even when the WebView sleeps. */
  nativeRecovery?: boolean;
}

export interface ConnectRequest {
  /** Full Xray JSON config, already serialised */
  config: string;
  mode: TunnelMode;
  socksPort: number;
  httpPort: number;
  metricsPort: number;
  /** Shown in the OS VPN notification / settings */
  sessionName: string;
  /** Android: apps (package names) that don't use the VPN at all. Ignored elsewhere. */
  excludedApps?: string[];
  macSession?: boolean;
  recovery?: boolean;
}

/** An app on the phone that may skip the VPN (Android) */
export interface InstalledApp {
  /** Package name, e.g. com.tencent.mm */
  id: string;
  /** The name under its icon, e.g. WeChat */
  name: string;
}

export interface EngineStatus {
  state: EngineState;
  error?: string | null;
  /** Epoch ms when the tunnel came up */
  since?: number | null;
}

export interface TrafficCounter {
  uplink: number;
  downlink: number;
}

/** Per-server decisions, separate from byte counters. No individual traffic records. */
export interface AdaptiveCounters {
  shared: number;
  reserved: number;
  cooldowns: number;
  paced?: number;
  cuts?: number;
  bonded?: number;
  drops?: number;
  misses?: number;
  fallback: number;
}

export interface TransportSample {
  /** Worst recently active server socket. Counters are cumulative. */
  rttUs: number;
  sent: number;
  retrans: number;
}

export interface ObservatoryEntry {
  alive: boolean;
  delay: number;
  outbound_tag?: string;
}

/** Shape of Xray's /debug/vars (only the parts we use) */
export interface XrayMetrics {
  stats?: {
    inbound?: Record<string, TrafficCounter>;
    outbound?: Record<string, TrafficCounter>;
    transport?: Record<string, TransportSample>;
    adaptive?: Record<string, AdaptiveCounters>;
    keptDestinations?: number;
  };
  observatory?: Record<string, ObservatoryEntry>;
}

export interface HttpResult {
  status: number;
  body: string;
}

/** Any HTTP request (the account API). Through the tunnel unless `direct`. */
export interface HttpRequest {
  url: string;
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  headers?: Record<string, string>;
  body?: string;
  timeoutMs: number;
  direct?: boolean;
}

export interface VpnEngine {
  capabilities(): Promise<EngineCapabilities>;
  connect(req: ConnectRequest): Promise<void>;
  disconnect(): Promise<void>;
  status(): Promise<EngineStatus>;
  /** Cumulative traffic counters since the tunnel started */
  metrics(): Promise<XrayMetrics | null>;
  /** Round-trip time of an HTTP request made THROUGH the tunnel; -1 on failure */
  measureDelay(url: string, timeoutMs: number, fresh?: boolean): Promise<number>;
  /**
   * HTTP GET. Goes THROUGH the tunnel by default; with `direct` it bypasses it
   * (used to fetch subscriptions before connecting).
   */
  httpGet(url: string, timeoutMs: number, direct?: boolean): Promise<HttpResult>;
  /** Any request with a method, headers and a body; the response body is capped at 1 MiB */
  httpRequest(req: HttpRequest): Promise<HttpResult>;
  /** Opens a web page in the system's browser (https only), e.g. the checkout */
  openUrl(url: string): Promise<void>;
  /** Plain TCP handshake time to a server (not through the tunnel); -1 on failure */
  tcpPing(host: string, port: number, timeoutMs: number): Promise<number>;
  /** Recent core log lines (newest last) */
  logs(): Promise<string[]>;
  /** Android: the phone's launchable apps, to choose ones that skip the VPN. Empty elsewhere. */
  installedApps(): Promise<InstalledApp[]>;
}
