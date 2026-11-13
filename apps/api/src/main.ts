/**
 * Starts the account API: node src/main.ts (Node 22.18 or newer runs the TypeScript directly).
 * Settings come from the environment; see README.md.
 */
import { serve } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import { sourceAddress } from "./addresses.ts";
import { createApp } from "./app.ts";
import { backupListSource, signingKeyFromSeed } from "./backuplist.ts";
import { ConfigError, loadConfig, type Config } from "./config.ts";
import { startHousekeeping } from "./housekeeping.ts";
import { discordNotifier, logNotifier, startMonitor } from "./monitor.ts";
import { providersFromEnv } from "./providers.ts";
import { ListPublisher, startPublisher, targetName } from "./publish.ts";
import { CdnNamer, cloudflareDns } from "./cdn.ts";
import { Rotator } from "./rotation.ts";
import { Store } from "./store.ts";

let config: Config;
try {
  config = loadConfig();
} catch (e) {
  if (e instanceof ConfigError) {
    console.error(e.message);
    process.exit(1);
  }
  throw e;
}

const store = new Store(config.dbPath);
startHousekeeping(store);
const notify = config.discordWebhookUrl ? discordNotifier(config.discordWebhookUrl) : logNotifier;
const providers = providersFromEnv(process.env);
const rotator =
  providers.size && config.publicUrl
    ? new Rotator(store, providers, {
        publicUrl: config.publicUrl,
        installerUrl: config.installerUrl,
        installerSha256: config.installerSha256,
        sshPublicKey: config.sshPublicKey,
        rotateHours: config.rotateHours,
        onBlock: config.rotateOnBlock,
        drainMinutes: config.drainMinutes,
      }, notify)
    : null;
if (rotator) console.log(`Rotation on: ${[...providers.keys()].join(", ")}`);
if (rotator && !config.installerSha256) {
  console.warn(
    `Rotation runs ${config.installerUrl} as root on every new server, unchecked: whoever can change that file owns the fleet. ` +
      "Point UMBRA_INSTALLER_URL at a fixed commit and set UMBRA_INSTALLER_SHA256 (apps/api/README.md).",
  );
}
if (config.demo) console.warn("UMBRA_DEMO=1: stand-ins and shortcuts for the local demo are on. Never run a real service like this.");
if (config.adminAllow.includes("any")) console.warn("UMBRA_ADMIN_ALLOW=any: /internal answers every address; only the admin token protects the fleet.");
startMonitor(store, notify, rotator);

// The signed backup lists: served at /v1/list and copied to the mirrors
const backupLists = config.listSigningKey
  ? backupListSource(store, { signingKey: signingKeyFromSeed(config.listSigningKey), mirrors: config.listMirrors, cert: config.listCert })
  : null;
// The signing key's certificate runs out: apps then stop taking the lists. Say so in good time.
if (config.listCert) {
  const cert = config.listCert;
  const check = () => {
    const days = Math.floor((cert.not_after - Date.now() / 1000) / 86400);
    if (days >= 14) return;
    void notify(
      days < 0
        ? "🛑 The backup lists' certificate (UMBRA_LIST_CERT) has run out: apps no longer accept the lists. Make a new one now: node src/list-cli.ts delegate (apps/api/README.md)"
        : `⏳ The backup lists' certificate (UMBRA_LIST_CERT) runs out in ${days} day${days === 1 ? "" : "s"}: make the next one with node src/list-cli.ts delegate (apps/api/README.md)`,
    ).catch(() => undefined);
  };
  check();
  setInterval(check, 24 * 3600_000).unref();
}
if (backupLists && config.listTargets.length) {
  startPublisher(new ListPublisher(store, config.listTargets, backupLists, { notify }));
  console.log(`Backup lists go to: ${config.listTargets.map(targetName).join(", ")}`);
}

// CDN relays: names for the servers that have one, kept pointing at them (every minute, and
// right away when a server comes or moves)
let relays = () => {};
if (config.cdn) {
  const namer = new CdnNamer(store, cloudflareDns({ token: config.cdn.token, zoneId: config.cdn.zoneId, baseUrl: config.cdn.baseUrl ?? undefined }), config.cdn.domain, notify);
  let running = false;
  let again = false;
  relays = () => {
    if (running) {
      again = true; // a change during a run: one more run after it
      return;
    }
    running = true;
    void namer
      .tick(Math.floor(Date.now() / 1000))
      .catch((e) => console.error("relays:", e instanceof Error ? e.message : e))
      .finally(() => {
        running = false;
        if (again) {
          again = false;
          relays();
        }
      });
  };
  relays();
  setInterval(relays, 60_000).unref();
  console.log(`Relays get names under ${config.cdn.domain}`);
}

const app = createApp({
  store,
  config,
  notify,
  rotator,
  backupLists,
  onServersChanged: () => relays(),
  freeDaysEveryMs: 10 * 60_000,
  // Who is calling: the socket's peer, or what our own reverse proxy says it saw (addresses.ts).
  // The same answer limits guessing and decides who may use /internal.
  clientIp: (c) => {
    let peer: string | undefined;
    try {
      peer = getConnInfo(c).remote.address;
    } catch {
      peer = undefined;
    }
    return sourceAddress(peer, c.req.header("x-forwarded-for"), config.trustProxy);
  },
});

const server = serve({ fetch: app.fetch, hostname: config.host, port: config.port }, (info) => {
  console.log(`Umbra account API on http://${info.address}:${info.port}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close();
    store.close();
    process.exit(0);
  });
}
