import type { ProxyProfile } from "@umbra/xray-config";
import type { EngineState, TunnelMode, VpnEngine, XrayMetrics } from "./engine";
import type { SessionServer } from "../store/connection";
import type { ServerEntry } from "../store/servers";

// A desktop TUN can complete connect() locally before the remote server
// responds. Never open a socket outside the VPN to work around that.
export function checkMode(state: EngineState, mobile: boolean | undefined, mode: TunnelMode | null) {
  if (mobile === undefined || state === "connecting" || state === "disconnecting") return "pending";
  if (state === "connected" && !mobile && mode !== "proxy") return "live";
  return "tcp";
}

export function acceptsTcp(p: ProxyProfile) {
  return p.protocol !== "hysteria2" && p.transport.network !== "hysteria" && p.transport.network !== "kcp";
}

export function tcpChecks(servers: ServerEntry[]) {
  const values = new Map<string, number>();
  for (const { id, profile, tcpLatency } of servers) {
    if (tcpLatency && acceptsTcp(profile)) values.set(id, tcpLatency.ms);
  }
  return values;
}

export async function testEndpoints(servers: ServerEntry[], engine: Pick<VpnEngine, "tcpPing">) {
  // A TCP handshake measures the endpoint, not the profile or its credentials.
  const tests = new Map<string, Promise<number>>();
  const results = new Map<string, number>();
  await Promise.all(servers.map(async ({ id, profile }) => {
    if (!acceptsTcp(profile)) return;
    const { address, port } = profile;
    const key = JSON.stringify([address, port]);
    let test = tests.get(key);
    if (!test) {
      test = engine.tcpPing(address, port, 4000).catch(() => -1);
      tests.set(key, test);
    }
    results.set(id, await test);
  }));
  return results;
}

// One profile uses the Home HTTPS check. In automatic mode Xray reports each
// participating route separately. Never assign Home's reading to a guessed route.
export function sessionChecks(session: SessionServer[], home: number | null, obs: XrayMetrics["observatory"]) {
  const values = new Map<string, number>();
  if (session.length === 1) {
    if (home != null) values.set(session[0]!.serverId, home);
  } else {
    for (const { serverId, tag } of session) {
      const o = obs?.[tag];
      if (!o) continue;
      if (o.alive === false) values.set(serverId, -1);
      else if (o.alive && Number.isFinite(o.delay) && o.delay > 0) values.set(serverId, o.delay);
    }
  }
  return values;
}
