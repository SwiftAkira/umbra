import { describe, expect, it } from "vitest";
import { smoothRate, type Rate } from "./speed";

const MB = 1024 * 1024;

/** Feeds per-second samples through the smoother and returns every shown value */
function run(downs: number[], dt = 1): number[] {
  let shown: Rate = { up: 0, down: 0 };
  return downs.map((down) => (shown = smoothRate(shown, { up: 0, down }, dt)).down);
}

describe("smoothRate", () => {
  it("doesn't flip between full speed and nothing during bursty streaming", () => {
    // A 4K player: 1 s at 40 MB/s, then 4 s idle, repeated (8 MB/s on average)
    const burst = [40 * MB, 0, 0, 0, 0];
    const shown = run(Array.from({ length: 12 }, () => burst).flat()).slice(-20); // after it settles
    expect(Math.max(...shown)).toBeLessThan(16 * MB);
    expect(Math.min(...shown)).toBeGreaterThan(3 * MB); // never "a few KB/s" between bursts
    const avg = shown.reduce((a, b) => a + b, 0) / shown.length;
    expect(avg).toBeGreaterThan(6 * MB);
    expect(avg).toBeLessThan(10 * MB); // smooths, doesn't inflate
  });

  it("follows a steady download within a few seconds", () => {
    const shown = run(Array.from({ length: 8 }, () => 10 * MB));
    expect(shown[2]).toBeGreaterThan(6 * MB); // ~63% after 3 s
    expect(shown[7]).toBeGreaterThan(9 * MB); // ~93% after 8 s
  });

  it("settles on zero after traffic stops", () => {
    const shown = run([10 * MB, 10 * MB, ...Array.from({ length: 60 }, () => 0)]);
    expect(shown.at(-1)).toBe(0);
  });

  it("weights a late sample by the time it covers", () => {
    // One sample that covered 30 s (timers throttled in the background) replaces the old rate
    const shown = smoothRate({ up: 0, down: 50 * MB }, { up: 0, down: 2 * MB }, 30);
    expect(Math.abs(shown.down - 2 * MB)).toBeLessThan(0.01 * 2 * MB);
    // A zero or negative interval changes nothing
    expect(smoothRate({ up: 5, down: 7 }, { up: 0, down: 0 }, 0)).toEqual({ up: 5, down: 7 });
  });
});
