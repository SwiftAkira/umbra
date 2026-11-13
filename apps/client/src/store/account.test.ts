import { describe, expect, it } from "vitest";
import { DEFAULT_API, mergeStored, migrateStored, useAccount, validApiAddress, type AccountState } from "./account";

const fresh = (): AccountState => useAccount.getInitialState();

describe("the account API's address", () => {
  it("follows the build, unless it was set by hand", () => {
    // Stored by an older build whose address was https://old.example: the new build's address wins
    const old = { apiUrl: "https://old.example", apiCustom: false, token: "umb_x", number: "1234 5678 9012 3456" };
    const merged = mergeStored(old, fresh());
    expect(merged.apiUrl).toBe(DEFAULT_API);
    expect(merged.apiCustom).toBe(false);
    expect(merged.token).toBe("umb_x"); // everything else is kept

    const custom = mergeStored({ apiUrl: "https://staging.example", apiCustom: true }, fresh());
    expect(custom.apiUrl).toBe("https://staging.example");
    expect(mergeStored({ apiUrl: 42, apiCustom: true }, fresh()).apiUrl).toBe(DEFAULT_API);
    expect(mergeStored(undefined, fresh())).toEqual(fresh());
  });

  it("stays where a signed-in device's token came from when an older version stored it", () => {
    expect(migrateStored({ apiUrl: "https://staging.example", token: "umb_x" }, 1).apiCustom).toBe(true);
    // Signed out: nothing to lose, so the build decides
    expect(migrateStored({ apiUrl: "https://staging.example", token: null }, 1).apiCustom).toBe(false);
    expect(migrateStored({ apiUrl: DEFAULT_API, token: "umb_x" }, 1).apiCustom).toBe(false);
    expect(migrateStored(null, 1).apiCustom).toBe(false);
    // Already in the new shape: left alone
    expect(migrateStored({ apiUrl: "https://staging.example", apiCustom: true, token: null }, 2).apiCustom).toBe(true);
  });

  it("is https when typed in, or this computer over http", () => {
    for (const ok of ["https://api.example.com", "https://api.example.com/v2", "http://127.0.0.1:8787", "http://localhost:8787", "http://[::1]:8787"]) {
      expect(validApiAddress(ok), ok).toBe(true);
    }
    for (const bad of ["http://api.example.com", "http://192.168.1.10:8787", "http://127.0.0.1.evil.example", "http://localhost@evil.example", "ftp://x", "api.example.com", "https://a b"]) {
      expect(validApiAddress(bad), bad).toBe(false);
    }
  });
});
