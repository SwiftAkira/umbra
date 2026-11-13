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

  it("only takes a Discord webhook URL for alerts", () => {
    const url = "https://discord.com/api/webhooks/123456789/abc_DEF-ghi";
    expect(loadConfig({ ...base, DISCORD_WEBHOOK_URL: url }).discordWebhookUrl).toBe(url);
    for (const bad of ["http://discord.com/api/webhooks/1/a", "https://example.com/api/webhooks/1/a", "https://discord.com/api/webhooks/1/a?x=1"]) {
      expect(() => loadConfig({ ...base, DISCORD_WEBHOOK_URL: bad })).toThrow(ConfigError);
    }
  });
});
