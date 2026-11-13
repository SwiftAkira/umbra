import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { Store } from "../src/store.ts";

let dir = "";
afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));

describe("an older database", () => {
  it("gets the columns added since, and keeps its servers", () => {
    dir = mkdtempSync(join(tmpdir(), "umbra-migrate-"));
    const path = join(dir, "old.db");
    // The servers table as it first shipped: no agent tokens, no check-ins
    const old = new DatabaseSync(path);
    old.exec(`
      CREATE TABLE server_groups (id TEXT PRIMARY KEY, label TEXT NOT NULL);
      CREATE TABLE accounts (id TEXT PRIMARY KEY, number_hash TEXT NOT NULL UNIQUE, plan TEXT, access_until INTEGER,
        group_id TEXT REFERENCES server_groups(id), paddle_subscription_id TEXT UNIQUE, paddle_customer_id TEXT,
        paddle_event_at INTEGER, created_day TEXT NOT NULL);
      INSERT INTO accounts (id, number_hash, plan, access_until, created_day) VALUES ('acc_1', 'h', 'umbra', 9999999999, '2026-11-01');
      CREATE TABLE servers (id TEXT PRIMARY KEY, group_id TEXT NOT NULL REFERENCES server_groups(id),
        name TEXT NOT NULL, host TEXT NOT NULL, port INTEGER NOT NULL, reality_sni TEXT NOT NULL,
        reality_pbk TEXT NOT NULL, reality_sid TEXT NOT NULL, xhttp_path TEXT NOT NULL, hy2_obfs TEXT NOT NULL,
        hy2_pin TEXT NOT NULL, hop_ports TEXT, premium INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1);
      INSERT INTO server_groups VALUES ('g1', 'g1');
      INSERT INTO servers (id, group_id, name, host, port, reality_sni, reality_pbk, reality_sid, xhttp_path, hy2_obfs, hy2_pin)
        VALUES ('s1', 'g1', 'Tokyo s1', '203.0.113.5', 443, 'www.example.com', 'pbk', 'ab', '/x', 'obfs', 'pin');
    `);
    old.close();

    const store = new Store(path);
    store.touchServer("s1", 1000);
    store.setAgentToken("s1", "hash-1");
    expect(store.allServers()).toEqual([expect.objectContaining({ id: "s1", lastSeen: 1000, joined: true, alerted: false })]);
    expect(() => store.setAgentToken("s1", "hash-1")).not.toThrow();
    expect(store.accountById("acc_1")).toMatchObject({ plan: "umbra", billing: null });
    store.applySubscription("acc_1", { plan: "umbra", billing: "year", accessUntil: 9999999999, subscriptionId: "sub_1", customerId: "ctm_1", eventAt: 1 });
    expect(store.accountById("acc_1")).toMatchObject({ billing: "year", paddleCustomerId: "ctm_1" });
    store.close();
    const again = new Store(path); // opening it again changes nothing
    expect(again.allServers()[0]).toMatchObject({ id: "s1", lastSeen: 1000 });
    again.close();
  });
});
