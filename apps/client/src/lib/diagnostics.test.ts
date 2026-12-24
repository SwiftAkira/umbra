import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { parseShareLink } from "@umbra/xray-config";
import { causeCode, DAY, readReport, record, recording, routeCode, setRecording, transferInProgress } from "./diagnostics";
import { serviceDiagnostics } from "./engine/tauri";
import type { EngineCapabilities } from "./engine/types";

vi.mock("./engine/tauri", () => ({ serviceDiagnostics: vi.fn() }));
const mac: EngineCapabilities = { platform: "macos", mobile: false, modes: ["tun"] };
const phone: EngineCapabilities = { platform: "android", mobile: true, modes: ["tun"] };
const start = Date.UTC(2026, 9, 10, 23, 55);

beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  vi.useFakeTimers();
  vi.setSystemTime(start);
  vi.mocked(serviceDiagnostics).mockResolvedValue("");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("keeps a full day across midnight and app restarts, then freezes until cleared", async () => {
  expect(record("START")).toBe(false);
  await setRecording(mac, start);
  for (let n = 0; n < 5760; n++) {
    vi.setSystemTime(start + n * 15000);
    record("CHECK", 100 + n % 20);
  }
  vi.setSystemTime(start + DAY);
  expect(recording()).toBe(false);
  expect(record("MARK")).toBe(false);
  vi.resetModules();
  const report = await (await import("./diagnostics")).readReport(mac);
  expect(report).toContain("24:00:00 of 24h");
  expect(report).toContain("5760 checks, 0 failed, 0 saved by backup, primary ms p50/p95/max 109/118/119");
  expect(report).not.toContain("Partial");
  expect(report.length).toBeLessThan(1500);
  await setRecording(mac, 0);
  expect(await readReport(mac)).toBe("");
  expect(localStorage.getItem("umbra.health.v1.23")).toBeNull();
});

it("merges Android background checks with app events and excludes malformed entries and secrets", async () => {
  await setRecording(phone, start);
  const link = "vless://secret@198.51.100.5:443?security=reality&type=xhttp&pbk=private&sid=b4#MyHouse";
  record("ROUTE", routeCode(parseShareLink(link)));
  record("FAIL", causeCode("timed out " + link));
  record("CHECK", -1);
  vi.setSystemTime(start + 3000);
  record("MARK");
  vi.setSystemTime(start + 10_000);
  record("BACKUP", 150);
  vi.mocked(serviceDiagnostics).mockResolvedValue([
    start, (start + 500) + " LINKS 3", (start + 2000) + " RESTART 0", (start + 4000) + " NATIVE_CHECK 140",
    (start + 5000) + " NATIVE_BACKUP -1", start + " ROUTE 2 secret", start + " LINKS " + link,
    (start - 1) + " STOP 0", (start + DAY) + " DROP 1", start + " leaked " + link,
  ].join("\n"));
  const text = await readReport(phone);
  expect(text).toContain("4 checks, 2 failed, 1 saved by backup");
  expect(text).toContain("Android service — 2 checks");
  expect(text).toContain("00:00:03 Stealth+ wifi+cellular last check failed");
  expect(text).toContain("next success after 00:00:04");
  expect(text).toContain("LINKS wifi+cellular");
  expect(text).toContain("Available wifi+cellular — 3 checks, 1 failed, 1 saved by backup");
  expect(text).toContain("FAIL timeout");
  expect(text).not.toMatch(/secret|198\.51|MyHouse|private|leaked|vless|DROP|STOP/);
  await setRecording(phone, 0);
  expect(serviceDiagnostics).toHaveBeenLastCalledWith(0);
});

it("caps noisy histories and warns when native data or local storage is unavailable", async () => {
  await setRecording(phone, start);
  for (let n = 0; n < 3500; n++) record("ROUTE", 2);
  expect(record("MARK")).toBe(false);
  vi.mocked(serviceDiagnostics).mockRejectedValue(new Error("secret"));
  const report = await readReport(phone);
  expect(report).toContain("events omitted");
  expect(report).toContain("Partial");
  expect(report).not.toContain("secret");
  expect(report.length).toBeLessThan(5000);
  vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw Error("full"); });
  expect(record("UP")).toBe(false);
});

it("only marks transfers from a recent VPN sample, in either direction", () => {
  const sample = { t: start, up: 65536, down: 0 };
  expect(transferInProgress()).toBe(false);
  expect(transferInProgress(sample)).toBe(true);
  expect(transferInProgress({ ...sample, up: 0, down: 65536 })).toBe(true);
  expect(transferInProgress({ ...sample, up: 65535 })).toBe(false);
  expect(transferInProgress({ ...sample, t: start + 1 })).toBe(false);
  vi.setSystemTime(start + 2000);
  expect(transferInProgress(sample)).toBe(false);
});

it("compares the same workload on both settings without counting any probe twice", async () => {
  await setRecording(mac, start);
  record("ROUTE", 2);
  record("CHECK", 30);
  record("BUSY_CHECK", 1000);
  record("BUSY_CHECK", -1);
  record("ADAPTIVE");
  record("BUSY_CHECK", 200);
  record("BUSY_BACKUP", 150);
  record("CHECK", 40);
  const report = await readReport(mac);
  expect(report).toContain("6 checks, 1 failed, 1 saved by backup");
  expect(report).toContain("App / Stealth+ — 3 checks");
  expect(report).toContain("App / Stealth+ (adaptive) — 3 checks");
  expect(report).toContain("At ≥64 KiB/s before check — 2 checks, 1 failed, 0 saved by backup, primary ms p50/p95/max 1000/1000/1000");
  expect(report).toContain("At ≥64 KiB/s before check — 2 checks, 0 failed, 1 saved by backup, primary ms p50/p95/max 200/200/200");
});

it("separates checks on adaptive and fallback routes, with no free-form traffic metadata", async () => {
  await setRecording(mac, start);
  record("ROUTE", 2);
  record("ADAPTIVE");
  record("RESERVE_USED");
  record("CHECK", 400);
  record("COOLDOWN", 2);
  record("FALLBACK");
  record("CHECK", 500);
  record("UP", 1500);
  record("CHECK", 600);
  record("BONDED");
  record("BOND_DROP", 1);
  record("CHECK", 250);
  const report = await readReport(mac);
  expect(report).toContain("App / Stealth+ (adaptive) — 1 check");
  expect(report).toContain("App / Stealth+ (standard after fallback) — 1 check");
  expect(report).toContain("App / Stealth+ — 1 check");
  expect(report).toContain("RESERVE_USED=1");
  expect(report).toContain("COOLDOWN 2");
  expect(report).toContain("App / Stealth+ (bonding session) — 1 check");
  expect(report).toContain("BOND_DROP 1");
});

it("pairs server TCP measurements with slow priority checks only", async () => {
  await setRecording(mac, start);
  record("ROUTE", 2);
  record("PRIORITY");
  record("SERVER_RTT", 74);
  record("CHECK", 378);
  vi.setSystemTime(start + 15000);
  record("CHECK", 302);
  const report = await readReport(mac);
  expect(report).toContain("Stealth+ (dynamic priority) — 2 checks");
  expect(report).toContain("Server TCP ms p50/p95/max 74/74/74 (1 samples)");
  expect(report).toContain("378ms CHECK · server TCP 74ms");
  expect(report).not.toContain("302ms CHECK · server TCP");
});

it("separates confirmed combined sessions from pending and failed relay probes", async () => {
  await setRecording(mac, start);
  record("ROUTE", 2);
  record("BOND_PRIORITY_PENDING");
  record("CHECK", 100);
  record("BOND_PRIORITY");
  record("PACED");
  record("CHECK", 150);
  record("PRIORITY_ONLY");
  record("CHECK", 200);
  const report = await readReport(mac);
  for (const mode of ["priority, bonding pending", "bonding + priority", "priority, relay unavailable"]) {
    expect(report).toContain("Stealth+ (" + mode + ") — 1 check");
  }
});
