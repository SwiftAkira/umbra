import { describe, expect, it } from "vitest";
import { monotonePath, niceCeil } from "./chart";
import { formatBytes, formatDuration, formatMbps, gradeLatency, maskIp, splitSpeed } from "./format";

describe("format", () => {
  it("formats bytes with sensible precision", () => {
    expect(formatBytes(0)).toBe("0 B");
    // Interpolated counters pass through fractional bytes on their way to 0.
    expect(formatBytes(0.25)).toBe("0 B");
    expect(splitSpeed(0.8)).toEqual({ value: "1", unit: "B/s" });
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.50 KB");
    expect(formatBytes(15 * 1024 * 1024)).toBe("15.0 MB");
    expect(formatBytes(250 * 1024 ** 3)).toBe("250 GB");
  });

  it("formats speeds per second", () => {
    expect(splitSpeed(4.2 * 1024 * 1024)).toEqual({ value: "4.20", unit: "MB/s" });
    expect(splitSpeed(612 * 1024 * 1024)).toEqual({ value: "612", unit: "MB/s" });
  });

  it("switches the bit-rate hint to Gbps on fast lines", () => {
    expect(formatMbps(52.74)).toBe("52.7 Mbps");
    expect(formatMbps(612.4)).toBe("612 Mbps");
    expect(formatMbps(4812)).toBe("4.81 Gbps");
  });

  it("formats durations like a stopwatch", () => {
    expect(formatDuration(5_000)).toBe("00:05");
    expect(formatDuration(3_725_000)).toBe("1:02:05");
  });

  it("grades latency", () => {
    expect(gradeLatency(40)).toBe("excellent");
    expect(gradeLatency(150)).toBe("good");
    expect(gradeLatency(-1)).toBe("down");
  });

  it("masks IPs", () => {
    expect(maskIp("203.0.113.42")).toBe("203.0.•••.•••");
  });
});

describe("chart", () => {
  it("rounds axis maxima up to 1/2/5 steps", () => {
    expect(niceCeil(3_100)).toBe(5_000);
    expect(niceCeil(18_000)).toBe(20_000);
  });

  it("never overshoots between points (monotone)", () => {
    const d = monotonePath([
      { x: 0, y: 10 },
      { x: 10, y: 10 },
      { x: 20, y: 0 },
    ]);
    const ys = [...d.matchAll(/-?\d+\.\d+/g)].map((m) => Number(m[0])).filter((_, i) => i % 2 === 1);
    expect(Math.max(...ys)).toBeLessThanOrEqual(10);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(0);
  });
});
