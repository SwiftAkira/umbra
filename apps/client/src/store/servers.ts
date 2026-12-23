import { create } from "zustand";
import { persist } from "zustand/middleware";
import { countryFromName, parseShareLinks, stripFlag, type ProxyProfile } from "@umbra/xray-config";

export interface ServerEntry {
  id: string;
  profile: ProxyProfile;
  /** The original share link, kept so it can be copied/shared again */
  link: string;
  addedAt: number;
  countryCode?: string;
  city?: string;
  tcpLatency?: { ms: number; at: number };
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

/**
 * "auto" = let Xray pick the fastest working server and fail over automatically;
 * "group:<key>" = one location (every way into one server, failing over between them);
 * anything else = one entry (Expert mode)
 */
export type Selection = string | "auto";

/** "Tokyo · Stealth" → "Tokyo": the server's name without the connection type */
export const baseName = (name: string): string => stripFlag(name).split(" · ")[0]!.trim() || stripFlag(name);

/** Which location an entry belongs to: its cloud server, or (own servers) its address and name */
export function groupKey(e: Pick<ServerEntry, "cloudServerId" | "subscriptionId" | "profile">): string {
  return e.cloudServerId ? `cloud:${e.cloudServerId}` : `${e.subscriptionId ?? "own"}:${e.profile.address}:${baseName(e.profile.name)}`;
}

export interface ServerGroup {
  key: string;
  name: string;
  countryCode?: string;
  city?: string;
  cloud: boolean;
  entries: ServerEntry[];
  /** The best measured latency of its entries; -1 if none answered; undefined if not measured */
  latency?: number;
}

/** Entries grouped by location, in the order they first appear */
export function groupServers(servers: ServerEntry[], checks?: ReadonlyMap<string, number>): ServerGroup[] {
  const groups = new Map<string, ServerGroup>();
  for (const s of servers) {
    const key = groupKey(s);
    let g = groups.get(key);
    if (!g) {
      g = { key, name: baseName(s.profile.name), countryCode: s.countryCode, city: s.city, cloud: !!s.cloudServerId, entries: [] };
      groups.set(key, g);
    }
    g.entries.push(s);
    g.countryCode ??= s.countryCode;
    g.city ??= s.city;
    const ms = checks?.get(s.id);
    if (ms !== undefined) g.latency = g.latency === undefined || g.latency < 0 ? ms : ms >= 0 ? Math.min(g.latency, ms) : g.latency;
  }
  return [...groups.values()];
}

/** Whether a selection still points at something in the list */
export function selectionExists(servers: ServerEntry[], selected: Selection): boolean {
  if (selected === "auto") return true;
  if (selected.startsWith("group:")) return servers.some((s) => `group:${groupKey(s)}` === selected);
  return servers.some((s) => s.id === selected);
}

interface ServersState {
  servers: ServerEntry[];
  subscriptions: Subscription[];
  selected: Selection;
  addFromText: (text: string, subscriptionId?: string) => { added: ServerEntry[]; errors: string[] };
  replaceSubscriptionServers: (subscriptionId: string, text: string) => { count: number; errors: string[] };
  /** Replaces the Umbra Cloud servers with the account API's current list */
  replaceCloudServers: (servers: { id: string; links: string[] }[]) => { count: number; errors: string[] };
  remove: (id: string) => void;
  /** Removes every entry of a location */
  removeGroup: (key: string) => void;
  rename: (id: string, name: string) => void;
  select: (sel: Selection) => void;
  setTcpLatency: (id: string, ms: number) => void;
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
        // A captive portal can return HTTP 200 and no links. Keep the last working list.
        if (!profiles.length || !get().subscriptions.some((sub) => sub.id === subscriptionId)) return { count: 0, errors };
        const keep = get().servers.filter((s) => s.subscriptionId !== subscriptionId);
        const old = get().servers.filter((s) => s.subscriptionId === subscriptionId);
        const entries = toEntries(profiles, subscriptionId).map((e) => {
          // Preserve learned info (location, id) for servers that didn't change
          const prev = old.find((o) => sameServer(o.profile, e.profile));
          return prev ? { ...e, id: prev.id, countryCode: prev.countryCode ?? e.countryCode, city: prev.city } : e;
        });
        set((s) => {
          const servers = [...keep, ...entries];
          const selected = selectionExists(servers, s.selected) ? s.selected : "auto";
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
              ? { ...e, id: prev.id, cloudServerId: c.id, countryCode: prev.countryCode ?? e.countryCode, city: prev.city, tcpLatency: prev.tcpLatency }
              : { ...e, cloudServerId: c.id };
          });
        });
        set((s) => {
          const servers = [...s.servers.filter((x) => x.subscriptionId !== CLOUD), ...entries];
          const selected = selectionExists(servers, s.selected) ? s.selected : "auto";
          return { servers, selected };
        });
        return { count: entries.length, errors };
      },

      remove: (id) =>
        set((s) => {
          const servers = s.servers.filter((x) => x.id !== id);
          return { servers, selected: selectionExists(servers, s.selected) ? s.selected : "auto" };
        }),

      removeGroup: (key) =>
        set((s) => {
          const servers = s.servers.filter((x) => groupKey(x) !== key);
          return { servers, selected: selectionExists(servers, s.selected) ? s.selected : "auto" };
        }),

      rename: (id, name) =>
        set((s) => ({
          servers: s.servers.map((x) => (x.id === id ? { ...x, profile: { ...x.profile, name } } : x)),
        })),

      select: (selected) => set({ selected }),

      setTcpLatency: (id, ms) =>
        set((s) => ({
          servers: s.servers.map((x) => (x.id === id ? { ...x, tcpLatency: { ms, at: Date.now() } } : x)),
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
        set((s) => {
          const servers = s.servers.filter((x) => x.subscriptionId !== id);
          return {
            subscriptions: s.subscriptions.filter((x) => x.id !== id),
            servers,
            selected: selectionExists(servers, s.selected) ? s.selected : "auto",
          };
        }),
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
  if (selected.startsWith("group:")) {
    const group = servers.filter((s) => `group:${groupKey(s)}` === selected);
    return group.length ? group : servers;
  }
  const one = servers.find((s) => s.id === selected);
  return one ? [one] : servers;
}
