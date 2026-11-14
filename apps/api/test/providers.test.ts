import { describe, expect, it } from "vitest";
import { digitalocean, hetzner, linode, ProviderError, providerLabel, providersFromEnv, vultr, type Provider } from "../src/providers.ts";

interface Seen {
  url: string;
  method: string;
  auth: string | null;
  body: Record<string, unknown> | null;
}

/** A fetch that records the request and answers with the given status and JSON */
function fakeFetch(status: number, answer: unknown) {
  const seen: Seen[] = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    seen.push({ url: String(url), method: init?.method ?? "GET", auth: headers.get("authorization"), body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(answer === undefined ? null : JSON.stringify(answer), { status });
  }) as typeof fetch;
  return { f, seen };
}

const server = { label: "umbra-tokyo-1-r2611131200", region: "sin", size: "small-1", userData: "#!/bin/bash\necho 'hi'\n" };
const b64 = (s: string) => Buffer.from(s).toString("base64");

const cases: { name: string; make: (f: typeof fetch) => Provider; created: [number, unknown]; createUrl: string; destroyUrl: string; destroyed: number; body: Record<string, unknown> }[] = [
  {
    name: "hetzner",
    make: (f) => hetzner("tok", f),
    created: [201, { server: { id: 4711, public_net: { ipv4: { ip: "203.0.113.9" } } }, action: {} }],
    createUrl: "https://api.hetzner.cloud/v1/servers",
    destroyUrl: "https://api.hetzner.cloud/v1/servers/4711",
    destroyed: 200,
    body: { name: server.label, server_type: "small-1", image: "debian-12", location: "sin", user_data: server.userData, start_after_create: true },
  },
  {
    name: "vultr",
    make: (f) => vultr("tok", f),
    created: [202, { instance: { id: "cb676a46-66fd-4dfb-b839-443f2e6c0b60", main_ip: "0.0.0.0" } }],
    createUrl: "https://api.vultr.com/v2/instances",
    destroyUrl: "https://api.vultr.com/v2/instances/cb676a46-66fd-4dfb-b839-443f2e6c0b60",
    destroyed: 204,
    body: { region: "sin", plan: "small-1", os_id: 2136, label: server.label, hostname: server.label, user_data: b64(server.userData) },
  },
  {
    name: "digitalocean",
    make: (f) => digitalocean("tok", f),
    created: [202, { droplet: { id: 3164444, networks: { v4: [] } } }],
    createUrl: "https://api.digitalocean.com/v2/droplets",
    destroyUrl: "https://api.digitalocean.com/v2/droplets/3164444",
    destroyed: 204,
    body: { name: server.label, region: "sin", size: "small-1", image: "debian-12-x64", user_data: server.userData },
  },
  {
    name: "linode",
    make: (f) => linode("tok", f),
    created: [200, { id: 123, ipv4: ["203.0.113.1"], status: "provisioning" }],
    createUrl: "https://api.linode.com/v4/linode/instances",
    destroyUrl: "https://api.linode.com/v4/linode/instances/123",
    destroyed: 200,
    body: { region: "sin", type: "small-1", image: "linode/debian12", label: server.label, metadata: { user_data: b64(server.userData) }, booted: true },
  },
];

describe.each(cases)("$name", (c) => {
  it("orders a Debian 12 server with the first-boot script", async () => {
    const { f, seen } = fakeFetch(...c.created);
    const id = await c.make(f).create(server);
    expect(c.destroyUrl.endsWith(`/${id}`)).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ url: c.createUrl, method: "POST", auth: "Bearer tok" });
    expect(seen[0]!.body).toMatchObject(c.body);
  });

  it("deletes, and a server that's already gone counts as deleted", async () => {
    for (const status of [c.destroyed, 404]) {
      const { f, seen } = fakeFetch(status, status === 404 ? { error: "not found" } : undefined);
      await c.make(f).destroy(c.destroyUrl.split("/").pop()!);
      expect(seen[0]).toMatchObject({ url: c.destroyUrl, method: "DELETE", auth: "Bearer tok" });
    }
  });

  it("says what went wrong, without the token", async () => {
    const { f } = fakeFetch(422, { error: { message: "server_type not available in location" } });
    const err = await c.make(f).create(server).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(String(err)).toContain("422");
    expect(String(err)).toContain("not available");
    expect(String(err)).not.toContain("tok");
    const { f: g } = fakeFetch(500, { error: "oops" });
    await expect(c.make(g).destroy("1")).rejects.toThrow(ProviderError);
  });
});

describe("providers", () => {
  it("are set up for each token that's set", () => {
    expect([...providersFromEnv({ HCLOUD_TOKEN: "a", LINODE_TOKEN: "b" }).keys()]).toEqual(["hetzner", "linode"]);
    expect(providersFromEnv({}).size).toBe(0);
  });

  it("get names every provider accepts", () => {
    const ok = /^[a-z](?!.*--)[a-z0-9-]{1,61}[a-z0-9]$/;
    for (const id of ["tokyo-1", "Tokyo_1", "x".repeat(80), "a--b__c", "tokyo-1-r2611131200-3"]) {
      expect(providerLabel(id)).toMatch(ok);
    }
    expect(providerLabel("Tokyo_1")).toBe("umbra-tokyo-1");
  });
});
