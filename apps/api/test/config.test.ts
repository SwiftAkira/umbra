import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config.ts";

const base = {
  UMBRA_PEPPER: "p".repeat(40),
  UMBRA_ADMIN_TOKEN: "a".repeat(40),
  PADDLE_WEBHOOK_SECRET: "s".repeat(20),
};

describe("config", () => {
  it("needs long secrets", () => {
    expect(() => loadConfig({ ...base, UMBRA_PEPPER: "short" })).toThrow(ConfigError);
    expect(loadConfig(base).discordWebhookUrl).toBeNull();
  });

  it("needs this API's address before it can order servers", () => {
    expect(() => loadConfig({ ...base, VULTR_API_KEY: "k" })).toThrow(/UMBRA_PUBLIC_URL/);
    const c = loadConfig({ ...base, VULTR_API_KEY: "k", UMBRA_PUBLIC_URL: "https://api.example.com/" });
    expect(c).toMatchObject({ publicUrl: "https://api.example.com", rotateHours: 0, rotateOnBlock: true, drainMinutes: 45 });
    expect(() => loadConfig({ ...base, UMBRA_PUBLIC_URL: "http://api.example.com" })).toThrow(ConfigError);
  });

  it("checks the rotation settings", () => {
    expect(loadConfig({ ...base, UMBRA_ROTATE_HOURS: "24", UMBRA_ROTATE_ON_BLOCK: "0", UMBRA_DRAIN_MINUTES: "60" })).toMatchObject({
      rotateHours: 24,
      rotateOnBlock: false,
      drainMinutes: 60,
    });
    expect(() => loadConfig({ ...base, UMBRA_ROTATE_HOURS: "1.5" })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, UMBRA_DRAIN_MINUTES: "-1" })).toThrow(ConfigError);
    const key = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleKey owner@laptop";
    expect(loadConfig({ ...base, UMBRA_SSH_PUBLIC_KEY: key }).sshPublicKey).toBe(key);
    expect(() => loadConfig({ ...base, UMBRA_SSH_PUBLIC_KEY: `${key}\nssh-rsa AAAA evil` })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, UMBRA_SSH_PUBLIC_KEY: "ssh-ed25519 AAAA'; rm -rf /" })).toThrow(ConfigError);
  });

  it("checks the backup list settings", () => {
    const seed = "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60";
    const targets = JSON.stringify([{ url: "https://s3.example.com/b/umbra-list.json", region: "auto", access_key_id: "a", secret_access_key: "b" }]);
    expect(loadConfig(base)).toMatchObject({ listSigningKey: null, listMirrors: [], listTargets: [] });
    expect(() => loadConfig({ ...base, UMBRA_LIST_SIGNING_KEY: "abc" })).toThrow(/64 hex/);
    expect(() => loadConfig({ ...base, UMBRA_LIST_MIRRORS: "http://mirror.example/l.json" })).toThrow(/https/);
    expect(() => loadConfig({ ...base, UMBRA_LIST_TARGETS: targets })).toThrow(/UMBRA_LIST_SIGNING_KEY/);
    const c = loadConfig({ ...base, UMBRA_LIST_SIGNING_KEY: seed, UMBRA_LIST_TARGETS: targets, UMBRA_LIST_MIRRORS: "https://a.example/l.json https://b.example/l.json" });
    expect(c.listTargets).toHaveLength(1);
    expect(c.listMirrors).toEqual(["https://a.example/l.json", "https://b.example/l.json"]);
  });

  it("allows browser origins only when asked (the local demo)", () => {
    expect(loadConfig(base).corsOrigins).toEqual([]);
    expect(loadConfig({ ...base, UMBRA_CORS_ORIGINS: "http://localhost:1420, http://127.0.0.1:1420" }).corsOrigins).toEqual([
      "http://localhost:1420",
      "http://127.0.0.1:1420",
    ]);
    expect(() => loadConfig({ ...base, UMBRA_CORS_ORIGINS: "*" })).toThrow(ConfigError);
  });

  it("only takes a Discord webhook URL for alerts", () => {
    const url = "https://discord.com/api/webhooks/123456789/abc_DEF-ghi";
    expect(loadConfig({ ...base, DISCORD_WEBHOOK_URL: url }).discordWebhookUrl).toBe(url);
    for (const bad of ["http://discord.com/api/webhooks/1/a", "https://example.com/api/webhooks/1/a", "https://discord.com/api/webhooks/1/a?x=1"]) {
      expect(() => loadConfig({ ...base, DISCORD_WEBHOOK_URL: bad })).toThrow(ConfigError);
    }
  });
});
