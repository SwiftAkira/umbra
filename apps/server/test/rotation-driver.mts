/**
 * Helper for rotation.sh: runs the account API's real rotation engine on the test's database
 * (next to the running API; SQLite's WAL lets both use it), with a stand-in provider that
 * "orders" a server by booting it on this machine from the cloud-init script it's given.
 *
 *   node rotation-driver.mts start <db> <server id>   start replacing that server, take the first step
 *   node rotation-driver.mts tick <db>                take the next step
 *
 * Prints the latest rotation as JSON. Environment: ROT_BOOT (a script: <user-data file> <label>,
 * boots the server, prints its provider id), ROT_DESTROY (a script: <provider id>), ROT_API,
 * ROT_INSTALLER, ROT_DRAIN_MINUTES, ROT_WORK (where the cloud-init scripts are written).
 */
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Provider } from "../../api/src/providers.ts";
import { Rotator } from "../../api/src/rotation.ts";
import { Store } from "../../api/src/store.ts";

const [cmd, db, serverId] = process.argv.slice(2);
// The engine's own log lines go to stderr: stdout is for the result
const print = console.log;
console.log = console.error;
const env = (k: string) => process.env[k] ?? (() => { throw new Error(`${k} is not set`); })();

const local: Provider = {
  name: "hetzner",
  async create(s) {
    const file = join(env("ROT_WORK"), `${s.label}.user-data.sh`);
    writeFileSync(file, s.userData);
    return execFileSync("bash", [env("ROT_BOOT"), file, s.label], { stdio: ["ignore", "pipe", "inherit"] }).toString().trim();
  },
  async destroy(id) {
    execFileSync("bash", [env("ROT_DESTROY"), id], { stdio: "inherit" });
  },
};

const store = new Store(db!);
const sent: string[] = [];
const rotator = new Rotator(
  store,
  new Map([[local.name, local]]),
  {
    publicUrl: env("ROT_API"),
    installerUrl: env("ROT_INSTALLER"),
    sshPublicKey: null,
    rotateHours: 0,
    onBlock: false,
    drainMinutes: Number(env("ROT_DRAIN_MINUTES")),
  },
  async (m) => void sent.push(m),
);

if (cmd === "start") {
  const r = rotator.start(serverId!, "manual");
  if ("error" in r) throw new Error(`can't rotate ${serverId}: ${r.error}`);
} else if (cmd !== "tick") {
  throw new Error("usage: rotation-driver.mts start <db> <server id> | tick <db>");
}
await rotator.tick();
const latest = store.recentRotations(1)[0];
store.close();
print(JSON.stringify({ ...latest, alerts: sent }));
