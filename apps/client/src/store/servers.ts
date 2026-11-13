import { create } from "zustand";
import { persist } from "zustand/middleware";
import { countryFromName, parseShareLinks, type ProxyProfile } from "@umbra/xray-config";

export interface ServerEntry {
  id: string;
  profile: ProxyProfile;
  /** The original share link, kept so it can be copied/shared again */
  link: string;
  addedAt: number;
  countryCode?: string;
  city?: string;
  latency?: { ms: number; at: number };
  subscriptionId?: string;
  /** Umbra Cloud: the account API's id for the server this link belongs to */
  cloudServerId?: string;
}

/** Umbra Cloud servers are kept like a subscription with this id */
export const CLOUD = "umbra-cloud";

export interface Subscription {
  id: string;
  name: string;
  url: string;
  updatedAt?: number;
  error?: string | null;
}

/** "auto" = let Xray pick the fastest working server and fail over automatically */
export type Selection = string | "auto";

interface ServersState {
  servers: ServerEntry[];
  subscriptions: Subscription[];
  selected: Selection;
  addFromText: (text: string, subscriptionId?: string) => { added: ServerEntry[]; errors: string[] };
  replaceSubscriptionServers: (subscriptionId: string, text: string) => { count: number; errors: string[] };
  /** Replaces the Umbra Cloud servers with the account API's current list */
  replaceCloudServers: (servers: { id: string; links: string[] }[]) => { count: number; errors: string[] };
  remove: (id: string) => void;
  rename: (id: string, name: string) => void;
  select: (sel: Selection) => void;
  setLatency: (id: string, ms: number) => void;
  setLocation: (id: string, countryCode?: string, city?: string) => void;
  addSubscription: (url: string, name?: string) => Subscription;
  updateSubscription: (id: string, patch: Partial<Subscription>) => void;
  removeSubscription: (id: string) => void;
}

export const newId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2) + Date.now().toString(36);

const sameServer = (a: ProxyProfile, b: ProxyProfile) =>
  a.protocol === b.protocol &&
  a.address === b.address &&
  a.port === b.port &&
  (a.uuid ?? a.password) === (b.uuid ?? b.password) &&
  a.transport.network === b.transport.network;

function toEntries(profiles: { profile: ProxyProfile; link: string }[], subscriptionId?: string): ServerEntry[] {
  return profiles.map(({ profile, link }) => ({
    id: newId(),
    profile,
    link,
    addedAt: Date.now(),
    countryCode: countryFromName(profile.name),
    subscriptionId,
  }));
}

export const useServers = create<ServersState>()(
  persist(
    (set, get) => ({
      servers: [],
      subscriptions: [],
      selected: "auto",

      addFromText: (text, subscriptionId) => {
        const { profiles, errors } = parseShareLinks(text);
        const existing = get().servers;
        const fresh = profiles.filter((p) => !existing.some((e) => sameServer(e.profile, p.profile)));
        const added = toEntries(fresh, subscriptionId);
        if (fresh.length < profiles.length) errors.push(`${profiles.length - fresh.length} already in your list`);
        set((s) => {
          const servers = [...s.servers, ...added];
          // First server ever added becomes the selection
          const selected = s.servers.length === 0 && added.length === 1 ? added[0]!.id : s.selected;
          return { servers, selected };
        });
        return { added, errors };
      },

      replaceSubscriptionServers: (subscriptionId, text) => {
        const { profiles, errors } = parseShareLinks(text);
        const keep = get().servers.filter((s) => s.subscriptionId !== subscriptionId);
        const old = get().servers.filter((s) => s.subscriptionId === subscriptionId);
        const entries = toEntries(profiles, subscriptionId).map((e) => {
          // Preserve learned info (location, id) for servers that didn't change
          const prev = old.find((o) => sameServer(o.profile, e.profile));
          return prev ? { ...e, id: prev.id, countryCode: prev.countryCode ?? e.countryCode, city: prev.city } : e;
        });
        set((s) => {
          const servers = [...keep, ...entries];
          const selected = s.selected === "auto" || servers.some((x) => x.id === s.selected) ? s.selected : "auto";
          return { servers, selected };
        });
        return { count: entries.length, errors };
      },

      replaceCloudServers: (cloud) => {
        const errors: string[] = [];
        const old = get().servers.filter((s) => s.subscriptionId === CLOUD);
        const entries = cloud.flatMap((c) => {
          const parsed = parseShareLinks(c.links.join("\n"));
          errors.push(...parsed.errors);
          return toEntries(parsed.profiles, CLOUD).map((e) => {
            const prev = old.find((o) => o.cloudServerId === c.id && sameServer(o.profile, e.profile));
            return prev
              ? { ...e, id: prev.id, cloudServerId: c.id, countryCode: prev.countryCode ?? e.countryCode, city: prev.city, latency: prev.latency }
              : { ...e, cloudServerId: c.id };
          });
        });
        set((s) => {
          const servers = [...s.servers.filter((x) => x.subscriptionId !== CLOUD), ...entries];
          const selected = s.selected === "auto" || servers.some((x) => x.id === s.selected) ? s.selected : "auto";
          return { servers, selected };
        });
        return { count: entries.length, errors };
      },

      remove: (id) =>
        set((s) => ({
          servers: s.servers.filter((x) => x.id !== id),
          selected: s.selected === id ? "auto" : s.selected,
        })),

      rename: (id, name) =>
        set((s) => ({
          servers: s.servers.map((x) => (x.id === id ? { ...x, profile: { ...x.profile, name } } : x)),
        })),

      select: (selected) => set({ selected }),

      setLatency: (id, ms) =>
        set((s) => ({
          servers: s.servers.map((x) => (x.id === id ? { ...x, latency: { ms, at: Date.now() } } : x)),
        })),

      setLocation: (id, countryCode, city) =>
        set((s) => ({
          servers: s.servers.map((x) =>
            x.id === id ? { ...x, countryCode: countryCode ?? x.countryCode, city: city ?? x.city } : x,
          ),
        })),

      addSubscription: (url, name) => {
        const sub: Subscription = { id: newId(), url, name: name || hostOf(url) };
        set((s) => ({ subscriptions: [...s.subscriptions, sub] }));
        return sub;
      },

      updateSubscription: (id, patch) =>
        set((s) => ({ subscriptions: s.subscriptions.map((x) => (x.id === id ? { ...x, ...patch } : x)) })),

      removeSubscription: (id) =>
        set((s) => ({
          subscriptions: s.subscriptions.filter((x) => x.id !== id),
          servers: s.servers.filter((x) => x.subscriptionId !== id),
          selected: s.servers.some((x) => x.id === s.selected && x.subscriptionId === id) ? "auto" : s.selected,
        })),
    }),
    { name: "umbra.servers", version: 1 },
  ),
);

function hostOf(url: string) {
  try {
    return new URL(url).hostname;
  } catch {
    return "Subscription";
  }
}

/** The servers that will be used for a connection given the current selection */
export function activeServers(servers: ServerEntry[], selected: Selection): ServerEntry[] {
  if (selected === "auto") return servers;
  const one = servers.find((s) => s.id === selected);
  return one ? [one] : servers;
}
