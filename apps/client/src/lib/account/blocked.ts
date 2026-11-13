/**
 * Spotting an Umbra Cloud server that's blocked where the user is: while connected in
 * automatic mode, Xray's observatory probes every server. When every way into one cloud server
 * fails while another server works, the user's network is fine and that server isn't reachable
 * from here, which from inside a censored network almost always means its address is blocked.
 * The app reports it (POST /v1/servers/:id/unreachable), and the account API replaces it.
 */
import type { ObservatoryEntry } from "../engine";

export interface SessionServerRef {
  tag: string;
  /** The app's server entry */
  serverId: string;
}

export interface CloudRef {
  id: string;
  cloudServerId?: string;
}

/** Cloud server ids that look blocked right now */
export function unreachableCloudServers(
  observatory: Record<string, ObservatoryEntry> | undefined,
  session: SessionServerRef[],
  servers: CloudRef[],
): string[] {
  if (!observatory) return [];
  const cloudOf = new Map(servers.filter((s) => s.cloudServerId).map((s) => [s.id, s.cloudServerId!]));
  const seen = new Map<string, { alive: number; dead: number }>();
  let anyAlive = false;
  for (const { tag, serverId } of session) {
    const o = observatory[tag];
    if (!o) continue; // not probed yet
    if (o.alive) anyAlive = true;
    const cloud = cloudOf.get(serverId);
    if (!cloud) continue;
    const c = seen.get(cloud) ?? { alive: 0, dead: 0 };
    if (o.alive) c.alive++;
    else c.dead++;
    seen.set(cloud, c);
  }
  if (!anyAlive) return []; // nothing works: more likely this network than our servers
  return [...seen].filter(([, c]) => c.alive === 0 && c.dead > 0).map(([id]) => id);
}
