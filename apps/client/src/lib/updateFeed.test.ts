import { describe, expect, it } from "vitest";
import { isNewerVersion, parseAndroidFeed } from "./updateFeed";

const sha = "ab".repeat(32);
const feed = (over: Record<string, unknown> = {}, android: Record<string, unknown> = {}) =>
  JSON.stringify({
    version: "0.1.5",
    notes: "Fixes",
    platforms: { android: { url: "https://github.com/SwiftAkira/umbra/releases/download/v0.1.5/Umbra-Android.apk", sha256: sha, size: 42, ...android } },
    ...over,
  });

describe("parseAndroidFeed", () => {
  it("reads a release's Android entry", () => {
    expect(parseAndroidFeed(feed())).toEqual({
      version: "0.1.5",
      notes: "Fixes",
      url: "https://github.com/SwiftAkira/umbra/releases/download/v0.1.5/Umbra-Android.apk",
      sha256: sha,
      size: 42,
    });
    expect(parseAndroidFeed(feed({ version: "v0.2.0" }, { sha256: sha.toUpperCase() }))).toMatchObject({ version: "0.2.0", sha256: sha });
  });

  it("refuses anything that isn't safe to install", () => {
    expect(parseAndroidFeed("not json")).toBeNull();
    expect(parseAndroidFeed("[]")).toBeNull();
    expect(parseAndroidFeed(JSON.stringify({ version: "0.1.5", platforms: {} }))).toBeNull(); // no android
    expect(parseAndroidFeed(feed({}, { url: "http://example.com/a.apk" }))).toBeNull(); // not HTTPS
    expect(parseAndroidFeed(feed({}, { sha256: "abc" }))).toBeNull(); // no real checksum
    expect(parseAndroidFeed(feed({ version: "latest" }))).toBeNull();
  });
});

describe("isNewerVersion", () => {
  it("compares numbers, not text", () => {
    expect(isNewerVersion("0.1.5", "0.1.4")).toBe(true);
    expect(isNewerVersion("0.1.10", "0.1.9")).toBe(true);
    expect(isNewerVersion("0.2.0", "0.1.99")).toBe(true);
    expect(isNewerVersion("0.1.4", "0.1.4")).toBe(false);
    expect(isNewerVersion("0.1.4", "0.1.5")).toBe(false);
    expect(isNewerVersion("v1.0", "0.9.9")).toBe(true);
  });

  it("orders test builds from the dev branch", () => {
    // The app knows itself as 0.1.6-42; the dev-build feed says 0.1.6.43
    expect(parseAndroidFeed(feed({ version: "0.1.6.43" }))).toMatchObject({ version: "0.1.6.43" });
    expect(isNewerVersion("0.1.6.43", "0.1.6-42")).toBe(true);
    expect(isNewerVersion("0.1.6.42", "0.1.6-42")).toBe(false);
    expect(isNewerVersion("0.1.6.42", "0.1.5")).toBe(true);
  });
});
