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
 *   enrollments    single-use tokens a new server trades for its agent token
 *   rotations      servers being replaced by new ones (new address), step by step
 *   blocked_ranges /24s where one of our servers got blocked, so a new server avoids them
 *   settings       switches the owners set at runtime (crackdown mode by hand)
 *   link_codes     short-lived codes for adding a device from one that's signed in (hashed)
 *   promise_credits  down days (per account and month) already made up for with free days
 *   promise_caps   the owners' OK for more down days than are made up for automatically
 *   outages        minutes per account per day when Umbra didn't work for it (the promise:
 *                  every full day adds free days and data)
 *   pass_purchases which Paddle transaction paid for which trip pass, so a refund or chargeback
 *                  can take its days back
 *   admin_log      what was done through /internal, when and from which address (the owners'
 *                  own, never a customer's)
 *
 * No customers' IP addresses, no connection times, no sites. Dates are kept to the day.
 */
import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { Billing } from "./config.ts";
import type { PlanId } from "./plans.ts";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS server_groups (
  id         TEXT PRIMARY KEY,
  label      TEXT NOT NULL,
  backup_key TEXT
);
CREATE TABLE IF NOT EXISTS accounts (
  id                     TEXT PRIMARY KEY,
  number_hash            TEXT NOT NULL UNIQUE,
  plan                   TEXT,
  billing                TEXT,
  access_until           INTEGER,
  group_id               TEXT REFERENCES server_groups(id),
  paddle_subscription_id TEXT UNIQUE,
  paddle_customer_id     TEXT,
  paddle_event_at        INTEGER,
  created_day            TEXT NOT NULL,
  access_since           INTEGER
);
CREATE TABLE IF NOT EXISTS devices (
  id           TEXT PRIMARY KEY,
  account_id   TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  token_hash   TEXT NOT NULL UNIQUE,
  name         TEXT NOT NULL,
  platform     TEXT NOT NULL,
  uuid         TEXT NOT NULL UNIQUE,
  hy2_password TEXT NOT NULL UNIQUE,
  created_day  TEXT NOT NULL,
  linked       INTEGER NOT NULL DEFAULT 0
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
  alerted     INTEGER NOT NULL DEFAULT 0,
  retire_at   INTEGER,
  provider    TEXT,
  provider_id TEXT,
  region      TEXT,
  size        TEXT,
  blocked_at  INTEGER,
  born_at     INTEGER,
  cdn_port    INTEGER,
  cdn_path    TEXT,
  cdn_host    TEXT,
  cdn_ip      TEXT,
  cdn_record  TEXT
);
CREATE INDEX IF NOT EXISTS servers_group ON servers(group_id);
CREATE TABLE IF NOT EXISTS enrollments (
  token_hash  TEXT PRIMARY KEY,
  server_id   TEXT NOT NULL,
  group_id    TEXT NOT NULL,
  group_label TEXT NOT NULL,
  premium     INTEGER NOT NULL DEFAULT 0,
  expires_at  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS rotations (
  id              TEXT PRIMARY KEY,
  old_server      TEXT NOT NULL,
  new_server      TEXT NOT NULL,
  group_id        TEXT NOT NULL,
  reason          TEXT NOT NULL,
  state           TEXT NOT NULL,
  provider        TEXT NOT NULL,
  new_provider_id TEXT,
  attempts        INTEGER NOT NULL DEFAULT 0,
  started_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  note            TEXT
);
CREATE TABLE IF NOT EXISTS blocked_ranges (
  prefix     TEXT PRIMARY KEY,
  blocked_at INTEGER NOT NULL
);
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
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS link_codes (
  code_hash  TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS promise_credits (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  month      TEXT NOT NULL,
  down_days  INTEGER NOT NULL,
  PRIMARY KEY (account_id, month)
);
CREATE TABLE IF NOT EXISTS outages (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  day        TEXT NOT NULL,
  minutes    INTEGER NOT NULL,
  PRIMARY KEY (account_id, day)
);
CREATE TABLE IF NOT EXISTS promise_caps (
  account_id    TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  month         TEXT NOT NULL,
  max_down_days INTEGER NOT NULL,
  PRIMARY KEY (account_id, month)
);
CREATE TABLE IF NOT EXISTS pass_purchases (
  transaction_id TEXT PRIMARY KEY,
  account_id     TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  days           INTEGER NOT NULL,
  bought_at      INTEGER NOT NULL,
  refunded       INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS admin_log (
  at     INTEGER NOT NULL,
  method TEXT NOT NULL,
  path   TEXT NOT NULL,
  status INTEGER NOT NULL,
  source TEXT NOT NULL,
  token  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS admin_log_at ON admin_log(at);
`;

export interface Account {
  id: string;
  plan: PlanId | null;
  /** How it's paid: a subscription per month or per year, or a trip pass (one-off) */
  billing: Billing | "pass" | null;
  /** Unix seconds; the account has access while now is before this */
  accessUntil: number | null;
  groupId: string | null;
  paddleSubscriptionId: string | null;
  paddleCustomerId: string | null;
  paddleEventAt: number | null;
  createdDay: string;
  /** Unix seconds: when the access it has now began (the first payment after it had none) */
  accessSince: number | null;
}

export interface Device {
  id: string;
  accountId: string;
  name: string;
  platform: string;
  uuid: string;
  hy2Password: string;
  createdDay: string;
  /**
   * Added with a code from another device (family, a friend) rather than with the account
   * number: it can use the plan, but not take the account over (new number, billing, other devices).
   */
  linked: boolean;
}

/** One thing done through /internal */
export interface AdminLogEntry {
  at: number;
  method: string;
  path: string;
  status: number;
  source: string;
  /** Which token: "admin" or "read" */
  token: string;
}

/** What a server tells the API about itself (`umbra fleet info`), plus where it goes */
export interface ServerInfo {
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
  /** The CDN relay (`umbra cdn on`): its port and XHTTP path, when the server has one */
  cdnPort?: number | null;
  cdnPath?: string | null;
}

/** Where a server runs, so it can be replaced by a new one (with a new address) automatically */
export interface Placement {
  provider: string;
  providerId: string;
  region: string;
  size: string;
}

export interface Server extends ServerInfo {
  /** Set while draining: no longer handed out, its customers stay connected until then */
  retireAt: number | null;
  placement: Placement | null;
  /** When apps' reports said it can't be reached (likely blocked) */
  blockedAt: number | null;
  bornAt: number | null;
  joined: boolean;
  lastSeen: number | null;
  alerted: boolean;
  /** The relay's CDN name (made by the API), the address its DNS record points at, the record's id */
  cdn: { host: string; ip: string; record: string } | null;
}

export type RotationState = "creating" | "waiting" | "draining" | "done" | "failed";

export interface Rotation {
  id: string;
  oldServer: string;
  newServer: string;
  groupId: string;
  reason: "scheduled" | "blocked" | "manual";
  state: RotationState;
  provider: string;
  newProviderId: string | null;
  attempts: number;
  startedAt: number;
  updatedAt: number;
  note: string | null;
}

type Row = Record<string, unknown>;
const str = (v: unknown): string => String(v);
const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

const toAccount = (r: Row): Account => ({
  id: str(r.id),
  plan: strOrNull(r.plan) as PlanId | null,
  billing: strOrNull(r.billing) as Account["billing"],
  accessUntil: numOrNull(r.access_until),
  groupId: strOrNull(r.group_id),
  paddleSubscriptionId: strOrNull(r.paddle_subscription_id),
  paddleCustomerId: strOrNull(r.paddle_customer_id),
  paddleEventAt: numOrNull(r.paddle_event_at),
  createdDay: str(r.created_day),
  accessSince: numOrNull(r.access_since),
});

const toDevice = (r: Row): Device => ({
  id: str(r.id),
  accountId: str(r.account_id),
  name: str(r.name),
  platform: str(r.platform),
  uuid: str(r.uuid),
  hy2Password: str(r.hy2_password),
  createdDay: str(r.created_day),
  linked: Number(r.linked ?? 0) === 1,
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
  retireAt: numOrNull(r.retire_at),
  placement:
    r.provider && r.provider_id && r.region && r.size
      ? { provider: str(r.provider), providerId: str(r.provider_id), region: str(r.region), size: str(r.size) }
      : null,
  blockedAt: numOrNull(r.blocked_at),
  bornAt: numOrNull(r.born_at),
  joined: r.agent_token_hash !== null && r.agent_token_hash !== undefined,
  lastSeen: numOrNull(r.last_seen),
  alerted: Number(r.alerted) === 1,
  cdnPort: numOrNull(r.cdn_port),
  cdnPath: strOrNull(r.cdn_path),
  cdn: r.cdn_host && r.cdn_ip && r.cdn_record ? { host: str(r.cdn_host), ip: str(r.cdn_ip), record: str(r.cdn_record) } : null,
});

const toRotation = (r: Row): Rotation => ({
  id: str(r.id),
  oldServer: str(r.old_server),
  newServer: str(r.new_server),
  groupId: str(r.group_id),
  reason: str(r.reason) as Rotation["reason"],
  state: str(r.state) as RotationState,
  provider: str(r.provider),
  newProviderId: strOrNull(r.new_provider_id),
  attempts: Number(r.attempts),
  startedAt: Number(r.started_at),
  updatedAt: Number(r.updated_at),
  note: strOrNull(r.note),
});

/** The /24 an IPv4 address is in ("203.0.113"), or null for anything else */
export function ipv4Range(host: string): string | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m || m.slice(1).some((p) => Number(p) > 255)) return null;
  return `${Number(m[1])}.${Number(m[2])}.${Number(m[3])}`;
}

export class Store {
  readonly db: DatabaseSync;
  /** Goes up whenever what the server lists hand out changes (so the backup list is rebuilt) */
  private fleetChanges = 0;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    this.db.exec(SCHEMA);
    this.migrate();
  }

  /** Columns added after a table first shipped: add them to a database made by an older version */
  private migrate(): void {
    const added: Record<string, [string, string][]> = {
      accounts: [
        ["billing", "TEXT"],
        ["access_since", "INTEGER"],
      ],
      devices: [["linked", "INTEGER NOT NULL DEFAULT 0"]],
      server_groups: [["backup_key", "TEXT"]],
      servers: [
        ["agent_token_hash", "TEXT"],
        ["last_seen", "INTEGER"],
        ["alerted", "INTEGER NOT NULL DEFAULT 0"],
        ["retire_at", "INTEGER"],
        ["provider", "TEXT"],
        ["provider_id", "TEXT"],
        ["region", "TEXT"],
        ["size", "TEXT"],
        ["blocked_at", "INTEGER"],
        ["born_at", "INTEGER"],
        ["cdn_port", "INTEGER"],
        ["cdn_path", "TEXT"],
        ["cdn_host", "TEXT"],
        ["cdn_ip", "TEXT"],
        ["cdn_record", "TEXT"],
      ],
    };
    for (const [table, columns] of Object.entries(added)) {
      const have = new Set((this.db.prepare(`PRAGMA table_info(${table})`).all() as Row[]).map((r) => String(r.name)));
      for (const [name, type] of columns) if (!have.has(name)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
    }
    // Servers from before born_at count from now (for scheduled rotation)
    this.db.exec("UPDATE servers SET born_at = CAST(strftime('%s', 'now') AS INTEGER) WHERE born_at IS NULL");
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

  /**
   * Applies a Paddle subscription change, unless a newer one was already applied. Access that
   * starts now (there was none, or it had run out) is remembered as starting at the event.
   */
  applySubscription(
    accountId: string,
    s: { plan: PlanId | null; billing?: Billing | null; accessUntil: number; subscriptionId: string; customerId: string | null; eventAt: number },
  ): boolean {
    return (
      this.run(
        `UPDATE accounts SET plan = COALESCE(?, plan), billing = COALESCE(?, billing),
           access_since = CASE WHEN access_since IS NULL OR access_until IS NULL OR access_until <= ? THEN ? ELSE access_since END,
           access_until = ?, paddle_subscription_id = ?,
           paddle_customer_id = COALESCE(?, paddle_customer_id), paddle_event_at = ?
         WHERE id = ? AND (paddle_event_at IS NULL OR paddle_event_at <= ?)`,
        s.plan,
        s.billing ?? null,
        s.eventAt,
        s.eventAt,
        s.accessUntil,
        s.subscriptionId,
        s.customerId,
        s.eventAt,
        accountId,
        s.eventAt,
      ) > 0
    );
  }

  /**
   * A trip pass bought: access for that many more days (after the current pass, if one is still
   * running). Not over a running subscription: "subscribed" (the owners refund the pass). The
   * transaction is remembered, so a refund or chargeback can take exactly these days back.
   */
  applyPass(
    accountId: string,
    p: { days: number; customerId: string | null; eventAt: number; nowSec: number; transactionId?: string },
  ): "applied" | "subscribed" | "no_account" {
    const a = this.accountById(accountId);
    if (!a) return "no_account";
    const running = a.accessUntil !== null && a.accessUntil > p.nowSec;
    if (running && a.billing !== "pass") return "subscribed";
    const from = running ? a.accessUntil! : p.nowSec;
    this.run(
      `UPDATE accounts SET plan = 'trip', billing = 'pass', access_until = ?, paddle_subscription_id = NULL,
         access_since = ?, paddle_customer_id = COALESCE(?, paddle_customer_id), paddle_event_at = MAX(COALESCE(paddle_event_at, 0), ?)
       WHERE id = ?`,
      from + p.days * 86400,
      running ? (a.accessSince ?? p.nowSec) : p.nowSec,
      p.customerId,
      p.eventAt,
      accountId,
    );
    if (p.transactionId) {
      this.run(
        "INSERT INTO pass_purchases (transaction_id, account_id, days, bought_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING",
        p.transactionId,
        accountId,
        p.days,
        p.nowSec,
      );
    }
    return "applied";
  }

  /**
   * A trip pass's money went back (refund or chargeback): its days come off again, once. Returns
   * the account, or null if the transaction wasn't a pass we know (or was taken back already).
   */
  refundPass(transactionId: string, nowSec: number): { accountId: string; days: number } | null {
    const r = this.get("SELECT account_id, days FROM pass_purchases WHERE transaction_id = ? AND refunded = 0", transactionId);
    if (!r) return null;
    this.run("UPDATE pass_purchases SET refunded = 1 WHERE transaction_id = ?", transactionId);
    // Never further back than now: what was used is used
    this.run(
      "UPDATE accounts SET access_until = MAX(?, access_until - ?) WHERE id = ? AND billing = 'pass' AND access_until IS NOT NULL",
      nowSec,
      Number(r.days) * 86400,
      str(r.account_id),
    );
    return { accountId: str(r.account_id), days: Number(r.days) };
  }

  /** Ends access now (a subscription's payment was refunded or charged back) */
  endAccess(accountId: string, nowSec: number, eventAt: number): void {
    this.run(
      "UPDATE accounts SET access_until = MIN(access_until, ?), paddle_event_at = MAX(COALESCE(paddle_event_at, 0), ?) WHERE id = ? AND access_until IS NOT NULL",
      nowSec,
      eventAt,
      accountId,
    );
  }

  /* devices ----------------------------------------------------------- */

  devicesOf(accountId: string): Device[] {
    return this.all("SELECT * FROM devices WHERE account_id = ? ORDER BY created_day, rowid", accountId).map(toDevice);
  }

  createDevice(d: Device, tokenHash: string): void {
    this.run(
      `INSERT INTO devices (id, account_id, token_hash, name, platform, uuid, hy2_password, created_day, linked)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      d.id,
      d.accountId,
      tokenHash,
      d.name,
      d.platform,
      d.uuid,
      d.hy2Password,
      d.createdDay,
      d.linked ? 1 : 0,
    );
  }

  deviceByTokenHash(hash: string): Device | null {
    const r = this.get("SELECT * FROM devices WHERE token_hash = ?", hash);
    return r ? toDevice(r) : null;
  }

  deleteDevice(deviceId: string, accountId: string): boolean {
    return this.run("DELETE FROM devices WHERE id = ? AND account_id = ?", deviceId, accountId) > 0;
  }

  deviceById(deviceId: string, accountId: string): Device | null {
    const r = this.get("SELECT * FROM devices WHERE id = ? AND account_id = ?", deviceId, accountId);
    return r ? toDevice(r) : null;
  }

  renameDevice(deviceId: string, accountId: string, name: string): boolean {
    return this.run("UPDATE devices SET name = ? WHERE id = ? AND account_id = ?", name, deviceId, accountId) > 0;
  }

  /* adding a device with a code ----------------------------------------- */

  /** A new code for the account; its earlier ones stop working */
  createLinkCode(codeHash: string, accountId: string, expiresAt: number): void {
    this.tx(() => {
      this.run("DELETE FROM link_codes WHERE account_id = ?", accountId);
      this.run("INSERT INTO link_codes (code_hash, account_id, expires_at) VALUES (?, ?, ?)", codeHash, accountId, expiresAt);
    });
  }

  /** The account a code belongs to, while it's valid */
  linkCodeAccount(codeHash: string, nowSec: number): string | null {
    const r = this.get("SELECT account_id FROM link_codes WHERE code_hash = ? AND expires_at > ?", codeHash, nowSec);
    return r ? str(r.account_id) : null;
  }

  deleteLinkCode(codeHash: string): void {
    this.run("DELETE FROM link_codes WHERE code_hash = ?", codeHash);
  }

  /* servers ----------------------------------------------------------- */

  /** A number that changes whenever the servers handed out (or the sign-up servers) change */
  fleetVersion(): number {
    return this.fleetChanges;
  }

  upsertServer(s: ServerInfo, groupLabel: string, nowSec: number): void {
    this.fleetChanges++;
    this.run("INSERT INTO server_groups (id, label) VALUES (?, ?) ON CONFLICT(id) DO NOTHING", s.groupId, groupLabel);
    this.run(
      `INSERT INTO servers (id, group_id, name, host, port, reality_sni, reality_pbk, reality_sid, xhttp_path,
         hy2_obfs, hy2_pin, hop_ports, premium, active, born_at, cdn_port, cdn_path)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET group_id = excluded.group_id, name = excluded.name, host = excluded.host,
         port = excluded.port, reality_sni = excluded.reality_sni, reality_pbk = excluded.reality_pbk,
         reality_sid = excluded.reality_sid, xhttp_path = excluded.xhttp_path, hy2_obfs = excluded.hy2_obfs,
         hy2_pin = excluded.hy2_pin, hop_ports = excluded.hop_ports, premium = excluded.premium, active = excluded.active,
         cdn_port = excluded.cdn_port, cdn_path = excluded.cdn_path`,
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
      nowSec,
      s.cdnPort ?? null,
      s.cdnPath ?? null,
    );
  }

  /** The relay's CDN name and DNS record, once made (null when it's gone) */
  setCdn(serverId: string, cdn: { host: string; ip: string; record: string } | null): void {
    this.run("UPDATE servers SET cdn_host = ?, cdn_ip = ?, cdn_record = ? WHERE id = ?", cdn?.host ?? null, cdn?.ip ?? null, cdn?.record ?? null, serverId);
    this.fleetChanges++;
  }

  serverById(id: string): Server | null {
    const r = this.get("SELECT * FROM servers WHERE id = ?", id);
    return r ? toServer(r) : null;
  }

  /** Every server, for the admin, the monitor and rotation */
  allServers(): Server[] {
    return this.all("SELECT * FROM servers ORDER BY group_id, id").map(toServer);
  }

  setPlacement(serverId: string, p: Placement | null): boolean {
    return (
      this.run(
        "UPDATE servers SET provider = ?, provider_id = ?, region = ?, size = ? WHERE id = ?",
        p?.provider ?? null,
        p?.providerId ?? null,
        p?.region ?? null,
        p?.size ?? null,
        serverId,
      ) > 0
    );
  }

  /** A server's own new address (it changed IP in place) */
  setHost(serverId: string, host: string): void {
    this.run("UPDATE servers SET host = ? WHERE id = ?", host, serverId);
    this.fleetChanges++;
  }

  /**
   * Starts draining: the server leaves the lists now, and keeps its customers until `retireAt`
   * (so apps that are connected move over to the group's other servers at their next refresh).
   * An earlier `retireAt` than one already set wins.
   */
  drainServer(serverId: string, retireAt: number): boolean {
    this.fleetChanges++;
    return (
      this.run(
        "UPDATE servers SET retire_at = MIN(COALESCE(retire_at, ?), ?) WHERE id = ? AND active = 1",
        retireAt,
        retireAt,
        serverId,
      ) > 0
    );
  }

  /** Retires drained servers whose time has come; returns how many */
  retireDrained(nowSec: number): number {
    const n = this.run("UPDATE servers SET active = 0 WHERE active = 1 AND retire_at IS NOT NULL AND retire_at <= ?", nowSec);
    if (n > 0) this.fleetChanges++;
    return n;
  }

  /** Marks a server as (likely) blocked and remembers its /24; true the first time */
  /** Servers marked blocked since then (and not cleared), how many groups they're in, the latest mark */
  blockedSince(sinceSec: number): { servers: number; groups: number; latest: number | null } {
    const r = this.get(
      "SELECT COUNT(*) AS n, COUNT(DISTINCT group_id) AS g, MAX(blocked_at) AS latest FROM servers WHERE blocked_at IS NOT NULL AND blocked_at >= ?",
      sinceSec,
    )!;
    return { servers: Number(r.n), groups: Number(r.g), latest: r.latest === null ? null : Number(r.latest) };
  }

  /** Servers handed out right now (not draining) */
  fleetSize(): number {
    return Number(this.get("SELECT COUNT(*) AS n FROM servers WHERE active = 1 AND retire_at IS NULL")!.n);
  }

  /* the promise: minutes Umbra didn't work, per account and day ----------- */

  /** Keeps the most any device reported for that day (each device reports its own running total) */
  recordOutage(accountId: string, day: string, minutes: number): void {
    this.run(
      `INSERT INTO outages (account_id, day, minutes) VALUES (?, ?, ?)
       ON CONFLICT(account_id, day) DO UPDATE SET minutes = MAX(minutes, excluded.minutes)`,
      accountId,
      day,
      minutes,
    );
  }

  /** Minutes in a month ("2026-11") */
  outageMinutes(accountId: string, month: string): number {
    return Number(this.get("SELECT COALESCE(SUM(minutes), 0) AS m FROM outages WHERE account_id = ? AND day LIKE ?", accountId, `${month}-%`)!.m);
  }

  /** Accounts with at least `minMinutes` in a month, most first */
  outagesOver(month: string, minMinutes: number): { account: Account; minutes: number; days: number }[] {
    return this.all(
      `SELECT account_id, SUM(minutes) AS m, COUNT(*) AS d FROM outages WHERE day LIKE ?
       GROUP BY account_id HAVING SUM(minutes) >= ? ORDER BY m DESC`,
      `${month}-%`,
      minMinutes,
    ).flatMap((r) => {
      const account = this.accountById(str(r.account_id));
      return account ? [{ account, minutes: Number(r.m), days: Number(r.d) }] : [];
    });
  }

  /** The owners' OK for this many down days in that month (over the automatic cap); null = none given */
  promiseCap(accountId: string, month: string): number | null {
    const r = this.get("SELECT max_down_days FROM promise_caps WHERE account_id = ? AND month = ?", accountId, month);
    return r ? Number(r.max_down_days) : null;
  }

  setPromiseCap(accountId: string, month: string, maxDownDays: number | null): void {
    if (maxDownDays === null) {
      this.run("DELETE FROM promise_caps WHERE account_id = ? AND month = ?", accountId, month);
      return;
    }
    this.run(
      `INSERT INTO promise_caps (account_id, month, max_down_days) VALUES (?, ?, ?)
       ON CONFLICT(account_id, month) DO UPDATE SET max_down_days = excluded.max_down_days`,
      accountId,
      month,
      maxDownDays,
    );
  }

  /** Down days of that month already made up for with free days */
  creditedDownDays(accountId: string, month: string): number {
    const r = this.get("SELECT down_days FROM promise_credits WHERE account_id = ? AND month = ?", accountId, month);
    return r ? Number(r.down_days) : 0;
  }

  setCreditedDownDays(accountId: string, month: string, downDays: number): void {
    this.run(
      `INSERT INTO promise_credits (account_id, month, down_days) VALUES (?, ?, ?)
       ON CONFLICT(account_id, month) DO UPDATE SET down_days = excluded.down_days`,
      accountId,
      month,
      downDays,
    );
  }

  /** Accounts with full down days in these months that haven't been made up for yet */
  uncreditedDownDays(months: string[], dayMinutes: number): { accountId: string; month: string; downDays: number; credited: number }[] {
    return months.flatMap((m) =>
      this.all(
        `SELECT o.account_id, SUM(o.minutes) / ? AS d, COALESCE(MAX(c.down_days), 0) AS credited
         FROM outages o LEFT JOIN promise_credits c ON c.account_id = o.account_id AND c.month = ?
         WHERE o.day LIKE ? GROUP BY o.account_id HAVING SUM(o.minutes) / ? > COALESCE(MAX(c.down_days), 0)`,
        dayMinutes,
        m,
        `${m}-%`,
        dayMinutes,
      ).map((r) => ({ accountId: str(r.account_id), month: m, downDays: Math.floor(Number(r.d)), credited: Number(r.credited) })),
    );
  }

  /** More time on the account (a trip pass's free days; a subscription's until Paddle confirms) */
  extendAccess(accountId: string, seconds: number): void {
    this.run("UPDATE accounts SET access_until = access_until + ? WHERE id = ? AND access_until IS NOT NULL", seconds, accountId);
  }

  /* admin log ------------------------------------------------------------ */

  logAdmin(e: AdminLogEntry): void {
    this.run("INSERT INTO admin_log (at, method, path, status, source, token) VALUES (?, ?, ?, ?, ?, ?)", e.at, e.method, e.path.slice(0, 200), e.status, e.source.slice(0, 64), e.token);
  }

  adminLog(limit: number): AdminLogEntry[] {
    return this.all("SELECT * FROM admin_log ORDER BY at DESC, rowid DESC LIMIT ?", limit).map((r) => ({
      at: Number(r.at),
      method: str(r.method),
      path: str(r.path),
      status: Number(r.status),
      source: str(r.source),
      token: str(r.token),
    }));
  }

  /* settings ------------------------------------------------------------ */

  setting(key: string): string | null {
    const r = this.get("SELECT value FROM settings WHERE key = ?", key);
    return r ? str(r.value) : null;
  }

  /** Also counts as a fleet change: the backup list carries settings (crackdown mode) */
  setSetting(key: string, value: string | null): void {
    if (value === null) this.run("DELETE FROM settings WHERE key = ?", key);
    else this.run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, value);
    this.fleetChanges++;
  }

  markBlocked(serverId: string, nowSec: number): boolean {
    const s = this.serverById(serverId);
    if (!s || s.blockedAt !== null) return false;
    this.run("UPDATE servers SET blocked_at = ? WHERE id = ?", nowSec, serverId);
    this.fleetChanges++; // may start crackdown mode, which the backup list carries
    const range = ipv4Range(s.host);
    if (range) {
      this.run(
        "INSERT INTO blocked_ranges (prefix, blocked_at) VALUES (?, ?) ON CONFLICT(prefix) DO UPDATE SET blocked_at = excluded.blocked_at",
        range,
        nowSec,
      );
    }
    return true;
  }

  clearBlocked(serverId: string): boolean {
    this.fleetChanges++;
    return this.run("UPDATE servers SET blocked_at = NULL WHERE id = ?", serverId) > 0;
  }

  /** True if a server of ours was blocked in this address's /24 since `sinceSec` */
  inBlockedRange(host: string, sinceSec: number): boolean {
    const range = ipv4Range(host);
    return !!range && !!this.get("SELECT 1 FROM blocked_ranges WHERE prefix = ? AND blocked_at >= ?", range, sinceSec);
  }

  /** Paying accounts in a group (to judge how many "can't reach it" reports mean blocked) */
  payingAccountsInGroup(groupId: string, nowSec: number): number {
    const r = this.get("SELECT COUNT(*) AS n FROM accounts WHERE group_id = ? AND access_until > ?", groupId, nowSec);
    return r ? Number(r.n) : 0;
  }

  /* enrollments --------------------------------------------------------- */

  createEnrollment(e: { tokenHash: string; serverId: string; groupId: string; groupLabel: string; premium: boolean; expiresAt: number }): void {
    this.run(
      "INSERT INTO enrollments (token_hash, server_id, group_id, group_label, premium, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
      e.tokenHash,
      e.serverId,
      e.groupId,
      e.groupLabel,
      e.premium ? 1 : 0,
      e.expiresAt,
    );
  }

  /** Uses up an enrollment token: what it was made for, or null if unknown or expired */
  takeEnrollment(tokenHash: string, nowSec: number): { serverId: string; groupId: string; groupLabel: string; premium: boolean } | null {
    const r = this.get("SELECT * FROM enrollments WHERE token_hash = ?", tokenHash);
    if (!r) return null;
    this.run("DELETE FROM enrollments WHERE token_hash = ?", tokenHash);
    if (Number(r.expires_at) <= nowSec) return null;
    return { serverId: str(r.server_id), groupId: str(r.group_id), groupLabel: str(r.group_label), premium: Number(r.premium) === 1 };
  }

  hasEnrollment(serverId: string): boolean {
    return !!this.get("SELECT 1 FROM enrollments WHERE server_id = ?", serverId);
  }

  deleteEnrollments(serverId: string): void {
    this.run("DELETE FROM enrollments WHERE server_id = ?", serverId);
  }

  /* rotations ------------------------------------------------------------ */

  createRotation(r: Rotation): void {
    this.run(
      `INSERT INTO rotations (id, old_server, new_server, group_id, reason, state, provider, new_provider_id, attempts,
         started_at, updated_at, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      r.id,
      r.oldServer,
      r.newServer,
      r.groupId,
      r.reason,
      r.state,
      r.provider,
      r.newProviderId,
      r.attempts,
      r.startedAt,
      r.updatedAt,
      r.note,
    );
  }

  updateRotation(r: Rotation): void {
    this.run(
      `UPDATE rotations SET new_server = ?, state = ?, new_provider_id = ?, attempts = ?, updated_at = ?, note = ? WHERE id = ?`,
      r.newServer,
      r.state,
      r.newProviderId,
      r.attempts,
      r.updatedAt,
      r.note,
      r.id,
    );
  }

  openRotations(): Rotation[] {
    return this.all("SELECT * FROM rotations WHERE state IN ('creating', 'waiting', 'draining') ORDER BY started_at, id").map(toRotation);
  }

  recentRotations(limit: number): Rotation[] {
    return this.all("SELECT * FROM rotations ORDER BY started_at DESC, id DESC LIMIT ?", limit).map(toRotation);
  }

  /** True if replacing this server failed since then (rotation waits before trying again) */
  rotationFailedSince(serverId: string, sinceSec: number): boolean {
    return !!this.get("SELECT 1 FROM rotations WHERE old_server = ? AND state = 'failed' AND updated_at >= ?", serverId, sinceSec);
  }

  /** Rotations of a group started since then, for the cap on how often a group is rotated */
  groupRotationsSince(groupId: string, sinceSec: number, reason?: Rotation["reason"]): number {
    const r = reason
      ? this.get("SELECT COUNT(*) AS n FROM rotations WHERE group_id = ? AND started_at >= ? AND reason = ?", groupId, sinceSec, reason)
      : this.get("SELECT COUNT(*) AS n FROM rotations WHERE group_id = ? AND started_at >= ?", groupId, sinceSec);
    return r ? Number(r.n) : 0;
  }

  serverByAgentToken(hash: string): Server | null {
    const r = this.get("SELECT * FROM servers WHERE agent_token_hash = ?", hash);
    return r ? toServer(r) : null;
  }

  /** Notes that a server's agent checked in (only servers are tracked, never customers) */
  touchServer(serverId: string, nowSec: number): void {
    this.run("UPDATE servers SET last_seen = ? WHERE id = ?", nowSec, serverId);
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
    this.fleetChanges++;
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
    this.fleetChanges++;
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
    this.fleetChanges++;
    return this.run("UPDATE servers SET active = 0 WHERE id = ?", id) > 0;
  }

  activeServers(groupId: string, includePremium: boolean): Server[] {
    return this.all(
      "SELECT * FROM servers WHERE group_id = ? AND active = 1 AND retire_at IS NULL AND (premium = 0 OR ?) ORDER BY name, id",
      groupId,
      includePremium ? 1 : 0,
    ).map(toServer);
  }

  /**
   * The key a group's part of the backup server lists is encrypted with (32 random bytes,
   * base64): made on first use, handed only to that group's accounts.
   */
  groupBackupKey(groupId: string): string | null {
    const r = this.get("SELECT backup_key FROM server_groups WHERE id = ?", groupId);
    if (!r) return null;
    if (r.backup_key) return str(r.backup_key);
    const key = randomBytes(32).toString("base64");
    this.run("UPDATE server_groups SET backup_key = ? WHERE id = ? AND backup_key IS NULL", key, groupId);
    this.fleetChanges++;
    return str(this.get("SELECT backup_key FROM server_groups WHERE id = ?", groupId)!.backup_key);
  }

  /** Every group with servers that are handed out now (not draining), for the backup lists */
  listedGroups(): { id: string; servers: Server[] }[] {
    const servers = this.all("SELECT * FROM servers WHERE active = 1 AND retire_at IS NULL ORDER BY group_id, name, id").map(toServer);
    const groups = new Map<string, Server[]>();
    for (const s of servers) groups.set(s.groupId, [...(groups.get(s.groupId) ?? []), s]);
    return [...groups].map(([id, list]) => ({ id, servers: list }));
  }

  /**
   * The group for a new paying account, among those with servers to hand out.
   *
   * With `fill` 0: the one with the fewest accounts, which spreads customers (and load) evenly,
   * and spreads a censor's sign-ups just as evenly: one account per group shows it the fleet.
   *
   * With `fill` N: the fullest group that has fewer than N paying accounts, so groups fill up one
   * after another. New sign-ups, where a censor's accounts are, land together in one group, and
   * seeing k groups takes about k × N paid accounts instead of k. Once every group has N, back
   * to the fewest accounts.
   */
  groupForNewAccount(nowSec: number, fill = 0): string | null {
    const groups = this.all(
      `SELECT g.id,
         (SELECT COUNT(*) FROM accounts a WHERE a.group_id = g.id) AS n,
         (SELECT COUNT(*) FROM accounts a WHERE a.group_id = g.id AND a.access_until > ?) AS paying
       FROM server_groups g
       WHERE EXISTS (SELECT 1 FROM servers s WHERE s.group_id = g.id AND s.active = 1 AND s.retire_at IS NULL AND s.premium = 0)
       ORDER BY g.id`,
      nowSec,
    ).map((r) => ({ id: str(r.id), n: Number(r.n), paying: Number(r.paying) }));
    if (!groups.length) return null;
    const filling = fill > 0 ? groups.filter((g) => g.paying < fill).sort((a, b) => b.paying - a.paying)[0] : undefined;
    return (filling ?? [...groups].sort((a, b) => a.n - b.n)[0]!).id;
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
  prune(o: { eventsBefore: string; exposuresBefore: string; usageBefore: string; nowSec: number }): {
    events: number;
    exposures: number;
    usage: number;
    fleet: number;
  } {
    // Outage days go with the data use of their month; link codes once they've run out
    this.run("DELETE FROM outages WHERE day < ?", `${o.usageBefore}-01`);
    this.run("DELETE FROM promise_credits WHERE month < ?", o.usageBefore);
    this.run("DELETE FROM promise_caps WHERE month < ?", o.usageBefore);
    // A chargeback can come months after the purchase: passes are kept half a year, the admin log too
    this.run("DELETE FROM pass_purchases WHERE bought_at < ?", o.nowSec - 180 * 86400);
    this.run("DELETE FROM admin_log WHERE at < ?", o.nowSec - 180 * 86400);
    this.run("DELETE FROM link_codes WHERE expires_at <= ?", o.nowSec);
    const day = 86400;
    return {
      events: this.run("DELETE FROM paddle_events WHERE received_day < ?", o.eventsBefore),
      exposures: this.run("DELETE FROM exposures WHERE first_month < ?", o.exposuresBefore),
      usage: this.run("DELETE FROM usage WHERE month < ?", o.usageBefore),
      // Server-side history only: expired enrollments, finished rotations after 90 days,
      // blocked /24s after 60 (a range can be clean again by then)
      fleet:
        this.run("DELETE FROM enrollments WHERE expires_at <= ?", o.nowSec) +
        this.run("DELETE FROM rotations WHERE state IN ('done', 'failed') AND updated_at < ?", o.nowSec - 90 * day) +
        this.run("DELETE FROM blocked_ranges WHERE blocked_at < ?", o.nowSec - 60 * day),
    };
  }
}
