import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { RoutingMode } from "@umbra/xray-config";
import type { TunnelMode } from "../lib/engine";

export interface SettingsState {
  /** false = Simple: locations instead of protocols, words instead of numbers, no advanced settings */
  expert: boolean;
  /** smart = China sites go direct (faster), everything else through the VPN */
  routing: RoutingMode;
  /** Websites that always connect directly / always go through the VPN, whatever `routing` says */
  directSites: string[];
  proxySites: string[];
  /** Android: apps (package names) that don't use the VPN at all */
  excludedApps: string[];
  tiktokMode: boolean;
  tiktokKeepIp: boolean;
  matchExitLocation: boolean;
  /** Desktop only: system proxy (no admin) or full-device TUN (admin) */
  tunnelMode: TunnelMode;
  macSession: boolean;
  /** Experimental Stealth+ scheduling. Applies on the next connection. */
  adaptiveConnections: boolean;
  priorityServerId: string | null;
  bondServerId: string | null;
  blockAds: boolean;
  autoConnect: boolean;
  allowLan: boolean;
  hideIp: boolean;
  /** Phones: tap feedback */
  haptics: boolean;
  /** Desktop: download updates in the background and install them on quit */
  autoUpdate: boolean;
  ports: { socks: number; http: number; metrics: number };
  remoteDns: string;
  domesticDns: string;
  logLevel: "debug" | "info" | "warning" | "error" | "none";
  accent: Accent;
  set: (patch: Partial<Omit<SettingsState, "set" | "reset">>) => void;
  reset: () => void;
}

export type Accent = "clay" | "sage" | "sky" | "sand";

export const DEFAULT_SETTINGS = {
  expert: false,
  accent: "clay" as Accent,
  routing: "smart" as RoutingMode,
  directSites: [] as string[],
  proxySites: [] as string[],
  excludedApps: [] as string[],
  tiktokMode: false,
  tiktokKeepIp: false,
  matchExitLocation: false,
  tunnelMode: "proxy" as TunnelMode,
  macSession: true,
  adaptiveConnections: false,
  priorityServerId: null,
  bondServerId: null,
  blockAds: true,
  autoConnect: false,
  allowLan: false,
  hideIp: true,
  haptics: true,
  autoUpdate: true,
  ports: { socks: 10808, http: 10809, metrics: 10813 },
  remoteDns: "https://1.1.1.1/dns-query",
  domesticDns: "223.5.5.5",
  logLevel: "warning" as const,
};

export const useSettings = create<SettingsState>()(
  persist(
    (set) => ({
      ...DEFAULT_SETTINGS,
      set: (patch) => set(patch),
      reset: () => set({ ...DEFAULT_SETTINGS }),
    }),
    { name: "umbra.settings", version: 1 },
  ),
);
