/**
 * Everything the API remembers, in one SQLite file. Deliberately little:
 *
 *   accounts       the account number's hash, plan, until when it has access, Paddle ids
 *   devices        a name and platform per signed-in device, its token's hash, and the
 *                  credentials the VPN servers know it by
 *   servers        the fleet, in small groups; each account only ever sees its own group
 *   usage          bytes per account per month, for the data limits
 *   exposures      which servers an account has been shown, to spot accounts whose
 *                  servers keep getting blocked (censors signing up to harvest addresses)
 *   paddle_events  ids of webhooks already handled, so a retry is never applied twice
 *   onboarding_servers  servers that only reach this API and the checkout: built into the app
 *                  for signing up, paying and getting fresh servers when nothing else works
 *
 * No IP addresses, no connection times, no sites. Dates are kept to the day.
 */
import { DatabaseSync } from "node:sqlite";
import type { PlanId } from "./plans.ts";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS server_groups (
  id    TEXT PRIMARY KEY,
  label TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS accounts (
  id                     TEXT PRIMARY KEY,
  number_hash            TEXT NOT NULL UNIQUE,
  plan                   TEXT,
  access_until           INTEGER,
  group_id               TEXT REFERENCES server_groups(id),
  paddle_subscription_id TEXT UNIQUE,
  paddle_customer_id     TEXT,
  paddle_event_at        INTEGER,
  created_day            TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS devices (
  id           TEXT PRIMARY KEY,
  account_id   TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  token_hash   TEXT NOT NULL UNIQUE,
  name         TEXT NOT NULL,
  platform     TEXT NOT NULL,
  uuid         TEXT NOT NULL UNIQUE,
  hy2_password TEXT NOT NULL UNIQUE,
  created_day  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS devices_account ON devices(account_id);
CREATE TABLE IF NOT EXISTS servers (
  id          TEXT PRIMARY KEY,
  group_id    TEXT NOT NULL REFERENCES server_groups(id),
  name        TEXT NOT NULL,
  host        TEXT NOT NULL,
  port        INTEGER NOT NULL,
  reality_sni TEXT NOT NULL,
  reality_pbk TEXT NOT NULL,
  reality_sid TEXT NOT NULL,
  xhttp_path  TEXT NOT NULL,
  hy2_obfs    TEXT NOT NULL,
  hy2_pin     TEXT NOT NULL,
  hop_ports   TEXT,
  premium     INTEGER NOT NULL DEFAULT 0,
  active      INTEGER NOT NULL DEFAULT 1,
  agent_token_hash TEXT UNIQUE,
  last_seen   INTEGER,
  alerted     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS servers_group ON servers(group_id);
CREATE TABLE IF NOT EXISTS usage (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  month      TEXT NOT NULL,
  bytes      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (account_id, month)
);
CREATE TABLE IF NOT EXISTS exposures (
  account_id  TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  server_id   TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  first_month TEXT NOT NULL,
  PRIMARY KEY (account_id, server_id)
);
CREATE TABLE IF NOT EXISTS onboarding_servers (
  id     TEXT PRIMARY KEY,
  name   TEXT NOT NULL,
  host   TEXT NOT NULL,
  links  TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS paddle_events (
  id           TEXT PRIMARY KEY,
  received_day TEXT NOT NULL
);
`;

export interface Account {
  id: string;
  plan: PlanId | null;
  /** Unix seconds; the account has access while now is before this */
  accessUntil: number | null;
  groupId: string | null;
  paddleSubscriptionId: string | null;
  paddleEventAt: number | null;
  createdDay: string;
}

export interface Device {
  id: string;
  accountId: string;
  name: string;
  platform: string;
  uuid: string;
  hy2Password: string;
  createdDay: string;
}

export interface Server {
  id: string;
  groupId: string;
  name: string;
  host: string;
  port: number;
  realitySni: string;
  realityPbk: string;
  realitySid: string;
  xhttpPath: string;
  hy2Obfs: string;
  hy2Pin: string;
  hopPorts: string | null;
  premium: boolean;
  active: boolean;
}

type Row = Record<string, unknown>;
const str = (v: unknown): string => String(v);
const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

const toAccount = (r: Row): Account => ({
  id: str(r.id),
  plan: strOrNull(r.plan) as PlanId | null,
  accessUntil: numOrNull(r.access_until),
  groupId: strOrNull(r.group_id),
  paddleSubscriptionId: strOrNull(r.paddle_subscription_id),
  paddleEventAt: numOrNull(r.paddle_event_at),
  createdDay: str(r.created_day),
});

const toDevice = (r: Row): Device => ({
  id: str(r.id),
  accountId: str(r.account_id),
  name: str(r.name),
  platform: str(r.platform),
  uuid: str(r.uuid),
  hy2Password: str(r.hy2_password),
  createdDay: str(r.created_day),
});

const toServer = (r: Row): Server => ({
  id: str(r.id),
  groupId: str(r.group_id),
  name: str(r.name),
  host: str(r.host),
  port: Number(r.port),
  realitySni: str(r.reality_sni),
  realityPbk: str(r.reality_pbk),
  realitySid: str(r.reality_sid),
  xhttpPath: str(r.xhttp_path),
  hy2Obfs: str(r.hy2_obfs),
  hy2Pin: str(r.hy2_pin),
  hopPorts: strOrNull(r.hop_ports),
  premium: Number(r.premium) === 1,
  active: Number(r.active) === 1,
});

export class Store {
  readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    this.db.exec(SCHEMA);
    this.migrate();
  }

  /** Columns added after a table first shipped: add them to a database made by an older version */
  private migrate(): void {
    const added: Record<string, [string, string][]> = {
      servers: [
        ["agent_token_hash", "TEXT"],
        ["last_seen", "INTEGER"],
        ["alerted", "INTEGER NOT NULL DEFAULT 0"],
      ],
    };
    for (const [table, columns] of Object.entries(added)) {
      const have = new Set((this.db.prepare(`PRAGMA table_info(${table})`).all() as Row[]).map((r) => String(r.name)));
      for (const [name, type] of columns) if (!have.has(name)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
    }
    this.db.exec("CREATE UNIQUE INDEX IF NOT EXISTS servers_agent_token ON servers(agent_token_hash)");
  }

  close(): void {
    this.db.close();
  }

  /** Runs fn in one transaction: all of it happens, or none of it */
  tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  private get(sql: string, ...params: (string | number | null)[]): Row | undefined {
    return this.db.prepare(sql).get(...params) as Row | undefined;
  }

  private all(sql: string, ...params: (string | number | null)[]): Row[] {
    return this.db.prepare(sql).all(...params) as Row[];
  }

  private run(sql: string, ...params: (string | number | null)[]): number {
    return Number(this.db.prepare(sql).run(...params).changes);
  }

  /* accounts ---------------------------------------------------------- */

  createAccount(id: string, numberHash: string, day: string): void {
    this.run("INSERT INTO accounts (id, number_hash, created_day) VALUES (?, ?, ?)", id, numberHash, day);
  }

  accountByNumberHash(hash: string): Account | null {
    const r = this.get("SELECT * FROM accounts WHERE number_hash = ?", hash);
    return r ? toAccount(r) : null;
  }

  accountById(id: string): Account | null {
    const r = this.get("SELECT * FROM accounts WHERE id = ?", id);
    return r ? toAccount(r) : null;
  }

  accountBySubscription(subscriptionId: string): Account | null {
    const r = this.get("SELECT * FROM accounts WHERE paddle_subscription_id = ?", subscriptionId);
    return r ? toAccount(r) : null;
  }

  setNumberHash(accountId: string, hash: string): void {
    this.run("UPDATE accounts SET number_hash = ? WHERE id = ?", hash, accountId);
  }

  setGroup(accountId: string, groupId: string): void {
    this.run("UPDATE accounts SET group_id = ? WHERE id = ?", groupId, accountId);
  }

  /** Applies a Paddle subscription change, unless a newer one was already applied */
  applySubscription(
    accountId: string,
    s: { plan: PlanId | null; accessUntil: number; subscriptionId: string; customerId: string | null; eventAt: number },
  ): boolean {
    return (
      this.run(
        `UPDATE accounts SET plan = COALESCE(?, plan), access_until = ?, paddle_subscription_id = ?,
           paddle_customer_id = COALESCE(?, paddle_customer_id), paddle_event_at = ?
         WHERE id = ? AND (paddle_event_at IS NULL OR paddle_event_at <= ?)`,
        s.plan,
        s.accessUntil,
        s.subscriptionId,
        s.customerId,
        s.eventAt,
        accountId,
        s.eventAt,
      ) > 0
    );
  }

  /* devices ----------------------------------------------------------- */

  devicesOf(accountId: string): Device[] {
    return this.all("SELECT * FROM devices WHERE account_id = ? ORDER BY created_day, rowid", accountId).map(toDevice);
  }

  createDevice(d: Device, tokenHash: string): void {
    this.run(
      `INSERT INTO devices (id, account_id, token_hash, name, platform, uuid, hy2_password, created_day)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      d.id,
      d.accountId,
      tokenHash,
      d.name,
      d.platform,
      d.uuid,
      d.hy2Password,
      d.createdDay,
    );
  }

  deviceByTokenHash(hash: string): Device | null {
    const r = this.get("SELECT * FROM devices WHERE token_hash = ?", hash);
    return r ? toDevice(r) : null;
  }

  deleteDevice(deviceId: string, accountId: string): boolean {
    return this.run("DELETE FROM devices WHERE id = ? AND account_id = ?", deviceId, accountId) > 0;
  }

  /* servers ----------------------------------------------------------- */

  upsertServer(s: Server, groupLabel: string): void {
    this.run("INSERT INTO server_groups (id, label) VALUES (?, ?) ON CONFLICT(id) DO NOTHING", s.groupId, groupLabel);
    this.run(
      `INSERT INTO servers (id, group_id, name, host, port, reality_sni, reality_pbk, reality_sid, xhttp_path,
         hy2_obfs, hy2_pin, hop_ports, premium, active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET group_id = excluded.group_id, name = excluded.name, host = excluded.host,
         port = excluded.port, reality_sni = excluded.reality_sni, reality_pbk = excluded.reality_pbk,
         reality_sid = excluded.reality_sid, xhttp_path = excluded.xhttp_path, hy2_obfs = excluded.hy2_obfs,
         hy2_pin = excluded.hy2_pin, hop_ports = excluded.hop_ports, premium = excluded.premium, active = excluded.active`,
      s.id,
      s.groupId,
      s.name,
      s.host,
      s.port,
      s.realitySni,
      s.realityPbk,
      s.realitySid,
      s.xhttpPath,
      s.hy2Obfs,
      s.hy2Pin,
      s.hopPorts,
      s.premium ? 1 : 0,
      s.active ? 1 : 0,
    );
  }

  serverByAgentToken(hash: string): Server | null {
    const r = this.get("SELECT * FROM servers WHERE agent_token_hash = ?", hash);
    return r ? toServer(r) : null;
  }

  /** Notes that a server's agent checked in (only servers are tracked, never customers) */
  touchServer(serverId: string, nowSec: number): void {
    this.run("UPDATE servers SET last_seen = ? WHERE id = ?", nowSec, serverId);
  }

  /** Every server with when its agent last checked in, for the admin and the monitor */
  serverStatus(): { id: string; groupId: string; name: string; host: string; premium: boolean; active: boolean; joined: boolean; lastSeen: number | null; alerted: boolean }[] {
    return this.all("SELECT * FROM servers ORDER BY group_id, id").map((r) => ({
      id: str(r.id),
      groupId: str(r.group_id),
      name: str(r.name),
      host: str(r.host),
      premium: Number(r.premium) === 1,
      active: Number(r.active) === 1,
      joined: r.agent_token_hash !== null,
      lastSeen: numOrNull(r.last_seen),
      alerted: Number(r.alerted) === 1,
    }));
  }

  setAlerted(serverId: string, alerted: boolean): void {
    this.run("UPDATE servers SET alerted = ? WHERE id = ?", alerted ? 1 : 0, serverId);
  }

  hasAgentToken(serverId: string): boolean {
    return !!this.get("SELECT 1 FROM servers WHERE id = ? AND agent_token_hash IS NOT NULL", serverId);
  }

  setAgentToken(serverId: string, hash: string): void {
    this.run("UPDATE servers SET agent_token_hash = ? WHERE id = ?", hash, serverId);
  }

  /** True if a request comes from one of our own servers (many customers share its address) */
  isFleetAddress(ip: string): boolean {
    return !!this.get(
      "SELECT 1 FROM servers WHERE host = ? AND active = 1 UNION SELECT 1 FROM onboarding_servers WHERE host = ? AND active = 1",
      ip,
      ip,
    );
  }

  /* onboarding servers -------------------------------------------------- */

  upsertOnboarding(o: { id: string; name: string; host: string; links: string[]; active: boolean }): void {
    this.run(
      `INSERT INTO onboarding_servers (id, name, host, links, active) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, host = excluded.host, links = excluded.links, active = excluded.active`,
      o.id,
      o.name,
      o.host,
      JSON.stringify(o.links),
      o.active ? 1 : 0,
    );
  }

  retireOnboarding(id: string): boolean {
    return this.run("UPDATE onboarding_servers SET active = 0 WHERE id = ?", id) > 0;
  }

  activeOnboarding(): { id: string; name: string; host: string; links: string[] }[] {
    return this.all("SELECT * FROM onboarding_servers WHERE active = 1 ORDER BY id").map((r) => ({
      id: str(r.id),
      name: str(r.name),
      host: str(r.host),
      links: JSON.parse(str(r.links)) as string[],
    }));
  }

  retireServer(id: string): boolean {
    return this.run("UPDATE servers SET active = 0 WHERE id = ?", id) > 0;
  }

  activeServers(groupId: string, includePremium: boolean): Server[] {
    return this.all(
      "SELECT * FROM servers WHERE group_id = ? AND active = 1 AND (premium = 0 OR ?) ORDER BY name, id",
      groupId,
      includePremium ? 1 : 0,
    ).map(toServer);
  }

  /** The group with active servers and the fewest accounts, for a new paying account */
  leastLoadedGroup(): string | null {
    const r = this.get(
      `SELECT g.id, (SELECT COUNT(*) FROM accounts a WHERE a.group_id = g.id) AS n
       FROM server_groups g
       WHERE EXISTS (SELECT 1 FROM servers s WHERE s.group_id = g.id AND s.active = 1 AND s.premium = 0)
       ORDER BY n, g.id LIMIT 1`,
    );
    return r ? str(r.id) : null;
  }

  /** Devices of every account in a group, with what's needed to decide who may connect */
  groupDevices(groupId: string): { device: Device; plan: PlanId | null; accessUntil: number | null }[] {
    return this.all(
      `SELECT d.*, a.plan AS a_plan, a.access_until AS a_access_until
       FROM devices d JOIN accounts a ON a.id = d.account_id
       WHERE a.group_id = ? ORDER BY d.id`,
      groupId,
    ).map((r) => ({ device: toDevice(r), plan: strOrNull(r.a_plan) as PlanId | null, accessUntil: numOrNull(r.a_access_until) }));
  }

  /* usage and exposures ------------------------------------------------ */

  usage(accountId: string, month: string): number {
    const r = this.get("SELECT bytes FROM usage WHERE account_id = ? AND month = ?", accountId, month);
    return r ? Number(r.bytes) : 0;
  }

  /**
   * Adds bytes to the account that owns each device. Only devices of accounts in the reporting
   * server's group count, so one server can't charge (or credit) anyone else.
   */
  addUsage(month: string, byDevice: Map<string, number>, groupId: string): number {
    let applied = 0;
    for (const [deviceId, bytes] of byDevice) {
      const r = this.get(
        "SELECT d.account_id FROM devices d JOIN accounts a ON a.id = d.account_id WHERE d.id = ? AND a.group_id = ?",
        deviceId,
        groupId,
      );
      if (!r) continue;
      this.run(
        `INSERT INTO usage (account_id, month, bytes) VALUES (?, ?, ?)
         ON CONFLICT(account_id, month) DO UPDATE SET bytes = bytes + excluded.bytes`,
        str(r.account_id),
        month,
        bytes,
      );
      applied++;
    }
    return applied;
  }

  recordExposures(accountId: string, serverIds: string[], month: string): void {
    for (const id of serverIds) {
      this.run(
        "INSERT INTO exposures (account_id, server_id, first_month) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
        accountId,
        id,
        month,
      );
    }
  }

  /* paddle -------------------------------------------------------------- */

  /** True the first time an event id is seen */
  markPaddleEvent(eventId: string, day: string): boolean {
    return this.run("INSERT INTO paddle_events (id, received_day) VALUES (?, ?) ON CONFLICT DO NOTHING", eventId, day) > 0;
  }

  /* housekeeping -------------------------------------------------------- */

  /**
   * Forgets what's no longer needed: handled Paddle event ids before `eventsBefore` (Paddle
   * stops retrying after a few days), exposures first seen before `exposuresBefore` (only recent
   * ones matter for spotting accounts that burn servers), and data used in months before
   * `usageBefore` (only the current month counts towards a limit).
   */
  prune(o: { eventsBefore: string; exposuresBefore: string; usageBefore: string }): { events: number; exposures: number; usage: number } {
    return {
      events: this.run("DELETE FROM paddle_events WHERE received_day < ?", o.eventsBefore),
      exposures: this.run("DELETE FROM exposures WHERE first_month < ?", o.exposuresBefore),
      usage: this.run("DELETE FROM usage WHERE month < ?", o.usageBefore),
    };
  }
}
