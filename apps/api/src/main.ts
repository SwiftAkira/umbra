/**
 * Starts the account API: node src/main.ts (Node 22.18 or newer runs the TypeScript directly).
 * Settings come from the environment; see README.md.
 */
import { serve } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import { createApp, forwardedFor } from "./app.ts";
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
        sshPublicKey: config.sshPublicKey,
        rotateHours: config.rotateHours,
        onBlock: config.rotateOnBlock,
        drainMinutes: config.drainMinutes,
      }, notify)
    : null;
if (rotator) console.log(`Rotation on: ${[...providers.keys()].join(", ")}`);
startMonitor(store, notify, rotator);

// The signed backup lists: served at /v1/list and copied to the mirrors
const backupLists = config.listSigningKey
  ? backupListSource(store, { signingKey: signingKeyFromSeed(config.listSigningKey), mirrors: config.listMirrors })
  : null;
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
  clientIp: (c) => {
    if (config.trustProxy) return forwardedFor(c.req.header("x-forwarded-for"));
    try {
      return getConnInfo(c).remote.address ?? "unknown";
    } catch {
      return "unknown";
    }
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
