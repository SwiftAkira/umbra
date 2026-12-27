import { invoke } from "@tauri-apps/api/core";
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

/**
 * Talks to tauri-plugin-vpn. The same commands exist on every platform;
 * the plugin routes them to the desktop (Rust) or mobile (Kotlin/Swift) implementation.
 */
const cmd = <T>(name: string, args?: Record<string, unknown>) => invoke<T>(`plugin:vpn|${name}`, args);

export class TauriEngine implements VpnEngine {
  capabilities() {
    return cmd<EngineCapabilities>("capabilities");
  }

  connect(req: ConnectRequest) {
    return cmd<void>("connect", { options: req });
  }

  disconnect() {
    return cmd<void>("disconnect");
  }

  status() {
    return cmd<EngineStatus>("status");
  }

  async metrics() {
    const raw = await cmd<string | null>("metrics");
    if (!raw) return null;
    try {
      return JSON.parse(raw) as XrayMetrics;
    } catch {
      return null;
    }
  }

  async measureDelay(url: string, timeoutMs: number, fresh = false) {
    const r = await cmd<{ delayMs: number }>("measure_delay", { options: { url, timeoutMs, fresh } });
    return r.delayMs;
  }

  httpGet(url: string, timeoutMs: number, direct = false) {
    return cmd<HttpResult>("http_get", { options: { url, timeoutMs, direct } });
  }

  httpRequest(req: HttpRequest) {
    return cmd<HttpResult>("http_request", { options: { method: "GET", headers: {}, direct: false, ...req } });
  }

  openUrl(url: string) {
    return cmd<void>("open_url", { options: { url } });
  }

  async tcpPing(host: string, port: number, timeoutMs: number) {
    const r = await cmd<{ delayMs: number }>("tcp_ping", { options: { host, port, timeoutMs } });
    return r.delayMs;
  }

  async logs() {
    const r = await cmd<{ lines: string[] }>("logs");
    return r.lines;
  }

  installedApps() {
    return cmd<InstalledApp[]>("installed_apps");
  }
}

export const isTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** Android VPN service observations, separate from raw engine logs. */
export const serviceDiagnostics = (start: number | null) => cmd<string>("diagnostics", { start });

export type LocationStatus = "off" | "pending" | "active" | "setup" | "disabled" | "unavailable" | "error";
export const setMockLocation = (since: number | null, point: [number, number] | null) =>
  cmd<LocationStatus>("mock_location", { since, point });
