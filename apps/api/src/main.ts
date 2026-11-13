/**
 * Starts the account API: node src/main.ts (Node 22.18 or newer runs the TypeScript directly).
 * Settings come from the environment; see README.md.
 */
import { serve } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import { createApp } from "./app.ts";
import { ConfigError, loadConfig, type Config } from "./config.ts";
import { startHousekeeping } from "./housekeeping.ts";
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
const app = createApp({
  store,
  config,
  clientIp: (c) => {
    if (config.trustProxy) return (c.req.header("x-forwarded-for") ?? "").split(",")[0]!.trim() || "unknown";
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
