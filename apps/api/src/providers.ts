/**
 * Cloud providers that bill by the hour and create servers through an API: replacing a server
 * with a fresh one is how a server gets a new address. Each new server gets a cloud-init script
 * (see rotation.ts) that installs Umbra and enrolls it in the fleet; Debian 12 everywhere.
 *
 * Only `create` and `destroy`: we never list or touch servers we didn't record ourselves.
 * Checked against the providers' own references (Hetzner's OpenAPI spec, Vultr's official
 * Terraform provider and OS list, DigitalOcean's and Akamai's API references), November 2026.
 */
import { randomBytes } from "node:crypto";

export interface NewServer {
  /** A valid hostname that starts with a letter (see providerLabel) */
  label: string;
  region: string;
  /** The provider's plan/type/size id, e.g. "cx22", "vc2-1c-1gb", "s-1vcpu-1gb", "g6-nanode-1" */
  size: string;
  /** A shell script, run once as root on first boot */
  userData: string;
}

export interface Provider {
  readonly name: string;
  /** Starts creating a server; returns the provider's id for it */
  create(s: NewServer): Promise<string>;
  /** Deletes it; one that's already gone counts as deleted */
  destroy(id: string): Promise<void>;
}

export class ProviderError extends Error {}

/** "umbra-<server id>" made safe for every provider's naming rules (letters, digits, single dashes) */
export function providerLabel(serverId: string): string {
  return `umbra-${serverId}`
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .slice(0, 63)
    .replace(/-+$/, "");
}

type Fetch = typeof fetch;

async function call(
  fetchImpl: Fetch,
  provider: string,
  url: string,
  token: string,
  init: { method: string; body?: unknown },
): Promise<{ status: number; json: unknown }> {
  const res = await fetchImpl(url, {
    method: init.method,
    headers: { authorization: `Bearer ${token}`, ...(init.body !== undefined ? { "content-type": "application/json" } : {}) },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok && res.status !== 404) {
    throw new ProviderError(`${provider}: ${init.method} ${new URL(url).pathname} → HTTP ${res.status} ${text.slice(0, 300)}`);
  }
  return { status: res.status, json };
}

const idFrom = (provider: string, v: unknown): string => {
  if ((typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && v)) return String(v);
  throw new ProviderError(`${provider}: no server id in the answer`);
};
const obj = (v: unknown, key: string): Record<string, unknown> =>
  v && typeof v === "object" && key in v ? ((v as Record<string, unknown>)[key] as Record<string, unknown>) ?? {} : {};
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

/** Hetzner Cloud: https://docs.hetzner.cloud (user_data as plain text, up to 32 KiB) */
export function hetzner(token: string, fetchImpl: Fetch = fetch): Provider {
  const base = "https://api.hetzner.cloud/v1";
  return {
    name: "hetzner",
    async create(s) {
      const { status, json } = await call(fetchImpl, "hetzner", `${base}/servers`, token, {
        method: "POST",
        body: {
          name: s.label,
          server_type: s.size,
          image: "debian-12",
          location: s.region,
          user_data: s.userData,
          labels: { umbra: "fleet" },
          start_after_create: true,
          public_net: { enable_ipv4: true, enable_ipv6: true },
        },
      });
      if (status === 404) throw new ProviderError("hetzner: 404 creating a server");
      return idFrom("hetzner", obj(json, "server").id);
    },
    async destroy(id) {
      await call(fetchImpl, "hetzner", `${base}/servers/${encodeURIComponent(id)}`, token, { method: "DELETE" });
    },
  };
}

/** Vultr: https://www.vultr.com/api (user_data base64; os_id 2136 = Debian 12 x64) */
export function vultr(token: string, fetchImpl: Fetch = fetch): Provider {
  const base = "https://api.vultr.com/v2";
  return {
    name: "vultr",
    async create(s) {
      const { status, json } = await call(fetchImpl, "vultr", `${base}/instances`, token, {
        method: "POST",
        body: {
          region: s.region,
          plan: s.size,
          os_id: 2136,
          label: s.label,
          hostname: s.label,
          user_data: b64(s.userData),
          enable_ipv6: true,
          backups: "disabled",
          activation_email: false,
          tags: ["umbra"],
        },
      });
      if (status === 404) throw new ProviderError("vultr: 404 creating a server");
      return idFrom("vultr", obj(json, "instance").id);
    },
    async destroy(id) {
      await call(fetchImpl, "vultr", `${base}/instances/${encodeURIComponent(id)}`, token, { method: "DELETE" });
    },
  };
}

/** DigitalOcean: https://docs.digitalocean.com/reference/api (user_data as plain text, up to 64 KiB) */
export function digitalocean(token: string, fetchImpl: Fetch = fetch): Provider {
  const base = "https://api.digitalocean.com/v2";
  return {
    name: "digitalocean",
    async create(s) {
      const { status, json } = await call(fetchImpl, "digitalocean", `${base}/droplets`, token, {
        method: "POST",
        body: { name: s.label, region: s.region, size: s.size, image: "debian-12-x64", user_data: s.userData, ipv6: true, tags: ["umbra"] },
      });
      if (status === 404) throw new ProviderError("digitalocean: 404 creating a server");
      return idFrom("digitalocean", obj(json, "droplet").id);
    },
    async destroy(id) {
      await call(fetchImpl, "digitalocean", `${base}/droplets/${encodeURIComponent(id)}`, token, { method: "DELETE" });
    },
  };
}

/**
 * Akamai (Linode): https://techdocs.akamai.com/linode-api (metadata.user_data base64; every core
 * region has the Metadata service). A root password is required with an image: a random one,
 * never stored (log in with the SSH key from UMBRA_SSH_PUBLIC_KEY instead).
 */
export function linode(token: string, fetchImpl: Fetch = fetch): Provider {
  const base = "https://api.linode.com/v4";
  return {
    name: "linode",
    async create(s) {
      const { status, json } = await call(fetchImpl, "linode", `${base}/linode/instances`, token, {
        method: "POST",
        body: {
          region: s.region,
          type: s.size,
          image: "linode/debian12",
          label: s.label,
          root_pass: `${randomBytes(24).toString("base64url")}Aa1!`,
          metadata: { user_data: b64(s.userData) },
          booted: true,
          tags: ["umbra"],
        },
      });
      if (status === 404) throw new ProviderError("linode: 404 creating a server");
      return idFrom("linode", (json as Record<string, unknown> | null)?.id);
    },
    async destroy(id) {
      await call(fetchImpl, "linode", `${base}/linode/instances/${encodeURIComponent(id)}`, token, { method: "DELETE" });
    },
  };
}

/** The providers that have a token set */
export function providersFromEnv(env: NodeJS.ProcessEnv, fetchImpl: Fetch = fetch): Map<string, Provider> {
  const out = new Map<string, Provider>();
  const add = (p: Provider) => out.set(p.name, p);
  if (env.HCLOUD_TOKEN) add(hetzner(env.HCLOUD_TOKEN, fetchImpl));
  if (env.VULTR_API_KEY) add(vultr(env.VULTR_API_KEY, fetchImpl));
  if (env.DIGITALOCEAN_TOKEN) add(digitalocean(env.DIGITALOCEAN_TOKEN, fetchImpl));
  if (env.LINODE_TOKEN) add(linode(env.LINODE_TOKEN, fetchImpl));
  return out;
}

export const PROVIDER_NAMES = ["hetzner", "vultr", "digitalocean", "linode"] as const;
