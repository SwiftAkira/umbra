/**
 * Replacing servers with fresh ones (new addresses), make-before-break:
 *
 *   1. creating  a new server is ordered from the same provider, region and size, with a
 *                cloud-init script that installs Umbra and enrolls it (single-use token)
 *   2. waiting   until it has enrolled and synced its customers (it's in the group's lists from
 *                then on); the API refuses addresses in a /24 where one of ours was blocked lately
 *   3. draining  the old server leaves the lists; connected apps move over at their next refresh
 *                (every 30 min) while it keeps its customers for UMBRA_DRAIN_MINUTES (10 when it
 *                was blocked anyway), then it's retired and deleted at the provider
 *
 * Why: a censor that learns an address (harvesting, or by spotting traffic) blocks it; a fresh
 * address works again, and an address that's replaced daily is worth little to a harvester.
 * Rotations start when apps' reports show a server is blocked (UMBRA_ROTATE_ON_BLOCK, on by
 * default), every UMBRA_ROTATE_HOURS (off by default), or by hand (POST /internal/servers/:id/rotate).
 *
 * Limits: one scheduled rotation per group at a time, at most 3 open at once, at most 4
 * block-triggered rotations per group per day (a group that keeps getting blocked likely has a
 * censor's account in it, see burner detection, and new addresses would only feed it), and a
 * 6-hour pause after a failed rotation before that server is tried again (a human was alerted).
 */
import type { Notify } from "./monitor.ts";
import { providerLabel, type Provider } from "./providers.ts";
import { hashToken, newEnrollToken, newId } from "./secrets.ts";
import type { Rotation, Server, Store } from "./store.ts";

export interface RotationSettings {
  /** This API's public address, which new servers enroll with */
  publicUrl: string;
  /** Where new servers download the installer from */
  installerUrl: string;
  /** The installer's SHA-256 (hex): a new server runs nothing else. Null = whatever the address serves. */
  installerSha256?: string | null;
  /** Optional: an SSH key to log in to new servers with */
  sshPublicKey: string | null;
  /** Replace every server after this many hours; 0 = only when blocked or asked */
  rotateHours: number;
  /** Replace servers that apps report as blocked */
  onBlock: boolean;
  /** How long a replaced server keeps its customers after leaving the lists */
  drainMinutes: number;
}

export const ROTATION = {
  /** Tries at a new server per rotation (a create that fails, one that never joins) */
  attempts: 3,
  /** A new server must enroll and sync within this */
  joinSeconds: 20 * 60,
  enrollSeconds: 2 * 3600,
  blockedDrainMinutes: 10,
  /** Fresh addresses in a /24 where one of ours was blocked within this are refused */
  blockedRangeSeconds: 30 * 86400,
  maxOpen: 3,
  maxBlockedPerGroupPerDay: 4,
  /** Deleting the old server at the provider: tries before asking a human */
  destroyTries: 10,
  /** After a failed rotation, wait this long before starting another for the same server */
  failedPauseSeconds: 6 * 3600,
};

/** Quotes a string for a POSIX shell */
export const shq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/** The cloud-init script for a new fleet server: install Umbra, enroll, done */
export function userData(o: {
  installerUrl: string;
  /** SHA-256 of the installer, hex: checked before anything is run as root */
  installerSha256?: string | null;
  apiUrl: string;
  enrollToken: string;
  name: string;
  hopPorts: string | null;
  /** The CDN relay's port, if the old server had one */
  cdnPort?: number | null;
  sshPublicKey: string | null;
}): string {
  const env = ["UMBRA_NONINTERACTIVE=1", `UMBRA_NAME=${shq(o.name)}`, ...(o.hopPorts ? [`UMBRA_HOP_PORTS=${shq(o.hopPorts)}`] : [])];
  return [
    "#!/bin/bash",
    "# Made by the Umbra account API: installs Umbra and joins the fleet. Runs once, as root.",
    "set -euo pipefail",
    ...(o.sshPublicKey
      ? ["install -d -m 700 /root/.ssh", `printf '%s\\n' ${shq(o.sshPublicKey)} >> /root/.ssh/authorized_keys`, "chmod 600 /root/.ssh/authorized_keys"]
      : []),
    'f="$(mktemp)"',
    `for _ in 1 2 3 4 5 6; do curl -fsSL --max-time 120 ${shq(o.installerUrl)} -o "$f" && break; sleep 10; done`,
    'head -n 1 "$f" | grep -q bash || { echo "Could not download the Umbra installer" >&2; exit 1; }',
    // The installer runs as root on every new server: with a checksum set, only that exact file does
    ...(o.installerSha256 && /^[0-9a-f]{64}$/.test(o.installerSha256)
      ? [`[ "$(sha256sum "$f" | cut -d ' ' -f 1)" = ${shq(o.installerSha256)} ] || { echo "The Umbra installer isn't the expected one (SHA-256 differs): not running it" >&2; exit 1; }`]
      : []),
    `${env.join(" ")} bash "$f" install`,
    ...(o.cdnPort ? [`bash "$f" cdn on ${Number(o.cdnPort)}`] : []),
    `bash "$f" fleet enroll ${shq(o.apiUrl)} ${shq(o.enrollToken)}`,
    'rm -f "$f"',
    "",
  ].join("\n");
}

/** "tokyo-1" → "tokyo-1-r2611131205" (and "-2" for a second try); keeps ids from growing */
export function successorId(oldId: string, nowSec: number, attempt: number): string {
  const base = oldId.replace(/-r\d{10}(-\d+)?$/, "").slice(0, 48);
  const stamp = new Date(nowSec * 1000).toISOString().replace(/\D/g, "").slice(2, 12);
  return `${base}-r${stamp}${attempt > 0 ? `-${attempt + 1}` : ""}`;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class Rotator {
  private running = false;
  /** Groups warned about today (memory only), so the warning isn't repeated every minute */
  private warned = new Map<string, number>();
  private readonly store: Store;
  private readonly providers: Map<string, Provider>;
  private readonly settings: RotationSettings;
  private readonly notify: Notify;
  private readonly now: () => number;

  constructor(store: Store, providers: Map<string, Provider>, settings: RotationSettings, notify: Notify, now: () => number = Date.now) {
    this.store = store;
    this.providers = providers;
    this.settings = settings;
    this.notify = notify;
    this.now = now;
  }

  private sec(): number {
    return Math.floor(this.now() / 1000);
  }

  canRotate(s: Server): boolean {
    return s.placement !== null && this.providers.has(s.placement.provider);
  }

  /** Starts replacing a server; returns the rotation, or why it can't */
  start(serverId: string, reason: Rotation["reason"]): Rotation | { error: string } {
    const s = this.store.serverById(serverId);
    if (!s || !s.active) return { error: "not_found" };
    if (s.retireAt !== null) return { error: "draining" };
    if (!s.placement) return { error: "no_placement" };
    if (!this.providers.has(s.placement.provider)) return { error: "no_provider_token" };
    if (this.store.openRotations().some((r) => r.oldServer === s.id || r.newServer === s.id)) return { error: "already_rotating" };
    const t = this.sec();
    const r: Rotation = {
      id: newId("rot"),
      oldServer: s.id,
      newServer: successorId(s.id, t, 0),
      groupId: s.groupId,
      reason,
      state: "creating",
      provider: s.placement.provider,
      newProviderId: null,
      attempts: 0,
      startedAt: t,
      updatedAt: t,
      note: null,
    };
    this.store.createRotation(r);
    console.log(`rotation ${r.id}: replacing ${s.id} (${reason})`);
    return r;
  }

  /** Starts what's due and moves every open rotation one step; runs every minute */
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      this.schedule();
      for (const r of this.store.openRotations()) {
        try {
          await this.advance(r);
        } catch (e) {
          console.error(`rotation ${r.id}: ${message(e)}`);
        }
      }
    } finally {
      this.running = false;
    }
  }

  private schedule(): void {
    const t = this.sec();
    let open = this.store.openRotations();
    const busy = () => new Set(open.flatMap((r) => [r.oldServer, r.newServer]));
    const candidates = this.store
      .allServers()
      .filter(
        (s) =>
          s.active &&
          s.retireAt === null &&
          this.canRotate(s) &&
          !busy().has(s.id) &&
          !this.store.rotationFailedSince(s.id, t - ROTATION.failedPauseSeconds),
      );

    if (this.settings.onBlock) {
      for (const s of candidates.filter((c) => c.blockedAt !== null)) {
        if (open.length >= ROTATION.maxOpen) return;
        if (this.store.groupRotationsSince(s.groupId, t - 86400, "blocked") >= ROTATION.maxBlockedPerGroupPerDay) {
          void this.warnGroup(s.groupId, t);
          continue;
        }
        const r = this.start(s.id, "blocked");
        if ("id" in r) open = [...open, r];
      }
    }
    if (this.settings.rotateHours > 0 && open.length < ROTATION.maxOpen) {
      const busyGroups = new Set(open.map((r) => r.groupId));
      const due = candidates
        .filter((s) => s.blockedAt === null && !busyGroups.has(s.groupId) && (s.bornAt ?? t) + this.settings.rotateHours * 3600 <= t)
        .sort((a, b) => (a.bornAt ?? 0) - (b.bornAt ?? 0));
      if (due[0]) this.start(due[0].id, "scheduled");
    }
  }

  private async warnGroup(groupId: string, t: number): Promise<void> {
    const today = Math.floor(t / 86400);
    if (this.warned.get(groupId) === today) return;
    this.warned.set(groupId, today);
    await this.notify(
      `🚨 Group **${groupId}** had ${ROTATION.maxBlockedPerGroupPerDay} servers blocked in a day; not rotating it again today. ` +
        `A censor's account in the group is likely (see GET /internal/rotations, and move accounts out by hand).`,
    );
  }

  private save(r: Rotation, change: Partial<Rotation>): Rotation {
    const next = { ...r, ...change, updatedAt: this.sec() };
    this.store.updateRotation(next);
    return next;
  }

  private async fail(r: Rotation, note: string): Promise<void> {
    this.save(r, { state: "failed", note });
    await this.notify(`⚠️ Replacing Umbra server **${r.oldServer}** failed: ${note}`);
  }

  /** Another try with a new server, or give up */
  private async retry(r: Rotation, note: string): Promise<void> {
    const attempts = r.attempts + 1;
    if (attempts >= ROTATION.attempts) return this.fail({ ...r, attempts }, `${note} (gave up after ${attempts} tries)`);
    console.warn(`rotation ${r.id}: ${note}; trying again`);
    this.save(r, { state: "creating", attempts, newServer: successorId(r.oldServer, this.sec(), attempts), newProviderId: null, note });
  }

  /** Removes a new server that didn't work out: at the provider, in the lists, its enrollment */
  private async discardNew(r: Rotation): Promise<string> {
    this.store.deleteEnrollments(r.newServer);
    if (this.store.serverById(r.newServer)) this.store.retireServer(r.newServer);
    if (!r.newProviderId) return "";
    try {
      await this.providers.get(r.provider)!.destroy(r.newProviderId);
      return "";
    } catch (e) {
      return ` Deleting it at ${r.provider} failed (${message(e)}): delete ${providerLabel(r.newServer)} by hand.`;
    }
  }

  private async advance(r: Rotation): Promise<void> {
    const t = this.sec();
    const provider = this.providers.get(r.provider);
    const old = this.store.serverById(r.oldServer);
    if (!provider) return this.fail(r, `no ${r.provider} token is set any more`);

    if (r.state === "creating") {
      if (!old?.placement || !old.active) return this.fail(r, "the old server was retired meanwhile");
      const token = newEnrollToken();
      this.store.deleteEnrollments(r.newServer);
      this.store.createEnrollment({
        tokenHash: hashToken(token),
        serverId: r.newServer,
        groupId: old.groupId,
        groupLabel: old.groupId,
        premium: old.premium,
        expiresAt: t + ROTATION.enrollSeconds,
      });
      try {
        const id = await provider.create({
          label: providerLabel(r.newServer),
          region: old.placement.region,
          size: old.placement.size,
          userData: userData({
            installerUrl: this.settings.installerUrl,
            installerSha256: this.settings.installerSha256 ?? null,
            apiUrl: this.settings.publicUrl,
            enrollToken: token,
            name: old.name,
            hopPorts: old.hopPorts,
            cdnPort: old.cdnPort,
            sshPublicKey: this.settings.sshPublicKey,
          }),
        });
        this.save(r, { state: "waiting", newProviderId: id, note: `ordered ${providerLabel(r.newServer)}` });
      } catch (e) {
        this.store.deleteEnrollments(r.newServer);
        await this.retry(r, `ordering ${providerLabel(r.newServer)} failed: ${message(e)} (if it shows up at ${r.provider} anyway, delete it there)`);
      }
      return;
    }

    if (r.state === "waiting") {
      const fresh = this.store.serverById(r.newServer);
      if (fresh?.active && fresh.lastSeen !== null) {
        if (!old?.placement) return this.fail(r, `the old server is gone; ${fresh.id} stays`);
        this.store.setPlacement(fresh.id, { ...old.placement, providerId: r.newProviderId! });
        const minutes = r.reason === "blocked" ? ROTATION.blockedDrainMinutes : this.settings.drainMinutes;
        this.store.drainServer(old.id, t + minutes * 60);
        this.save(r, { state: "draining", note: `${fresh.id} (${fresh.host}) is live; ${old.id} leaves in ${minutes} min` });
        if (r.reason !== "scheduled") await this.notify(`🔁 Umbra server **${old.name}** (${old.id}) is replaced by ${fresh.id} at a new address.`);
        return;
      }
      // The enrollment was used up without the server appearing: the API refused its address
      const refused = !fresh && !this.store.hasEnrollment(r.newServer);
      if (refused || t - r.updatedAt > ROTATION.joinSeconds) {
        const why = refused ? "its address was refused (a /24 where one of ours was blocked lately)" : `it didn't join within ${ROTATION.joinSeconds / 60} min`;
        const extra = await this.discardNew(r);
        return this.retry(r, `new server ${r.newServer}: ${why}.${extra}`);
      }
      return;
    }

    if (r.state === "draining") {
      if (old && old.active && old.retireAt !== null && old.retireAt > t) return;
      if (old?.active) this.store.retireServer(old.id);
      if (old?.placement) {
        try {
          await (this.providers.get(old.placement.provider) ?? provider).destroy(old.placement.providerId);
        } catch (e) {
          const attempts = r.attempts + 1;
          if (attempts >= ROTATION.destroyTries) {
            return this.fail({ ...r, attempts }, `deleting ${old.id} at ${old.placement.provider} keeps failing (${message(e)}): delete ${providerLabel(old.id)} by hand`);
          }
          this.save(r, { attempts, note: `deleting the old server failed, trying again: ${message(e)}` });
          return;
        }
      }
      this.save(r, { state: "done", note: `${old?.id ?? r.oldServer} retired and deleted; ${r.newServer} took over` });
      console.log(`rotation ${r.id}: done, ${r.oldServer} → ${r.newServer}`);
    }
  }
}
